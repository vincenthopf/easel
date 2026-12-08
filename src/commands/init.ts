import { Buffer } from "node:buffer";
import { createHash, randomInt } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { once } from "node:events";
import { stdin as input, stdout as output } from "node:process";
import { createInterface, type Interface } from "node:readline/promises";

import { BaseCommand } from "../base-command.js";
import { configEnvPath } from "../lib/config.js";

export default class Init extends BaseCommand {
  static override aliases = ["setup", "wizard"];
  static override summary = "Set up your Canvas or Moodle connection (interactive)";
  static override description =
    "Walks you through connecting easel to Canvas (URL and personal access token) or Moodle (site URL and " +
    "mobile app token from your browser), and optionally your library URL. Saves everything to a private " +
    "config file so easel works from any folder. Set EASEL_ENV_FILE to keep a second profile.";
  static override examples = ["<%= config.bin %> init"];

  protected override requiresToken(): boolean {
    return false;
  }

  async run(): Promise<unknown> {
    await this.parse(Init);
    const path = configEnvPath();
    const existing = existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};

    const rl = createInterface({ input, output });
    let env: Record<string, string>;
    try {
      this.log("easel setup — press Enter to keep the [current] value.\n");

      const lms = (await ask(rl, "Learning platform (canvas or moodle)", existing.EASEL_LMS ?? "canvas")).toLowerCase();
      if (lms !== "canvas" && lms !== "moodle") this.error('Choose "canvas" or "moodle".');

      env = { ...existing, EASEL_LMS: lms };
      if (lms === "moodle") Object.assign(env, await this.askMoodle(rl, existing));
      else Object.assign(env, await this.askCanvas(rl, existing));

      const libraryBaseUrl = normalizeUrl(
        await ask(rl, "Library URL (optional, for `easel library`)", existing.LIBRARY_BASE_URL ?? ""),
      );
      if (libraryBaseUrl) env.LIBRARY_BASE_URL = libraryBaseUrl;
      else delete env.LIBRARY_BASE_URL;
    } finally {
      rl.close();
    }

    await writeFile(path, serializeEnv(env), { mode: 0o600 });
    this.log(`\nSaved to ${path}`);

    const who =
      env.EASEL_LMS === "moodle"
        ? env.MOODLE_BASE_URL && env.MOODLE_TOKEN && (await verifyMoodle(env.MOODLE_BASE_URL, env.MOODLE_TOKEN))
        : env.CANVAS_BASE_URL && env.CANVAS_TOKEN && (await verify(env.CANVAS_BASE_URL, env.CANVAS_TOKEN));
    if (who) this.log(`Connected as ${who}. You're set — try \`easel today\`.`);
    else this.log("Couldn't verify that token — check the URL and token, then run `easel init` again.");

    return { path, lms: env.EASEL_LMS, configured: Boolean(env.EASEL_LMS === "moodle" ? env.MOODLE_TOKEN : env.CANVAS_TOKEN) };
  }

  private async askCanvas(rl: Interface, existing: Record<string, string>): Promise<Record<string, string>> {
    const baseUrl = normalizeUrl(await ask(rl, "Canvas URL (e.g. https://canvas.youruni.edu)", existing.CANVAS_BASE_URL));
    this.log("  Token: Canvas → Account → Settings → New Access Token");
    const token = (await ask(rl, "Canvas access token", existing.CANVAS_TOKEN)).trim();
    return { CANVAS_BASE_URL: baseUrl, CANVAS_TOKEN: token };
  }

  private async askMoodle(rl: Interface, existing: Record<string, string>): Promise<Record<string, string>> {
    const baseUrl = normalizeUrl(await ask(rl, "Moodle site URL (e.g. https://moodle.youruni.edu)", existing.MOODLE_BASE_URL));
    this.log("  App link scheme: the text before :// in your profile page's mobile app QR code.");
    const scheme = (await ask(rl, "App link scheme", existing.MOODLE_URL_SCHEME ?? "moodlemobile")).replace(/:\/\/.*$/, "");
    const passport = String(randomInt(100_000_000, 999_999_999));
    const launch = `${baseUrl}/admin/tool/mobile/launch.php?${new URLSearchParams({
      service: "moodle_mobile_app",
      passport,
      urlscheme: scheme,
      confirmed: "1",
    })}`;
    this.log("\n  1. Sign in to Moodle in your browser.");
    this.log(`  2. Open: ${launch}`);
    this.log("  3. Cancel any prompt to open an app. Right-click the link on that page and copy the link address.");
    this.log("  4. Paste it below. It starts with your app link scheme and contains token=.\n");
    const pasted = await ask(rl, "App link", existing.MOODLE_TOKEN ? "keep current token" : undefined);
    if (pasted === "keep current token") return { MOODLE_BASE_URL: baseUrl, MOODLE_URL_SCHEME: scheme, MOODLE_TOKEN: existing.MOODLE_TOKEN! };

    const token = parseLaunchToken(pasted, baseUrl, passport);
    if (!token.ok) this.error(token.reason);
    return { MOODLE_BASE_URL: baseUrl, MOODLE_URL_SCHEME: scheme, MOODLE_TOKEN: token.value };
  }
}

