// Run: node --test test/ (moved from viliha/odin, ODIN-353). What a Claude Code session chose for itself (odin/hooks/session.mjs, ODIN-551): kept by session id,
// sent with every context and gate request of that session, and never seen by another session.
import { claudeCode } from "../odin/hooks/agents/claude-code.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answer, check, post } from "../odin/hooks/gate.mjs";
import { chosenBy, prune, read, record, scopeOf, sessionHeader, textOf, write } from "../odin/hooks/session.mjs";
import { askOut, fetchContext, send, sendRead } from "../odin/hooks/stream.mjs";
import { run as mapRun } from "../odin/scan/map.mjs";

const AVYTRIX = "a1f6663d-57bb-4949-bf0b-9e5939ccc458";
const ONE = "11111111-aaaa-4bbb-8ccc-000000000001";
const sandbox = () => ({ VILIHA_SESSIONS_DIR: mkdtempSync(join(tmpdir(), "odin-sessions-")) });
const blocks = (obj) => [{ type: "text", text: JSON.stringify(obj, null, 2) }, { type: "text", text: "ODIN context: Acme" }];
const switched = (id, company, extra = {}) => ({ hook_event_name: "PostToolUse", session_id: id, tool_name: "mcp__odin__odin_switch_company", tool_input: { company }, tool_response: blocks({ company }), ...extra });
const focused = (id, input, answer, extra = {}) => ({ hook_event_name: "PostToolUse", session_id: id, tool_name: "mcp__plugin_odin_odin__odin_set_focus", tool_input: input, tool_response: blocks(answer), ...extra });

test("a switch of company and a project focus made in a session are recorded for that session alone", () => {
  const env = sandbox();
  recorded(switched("session-aaaa-1", AVYTRIX), { env });
  assert.deepEqual(scopeOf("session-aaaa-1", { env }), { company: AVYTRIX });
  recorded(focused("session-aaaa-1", { kind: "project", which: "Vela" }, { kind: "project", id: "vela", name: "AVTRIX" }), { env });
  assert.deepEqual(scopeOf("session-aaaa-1", { env }), { company: AVYTRIX, project: "vela" }, "the project is kept by the id the answer gave, beside the company");
  assert.deepEqual(scopeOf("session-bbbb-2", { env }), {}, "another session of the same person chose nothing");
  recorded(switched("session-aaaa-1", ONE), { env });
  assert.deepEqual(scopeOf("session-aaaa-1", { env }), { company: ONE }, "a new company clears the project of the one left");
  recorded(focused("session-aaaa-1", { kind: "everything" }, { kind: "everything" }), { env });
  assert.deepEqual(scopeOf("session-aaaa-1", { env }), { company: ONE, focus: "everything" });
});

test("only a worked ODIN switch or focus is recorded: other tools, failures and unreadable answers choose nothing", () => {
  const env = sandbox();
  assert.equal(recorded({ hook_event_name: "PostToolUse", session_id: "session-aaaa-1", tool_name: "Bash", tool_input: { company: AVYTRIX }, tool_response: {} }, { env }), null);
  assert.equal(recorded(switched("session-aaaa-1", AVYTRIX, { tool_response: { is_error: true } }), { env }), null, "a failed switch");
  assert.equal(recorded(switched("session-aaaa-1", AVYTRIX, { tool_response: [{ type: "text", text: "error: you are not a member of company x" }] }), { env }), null);
  assert.equal(recorded(switched("session-aaaa-1", "not-an-id"), { env }), null, "a company id is a uuid");
  assert.equal(recorded(focused("session-aaaa-1", { kind: "project", which: "x" }, "no json here"), { env }), null, "no project id in the answer");
  assert.equal(recorded(switched("session-aaaa-1", AVYTRIX, { hook_event_name: "PreToolUse" }), { env }), null, "only after the tool ran");
  assert.equal(recorded(switched("../../etc/passwd", AVYTRIX), { env }), null, "a session id is never a path");
  assert.deepEqual(readdirSync(env.VILIHA_SESSIONS_DIR), []);
  assert.equal(chosenBy("mcp__odin__odin_whoami", {}, {}), null);
});

