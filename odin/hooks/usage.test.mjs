// Run: node --test odin/hooks/. What the agent's replies used (ODIN-747): the counts, each reply once, only what was made in the work it
// is sent for, and nothing of the text.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claudeCode } from "./agents/claude-code.mjs";
import { write } from "./session.mjs";
import { eventsBody } from "./stream.mjs";
import { usageOf } from "./usage.mjs";

const START = Date.now();
const when = (s) => new Date(START + s * 1000).toISOString();
const person = (s, text = "SECRET prompt") => ({ type: "user", timestamp: when(s), message: { content: text } });
const reply = (id, s, more = {}, usage = {}) => ({
  type: "assistant",
  timestamp: when(s),
  message: {
    id,
    model: "claude-opus-5-6",
    content: [{ type: "text", text: "SECRET answer" }, { type: "tool_use", name: "Bash", input: { command: "cat SECRET.txt" } }],
    usage: { input_tokens: 3, output_tokens: 40, cache_read_input_tokens: 1000, cache_creation_input_tokens: 70, cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 50 }, speed: "standard", ...usage },
    ...more,
  },
});
const text = (lines) => lines.map((l) => `${JSON.stringify(l)}\n`).join("");

/** A conversation whose first prompt ODIN has seen, at START. */
function conversation() {
  const root = mkdtempSync(join(tmpdir(), "odin-usage-"));
  const folder = join(root, "c1", "subagents");
  mkdirSync(folder, { recursive: true });
  const transcript = join(root, "c1.jsonl");
  writeFileSync(transcript, "");
  const env = { VILIHA_SESSIONS_DIR: join(root, "sessions") };
  const session = "session-0001";
  const send = (kind, more = {}, options = {}) => usageOf({ kind, session, transcript, ...more }, claudeCode, { env, now: START, ...options });
  send("prompt");
  return {
    folder,
    env,
    session,
    transcript,
    send,
    ids: (...a) => send(...a).map((r) => r.id),
    say: (...lines) => appendFileSync(transcript, text(lines)),
    helper: (id, ...lines) => appendFileSync(join(folder, `agent-${id}.jsonl`), text(lines)),
  };
}

test("a reply is its model, its counts, its time and its id, and nothing of what was said", () => {
  const c = conversation();
  c.say(person(0), reply("m1", 1), reply("m1", 2));
  const got = c.send("stop");
  assert.deepEqual(got, [{ id: "m1", model: "claude-opus-5-6", input: 3, output: 40, cache_read: 1000, cache_write: 20, cache_write_hour: 50, speed: "standard", at: when(2) }]);
  const kept = readdirSync(c.env.VILIHA_SESSIONS_DIR).map((n) => readFileSync(join(c.env.VILIHA_SESSIONS_DIR, n), "utf8"));
  assert.ok(!JSON.stringify([got, kept]).includes("SECRET"));
  assert.deepEqual(kept.map((k) => Object.keys(JSON.parse(k))), [["from", "at"]], "only times are kept on the machine");
});

test("counts Claude Code does not give, or gives wrongly, are none; its own notices are no reply", () => {
  const c = conversation();
  c.say(reply("m1", 1, {}, { cache_creation: undefined, input_tokens: -4, output_tokens: "9", speed: undefined }), reply("m2", 1, { model: "<synthetic>" }), reply("m3", 1, { usage: undefined }), reply(undefined, 1));
  assert.deepEqual(c.send("stop"), [{ id: "m1", model: "claude-opus-5-6", input: 0, output: 0, cache_read: 1000, cache_write: 70, cache_write_hour: 0, speed: "standard", at: when(1) }]);
});

test("each pass of a reply is counted by itself, with its own model, also when the totals are written as zero", () => {
  const c = conversation();
  const zero = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const pass = { input_tokens: 2, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 9, cache_creation: { ephemeral_1h_input_tokens: 7 } };
  c.say(reply("m1", 1, {}, { ...zero, iterations: [pass, { ...pass, model: "claude-haiku-5-5" }] }), reply("m2", 2, {}, { iterations: [] }));
  const got = c.send("stop");
  assert.deepEqual(got.map((r) => [r.id, r.model, r.input, r.output, r.cache_read, r.cache_write, r.cache_write_hour]), [
    ["m2", "claude-opus-5-6", 3, 40, 1000, 20, 50],
    ["m1", "claude-opus-5-6", 2, 10, 100, 2, 7],
    ["m1.1", "claude-haiku-5-5", 2, 10, 100, 2, 7],
  ]);
});

