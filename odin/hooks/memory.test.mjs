import { claudeCode } from "./agents/claude-code.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { afterSession, fileOf, forget, keep, startText } from "./memory.mjs";

const place = () => {
  const folder = join(mkdtempSync(join(tmpdir(), "odin-memory-")), "projects", "-work-app");
  mkdirSync(folder, { recursive: true });
  return { at: join(folder, "s1.jsonl"), file: join(folder, "memory", "odin.md"), folder };
};
const text = (p) => `# ODIN's memory of ${p}\n\nrules`;
const body = (p) => ({ context: "the whole text", start: "Goal: ship. Read {memory_file}.", memory: text(p), forget: false });

test("a session starts with the few lines, and the rest is in the person's own memory", () => {
  const { at, file } = place();
  assert.equal(startText(body("Fleet"), at, {}), `Goal: ship. Read ${file}.`);
  assert.equal(readFileSync(file, "utf8"), text("Fleet"));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  startText(body("Ops"), at, {});
  assert.equal(readFileSync(file, "utf8"), text("Ops"), "one project at a time");
});

test("the agent's own notes are never touched", () => {
  const { at, file, folder } = place();
  mkdirSync(join(folder, "memory"));
  writeFileSync(join(folder, "memory", "MEMORY.md"), "- mine");
  writeFileSync(file, "my own note called odin");
  assert.equal(startText(body("Fleet"), at, {}), "the whole text");
  assert.equal(forget(at), false);
  assert.equal(readFileSync(file, "utf8"), "my own note called odin");
  assert.equal(readFileSync(join(folder, "memory", "MEMORY.md"), "utf8"), "- mine");
});

test("the memory goes when ODIN says so, or when it is turned off", () => {
  const { at, file } = place();
  keep(at, text("Fleet"), {});
  assert.equal(startText({ context: "no project here", forget: true }, at, {}), "no project here");
  assert.equal(existsSync(file), false);
  keep(at, text("Fleet"), {});
  assert.equal(startText(body("Fleet"), at, { VILIHA_MEMORY: "off" }), "the whole text");
  assert.equal(existsSync(file), false);
});

test("an older server, or a place that is not Claude Code's, gives the whole text and writes nothing", () => {
  const { at, file } = place();
  assert.equal(startText({ context: "c" }, at, {}), "c");
  assert.equal(existsSync(file), false);
  for (const bad of [undefined, "", "relative/projects/x/s.jsonl", "/repo/src/s.jsonl", "/a/projects/x/notes.txt"]) assert.equal(fileOf(bad), null, String(bad));
  assert.equal(startText(body("Fleet"), "/repo/src/s.jsonl", {}), "the whole text");
});

test("a resumed session keeps its own project's memory and says where", async () => {
  const { at, file } = place();
  keep(at, text("Fleet"), {});
  const asked = [];
  const ask = async (id) => (asked.push(id), { status: 200, body: body("Ops") });
  const out = await afterSession({ odin_session: "S-ABC123" }, at, ask, {});
  assert.deepEqual(asked, ["S-ABC123"]);
  assert.ok(out.includes(file));
  assert.equal(readFileSync(file, "utf8"), text("Ops"));
  assert.equal(await afterSession(null, at, ask, {}), null);
  assert.equal(await afterSession({ odin_session: null }, at, ask, {}), null);
  assert.equal(await afterSession({ odin_session: "S-ABC123" }, at, async () => ({ status: 0, body: {} }), {}), null);
  assert.equal(asked.length, 1, "nothing is asked when the call chose no session");
});
