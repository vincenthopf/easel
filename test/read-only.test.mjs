import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

const { MoodleClient, READ_ONLY_FUNCTIONS, ReadOnlyViolation } = await import("../dist/lib/moodle.js");

const config = {
  lms: "moodle",
  baseUrl: "https://moodle.example.edu",
  token: "t",
  libraryBaseUrl: "",
  minInterval: 0.01,
  maxInterval: 0.02,
  rpm: 40,
  cacheDir: tmpdir(),
};

test("the Moodle allowlist holds read functions only", () => {
  for (const fn of READ_ONLY_FUNCTIONS) {
    assert.doesNotMatch(fn, /_view_|save|submit|update|delete|create|add_|start_attempt|process|set_|edit/, fn);
  }
});

test("calls outside the allowlist are refused before any request", async () => {
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    throw new Error("network used");
  };
  try {
    const client = new MoodleClient(config);
    for (const fn of ["mod_assign_save_submission", "mod_quiz_start_attempt", "core_course_view_course", "mod_forum_add_discussion"]) {
      await assert.rejects(client.call(fn), ReadOnlyViolation);
    }
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = original;
  }
});