async function ask(rl: Interface, label: string, current?: string): Promise<string> {
  const shown = current ? ` [${mask(label, current)}]` : "";
  let answer = "";
  try {
    // Resolve on EOF/Ctrl-D instead of hanging on an unsettled await.
    answer = await Promise.race([
      rl.question(`${label}${shown}: `),
      once(rl, "close").then(() => ""),
    ]);
  } catch {
    answer = "";
  }
  return answer.trim() || current || "";
}

function mask(label: string, value: string): string {
  if (/token/i.test(label) && value.length > 8) return `${value.slice(0, 4)}…${value.slice(-2)}`;
  return value;
}

function normalizeUrl(raw: string): string {
  let s = raw.trim().replace(/\/+$/, "");
  if (s && !/^https?:\/\//i.test(s)) s = `https://${s}`;
  return s;
}

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const idx = line.indexOf("=");
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function serializeEnv(env: Record<string, string>): string {
  const lines = [
    "# easel configuration — written by `easel init`. Keep this file private.",
    "",
  ];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || value === "") continue;
    lines.push(`${key}=${value}`);
  }
  return `${lines.join("\n")}\n`;
}

export function parseLaunchToken(
  pasted: string,
  baseUrl: string,
  passport: string,
): { ok: true; value: string } | { ok: false; reason: string } {
  const encoded = pasted.match(/token=([A-Za-z0-9+/=_-]+)/)?.[1];
  if (!encoded) return { ok: false, reason: "That link has no token=. Copy the link from the launch page and try again." };
  const parts = Buffer.from(encoded, "base64").toString("utf8").split(":::");
  const [signature, token] = parts;
  if (!signature || !token) return { ok: false, reason: "That token is not in the format Moodle uses." };
  const expected = createHash("md5").update(`${baseUrl}${passport}`).digest("hex");
  if (signature !== expected) {
    return { ok: false, reason: "That link was not issued for this setup run or site URL. Open the new launch URL and copy its link." };
  }
  return { ok: true, value: token };
}

async function verifyMoodle(baseUrl: string, token: string): Promise<string | null> {
  try {
    const params = new URLSearchParams({ wstoken: token, wsfunction: "core_webservice_get_site_info", moodlewsrestformat: "json" });
    const res = await fetch(`${baseUrl}/webservice/rest/server.php?${params}`);
    if (!res.ok) return null;
    const data = (await res.json()) as { fullname?: string; exception?: string };
    return data.exception ? null : data.fullname ?? "your account";
  } catch {
    return null;
  }
}

async function verify(baseUrl: string, token: string): Promise<string | null> {
  try {
    const res = await fetch(`${baseUrl}/api/v1/users/self/profile`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { name?: string; primary_email?: string };
    return data.name ?? data.primary_email ?? "your account";
  } catch {
    return null;
  }
}
