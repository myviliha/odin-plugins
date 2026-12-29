// Run: node --test odin/. ODIN-518: a plain allow is reused for the same edit target or command for ALLOW_SECONDS in one session.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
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

test("an old yes lives at most 5 seconds after a stop, the server's 2 included", () => {
  const SERVER_CEILING_SECONDS = 2; // STOP_CACHE_CEILING_SECONDS in the server's agents.rs
  assert.ok(ALLOW_SECONDS + SERVER_CEILING_SECONDS <= 5);
});

test("an allow's age counts from when ODIN was asked, and a clock set back never makes one last", () => {
  let t = 1_000_000;
  const cache = sessionCache("s", { now: () => t, file: join(mkdtempSync(join(tmpdir(), "odin-allowed-")), "c.json") });
  const input = { command: "cargo check" };
  cache.keep("Bash", input, t - ALLOW_SECONDS * 1000);
  assert.equal(cache.seen("Bash", input), false, "the answer took too long to be reused");
  cache.keep("Bash", input, t - 1000);
  t += (ALLOW_SECONDS - 1) * 1000 - 1;
  assert.equal(cache.seen("Bash", input), true);
  t += 1;
  assert.equal(cache.seen("Bash", input), false);
  cache.keep("Bash", input);
  t -= 60_000;
  assert.equal(cache.seen("Bash", input), false);
});

test("an action that failed is forgotten in every scope, and only that one", () => {
  const cache = sessionCache("s", { file: join(mkdtempSync(join(tmpdir(), "odin-allowed-")), "c.json") });
  const [one, two] = ["a", "b"].map((s) => ({ command: "make build", "odin-scope": s }));
  for (const input of [one, two, { command: "make test", "odin-scope": "a" }]) cache.keep("Bash", input);
  cache.keep("Edit", { file_path: "/a.rs", "odin-scope": "a" });
  assert.equal(cache.seen("Bash", { command: "make build", "odin-scope": "c" }), false, "an allow is never reused in another scope");
  cache.drop("Bash", { command: "make build" });
  assert.deepEqual([cache.seen("Bash", one), cache.seen("Bash", two)], [false, false]);
  assert.equal(cache.seen("Bash", { command: "make test", "odin-scope": "a" }), true);
  cache.drop("Edit", { file_path: "/a.rs", old_string: "x", new_string: "y" });
  assert.equal(cache.seen("Edit", { file_path: "/a.rs", "odin-scope": "a" }), false);
});

test("the hook after a failed action forgets it, and after one that worked does not", () => {
  const session = `test-${process.pid}-${Date.now()}`;
  const cache = sessionCache(session);
  const input = { command: "make build" };
  const after = (event) =>
    execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "stream.mjs")], {
      input: JSON.stringify({ hook_event_name: event, session_id: session, tool_name: "Bash", tool_input: input, cwd: tmpdir() }),
      env: { PATH: process.env.PATH, HOME: mkdtempSync(join(tmpdir(), "odin-home-")), TMPDIR: tmpdir(), VILIHA_RECORD: "off", VILIHA_API: "http://127.0.0.1:9" },
    });
  cache.keep("Bash", { ...input, "odin-scope": "a" });
  after("PostToolUse");
  assert.equal(cache.seen("Bash", { ...input, "odin-scope": "a" }), true);
  after("PostToolUseFailure");
  assert.equal(cache.seen("Bash", { ...input, "odin-scope": "a" }), false);
});

test("no session, no cache", () => {
  const cache = sessionCache(null);
  cache.drop("Bash", { command: "ls" });
  cache.keep("Bash", { command: "ls" });
  assert.equal(cache.seen("Bash", { command: "ls" }), false);
});