test("the file holds two ids and a time, nothing secret, and an unreadable one means no choice", () => {
  const env = sandbox();
  write("session-aaaa-1", { company: AVYTRIX, project: "vela" }, { env });
  const kept = JSON.parse(readFileSync(join(env.VILIHA_SESSIONS_DIR, "session-aaaa-1.json"), "utf8"));
  assert.deepEqual(Object.keys(kept).sort(), ["at", "company", "focus", "odin_session", "project"]);
  writeFileSync(join(env.VILIHA_SESSIONS_DIR, "session-broken.json"), "{not json");
  assert.deepEqual(read("session-broken", { env }), {});
  assert.deepEqual(read("session-aaaa-1", { env, load: () => { throw new Error("denied"); } }), {});
  assert.equal(write("session-aaaa-1", { company: AVYTRIX }, { env, save: () => { throw new Error("read-only disk"); } }), false, "never throws");
  assert.equal(textOf([{ type: "text", text: "a" }, { content: [{ text: "b" }] }]), "a\nb");
});

// REQ-SESSIONS 9a: whichever key a hook names its conversation by, the server decides from the session id the tools gave it, so the
// hook keeps that id and sends it back; the server checks it on every request, so the file holds nothing a person could abuse.
const ODIN_SESSION = "S-7BDRRT";
const startedSession = (id, tool, answer, input = {}) => ({ hook_event_name: "PostToolUse", session_id: id, tool_name: `mcp__plugin_odin_odin__${tool}`, tool_input: input, tool_response: blocks(answer) });

test("the session a conversation is put in is kept and sent back, by start, resume or fork, until it ends", () => {
  const env = sandbox();
  recorded(startedSession("session-aaaa-1", "odin_start_session", { session: { id: ODIN_SESSION, title: "x" }, say: "started" }), { env });
  assert.deepEqual(scopeOf("session-aaaa-1", { env }), { odin_session: ODIN_SESSION });
  assert.deepEqual(scopeOf("session-bbbb-2", { env }), {}, "another conversation is not in it");
  recorded(startedSession("session-aaaa-1", "odin_resume", { session: { id: "S-ABC123" } }, { id: "S-ABC123" }), { env });
  assert.equal(scopeOf("session-aaaa-1", { env }).odin_session, "S-ABC123", "resume moves it");
  recorded(startedSession("session-aaaa-1", "odin_fork_session", { session: { id: "S-FORK99" } }, { id: "S-ABC123" }), { env });
  assert.equal(scopeOf("session-aaaa-1", { env }).odin_session, "S-FORK99", "a fork is a new session");
  recorded(startedSession("session-aaaa-1", "odin_end_session", { ok: true }, { id: "S-OTHER1" }), { env });
  assert.equal(scopeOf("session-aaaa-1", { env }).odin_session, "S-FORK99", "ending another session changes nothing");
  recorded(startedSession("session-aaaa-1", "odin_end_session", { ok: true }, { id: "S-FORK99" }), { env });
  assert.deepEqual(scopeOf("session-aaaa-1", { env }), {}, "its own session ended");
});

test("a company or project choice does not lose the session, and an id that is not one is never kept", () => {
  const env = sandbox();
  recorded(startedSession("session-aaaa-1", "odin_start_session", { session: { id: ODIN_SESSION } }), { env });
  recorded(focused("session-aaaa-1", { kind: "personal" }, { kind: "personal" }), { env });
  assert.deepEqual(scopeOf("session-aaaa-1", { env }), { focus: "personal", odin_session: ODIN_SESSION });
  for (const bad of ["../../etc", "S-1;DROP", "s-abc123", "", "S-"]) {
    const other = sandbox();
    assert.equal(recorded(startedSession("session-cccc-3", "odin_start_session", { session: { id: bad } }), { env: other }), null, `"${bad}"`);
  }
  assert.equal(recorded(startedSession("session-aaaa-1", "odin_resume", { error: "x" }, {}), { env: sandbox() }) , null, "a resume that listed sessions chose none");
});

test("old session files are removed after the setting's days", () => {
  const env = { ...sandbox(), VILIHA_SESSION_KEEP_DAYS: "3" };
  write("session-aaaa-1", { company: AVYTRIX }, { env });
  write("session-bbbb-2", { company: AVYTRIX }, { env });
  const old = new Date(Date.now() - 4 * 86_400_000);
  utimesSync(join(env.VILIHA_SESSIONS_DIR, "session-aaaa-1.json"), old, old);
  assert.equal(prune({ env }), 1);
  assert.deepEqual([existsSync(join(env.VILIHA_SESSIONS_DIR, "session-aaaa-1.json")), existsSync(join(env.VILIHA_SESSIONS_DIR, "session-bbbb-2.json"))], [false, true]);
  assert.equal(prune({ env: { VILIHA_SESSIONS_DIR: join(env.VILIHA_SESSIONS_DIR, "none") } }), 0, "no folder is no error");
});

