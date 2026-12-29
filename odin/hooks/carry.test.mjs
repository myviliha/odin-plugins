// ODIN-1030, ODIN-1031: a conversation stays in its ODIN session through a new id and a compaction.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { carriedOn, movedFrom } from "./carry.mjs";
import { claudeCode } from "./agents/claude-code.mjs";
import { answer } from "./gate.mjs";
import { read, stamp, write } from "./session.mjs";
import { compactOut, HELPER_KEEPS, NOT_SAVED } from "./stream.mjs";

const OLD = "f97ec418-0000-4000-8000-000000000001";
const NEW = "08d573ce-0000-4000-8000-000000000002";
const [WAS, IS] = ["claude-code-before00", "claude-code-now00000"];
const IN = { odin_session: "S-7BDRRT", project: "fleet", conversation: WAS };

/** A folder of transcripts and one of session files; the old conversation's transcript ends with `last`. */
function machine(last = { type: "continued-in", sessionId: OLD, continuedInSessionId: NEW }) {
  const env = { VILIHA_SESSIONS_DIR: mkdtempSync(join(tmpdir(), "odin-carry-")) };
  const folder = mkdtempSync(join(tmpdir(), "odin-transcripts-"));
  const lines = [{ type: "user", message: { content: "the words continued-in are only talked about here" } }, last, { type: "last-prompt" }];
  writeFileSync(join(folder, `${OLD}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  writeFileSync(join(folder, `${NEW}.jsonl`), "");
  return { env, start: (session_id = NEW, source = "fork") => ({ hook_event_name: "SessionStart", session_id, source, cwd: "/w", transcript_path: join(folder, `${session_id}.jsonl`) }) };
}

test("a conversation the agent moved to a new id carries on in its session; a fork beside the first does not", () => {
  const { env, start } = machine();
  write(OLD, IN, { env });
  assert.equal(movedFrom(NEW, start().transcript_path, { env }), OLD);
  assert.deepEqual(carriedOn(claudeCode.parse(start()), IS, { env }), { from: WAS, choice: { company: null, focus: null, ...IN } });
  const beside = machine({ type: "assistant", message: { content: [] } });
  write(OLD, IN, { env: beside.env });
  assert.equal(carriedOn(claudeCode.parse(beside.start()), IS, { env: beside.env }), null, "no line says it moved");
  const other = machine({ type: "continued-in", continuedInSessionId: "another-conversation" });
  write(OLD, IN, { env: other.env });
  assert.equal(carriedOn(claudeCode.parse(other.start()), IS, { env: other.env }), null, "it moved to another one");
  assert.equal(carriedOn(claudeCode.parse({ ...start(), hook_event_name: "UserPromptSubmit" }), IS, { env }), null, "only at a start");
});

test("a conversation started again asks for its session under its new id, and one that goes on asks for nothing", () => {
  const { env, start } = machine();
  write(OLD, IN, { env });
  assert.equal(carriedOn(claudeCode.parse(start(OLD, "resume")), IS, { env }).from, WAS);
  assert.equal(carriedOn(claudeCode.parse(start(OLD, "compact")), WAS, { env }), null, "a compaction keeps the id");
  write(OLD, { odin_session: "S-7BDRRT" }, { env });
  assert.equal(carriedOn(claudeCode.parse(start(OLD, "resume")), IS, { env }), null, "kept by an older plugin: nothing to prove it with");
  assert.equal(stamp(OLD, WAS, { env }), true, "the next prompt adds it");
  assert.equal(stamp(OLD, IS, { env }), false, "and it is never replaced there");
  assert.equal(read(OLD, { env }).conversation, WAS);
});

test("the start names the earlier conversation, and ODIN's answer decides whose session it is", async () => {
  const prior = process.env.VILIHA_SESSIONS_DIR;
  try {
    for (const [body, kept] of [[{ context: "c", carried: true }, "S-7BDRRT"], [{ context: "c", carried: false }, null]]) {
      const { env, start } = machine();
      process.env.VILIHA_SESSIONS_DIR = env.VILIHA_SESSIONS_DIR;
      write(OLD, IN);
      const sent = [];
      const run = (status) => answer(start(), { env: {}, conversation: IS, place: () => ({ remote: null }), send: async (path, payload, session) => (sent.push({ path, payload, session }), { status, body: status === 200 ? body : {} }) });
      await run(0);
      assert.deepEqual(read(NEW), {}, "ODIN did not answer: nothing is claimed, and the next start asks again");
      await run(200);
      assert.deepEqual([sent[1].payload.continues, sent[1].payload.began, sent[1].payload.project, sent[1].session], [WAS, "fork", "fleet", "S-7BDRRT"]);
      assert.equal(read(NEW).odin_session, kept);
      if (kept) assert.equal(read(NEW).conversation, IS);
    }
  } finally {
    if (prior === undefined) delete process.env.VILIHA_SESSIONS_DIR;
    else process.env.VILIHA_SESSIONS_DIR = prior;
  }
});

test("before a compaction ODIN saves the work; without ODIN the summary keeps it and says so", async () => {
  const sent = [];
  const reply = (status, body = {}) => async (path, payload) => (sent.push({ path, payload }), { status, body });
  const input = claudeCode.parse({ hook_event_name: "PreCompact", session_id: OLD, trigger: "auto", custom_instructions: null });
  assert.equal(await compactOut(input, { session: "S-7BDRRT", project: "fleet", send: reply(200, { saved: true, say: "Keep S-7BDRRT." }) }), "Keep S-7BDRRT.");
  assert.deepEqual(sent, [{ path: "/v1/gate/compaction", payload: { session: OLD, project: "fleet" } }], "nothing of the conversation is sent");
  for (const status of [0, 401, 500]) assert.equal(await compactOut(input, { session: "S-7BDRRT", send: reply(status) }), NOT_SAVED);
  assert.equal(await compactOut(input, { session: "S-7BDRRT", send: reply(200, { saved: false, say: null }) }), null, "ODIN is paused");
  assert.equal(await compactOut(input, { session: undefined, send: reply(200, { say: "x" }) }), null, "a conversation in no session has nothing to save");
  const before = sent.length;
  assert.equal(await compactOut({ ...input, helper: "helper-1" }, { session: "S-7BDRRT", send: reply(200) }), HELPER_KEEPS);
  assert.equal(sent.length, before, "a helper's compaction writes nothing into its lead's session");
  const hooks = JSON.parse(readFileSync(new URL("./hooks.json", import.meta.url), "utf8")).hooks;
  assert.match(hooks.PreCompact[0].hooks[0].args[0], /stream\.mjs$/);
});
