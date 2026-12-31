// Run: node --test odin/hooks/
// Characterisation of the gate as it behaves for Claude Code today (ODIN-251, step 1). These tests pin what `answer` says for each
// kind of server reply, so the split into a core and one adapter per agent (REQ-AGENT-PARITY 4a) can be shown to change nothing for
// Claude Code. Nothing here reaches the network, the disk or git: the server, the place, the latch and the file lists are given.
import assert from "node:assert/strict";
import { test } from "node:test";
import { acts, answer, folderName, LOCAL_READS, slim, stillStopped, where } from "./gate.mjs";
import { empty, fileLatch, record, recordChoice, refuses } from "./latch.mjs";

const memoryLatch = (state = null) => ({ state, read() { return this.state; }, write(s) { this.state = s; }, clear() { this.state = null; } });
const place = () => ({ remote: "git@example.com:acme/app.git", root: "/work/app", branch: "main" });
const input = (over = {}) => ({ hook_event_name: "PreToolUse", session_id: "gate-test-no-such-session", cwd: "/work/app", tool_name: "Bash", tool_input: { command: "ls" }, ...over });
const ask = (input_, reply, extra = {}) => {
  const calls = [];
  const send = async (path, body) => { calls.push({ path, body }); return reply; };
  return answer(input_, { env: extra.env ?? {}, place, send, latch: extra.latch ?? memoryLatch(), files: () => [], staged: () => [], cache: extra.cache ?? { seen: () => false, keep() {} } }).then((out) => ({ out, calls }));
};

test("a deny from the server reaches Claude Code as a deny with the server's reason", async () => {
  const { out } = await ask(input(), { status: 200, body: { decision: "deny", reason: "ODIN gate: refused. Not allowed." } });
  assert.deepEqual(out, { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "ODIN gate: refused. Not allowed." } });
});

test("an ask from the server is an ask, and any other word is a deny", async () => {
  const held = await ask(input(), { status: 200, body: { decision: "ask", reason: "A person must approve." } });
  assert.equal(held.out.hookSpecificOutput.permissionDecision, "ask");
  assert.equal(held.out.hookSpecificOutput.permissionDecisionReason, "A person must approve.");
  const odd = await ask(input(), { status: 200, body: { decision: "hold", reason: "r" } });
  assert.equal(odd.out.hookSpecificOutput.permissionDecision, "deny");
});

test("a plain allow says nothing, so the agent's own permissions apply", async () => {
  const { out } = await ask(input(), { status: 200, body: { decision: "allow" } });
  assert.equal(out, null);
});

test("an allow with a reason goes ahead and tells the agent, and grants nothing", async () => {
  const { out } = await ask(input(), { status: 200, body: { decision: "allow", reason: "A colleague is editing this file." } });
  assert.deepEqual(out, { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: "A colleague is editing this file." } });
});