test("the context request carries the session's choice and its folder; one with none asks as before", async () => {
  const seen = [];
  const ok = async (url) => (seen.push(url), { ok: true, json: async () => ({ line: "x" }) });
  await fetchContext({ api: "https://odin.test", auth: "t", fetchImpl: ok, offset: "+07:00", scope: { company: AVYTRIX, project: "vela", remote: "git@git.test:a/b.git", session: "session-aaaa-1" } });
  const url = new URL(seen[0]);
  assert.deepEqual([url.searchParams.get("company"), url.searchParams.get("project"), url.searchParams.get("remote"), url.searchParams.get("session"), url.searchParams.get("utc_offset")], [AVYTRIX, "vela", "git@git.test:a/b.git", "session-aaaa-1", "+07:00"]);
  await fetchContext({ api: "https://odin.test", auth: "t", fetchImpl: ok, offset: "+07:00" });
  assert.equal(seen[1], "https://odin.test/v1/me/context?prompt=true&utc_offset=%2B07%3A00", "no choice, no folder: the person's default");
});

test("the context request names the ODIN session the tools gave the conversation", async () => {
  const seen = [];
  const ok = async (url) => (seen.push(url), { ok: true, json: async () => ({ line: "x" }) });
  await fetchContext({ api: "https://odin.test", auth: "t", fetchImpl: ok, offset: "+07:00", scope: { odin_session: ODIN_SESSION, session: "session-aaaa-1" } });
  assert.equal(new URL(seen[0]).searchParams.get("odin_session"), ODIN_SESSION);
});

test("the gate's calls carry the session's company and project, and a session that chose nothing sends none", async () => {
  const dir = sandbox().VILIHA_SESSIONS_DIR;
  const prior = process.env.VILIHA_SESSIONS_DIR;
  process.env.VILIHA_SESSIONS_DIR = dir;
  try {
    recorded(switched("session-aaaa-1", AVYTRIX));
    recorded(focused("session-aaaa-1", { kind: "project", which: "Vela" }, { kind: "project", id: "vela" }));
    const seen = [];
    const send = async (path, payload) => (seen.push({ path, payload }), { status: 200, body: { decision: "allow", context: "c" } });
    const place = () => ({ remote: "git@git.test:a/b.git", root: "/w", home: "/h", tmp: "/t" });
    await answer({ hook_event_name: "SessionStart", session_id: "session-aaaa-1", cwd: "/w" }, { env: {}, place, send });
    await answer({ hook_event_name: "PreToolUse", session_id: "session-aaaa-1", tool_name: "Bash", tool_input: { command: "ls" } }, { env: {}, place, send });
    await answer({ hook_event_name: "PreToolUse", session_id: "session-bbbb-2", tool_name: "Bash", tool_input: { command: "ls" } }, { env: {}, place, send });
    await answer({ hook_event_name: "PreToolUse", session_id: "session-aaaa-1", tool_name: "Bash", tool_input: { command: "ls" } }, { env: { VILIHA_PROJECT: "fixed" }, place, send });
    const [start, mine, other, pinned] = seen.map((s) => s.payload);
    assert.deepEqual([start.company, start.project, start.remote], [AVYTRIX, "vela", "git@git.test:a/b.git"]);
    assert.deepEqual([mine.company, mine.project, mine.remote], [AVYTRIX, "vela", "git@git.test:a/b.git"]);
    assert.deepEqual([other.company, other.project], [null, null], "another session of the person sends nothing of it");
    assert.equal(pinned.project, "vela", "the session's own choice beats VILIHA_PROJECT, a machine-wide default");
    await answer({ hook_event_name: "PreToolUse", session_id: "session-bbbb-2", tool_name: "Bash", tool_input: { command: "ls" } }, { env: { VILIHA_PROJECT: "fixed" }, place, send });
    assert.equal(seen[4].payload.project, "fixed", "a session that chose nothing follows VILIHA_PROJECT");
  } finally {
    if (prior === undefined) delete process.env.VILIHA_SESSIONS_DIR;
    else process.env.VILIHA_SESSIONS_DIR = prior;
  }
});

// ODIN-551 (8 Dec): the MCP calls name their conversation, so one Claude Code session's switch never moves another's.
import { conversationHeader } from "../odin/hooks/conversation.mjs";

const recorded = (input, opts) => record(claudeCode.parse(input), opts);

