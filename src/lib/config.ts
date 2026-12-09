/**
 * Configuration — token and base URLs from the environment or a gitignored .env.
 * Nothing is hard-coded; the token lives only in your environment.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isInsecureUrl } from "./setup.js";

export type LmsKind = "canvas" | "moodle";

export interface Config {
  lms: LmsKind;
  baseUrl: string;
  token: string;
  libraryBaseUrl: string;
  minInterval: number;
  maxInterval: number;
  rpm: number;
  cacheDir: string;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Directory for user config (~/.config/easel), created on demand. */
export function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const dir = join(base, "easel");
  mkdirSync(dir, { recursive: true });
  return dir;
}

const PROFILE_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;

export function profileName(): string | undefined {
  const name = (process.env.EASEL_PROFILE ?? "").trim();
  if (!name) return undefined;
  if (!PROFILE_RE.test(name)) {
    throw new ConfigError(`Profile names use letters, numbers, - and _ (got "${name}").`);
  }
  return name;
}

export function profilesDir(): string {
  const dir = join(configDir(), "profiles");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The .env file the setup wizard writes. EASEL_ENV_FILE pins a file, EASEL_PROFILE picks a named profile. */
export function configEnvPath(): string {
  if (process.env.EASEL_ENV_FILE) return process.env.EASEL_ENV_FILE;
  const profile = profileName();
  return profile ? join(profilesDir(), `${profile}.env`) : join(configDir(), ".env");
}

function projectRoot(): string {
  // src/lib/config.ts -> repo root; dist/lib/config.js -> repo root.
  return dirname(dirname(dirname(fileURLToPath(import.meta.url))));
}

function loadDotenv(requireFile: boolean): void {
  const pinned = process.env.EASEL_ENV_FILE || process.env.EASEL_PROFILE;
  if (pinned && !existsSync(configEnvPath())) {
    if (!requireFile) return;
    throw new ConfigError(`No config at ${configEnvPath()}. Run \`easel init${profileName() ? ` --profile ${profileName()}` : ""}\` first.`);
  }
  const candidates = pinned
    ? [configEnvPath()]
    : [join(process.cwd(), ".env"), join(configDir(), ".env"), join(projectRoot(), ".env")];
  const seen = new Set<string>();

  for (const path of candidates) {
    if (seen.has(path)) continue;
    seen.add(path);
    if (!existsSync(path)) continue;

    for (const raw of readFileSync(path, "utf8").split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const idx = line.indexOf("=");
      const key = line.slice(0, idx).trim();
      let val = line.slice(idx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      // Real environment always wins over the .env file.
      if (process.env[key] === undefined) process.env[key] = val;
    }
  }
}

function cacheDir(): string {
  const base = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  const dir = join(base, "easel");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function num(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function resolveLms(): LmsKind {
  const explicit = (process.env.EASEL_LMS ?? "").trim().toLowerCase();
  if (explicit === "canvas" || explicit === "moodle") return explicit;
  if (explicit) throw new ConfigError(`EASEL_LMS must be "canvas" or "moodle", not "${explicit}".`);
  return process.env.MOODLE_TOKEN && !process.env.CANVAS_TOKEN ? "moodle" : "canvas";
}

export function loadConfig(opts: { requireToken?: boolean } = {}): Config {
  const requireToken = opts.requireToken ?? true;
  loadDotenv(requireToken);

  const lms = resolveLms();
  const prefix = lms === "moodle" ? "MOODLE" : "CANVAS";
  const baseUrl = (process.env[`${prefix}_BASE_URL`] ?? "").replace(/\/+$/, "");
  const token = process.env[`${prefix}_TOKEN`] ?? "";

  if (requireToken && !token) {
    throw new ConfigError(
      lms === "moodle"
        ? "No Moodle token found. Run `easel init` and choose moodle to set it up."
        : "No Canvas token found. Run `easel init` to set it up " +
            "(or set CANVAS_TOKEN — Canvas → Account → Settings → New Access Token).",
    );
  }
  if (requireToken && !baseUrl) {
    throw new ConfigError(
      `${prefix}_BASE_URL is not set. Run \`easel init\` (e.g. https://${lms}.youruniversity.edu).`,
    );
  }

  if (requireToken && isInsecureUrl(baseUrl)) {
    throw new ConfigError(`${prefix}_BASE_URL must use https:// so the token is encrypted in transit.`);
  }

  return {
    lms,
    baseUrl,
    token,
    libraryBaseUrl: (
      process.env.LIBRARY_BASE_URL || ""
    ).replace(/\/+$/, ""),
    minInterval: num("EASEL_MIN_INTERVAL", 0.7),
    maxInterval: num("EASEL_MAX_INTERVAL", 1.8),
    rpm: Math.floor(num("EASEL_RPM", 40)),
    cacheDir: cacheDir(),
  };
}
