// Run: node --test odin/. ODIN-518: a plain allow is reused for the same edit target or command for ALLOW_SECONDS in one session.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ALLOW_SECONDS, keyOf, sessionCache } from "./allowed.mjs";

test("an edit is the same call whatever it changes in the same file; a command only when identical", () => {
  assert.equal(keyOf("Edit", { file_path: "/a.rs", old_string: "x" }), keyOf("Edit", { file_path: "/a.rs", old_string: "y" }));
  assert.notEqual(keyOf("Edit", { file_path: "/a.rs" }), keyOf("Edit", { file_path: "/b.rs" }));
  assert.notEqual(keyOf("Bash", { command: "ls" }), keyOf("Bash", { command: "ls -a" }));
});

test("a kept allow is fresh for ALLOW_SECONDS, then asked again", () => {
  let t = 1_000_000;
  const cache = sessionCache("s", { now: () => t, file: join(mkdtempSync(join(tmpdir(), "odin-allowed-")), "c.json") });
  assert.equal(cache.seen("Bash", { command: "cargo check" }), false);
  cache.keep("Bash", { command: "cargo check" });
  assert.equal(cache.seen("Bash", { command: "cargo check" }), true);
  t += ALLOW_SECONDS * 1000;
  assert.equal(cache.seen("Bash", { command: "cargo check" }), false);
});

test("no session, no cache", () => {
  const cache = sessionCache(null);
  cache.keep("Bash", { command: "ls" });
  assert.equal(cache.seen("Bash", { command: "ls" }), false);
});
