import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  classifyCanvasProbe,
  classifyMoodleProbe,
  launchSignatureMatches,
  moodleLaunchUrl,
  normalizeUrl,
  parseLaunchLink,
} from "../dist/lib/setup.js";

const site = "https://moodle.example.edu";
const passport = "123456789";
const signature = createHash("md5").update(`${site}${passport}`).digest("hex");
const link = (payload) => `ltgopenlmsapp://token=${Buffer.from(payload).toString("base64")}`;

test("normalizeUrl adds https and strips trailing slashes", () => {
  assert.equal(normalizeUrl(" moodle.example.edu/ "), site);
  assert.equal(normalizeUrl("http://x.edu//"), "http://x.edu");
  assert.equal(normalizeUrl(""), "");
});

test("Moodle probe matches a web service error body only", () => {
  assert.equal(classifyMoodleProbe('{"exception":"moodle_exception","errorcode":"invalidtoken","message":"x"}'), true);
  assert.equal(classifyMoodleProbe("<html></html>"), false);
  assert.equal(classifyMoodleProbe('{"errors":[]}'), false);
});

test("Canvas probe matches an unauthenticated API response only", () => {
  assert.equal(classifyCanvasProbe(401, '{"status":"unauthenticated","errors":[{"message":"user authorization required"}]}'), true);
  assert.equal(classifyCanvasProbe(200, '{"errors":[]}'), false);
  assert.equal(classifyCanvasProbe(401, "<html></html>"), false);
});

test("launch URL asks for the mobile service with a confirmed passport", () => {
  const url = new URL(moodleLaunchUrl(site, passport));
  assert.equal(url.pathname, "/admin/tool/mobile/launch.php");
  assert.equal(url.searchParams.get("service"), "moodle_mobile_app");
  assert.equal(url.searchParams.get("passport"), passport);
  assert.equal(url.searchParams.get("confirmed"), "1");
});

test("launch link parses under any app scheme and checks the signature", () => {
  const parsed = parseLaunchLink(link(`${signature}:::abc123:::private`));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.token, "abc123");
  assert.equal(launchSignatureMatches(parsed.signature, site, passport), true);
  assert.equal(launchSignatureMatches(parsed.signature, site, "987654321"), false);
});

test("launch link rejects missing or malformed tokens", () => {
  assert.equal(parseLaunchLink("https://example.edu").ok, false);
  assert.equal(parseLaunchLink(link("nosignature")).ok, false);
  assert.equal(parseLaunchLink(link("short:::abc")).ok, false);
});
