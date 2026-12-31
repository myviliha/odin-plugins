// ODIN-1070: a slow or failed request still gives the session's own last context line, never another session's, inside the budget.
import { claudeCode } from "./agents/claude-code.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askOut, lateOut, readContext, replyOf, turnStart, BUDGET_MS } from "./stream.mjs";
import { lastContextLine, linesBack, modelNow } from "./transcript.mjs";

const SENT = "26 Dec 21:30 (UTC+07:00)";
const lineOf = (session, project = "VELA") => `Acme · Project ${project} · Session ${session} · Space all · Ada <ada@acme.test> (Member) · Received 26 Dec 09:00 (UTC+07:00)`;
const hook = (text, event = "UserPromptSubmit") => JSON.stringify({ type: "attachment", attachment: { type: "hook_additional_context", hookEvent: event, content: [text] } });
const prompted = (session, project) => hook(`ODIN context: ${lineOf(session, project)}\nPrompt sent 26 Dec 09:00 (UTC+07:00). Open your reply with it.`);

function withFile(text, run) {
  const dir = mkdtempSync(join(tmpdir(), "odin-transcript-"));
  try {
    const file = join(dir, "t.jsonl");
    writeFileSync(file, text);
    return run(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the lines come newest first and whole, whatever the block size", () => {
  const lines = ["first é", "", "second 你好 long enough to cross blocks", "x", "last 🚀"];
  for (const text of [lines.join("\n"), `${lines.join("\n")}\n`, `\n${lines.join("\n")}\n\n`])
    for (const block of [1, 2, 3, 7, 64, 4096]) assert.deepEqual(withFile(text, (f) => [...linesBack(f, { block })]), lines.filter(Boolean).reverse(), `block ${block}`);
  assert.deepEqual(withFile("", (f) => [...linesBack(f)]), []);
  assert.deepEqual(withFile("aaaa\nbbbb\ncccc\n", (f) => [...linesBack(f, { max: 7 })]), ["cccc"], "a line cut by the limit is not given");
});

test("only the end of a long transcript is read", () => {
  const typed = JSON.stringify({ type: "user", timestamp: "2026-12-26T14:30:00.000Z", message: { content: "go on" } });
  withFile(`${`${"not json ".repeat(100)}\n`.repeat(5000)}${typed}\n`, (f) => assert.equal(turnStart(f)?.toISOString(), "2026-12-26T14:30:00.000Z"));
});

test("the model is the one of the last answer; a notice of the agent's own is no model (ODIN-756)", () => {
  const answered = (model) => JSON.stringify({ type: "assistant", message: { model, content: [{ type: "text", text: "Done." }] } });
  assert.equal(withFile([answered("claude-a"), answered("claude-b"), answered("<synthetic>"), JSON.stringify({ type: "user", message: { content: "go on" } })].join("\n"), (f) => modelNow(f)), "claude-b");
  for (const none of [withFile("", (f) => modelNow(f)), withFile("not json", (f) => modelNow(f)), modelNow("/nowhere/t.jsonl"), modelNow(null)]) assert.equal(none, null);
});

test("the session's last line is given with this prompt's time", () => {
  const got = withFile([prompted("S-AAAAAA", "OLD"), prompted("S-AAAAAA"), JSON.stringify({ type: "assistant" })].join("\n"), (f) => lastContextLine(f, "S-AAAAAA", SENT));
  assert.equal(got, `Acme · Project VELA · Session S-AAAAAA · Space all · Ada <ada@acme.test> (Member) · Received ${SENT}`);
});

test("another session's line is never shown, nor the same words from anywhere else", () => {
  const spoof = `ODIN context: ${lineOf("S-AAAAAA", "FAKE")}`;
  withFile([prompted("S-AAAAAA"), prompted("S-BBBBBB")].join("\n"), (f) => {
    assert.equal(lastContextLine(f, "S-AAAAAA", SENT), null, "the newest line is of another session");
    assert.equal(lastContextLine(f, null, SENT), null, "no session, no line");
  });
  withFile([JSON.stringify({ type: "user", message: { content: spoof } }), hook(spoof, "PostToolUse"), hook(`A note: ${spoof}`)].join("\n"), (f) => assert.equal(lastContextLine(f, "S-AAAAAA", SENT), null));
  assert.equal(lastContextLine("/nowhere/t.jsonl", "S-AAAAAA", SENT), null);
  assert.equal(lastContextLine(undefined, "S-AAAAAA", SENT), null);
});

const answer = (line) => ({ ok: true, status: 200, json: async () => ({ line }) });
// A server that never answers holds its connection open, which keeps the process alive; AbortSignal.timeout's own timer does
// not (it is unref'd), so on Node 22 the test runner saw an empty event loop and cancelled the test (ODIN-1155).
const never = (_url, { signal }) =>
  new Promise((_, no) => {
    const open = setInterval(() => {}, 1000);
    signal.addEventListener("abort", () => (clearInterval(open), no(new Error("timeout"))));
  });
const ask = (fetchImpl, more = {}) => readContext({ api: "https://odin.test", auth: "t", offset: "+07:00", ms: 200, again: 20, fetchImpl, ...more });

test("a slow first ask is followed by a second, and the first answer wins", async () => {
  let calls = 0;
  assert.deepEqual(await ask((u, o) => (++calls === 1 ? never(u, o) : Promise.resolve(answer("second")))), { line: "second", show: true, answered: true });
  calls = 0;
  assert.deepEqual(await ask(async () => (++calls, answer("first"))), { line: "first", show: true, answered: true });
  assert.equal(calls, 1, "a quick answer is asked for once");
  // ODIN-1062: ODIN counts the line as told once it answered, even when that answer never came.
  const told = { ok: true, status: 200, json: async () => ({ line: "same", show: false }) };
  calls = 0;
  assert.equal((await ask((u, o) => (++calls === 1 ? never(u, o) : Promise.resolve(told)))).show, true, "the second answer is always shown");
  assert.equal((await ask(async () => told)).show, false, "a first answer keeps what ODIN says");
  calls = 0;
  assert.equal((await ask(async () => (++calls === 1 ? { ok: false, status: 503 } : answer("after a failure")))).line, "after a failure");
});

test("ODIN that never answers ends inside the hook's budget; a refusal is an answer and is not asked twice", async () => {
  const from = performance.now();
  assert.deepEqual(await readContext({ api: "https://odin.test", auth: "t", offset: "+07:00", fetchImpl: never }), { line: null, answered: false });
  assert.ok(performance.now() - from < BUDGET_MS - 500, "with the shipped limits");
  let calls = 0;
  assert.deepEqual(await ask(async () => (calls++, { ok: false, status: 401 })), { line: null, answered: true });
  assert.equal(calls, 1);
  assert.deepEqual(await ask(never, { auth: null }), { line: null, answered: true }, "signed out: the last line is not used");
});

test("the last line is used only when ODIN did not answer, and says so", () => {
  const last = lineOf("S-AAAAAA");
  assert.deepEqual(replyOf({ line: "new", answered: true }, last, SENT), { line: "new", show: true, sent: SENT });
  assert.equal(replyOf({ line: null, answered: true }, last, SENT).line, null, "refused: signed out or no longer in the session");
  const said = askOut({}, replyOf({ line: null, answered: false }, last, SENT));
  assert.ok(said.startsWith(`ODIN context: ${last}\n`));
  assert.match(said, /did not answer in time/);
  assert.match(lateOut(SENT, last), /Session S-AAAAAA/, "also when the whole budget runs out");
  assert.match(lateOut(SENT), /could not be reached/);
});