test("what is sent is the tool's name, the command or path and where it runs, never a file's content", async () => {
  const { calls } = await ask(input({ tool_name: "Edit", tool_input: { file_path: "/work/app/a.rs", old_string: "SECRET", new_string: "SECRET2", content: "SECRET3" } }), { status: 200, body: { decision: "allow" } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/v1/gate");
  assert.equal(calls[0].body.tool_name, "Edit");
  assert.equal(calls[0].body.source, "claude-code");
  assert.deepEqual(calls[0].body.tool_input.file_path, "/work/app/a.rs");
  assert.ok(!JSON.stringify(calls[0].body).includes("SECRET"));
  assert.equal(calls[0].body.remote, "git@example.com:acme/app.git");
});

test("a tool that only reads files here is never sent to the server", async () => {
  for (const tool of LOCAL_READS) {
    const { out, calls } = await ask(input({ tool_name: tool, tool_input: { file_path: "/x" } }), { status: 200, body: { decision: "deny", reason: "never asked" } });
    assert.equal(out, null);
    assert.equal(calls.length, 0);
  }
});

test("an event that is not a tool call or a session start says nothing and asks nothing", async () => {
  for (const name of ["PostToolUse", "UserPromptSubmit", "Stop"]) {
    const { out, calls } = await ask(input({ hook_event_name: name }), { status: 200, body: { decision: "deny", reason: "x" } });
    assert.equal(out, null);
    assert.equal(calls.length, 0);
  }
});

test("a server that cannot be reached lets the call go ahead and tells the person the gate did not check it", async () => {
  const { out } = await ask(input(), { status: 0, body: {} });
  assert.deepEqual(out, { systemMessage: "ODIN could not be reached: Bash ran without the gate's check." });
});

test("a server that answers with an error and no latch says nothing", async () => {
  const { out } = await ask(input(), { status: 500, body: {} });
  assert.equal(out, null);
});

test("the company's kill switch: once told its agents are stopped, a call that acts is refused even when the server is away", async () => {
  const latch = memoryLatch();
  const stopped = await ask(input(), { status: 200, body: { decision: "deny", reason: "ODIN gate: refused. Stopped by an administrator.\nmore", rule: "agents-stopped", agents_stopped: true, company: "c1" } }, { latch });
  assert.equal(stopped.out.hookSpecificOutput.permissionDecision, "deny");
  assert.ok(latch.state?.companies?.c1, "the latch was written");
  const away = await ask(input(), { status: 0, body: {} }, { latch });
  assert.equal(away.out.hookSpecificOutput.permissionDecision, "deny");
  assert.match(away.out.hookSpecificOutput.permissionDecisionReason, /^ODIN gate: refused\. Stopped by an administrator\./);
  assert.match(away.out.hookSpecificOutput.permissionDecisionReason, /Reading goes on\.$/);
});

test("while stopped and the server is away, reading still goes on and a fresh answer that they run again lifts the stop", async () => {
  const latch = memoryLatch(record(empty(), "c1", true, "Stopped."));
  const read = await ask(input({ tool_name: "WebSearch", tool_input: {} }), { status: 0, body: {} }, { latch });
  assert.deepEqual(read.out, { systemMessage: "ODIN could not be reached: WebSearch ran without the gate's check." });
  const lifted = await ask(input(), { status: 200, body: { decision: "allow", agents_stopped: false, company: "c1" } }, { latch });
  assert.equal(lifted.out, null);
  assert.deepEqual(latch.state?.companies ?? {}, {});
});

test("a session start sends the project's context to the server and returns it as the session's context", async () => {
  const { out, calls } = await ask({ hook_event_name: "SessionStart", session_id: "gate-test-no-such-session", cwd: "/work/app" }, { status: 200, body: { context: "Rules: be kind." } });
  assert.equal(calls[0].path, "/v1/gate/session");
  assert.deepEqual(out, { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "Rules: be kind." } });
});

test("a session start whose server is away says so, and a setup notice from the server is shown to the person too", async () => {
  const away = await ask({ hook_event_name: "SessionStart", session_id: "gate-test-no-such-session", cwd: "/work/app" }, { status: 0, body: {} });
  assert.match(away.out.systemMessage, /ODIN could not be reached/);
  const notice = await ask({ hook_event_name: "SessionStart", session_id: "gate-test-no-such-session", cwd: "/work/app" }, { status: 200, body: { context: "c", notice: { say: "Finish setup." } } });
  assert.equal(notice.out.systemMessage, "Finish setup.");
});

test("slim keeps what runs and where, and drops content", () => {
  assert.deepEqual(slim({ command: "ls", file_path: "/a", content: "x", old_string: "y", path: "/p", url: "https://e", n: 3 }), { command: "ls", file_path: "/a", path: "/p", url: "https://e" });
});

test("acts: an unknown tool acts, a known read does not, and an MCP tool is judged by the words in its name", () => {
  assert.equal(acts("Bash"), true);
  assert.equal(acts("Edit"), true);
  assert.equal(acts("Read"), false);
  assert.equal(acts("WebSearch"), false);
  assert.equal(acts("mcp__other__list_items"), false);
  assert.equal(acts("mcp__other__delete_item"), true);
  assert.equal(acts("mcp__other__mystery"), true);
});

test("the stop message names the reason and says reading goes on", () => {
  const m = stillStopped({ say: "Stopped by Eric.", since: "2026-12-16T01:00:00Z" });
  assert.match(m, /^ODIN gate: refused\. Stopped by Eric\. \(told at 2026-12-16T01:00:00Z\)/);
  assert.match(m, /Reading goes on\.$/);
});

test("folderName gives a folder's own name, and nothing for the home, a temporary folder or the root", () => {
  assert.equal(folderName("/work/app", {}), "app");
  assert.equal(folderName("/home/a", { home: "/home/a" }), null);
  assert.equal(folderName("/tmp/x", { tmp: "/tmp/x" }), null);
  assert.equal(folderName("/", {}), null);
});

// ODIN-930: a sub-agent starts with ODIN's brief added to its prompt; every other allow is unchanged.
test("a sub-agent's prompt gets ODIN's brief, once", async () => {
  const { withBrief } = await import("./gate.mjs");
  const out = withBrief({ prompt: "Build ODIN-34", description: "rate cards" }, "ODIN brief for this sub-agent (ODIN-930). You work for Sam.");
  assert.match(out.prompt, /^Build ODIN-34\n\n---\nODIN brief for this sub-agent/);
  assert.equal(out.description, "rate cards");
  assert.equal(withBrief(out, "ODIN brief for this sub-agent again"), null, "never added twice");
  assert.equal(withBrief({ command: "ls" }, "x"), null, "no prompt, nothing to add to");
});

test("ODIN-933: the session start sends the machine's timezone, never a path", async () => {
  const { machineTimezone } = await import("./gate.mjs");
  assert.equal(machineTimezone({ TZ: "Europe/London" }), "Europe/London");
  assert.equal(machineTimezone({ TZ: ":Asia/Bangkok" }), "Asia/Bangkok");
  assert.notEqual(machineTimezone({ TZ: "../../etc/passwd" }), "../../etc/passwd");
});

test("a plain allow is reused for the same target, but never for an edit that loosens a test or in another scope (ODIN-518, ODIN-538)", async () => {
  const kept = new Set();
  const cache = { seen: (t, i) => kept.has(`${t}:${JSON.stringify(i)}`), keep: (t, i) => kept.add(`${t}:${JSON.stringify(i)}`) };
  const allow = { status: 200, body: { decision: "allow" } };
  const ls = await ask(input(), allow, { cache });
  assert.equal(ls.calls.length, 1);
  const again = await ask(input(), allow, { cache });
  assert.equal(again.calls.length, 0, "the same command in the same scope is not asked again");
  const edit = (new_string) => input({ tool_name: "Edit", tool_input: { file_path: "/work/app/src/cart.test.ts", old_string: "expect(a).toBe(1);", new_string } });
  // A loosening edit is flagged on the machine, so it always goes to the server, whatever was allowed before.
  for (let i = 0; i < 2; i++) {
    const loose = await ask(edit("expect(a).toBeTruthy();"), allow, { cache });
    assert.equal(loose.calls.length, 1, "a loosened test is judged each time");
    assert.equal(loose.calls[0].body.tool_input.test_change, "swapped-for-weaker");
  }
  const scoped = await ask(input(), allow, { cache, latch: memoryLatch() });
  assert.equal(scoped.calls.length, 0);
  const elsewhere = await answer(input(), { env: { VILIHA_PROJECT: "other" }, place, send: async () => allow, latch: memoryLatch(), files: () => [], staged: () => [], cache });
  assert.equal(elsewhere, null);
  assert.ok([...kept].some((k) => k.includes('other')), "an allow in another project is kept under that project, not reused from this one");
});

test("the commit a branch is at and its count go with each check, and nothing when git gives none (ODIN-1003)", () => {
  const git = (answers) => (_cwd, args) => answers[args.join(" ")] ?? null;
  const at = where("/work/app", git({ "rev-parse --abbrev-ref HEAD": "main", "rev-parse HEAD": "0a40c27463e93798c7b90a40c27463e93798c7b9", "rev-list --count HEAD": "42" }));
  assert.deepEqual([at.branch, at.head, at.commits], ["main", "0a40c27463e93798c7b90a40c27463e93798c7b9", 42]);
  const none = where("/work/app", git({}));
  assert.ok(!("head" in none) && !("commits" in none));
});

// ODIN-1016: a company can choose that what acts is refused while ODIN cannot be asked.
const chose = (choice, company = "c1") => ({ status: 200, body: { decision: "allow", agents_stopped: false, company, unreachable: choice } });
const decisionOf = (r) => r.out?.hookSpecificOutput?.permissionDecision ?? null;

test("a company that chose refuse has what acts refused when ODIN gives no decision, and reads go on (ODIN-1016)", async () => {
  const latch = memoryLatch();
  assert.equal(decisionOf(await ask(input(), { status: 0, body: {} }, { latch })), null, "a machine never told keeps today's behaviour");
  await ask(input(), chose("refuse"), { latch });
  assert.equal(refuses(latch.state), true);
  for (const [status, says] of [[0, /cannot be reached/], [500, /error \(500\)/], [503, /error \(503\)/], [401, /odin:login/], [429, /rate limit/]]) {
    const r = await ask(input(), { status, body: {} }, { latch });
    assert.equal(decisionOf(r), "deny", `status ${status}`);
    assert.match(r.out.hookSpecificOutput.permissionDecisionReason, says);
    const read = await ask(input({ tool_name: "WebSearch", tool_input: {} }), { status, body: {} }, { latch });
    assert.equal(decisionOf(read), null, `a read at status ${status}`);
  }
  // ODIN-1117: a project ODIN does not find is not an outage: still refused, and the reason names the project, not the connection.
  const missing = await ask(input(), { status: 404, body: {} }, { latch, env: { VILIHA_PROJECT: "gone" } });
  assert.equal(decisionOf(missing), "deny");
  const why = missing.out.hookSpecificOutput.permissionDecisionReason;
  assert.match(why, /found no project "gone"/);
  assert.doesNotMatch(why, /cannot be reached|connection/);
  const start = await ask({ hook_event_name: "SessionStart", session_id: "gate-test-no-such-session", cwd: "/work/app" }, { status: 0, body: {} }, { latch });
  assert.match(start.out.systemMessage, /change, run and send nothing/, "the person is told at the start");
  await ask(input(), chose("allow"), { latch });
  assert.equal(refuses(latch.state), false);
  assert.equal(decisionOf(await ask(input(), { status: 0, body: {} }, { latch })), null, "allow again: as before");
});

test("the choice is kept per company, beside the kill switch, and an answer that does not say changes nothing (ODIN-1016)", () => {
  let s = recordChoice(record(empty(), "c1", true, "Stopped."), "c1", "refuse");
  assert.equal(s.companies.c1.say, "Stopped.");
  s = record(s, "c1", false, null);
  assert.equal(refuses(s), true, "the agents run again, and the choice stays");
  assert.equal(recordChoice(s, "c1", undefined), s, "an older server says nothing");
  s = recordChoice(record(s, "c2", false, null), "c2", "allow");
  assert.equal(refuses(s), false, "c2 was heard from last and allows");
  assert.equal(refuses(record(s, "c1", false, null)), true, "c1 still refuses");
});

test("the choice survives on disk (ODIN-1016)", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "odin-latch-"));
  try {
    const latch = fileLatch(join(dir, "latch.json"));
    latch.write(recordChoice(empty(), "c1", "refuse"));
    assert.equal(refuses(fileLatch(join(dir, "latch.json")).read()), true);
    latch.write(recordChoice(latch.read(), "c1", "allow"));
    assert.equal(latch.read(), null, "nothing to keep, no file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a helper agent's call of an ODIN tool is named to ODIN each time, so its lead is still told things (ODIN-1063)", async () => {
  const kept = new Set();
  const cache = { seen: (t, i) => kept.has(`${t}:${JSON.stringify(i)}`), keep: (t, i) => kept.add(`${t}:${JSON.stringify(i)}`) };
  const allow = { status: 200, body: { decision: "allow" } };
  const whoami = (over) => input({ tool_name: "mcp__plugin_odin_odin__odin_whoami", tool_input: {}, ...over });
  for (const id of ["toolu_1", "toolu_2"]) {
    const helper = await ask(whoami({ agent_id: "agent-7", tool_use_id: id }), allow, { cache });
    assert.equal(helper.calls.length, 1);
    assert.equal(helper.calls[0].body.agent, "agent-7");
    assert.equal(helper.calls[0].body.tool_use_id, id);
  }
  assert.equal((await ask(whoami({ tool_use_id: "toolu_3" }), allow, { cache })).calls.length, 1);
  assert.equal((await ask(whoami({ tool_use_id: "toolu_4" }), allow, { cache })).calls.length, 0, "the lead's own repeated call goes on as before");
});
