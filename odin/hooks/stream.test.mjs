// The working-state reminder (ODIN-343): said inside the turn after a commit, push or merge; the Stop hook is only the fallback.
import { test } from "node:test";
import assert from "node:assert/strict";
import { stateOwed, stateOut, workOut } from "./stream.mjs";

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
  assert.equal(workOut("PostToolUse", { tool_name: "Edit", tool_input: {} }, false), null);
});

test("the Stop hook still holds once when the state is owed and nothing reminded", () => {
  assert.equal(stateOut("Stop", true, false).decision, "block");
  assert.equal(stateOut("Stop", true, true), null);
});