test("a model named by a folder or an account is only its name", () => {
  const c = conversation();
  c.say(reply("m1", 1, { model: "/Users/sam/models/qwen-3" }), reply("m2", 2, { model: "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-opus-5-6" }), reply("m3", 3, { model: "C:\\models\\phi" }));
  assert.deepEqual(c.send("stop").map((r) => r.model), ["phi", "us.anthropic.claude-opus-5-6", "qwen-3"]);
});

test("each action sends what is new since the one before, over an interrupted turn too", () => {
  const c = conversation();
  c.say(reply("m1", 1), reply("m2", 2));
  assert.deepEqual(c.ids("after-action"), ["m2", "m1"]);
  assert.deepEqual(c.ids("after-action"), []);
  c.say(reply("m3", 3), person(4, "[Request interrupted by user]"), person(5), reply("m4", 6));
  assert.deepEqual(c.ids("prompt"), [], "a prompt waits for nothing");
  assert.deepEqual(c.ids("stop"), ["m4", "m3"]);
  c.say(reply("m4", 7, {}, { output_tokens: 90 }));
  assert.deepEqual(c.send("stop").map((r) => [r.id, r.output]), [["m4", 90]], "more of a reply already sent");
});

test("what was made before another project or session was chosen is never sent to it", () => {
  const c = conversation();
  c.say(reply("private", -5), reply("m1", -4));
  write(c.session, { odin_session: "S-7K3F9Q" }, { env: c.env });
  assert.deepEqual(c.ids("after-action"), []);
  c.say(reply("m2", 60));
  assert.deepEqual(c.ids("stop"), ["m2"]);
});

test("what was made while recording was off, or before ODIN saw the conversation, is never sent", () => {
  const c = conversation();
  c.say(reply("m1", 1));
  assert.deepEqual(c.ids("stop", {}, { recording: false, now: START + 2000 }), []);
  assert.deepEqual(c.ids("stop"), []);
  c.say(reply("m2", 3));
  assert.deepEqual(c.ids("stop"), ["m2"]);
  assert.deepEqual(c.ids("stop", { session: "another-session" }, { now: START + 4000 }), [], "a conversation from before the plugin knew it");
  assert.deepEqual(c.ids("stop", { session: "another-session" }), []);
});

test("a helper's replies are sent by its own tools, and the last ones at the turn's end", () => {
  const c = conversation();
  c.say(reply("m1", 5));
  c.helper("h1", reply("x1", 1), reply("x2", 2));
  c.helper("h2", reply("y1", 3));
  assert.deepEqual(c.ids("after-action", { helper: "h1" }), ["x2", "x1"]);
  c.helper("h1", reply("x3", 4));
  const other = conversation();
  other.helper("h7", reply("z1", 1));
  symlinkSync(join(other.folder, "agent-h7.jsonl"), join(c.folder, "agent-h7.jsonl"));
  assert.deepEqual(c.ids("stop").sort(), ["m1", "x3", "y1"], "not what was sent, nor another conversation's");
  assert.deepEqual(c.ids("stop"), []);
  for (const helper of ["h9", "../../c1"]) assert.deepEqual(c.ids("after-action", { helper }), [], helper);
});

test("a line still being written is left out and the rest counts", () => {
  const c = conversation();
  c.say(reply("m1", 1));
  appendFileSync(c.transcript, '{"type":"assistant","mess');
  assert.deepEqual(c.ids("stop"), ["m1"]);
});

test("the counts travel beside the event, and only when there are some", () => {
  assert.deepEqual(eventsBody({ kind: "finish" }, null, false, [{ id: "m1" }]), { events: [{ kind: "finish" }], usage: [{ id: "m1" }] });
  assert.deepEqual(eventsBody({ kind: "finish" }, null, false, []), { events: [{ kind: "finish" }] });
});

test("no file, no session, nowhere to keep the place: nothing is sent", () => {
  const c = conversation();
  c.say(reply("m1", 1));
  assert.deepEqual(usageOf(null, claudeCode), []);
  assert.deepEqual(c.ids("stop", { transcript: null }), []);
  assert.deepEqual(c.ids("stop", { transcript: "/nowhere/t.jsonl" }), []);
  assert.deepEqual(c.ids("stop", { session: "../x" }), []);
  assert.deepEqual(c.ids("stop", {}, { env: { VILIHA_SESSIONS_DIR: "/dev/null/x" } }), []);
  assert.deepEqual(c.ids("stop"), ["m1"]);
});
