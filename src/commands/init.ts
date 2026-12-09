import { randomInt } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { chmod, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { stdin as input, stdout as output } from "node:process";
import { createInterface, type Interface } from "node:readline/promises";

import { BaseCommand } from "../base-command.js";
import { configEnvPath, profileName, type LmsKind } from "../lib/config.js";
import {
  detectPlatform,
  isInsecureUrl,
  launchSignatureMatches,
  moodleLaunchUrl,
  normalizeUrl,
  openInBrowser,
  parseLaunchLink,
  readClipboard,
} from "../lib/setup.js";

export default class Init extends BaseCommand {
  static override aliases = ["setup", "wizard"];
  static override summary = "Connect easel to your Canvas or Moodle site (interactive)";
  static override description =
    "Asks for your university's learning site address, works out whether it runs Canvas or Moodle, opens the " +
    "page that issues your token, and reads the token from your clipboard. Saves everything to a private " +
    "config file so easel works from any folder. Use --profile <name> to keep more than one account.";
  static override examples = ["<%= config.bin %> init", "<%= config.bin %> init --profile une"];

  protected override requiresToken(): boolean {
    return false;
  }

  async run(): Promise<unknown> {
    await this.parse(Init);
    const path = configEnvPath();
    const profile = profileName();
    const existing = existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
    const existingUrl = existing.EASEL_LMS === "moodle" ? existing.MOODLE_BASE_URL : existing.CANVAS_BASE_URL;

    const rl = createInterface({ input, output });
    let env: Record<string, string>;
    let who: string | null = null;
    try {
      this.log(`easel setup${profile ? ` for profile "${profile}"` : ""}. Press Enter to keep the [current] value.\n`);

      const url = normalizeUrl(await ask(rl, "Your university's Canvas or Moodle address (e.g. moodle.youruni.edu)", existingUrl));
      if (!url) this.error("easel needs the address you use to sign in to Canvas or Moodle.");
      if (isInsecureUrl(url)) this.error("easel only sends tokens over https. Use the https:// address.");

      this.log(`  Checking ${url} ...`);
      const detected = await detectPlatform(url);
      let lms: LmsKind;
      let baseUrl = url;
      if (detected) {
        lms = detected.lms;
        baseUrl = detected.baseUrl;
        if (isInsecureUrl(baseUrl)) this.error(`${url} redirects to ${baseUrl}. easel only sends tokens over https.`);
        this.log(`  Found ${lms === "moodle" ? "Moodle" : "Canvas"} at ${baseUrl}\n`);
      } else {
        this.log("  Couldn't tell which platform that site runs.");
        const answer = (await ask(rl, "Platform (canvas or moodle)", existing.EASEL_LMS ?? "canvas")).toLowerCase();
        if (answer !== "canvas" && answer !== "moodle") this.error('Choose "canvas" or "moodle".');
        lms = answer;
      }

      env = { ...existing, EASEL_LMS: lms };
      delete env.MOODLE_URL_SCHEME;
      if (lms === "moodle") {
        const moodle = await this.setupMoodle(rl, baseUrl, existing);
        who = moodle.who;
        Object.assign(env, moodle.env);
      } else {
        Object.assign(env, await this.setupCanvas(rl, baseUrl, existing));
      }

      const libraryBaseUrl = normalizeUrl(
        await ask(rl, "Library URL (optional, for `easel library`)", existing.LIBRARY_BASE_URL ?? ""),
      );
      if (libraryBaseUrl) env.LIBRARY_BASE_URL = libraryBaseUrl;
      else delete env.LIBRARY_BASE_URL;
    } finally {
      rl.close();
    }

    await writeFile(path, serializeEnv(env), { mode: 0o600 });
    await chmod(path, 0o600);
    this.log(`\nSaved to ${path}`);

    if (env.EASEL_LMS === "canvas") who = await verifyCanvas(env.CANVAS_BASE_URL!, env.CANVAS_TOKEN!);
    const run = profile ? `easel today --profile ${profile}` : "easel today";
    if (who) this.log(`Connected as ${who}. Try \`${run}\`.`);
    else this.log("Couldn't verify that token. Check the address and token, then run `easel init` again.");

    return {
      path,
      profile: profile ?? null,
      lms: env.EASEL_LMS,
      configured: Boolean(env.EASEL_LMS === "moodle" ? env.MOODLE_TOKEN : env.CANVAS_TOKEN),
      connected: Boolean(who),
    };
  }

  private async setupCanvas(rl: Interface, baseUrl: string, existing: Record<string, string>): Promise<Record<string, string>> {
    const sameSite = existing.CANVAS_TOKEN && existing.CANVAS_BASE_URL === baseUrl;
    if (sameSite && (await yesNo(rl, "Keep your current Canvas token?", true))) {
      return { CANVAS_BASE_URL: baseUrl, CANVAS_TOKEN: existing.CANVAS_TOKEN! };
    }

    const settings = `${baseUrl}/profile/settings`;
    this.log("  Canvas needs a personal access token:");
    this.log("  1. On your Canvas settings page, choose New Access Token. Any purpose text works.");
    this.log("  2. Copy the token Canvas shows. It is only shown once.");
    this.log("  3. Come back here and press Enter.\n");
    await this.offerToOpen(rl, settings);

    const pasted = await ask(rl, "Paste the token, or press Enter to read it from your clipboard");
    const token = (pasted || readClipboard()).trim();
    if (!token) this.error("No token found. Copy the token from Canvas and run `easel init` again.");
    return { CANVAS_BASE_URL: baseUrl, CANVAS_TOKEN: token };
  }

  private async setupMoodle(
    rl: Interface,
    baseUrl: string,
    existing: Record<string, string>,
  ): Promise<{ env: Record<string, string>; who: string | null }> {
    const sameSite = existing.MOODLE_TOKEN && existing.MOODLE_BASE_URL === baseUrl;
    if (sameSite && (await yesNo(rl, "Keep your current Moodle token?", true))) {
      const info = await moodleSiteInfo(baseUrl, existing.MOODLE_TOKEN!);
      return { env: { MOODLE_BASE_URL: baseUrl, MOODLE_TOKEN: existing.MOODLE_TOKEN! }, who: info?.fullname ?? null };
    }

    const passport = String(randomInt(100_000_000, 999_999_999));
    this.log("  easel uses the same token as the Moodle mobile app. Your password never passes through easel.");
    this.log("  1. Sign in to Moodle in your browser if you aren't already.");
    this.log("  2. Open the Moodle page below. If the browser asks to open an app, cancel.");
    this.log('  3. Right-click "Click here to launch the app" and choose Copy Link.');
    this.log("  4. Come back here and press Enter.");
    this.log("  If the page shows an error, your site signs the app in another way. Paste a Moodle web service");
    this.log("  token instead, for example one listed under Preferences > Security keys.\n");
    await this.offerToOpen(rl, moodleLaunchUrl(baseUrl, passport));

    const pasted = (await ask(rl, "Paste the link or token, or press Enter to read it from your clipboard")) || readClipboard();
    const rawToken = /^[a-f0-9]{32}$/i.test(pasted) ? pasted : undefined;
    const parsed = rawToken ? undefined : parseLaunchLink(pasted);
    if (parsed && !parsed.ok) this.error(parsed.reason);
    const token = rawToken ?? (parsed as { token: string }).token;

    const info = await moodleSiteInfo(baseUrl, token);
    if (!info) this.error("Moodle didn't accept that token. Run `easel init` again and copy a fresh link.");
    const siteUrl = normalizeUrl(info.siteurl);
    if (isInsecureUrl(siteUrl)) this.error("Moodle reported an http:// address. easel only sends tokens over https.");
    if (parsed?.ok) {
      const issuedHere = [baseUrl, siteUrl].some((site) => launchSignatureMatches(parsed.signature, site, passport));
      if (!issuedHere) this.error("That link came from an earlier setup run. Open the new page and copy its link.");
    }

    return { env: { MOODLE_BASE_URL: siteUrl, MOODLE_TOKEN: token }, who: info.fullname };
  }

  private async offerToOpen(rl: Interface, url: string): Promise<void> {
    this.log(`  Page: ${url}`);
    if (await yesNo(rl, "Open it in your browser now?", true)) {
      if (!openInBrowser(url)) this.log("  Couldn't open a browser. Copy the address above instead.");
    }
  }
}

async function ask(rl: Interface, label: string, current?: string): Promise<string> {
  const shown = current ? ` [${mask(label, current)}]` : "";
  let answer = "";
  try {
    answer = await Promise.race([rl.question(`${label}${shown}: `), once(rl, "close").then(() => "")]);
  } catch {
    answer = "";
  }
  return answer.trim() || current || "";
}

async function yesNo(rl: Interface, label: string, fallback: boolean): Promise<boolean> {
  const answer = (await ask(rl, `${label} ${fallback ? "[Y/n]" : "[y/N]"}`)).toLowerCase();
  if (!answer) return fallback;
  return answer.startsWith("y");
}

function mask(label: string, value: string): string {
  if (/token/i.test(label) && value.length > 8) return `${value.slice(0, 4)}…${value.slice(-2)}`;
  return value;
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
  const lines = ["# easel configuration, written by `easel init`. Keep this file private.", ""];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || value === "") continue;
    lines.push(`${key}=${value}`);
  }
  return `${lines.join("\n")}\n`;
}

async function moodleSiteInfo(baseUrl: string, token: string): Promise<{ fullname: string; siteurl: string } | null> {
  try {
    const params = new URLSearchParams({ wstoken: token, wsfunction: "core_webservice_get_site_info", moodlewsrestformat: "json" });
    const res = await fetch(`${baseUrl}/webservice/rest/server.php?${params}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const data = (await res.json()) as { fullname?: string; siteurl?: string; exception?: string };
    if (data.exception || !data.siteurl) return null;
    return { fullname: data.fullname ?? "your account", siteurl: data.siteurl };
  } catch {
    return null;
  }
}

async function verifyCanvas(baseUrl: string, token: string): Promise<string | null> {
  try {
    const res = await fetch(`${baseUrl}/api/v1/users/self/profile`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { name?: string; primary_email?: string };
    return data.name ?? data.primary_email ?? "your account";
  } catch {
    return null;
  }
}
