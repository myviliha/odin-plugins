import assert from "node:assert/strict";
import { test } from "node:test";
import { score } from "./score.mjs";

test("right and missed links, time and size are added up for each repository and arm", () => {
  const run = { task: "t", repo: "new", arm: "with", expected: ["a#x", "a#y"], found: ["a#x", "b#z"], ms: 10, tokens: 100 };
  assert.deepEqual(score([run, { ...run, found: ["a#x", "a#y"], ms: 20 }]), [{ repo: "new", arm: "with", runs: 2, right_percent: 75, missed_percent: 25, average_ms: 15, average_tokens: 100 }]);
});