test("each Claude Code session's MCP calls carry its own conversation id, the same across reconnects", () => {
  const one = conversationHeader(300, "mac");
  assert.match(one["Odin-Conversation"], /^claude-code-[0-9a-f]{32}$/);
  assert.deepEqual(conversationHeader(300, "mac"), one, "a reconnect of the same session (the same Claude Code process) sends the same id");
  assert.notDeepEqual(conversationHeader(400, "mac"), one, "another session sends another");
  assert.notDeepEqual(conversationHeader(300, "pc"), one, "another machine with the same process id sends another");
  assert.deepEqual(Object.keys(one), ["Odin-Conversation"], "never a credential");
  const mcp = JSON.parse(readFileSync(new URL("../odin/.mcp.json", import.meta.url), "utf8"));
  assert.match(mcp.mcpServers.odin.headersHelper, /^exec node "\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/conversation\.mjs"$/, "started with exec, so its parent is Claude Code");
});

// Suman, 2026-12-15: the line at the top of a reply said PULSE and "No session" while the tool calls were in RESOLVE LABS · S-7BDRRT.
// The hooks name the conversation by their parent's process id like the MCP helper does, but Claude Code runs a hook through a shell
// (`zsh -c "... && eval '<command>'"`): without `exec` the parent is that throwaway shell, a new id on every call, so no hook ever
// found the session the tools had attached. ODIN-1097: a hook with `args` is started by Claude Code itself, with no shell between them, so
// its parent is Claude Code, and on Windows it starts without Git Bash (Claude Code 2.1.139 and later).
test("every hook starts without a shell, so it runs on every system and names the same conversation as the MCP calls", () => {
  const hooks = JSON.parse(readFileSync(new URL("../odin/hooks/hooks.json", import.meta.url), "utf8")).hooks;
  const started = Object.values(hooks).flatMap((list) => list.flatMap((entry) => entry.hooks));
  assert.ok(started.length >= 8, "the hooks were found");
  for (const h of started) {
    assert.equal(h.command, "node");
    assert.equal(h.args.length, 1);
    assert.match(h.args[0], /^\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/[a-z]+\.mjs$/);
  }
});

test("PowerShell and Monitor are commands to the gate, as Bash is (ODIN-1097)", async () => {
  for (const tool_name of ["Bash", "PowerShell", "Monitor"]) {
    const action = claudeCode.parse({ hook_event_name: "PreToolUse", tool_name, tool_input: { command: "git commit -m x" }, session_id: "s", cwd: "/w" });
    assert.equal(action.tool, "command", tool_name);
    let sent;
    await check(action, { env: {}, place: () => ({}), latch: { read: () => null, write() {} }, staged: () => ["a.md"], diff: () => null, send: async (_path, body) => ((sent = body), { status: 200, body: { decision: "allow" } }) });
    assert.deepEqual([sent.tool_name, sent.paths], [tool_name, ["a.md"]]);
  }
});

// REQ-DEVICE-GRANTS FR-15, FR-16 (ODIN-686): a device or personal sign-in reaches a company only through an ODIN session, found from the
// `Odin-Session` header (else `Odin-Conversation`). The plugin sends the session it keeps on every gate, events and context call,
// directly or through the relay, and inside a session no company choice: the session's company is the one the server uses.
test("inside an ODIN session no company choice is sent; outside one it is, as before", () => {
  const env = sandbox();
  recorded(switched("session-aaaa-1", AVYTRIX), { env });
  assert.deepEqual(scopeOf("session-aaaa-1", { env }), { company: AVYTRIX }, "no session: a server before ODIN-686 still follows the switch");
  recorded(startedSession("session-aaaa-1", "odin_start_session", { session: { id: ODIN_SESSION } }), { env });
  assert.deepEqual(scopeOf("session-aaaa-1", { env }), { odin_session: ODIN_SESSION }, "in a session: the session, no company");
  recorded(startedSession("session-aaaa-1", "odin_end_session", { ok: true }, { id: ODIN_SESSION }), { env });
  assert.deepEqual(scopeOf("session-aaaa-1", { env }), { company: AVYTRIX }, "ended: the choice made before applies again");
});

test("the session header is only ever an ODIN session id", () => {
  assert.deepEqual(sessionHeader(ODIN_SESSION), { "Odin-Session": ODIN_SESSION });
  for (const bad of [null, undefined, "", "s-7bdrrt", "S-1;DROP", "S-7BDRRT\r\nX-Evil: 1", 42]) assert.deepEqual(sessionHeader(bad), {}, String(bad));
});

