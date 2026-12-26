// The working-state reminder (ODIN-343): said inside the turn after a commit, push or merge; the Stop hook is only the fallback.
import { test } from "node:test";
import assert from "node:assert/strict";
import { stateOwed, stateOut, workOut, lateOut, deadline, write, BUDGET_MS, askOut, eventsBody, fetchContext } from "./stream.mjs";
import { answered, asking } from "./session.mjs";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const line = (o) => JSON.stringify(o);
const user = line({ type: "user", message: { content: "do it" } });
const tool = (name, input = {}) => line({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
const read = (...l) => () => l.join("\n");

test("a commit without the working state is owed, and with it is not", () => {
  assert.equal(stateOwed("x", read(user, tool("Bash", { command: "git commit -m a" }))), true);
  assert.equal(stateOwed("x", read(user, tool("Bash", { command: "git commit -m a" }), tool("mcp__plugin_odin_odin__odin_update_working_state"))), false);
  assert.equal(stateOwed("x", read(user, tool("Bash", { command: "ls" }))), false);
});

test("the reminder comes after work, as context and not as a block", () => {
  const out = workOut("PostToolUse", { tool_name: "Bash", tool_input: { command: "git push origin x" } }, false);
  assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(out.hookSpecificOutput.additionalContext, /odin_update_working_state/);
  assert.equal(out.decision, undefined);
});

test("no reminder for other commands, other hooks or a state already kept", () => {
  assert.equal(workOut("PostToolUse", { tool_name: "Bash", tool_input: { command: "ls" } }, false), null);
  assert.equal(workOut("Stop", { tool_name: "Bash", tool_input: { command: "git push" } }, false), null);
  assert.equal(workOut("PostToolUse", { tool_name: "Bash", tool_input: { command: "git push" } }, true), null);
  // ODIN-990: the turn's first edit is said once; a later one, or any edit once the state is kept, is not
  assert.match(workOut("PostToolUse", { tool_name: "Edit", tool_input: {} }, false, 1).hookSpecificOutput.additionalContext, /odin_update_working_state/);
  assert.equal(workOut("PostToolUse", { tool_name: "Edit", tool_input: {} }, false, 2), null);
  assert.equal(workOut("PostToolUse", { tool_name: "Edit", tool_input: {} }, true, 1), null);
});

test("the Stop hook still holds once when the state is owed and nothing reminded", () => {
  assert.equal(stateOut("Stop", true, false).decision, "block");
  assert.equal(stateOut("Stop", true, true), null);
});

// ODIN-905: the hook stops itself before Claude Code's limit, and the prompt still hears the time and that ODIN was not reached.
test("the prompt hook has a budget under Claude Code's limit and answers when it runs out", async () => {
  assert.ok(BUDGET_MS < 5000, "under the 5 second limit of every hook");
  const out = JSON.parse(lateOut("UserPromptSubmit", "22 Dec 12:14 (UTC+07:00)"));
  assert.match(out.hookSpecificOutput.additionalContext, /ODIN could not be reached/);
  assert.match(out.hookSpecificOutput.additionalContext, /22 Dec 12:14/);
  assert.equal(lateOut("PostToolUse", "x"), null, "only the prompt answers late");
  let ended = false;
  deadline(10, () => (ended = true));
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(ended, "the budget ends the hook");
  const seen = [];
  assert.equal(write("first", (t) => seen.push(t)), true);
  assert.equal(write("second", (t) => seen.push(t)), false, "one answer, never two");
  assert.deepEqual(seen, ["first"]);
});

// ODIN-1062: ODIN tells a conversation each thing once; the server decides, and the hook adds nothing when nothing changed.
test("a prompt after which nothing changed adds nothing at all", async () => {
  const said = (r) => askOut("UserPromptSubmit", {}, r)?.hookSpecificOutput.additionalContext;
  assert.equal(said({ line: "Project Fleet", show: false, sent: "x" }), undefined);
  assert.match(said({ line: "Project Fleet", show: true, sent: "x" }), /^ODIN context: Project Fleet\n/);
  assert.match(said({ line: null, sent: "x" }), /could not be reached/, "an outage is still said");
  const more = askOut("UserPromptSubmit", { updates: "Eric handed you FLT-7" }, { line: "Project Fleet", show: false, sent: "x" });
  assert.equal(more.hookSpecificOutput.additionalContext, "Eric handed you FLT-7", "what is new comes without the line");

  const from = (body) => fetchContext({ api: "https://odin.test", auth: "t", offset: "+07:00", fetchImpl: async () => ({ ok: true, json: async () => body }) });
  assert.deepEqual(await from({ line: "Project Fleet", show: false }), { line: "Project Fleet", show: false });
  assert.deepEqual(await from({ line: "Project Fleet" }), { line: "Project Fleet", show: true }, "a server that does not decide shows the line, as before");
  assert.equal(await from({}), null);
});

test("an answer that never arrived is asked for again, and only then", async () => {
  const env = { VILIHA_SESSIONS_DIR: mkdtempSync(join(tmpdir(), "odin-asked-")) };
  const id = "session-aaaaaaaa";
  assert.equal(asking(id, { env }), false, "the first prompt");
  assert.equal(asking(id, { env }), true, "its answer never came");
  answered(id, { env });
  assert.equal(asking(id, { env }), false, "it came");
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(env.VILIHA_SESSIONS_DIR, readdirSync(env.VILIHA_SESSIONS_DIR)[0]), "utf8"))), ["at"], "only a time is kept");
  assert.equal(asking("../escape", { env }), false, "never a path");
  rmSync(env.VILIHA_SESSIONS_DIR, { recursive: true });

  assert.deepEqual(eventsBody({ kind: "prompt" }), { events: [{ kind: "prompt" }] });
  assert.equal(eventsBody({ kind: "prompt" }, null, true).lost, true);
  const asked = [];
  const fetchImpl = async (url) => (asked.push(url), { ok: true, json: async () => ({ line: "x" }) });
  for (const lost of [false, true]) await fetchContext({ api: "https://odin.test", auth: "t", fetchImpl, lost });
  assert.ok(asked[0].includes("prompt=true") && !asked[0].includes("lost") && asked[1].includes("lost=true"), asked.join());
});
