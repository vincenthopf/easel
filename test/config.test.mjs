import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "easel-config-"));
process.env.XDG_CONFIG_HOME = home;
process.env.XDG_CACHE_HOME = home;
delete process.env.EASEL_ENV_FILE;
delete process.env.EASEL_PROFILE;
for (const key of ["EASEL_LMS", "CANVAS_TOKEN", "CANVAS_BASE_URL", "MOODLE_TOKEN", "MOODLE_BASE_URL"]) delete process.env[key];

const { ConfigError, configEnvPath, loadConfig } = await import("../dist/lib/config.js");

test("profiles live under the config profiles folder", () => {
  process.env.EASEL_PROFILE = "une";
  assert.equal(configEnvPath(), join(home, "easel", "profiles", "une.env"));
  delete process.env.EASEL_PROFILE;
  assert.equal(configEnvPath(), join(home, "easel", ".env"));
});

test("profile names cannot escape the profiles folder", () => {
  process.env.EASEL_PROFILE = "../evil";
  assert.throws(() => configEnvPath(), ConfigError);
  delete process.env.EASEL_PROFILE;
});

test("a missing profile is an error for data commands but not for init", () => {
  process.env.EASEL_PROFILE = "missing";
  assert.throws(() => loadConfig(), /easel init --profile missing/);
  assert.doesNotThrow(() => loadConfig({ requireToken: false }));
  delete process.env.EASEL_PROFILE;
});

test("a profile file selects its platform", () => {
  process.env.EASEL_PROFILE = "uni";
  writeFileSync(configEnvPath(), "EASEL_LMS=moodle\nMOODLE_BASE_URL=https://moodle.example.edu/\nMOODLE_TOKEN=t\n");
  const config = loadConfig();
  assert.equal(config.lms, "moodle");
  assert.equal(config.baseUrl, "https://moodle.example.edu");
  delete process.env.EASEL_PROFILE;
});
