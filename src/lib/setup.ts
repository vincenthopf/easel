import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

import type { LmsKind } from "./config.js";

const PROBE_TIMEOUT_MS = 10_000;

export function normalizeUrl(raw: string): string {
  let s = raw.trim().replace(/\/+$/, "");
  if (s && !/^https?:\/\//i.test(s)) s = `https://${s}`;
  return s;
}

export function isInsecureUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol !== "https:" && !["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname);
  } catch {
    return true;
  }
}

export function classifyMoodleProbe(body: string): boolean {
  try {
    const data = JSON.parse(body) as { exception?: unknown; errorcode?: unknown };
    return typeof data.exception === "string" && typeof data.errorcode === "string";
  } catch {
    return false;
  }
}

export function classifyCanvasProbe(status: number, body: string): boolean {
  if (status !== 401) return false;
  try {
    const data = JSON.parse(body) as { errors?: unknown };
    return Array.isArray(data.errors);
  } catch {
    return false;
  }
}

async function probe(url: string): Promise<{ status: number; body: string; url: string } | null> {
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return { status: res.status, body: await res.text(), url: res.url };
  } catch {
    return null;
  }
}

export async function detectPlatform(baseUrl: string): Promise<{ lms: LmsKind; baseUrl: string } | null> {
  const moodle = await probe(`${baseUrl}/webservice/rest/server.php?moodlewsrestformat=json`);
  if (moodle && classifyMoodleProbe(moodle.body)) {
    return { lms: "moodle", baseUrl: moodle.url.replace(/\/webservice\/rest\/server\.php.*$/, "") };
  }
  const canvas = await probe(`${baseUrl}/api/v1/users/self`);
  if (canvas && classifyCanvasProbe(canvas.status, canvas.body)) {
    return { lms: "canvas", baseUrl: canvas.url.replace(/\/api\/v1\/users\/self.*$/, "") };
  }
  return null;
}

export function moodleLaunchUrl(baseUrl: string, passport: string): string {
  const params = new URLSearchParams({ service: "moodle_mobile_app", passport, urlscheme: "moodlemobile", confirmed: "1" });
  return `${baseUrl}/admin/tool/mobile/launch.php?${params}`;
}

export function parseLaunchLink(pasted: string): { ok: true; signature: string; token: string } | { ok: false; reason: string } {
  const encoded = pasted.match(/token=([A-Za-z0-9+/=_-]+)/)?.[1];
  if (!encoded) return { ok: false, reason: "That link has no token=. Copy the \"launch the app\" link from the Moodle page and try again." };
  const [signature, token] = Buffer.from(encoded, "base64").toString("utf8").split(":::");
  if (!signature || !token || !/^[a-f0-9]{32}$/.test(signature)) {
    return { ok: false, reason: "That link is not in the format Moodle uses." };
  }
  return { ok: true, signature, token };
}

export function launchSignatureMatches(signature: string, siteUrl: string, passport: string): boolean {
  return createHash("md5").update(`${siteUrl}${passport}`).digest("hex") === signature;
}

export function openInBrowser(url: string): boolean {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export function readClipboard(): string {
  const candidates: Array<[string, string[]]> =
    process.platform === "darwin"
      ? [["pbpaste", []]]
      : process.platform === "win32"
        ? [["powershell", ["-NoProfile", "-Command", "Get-Clipboard"]]]
        : [["wl-paste", ["--no-newline"]], ["xclip", ["-selection", "clipboard", "-o"]], ["xsel", ["--clipboard", "--output"]]];
  for (const [cmd, args] of candidates) {
    const result = spawnSync(cmd, args, { encoding: "utf8", timeout: 3_000 });
    if (result.status === 0 && result.stdout) return result.stdout.trim();
  }
  return "";
}
