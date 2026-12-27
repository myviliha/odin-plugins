// Run: node --test odin/hooks/. What the agent's replies used (ODIN-747): the counts, each reply once, and nothing of the text.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claudeCode } from "./agents/claude-code.mjs";
import { eventsBody } from "./stream.mjs";
import { usageOf } from "./usage.mjs";

const AT = "2026-12-27T09:00:00.000Z";
const person = (text = "SECRET prompt") => ({ type: "user", timestamp: AT, message: { content: text } });
const reply = (id, more = {}, usage = {}) => ({
  type: "assistant",
  timestamp: AT,
  message: {
    id,
    model: "claude-opus-5-6",
    content: [{ type: "text", text: "SECRET answer" }, { type: "tool_use", name: "Bash", input: { command: "cat SECRET.txt" } }],
    usage: { input_tokens: 3, output_tokens: 40, cache_read_input_tokens: 1000, cache_creation_input_tokens: 70, cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 50 }, speed: "standard", ...usage },
    ...more,
  },
});
const file = (path, lines) => (writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join("")), path);
function conversation(lines, helpers = {}) {
  const dir = mkdtempSync(join(tmpdir(), "odin-usage-"));
  const folder = join(dir, "c1", "subagents");
  mkdirSync(folder, { recursive: true });
  for (const [id, l] of Object.entries(helpers)) file(join(folder, `agent-${id}.jsonl`), l);
  return { transcript: file(join(dir, "c1.jsonl"), lines), folder };
}
const ids = (action) => usageOf(action, claudeCode).map((r) => r.id);

test("a reply is its model, its counts, its time and its id, and nothing of what was said", () => {
  const { transcript } = conversation([person(), reply("m1"), reply("m1")]);
  const got = usageOf({ kind: "stop", transcript }, claudeCode);
  assert.deepEqual(got, [{ id: "m1", input: 3, output: 40, cache_read: 1000, cache_write: 20, cache_write_hour: 50, speed: "standard", model: "claude-opus-5-6", at: AT }]);
  assert.ok(!JSON.stringify(got).includes("SECRET"));
});

test("counts Claude Code does not give, or gives wrongly, are none; its own notices are no reply", () => {
  const { transcript } = conversation([
    person(),
    reply("m1", {}, { cache_creation: undefined, input_tokens: -4, output_tokens: "9", speed: undefined }),
    reply("m2", { model: "<synthetic>" }),
    reply("m3", { usage: undefined }),
    reply(undefined),
  ]);
  assert.deepEqual(usageOf({ kind: "stop", transcript }, claudeCode), [{ id: "m1", input: 0, output: 0, cache_read: 1000, cache_write: 70, cache_write_hour: 0, speed: "standard", model: "claude-opus-5-6", at: AT }]);
});

test("totals written as zero are read from the reply's passes, each counted", () => {
  const zero = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const pass = { input_tokens: 2, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 9, cache_creation: { ephemeral_1h_input_tokens: 7 } };
  const { transcript } = conversation([person(), reply("m1", {}, { ...zero, iterations: [pass, pass] }), reply("m2", {}, { iterations: [] })]);
  const [m2, m1] = usageOf({ kind: "stop", transcript }, claudeCode);
  assert.deepEqual([m1.input, m1.output, m1.cache_read, m1.cache_write, m1.cache_write_hour], [4, 20, 200, 4, 14]);
  assert.equal(m2.output, 40);
});

test("a turn's end goes back over the prompt before it, whose turn may have been interrupted", () => {
  const { transcript } = conversation([person(), reply("m1"), person(), reply("m2"), person(), reply("m3")]);
  assert.deepEqual(ids({ kind: "stop", transcript }), ["m3", "m2"]);
});

test("after a tool only the newest replies are sent, the helper's own for a helper", () => {
  const { transcript } = conversation([person(), ...Array.from({ length: 9 }, (_, i) => reply(`m${i}`))], { h1: [person(), reply("x1")], h2: [person(), reply("y1")] });
  assert.deepEqual(ids({ kind: "after-action", transcript }), ["m8", "m7", "m6", "m5", "m4"]);
  assert.deepEqual(ids({ kind: "after-action", transcript, helper: "h2" }), ["y1"]);
  for (const helper of ["h9", "../../c1", "h"]) assert.deepEqual(ids({ kind: "after-action", transcript, helper }), [], helper);
});

test("a turn's end counts its helpers' last replies, not old ones nor another conversation's", () => {
  const { transcript, folder } = conversation([person(), reply("m1")], { h1: [person(), reply("x1")], old: [person(), reply("o1")] });
  const before = new Date(Date.now() - 3 * 60 * 60 * 1000);
  utimesSync(join(folder, "agent-old.jsonl"), before, before);
  const other = conversation([], { h7: [person(), reply("z1")] });
  symlinkSync(join(other.folder, "agent-h7.jsonl"), join(folder, "agent-h7.jsonl"));
  assert.deepEqual(ids({ kind: "stop", transcript }), ["m1", "x1"]);
});

test("the counts travel beside the event, and only when there are some", () => {
  assert.deepEqual(eventsBody({ kind: "finish" }, null, false, [{ id: "m1" }]), { events: [{ kind: "finish" }], usage: [{ id: "m1" }] });
  assert.deepEqual(eventsBody({ kind: "finish" }, null, false, []), { events: [{ kind: "finish" }] });
});

test("no file, a broken one and other events send nothing", () => {
  const { transcript } = conversation([person(), reply("m1")]);
  for (const action of [null, {}, { kind: "stop" }, { kind: "stop", transcript: "/nowhere/t.jsonl" }, { kind: "after-action", transcript: "/nowhere/t.jsonl" }, { kind: "prompt", transcript }]) assert.deepEqual(ids(action), []);
});