test("the gate sends the conversation's ODIN session with the session start and every call, and none without one", async () => {
  const dir = sandbox().VILIHA_SESSIONS_DIR;
  const prior = process.env.VILIHA_SESSIONS_DIR;
  process.env.VILIHA_SESSIONS_DIR = dir;
  try {
    recorded(switched("session-aaaa-1", AVYTRIX));
    recorded(startedSession("session-aaaa-1", "odin_start_session", { session: { id: ODIN_SESSION } }));
    const seen = [];
    const send_ = async (path, payload, session) => (seen.push({ path, payload, session }), { status: 200, body: { decision: "allow", context: "c" } });
    const place = () => ({ remote: "git@git.test:a/b.git", root: "/w", home: "/h", tmp: "/t" });
    await answer({ hook_event_name: "SessionStart", session_id: "session-aaaa-1", cwd: "/w" }, { env: {}, place, send: send_ });
    await answer({ hook_event_name: "PreToolUse", session_id: "session-aaaa-1", tool_name: "Bash", tool_input: { command: "ls" } }, { env: {}, place, send: send_ });
    await answer({ hook_event_name: "PreToolUse", session_id: "session-bbbb-2", tool_name: "Bash", tool_input: { command: "ls" } }, { env: {}, place, send: send_ });
    assert.deepEqual(seen.map((x) => [x.path, x.session, x.payload.company]), [["/v1/gate/session", ODIN_SESSION, null], ["/v1/gate", ODIN_SESSION, null], ["/v1/gate", undefined, null]]);
  } finally {
    if (prior === undefined) delete process.env.VILIHA_SESSIONS_DIR;
    else process.env.VILIHA_SESSIONS_DIR = prior;
  }
});

test("a direct call that misses the relay carries Odin-Session beside Odin-Conversation: gate, events, context and the map upload", async () => {
  const heads = [];
  const fetchImpl = async (url, init) => (heads.push({ url, h: init.headers }), { ok: true, status: 200, json: async () => ({ line: "x", ok: true }) });
  await post("/v1/gate", {}, { api: "https://odin.test", auth: "t", fetchImpl, session: ODIN_SESSION });
  await send({ kind: "finish" }, { api: "https://odin.test", auth: "t", fetchImpl, session: ODIN_SESSION });
  await sendRead({ kind: "prompt" }, { api: "https://odin.test", auth: "t", fetchImpl, session: ODIN_SESSION });
  await fetchContext({ api: "https://odin.test", auth: "t", fetchImpl, offset: "+07:00", scope: { odin_session: ODIN_SESSION } });
  const root = mkdtempSync(join(tmpdir(), "odin-map-session-"));
  writeFileSync(join(root, "a.mjs"), "export const a = 1;\n");
  await mapRun({ root, project: "p", session: ODIN_SESSION }, { env: { VILIHA_API: "https://odin.test", VILIHA_MAP_DIR: mkdtempSync(join(tmpdir(), "odin-map-cache-")) }, fetchImpl, auth: "t" });
  assert.equal(heads.length, 5, heads.map((x) => x.url).join(" "));
  for (const { url, h } of heads) assert.equal(h["Odin-Session"], ODIN_SESSION, url);
  for (const { url, h } of heads.slice(0, 4)) assert.match(h["Odin-Conversation"], /^claude-code-[0-9a-f]{32}$/, url);
  heads.length = 0;
  await post("/v1/gate", {}, { api: "https://odin.test", auth: "t", fetchImpl });
  await sendRead({ kind: "prompt" }, { api: "https://odin.test", auth: "t", fetchImpl });
  await fetchContext({ api: "https://odin.test", auth: "t", fetchImpl, offset: "+07:00" });
  for (const { url, h } of heads) assert.equal(h["Odin-Session"], undefined, `no session, no header: ${url}`);
});

test("without a session, the server's notice reaches the person and the agent in its own words", async () => {
  const say = "NO SESSION: only what is harmful anywhere was checked, and nothing was recorded. this works inside an ODIN session";
  const place = () => ({ remote: null, root: "/w" });
  const gate = (body) => answer({ hook_event_name: "PreToolUse", session_id: "session-cccc-3", tool_name: "Bash", tool_input: { command: "ls" } }, { env: {}, place, send: async () => ({ status: 200, body }) });
  assert.deepEqual(await gate({ decision: "allow", notice: say }), { systemMessage: say, hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: say } });
  assert.deepEqual(await gate({ decision: "allow", reason: "A colleague is here.", notice: say }), { systemMessage: say, hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: `A colleague is here.\n${say}` } });
  const refused = await gate({ decision: "deny", reason: "ODIN gate: refused. Harmful.", notice: say });
  assert.deepEqual([refused.systemMessage, refused.hookSpecificOutput.permissionDecision, refused.hookSpecificOutput.permissionDecisionReason], [say, "deny", "ODIN gate: refused. Harmful."]);
  assert.equal(await gate({ decision: "allow" }), null, "no notice, nothing said");
  const events = askOut({ recorded: 0, skipped: "session", say: "These events were not filed: this works inside an ODIN session" });
  assert.equal(events, "These events were not filed: this works inside an ODIN session");
});
