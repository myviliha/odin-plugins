// Run: node --test test/ (moved from viliha/odin, ODIN-353). The ODIN plugin's gate (odin/hooks/gate.mjs, ODIN-35): the server decides, the hook acts on the
// answer; it sends no content, and when the server is away the call goes ahead with a notice.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { LOCAL_READS, MAX_PATHS, answer, changedFiles, folderName, listed, placeOf, pluginVersion, post, remotesBelow, signedOut, slim, stagedFiles } from "../odin/hooks/gate.mjs";
import { folderHashes } from "../odin/hooks/machine.mjs";
import { conversationHeader } from "../odin/hooks/conversation.mjs";

// No test writes a machine id into the real home folder.
process.env.VILIHA_MACHINE_FILE = join(mkdtempSync(join(tmpdir(), "odin-machine-default-")), "machine-id");
// Nor reads or writes what this machine keeps of its company's choice (latch.mjs): the home folder is an empty one.
process.env.HOME = process.env.USERPROFILE = mkdtempSync(join(tmpdir(), "odin-home-"));
const hashOf = (p) => createHash("sha256").update(p).digest("hex");
const place = () => ({ remote: "git@git.example:fleet/app.git", root: "/w/app", home: "/Users/a", tmp: "/tmp" });
const replying = (status, body, seen = []) => async (path, payload) => (seen.push({ path, payload }), { status, body });

test("an edit's content and a file's body never leave the machine: only what runs and where", () => {
  assert.deepEqual(slim({ file_path: "/w/app/a.ts", old_string: "secret", new_string: "x", content: "body" }), { file_path: "/w/app/a.ts" });
  assert.deepEqual(slim({ command: "ls", description: "list" }), { command: "ls" });
});

test("the server's deny and ask become Claude Code's; allow says nothing", async () => {
  const seen = [];
  const deny = await answer({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: "/w/app/a.ts", content: "x" }, session_id: "s" }, { env: {}, place, send: replying(200, { decision: "deny", reason: "read engineering/CARDS.md" }, seen) });
  assert.deepEqual(deny.hookSpecificOutput, { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "read engineering/CARDS.md" });
  assert.equal(seen[0].path, "/v1/gate");
  assert.deepEqual([seen[0].payload.remote, seen[0].payload.tool_input], ["git@git.example:fleet/app.git", { file_path: "/w/app/a.ts" }]);
  const ask = await answer({ hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: {} }, { env: {}, place, send: replying(200, { decision: "ask", reason: "can send" }) });
  assert.equal(ask.hookSpecificOutput.permissionDecision, "ask");
  assert.equal(await answer({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {} }, { env: {}, place, send: replying(200, { decision: "allow" }) }), null);
  assert.equal(await answer({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {} }, { env: {}, place, send: replying(200, { decision: "allow", reason: "" }) }), null);
});

test("an allow with a reason goes ahead and tells the agent, granting nothing (ODIN-469)", async () => {
  const seen = [];
  const out = await answer({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: "/w/app/a.ts" } }, { env: {}, place: () => ({ ...place(), branch: "feat/ODIN-469-x" }), send: replying(200, { decision: "allow", reason: "ODIN: a colleague is also changing a.ts" }, seen) });
  assert.deepEqual(out, { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: "ODIN: a colleague is also changing a.ts" } });
  assert.equal(seen[0].payload.branch, "feat/ODIN-469-x", "the branch goes with the call");
});

test("no project for this repository stays out of the way; an unreachable server lets the call go and says so", async () => {
  assert.equal(await answer({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: {} }, { env: {}, place, send: replying(404, {}) }), null);
  const away = await answer({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: {} }, { env: {}, place, send: replying(0, {}) });
  assert.match(away.systemMessage, /could not be reached/);
});

test("a session starts with the project's context from the server, named by VILIHA_PROJECT or found by the remote", async () => {
  const seen = [];
  const out = await answer({ hook_event_name: "SessionStart" }, { env: { VILIHA_PROJECT: "fleet" }, place, send: replying(200, { context: "This is ODIN project Fleet" }, seen) });
  assert.deepEqual(out.hookSpecificOutput, { hookEventName: "SessionStart", additionalContext: "This is ODIN project Fleet" });
  assert.deepEqual([seen[0].path, seen[0].payload.project], ["/v1/gate/session", "fleet"]);
});

test("a folder with no repository sends its own name, never its path, so ODIN can offer a project of that name to confirm", async () => {
  const bare = () => ({ remote: null, root: null, home: "/Users/a", tmp: "/tmp" });
  const seen = [];
  await answer({ hook_event_name: "SessionStart", cwd: "/Users/a/Documents/projects/pulse" }, { env: {}, place: bare, send: replying(200, { context: "ctx" }, seen) });
  assert.equal(seen[0].payload.folder, "pulse");
  assert.ok(!JSON.stringify(seen[0].payload).includes("/Users/a"), "the path stays on the machine");
  // A folder with a repository sends its name too (so an agent can link it); the home, temporary and root folders say nothing.
  const inRepo = [];
  await answer({ hook_event_name: "SessionStart", cwd: "/w/app" }, { env: {}, place, send: replying(200, { context: "ctx" }, inRepo) });
  assert.equal(inRepo[0].payload.folder, "app");
  assert.equal(folderName("/Users/a", { home: "/Users/a", tmp: "/tmp" }), null);
  assert.equal(folderName("/tmp", { home: "/Users/a", tmp: "/tmp" }), null);
  assert.equal(folderName("/", {}), null);
  assert.equal(folderName("/Users/a/Documents/projects/pulse", { home: "/Users/a", tmp: "/tmp" }), "pulse");
});

test("a session start names this machine and the folder's hashes, never a path, and the machine id is kept and stable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "odin-machine-"));
  const env = { VILIHA_MACHINE_FILE: join(dir, "machine-id") };
  const bare = () => ({ remote: null, root: null, home: "/Users/a", tmp: "/tmp" });
  const one = [];
  const two = [];
  await answer({ hook_event_name: "SessionStart", cwd: "/Users/a/projects/pulse" }, { env, place: bare, send: replying(200, { context: "ctx" }, one) });
  await answer({ hook_event_name: "SessionStart", cwd: "/Users/a/projects/pulse" }, { env, place: bare, send: replying(200, { context: "ctx" }, two) });
  const p = one[0].payload;
  assert.match(p.machine, /^[0-9a-f]{24}$/);
  assert.equal(two[0].payload.machine, p.machine, "the same machine keeps its id");
  assert.equal(readFileSync(join(dir, "machine-id"), "utf8").trim(), p.machine);
  assert.equal(statSync(join(dir, "machine-id")).mode & 0o777, 0o600, "only the person can read it");
  assert.deepEqual(p.folders, [hashOf("/Users/a/projects/pulse"), hashOf("/Users/a/projects")], "the folder's own hash first, then each parent, stopping before the home folder");
  assert.ok(p.folders.every((h) => /^[0-9a-f]{64}$/.test(h)) && !JSON.stringify(p).includes("/Users/a/projects"), "no path is sent");
  assert.deepEqual(folderHashes("/Users/a", { home: "/Users/a", tmp: "/tmp" }), [], "the home folder says nothing");
  assert.deepEqual(folderHashes("/tmp", { home: "/Users/a", tmp: "/tmp" }), []);
  assert.equal(folderHashes("/w/a/b/c/d", { home: "/Users/a", tmp: "/tmp", max: 2 }).length, 2, "at most max parents");
});

test("post never throws and carries the token", async () => {
  let auth;
  const ok = async (url, init) => ((auth = init.headers.authorization), new Response('{"decision":"allow"}', { status: 200 }));
  assert.deepEqual(await post("/v1/gate", {}, { api: "https://api.example/", auth: "odinp_x", fetchImpl: ok }), { status: 200, body: { decision: "allow" } });
  assert.equal(auth, "Bearer odinp_x");
  assert.equal((await post("/v1/gate", {}, { auth: "t", fetchImpl: async () => { throw new Error("down"); } })).status, 0);
});

// Suman 2026-12-11: odin_link_folder failed in a real session ("this conversation never told ODIN which folder it is in"): the session
// start went out without the conversation's id, so the server could not remember the folder under it.
test("a call to the server carries the conversation's id, the one the MCP calls and the context call carry", async () => {
  let headers;
  const spy = async (url, init) => ((headers = init.headers), new Response("{}", { status: 200 }));
  await post("/v1/gate/session", {}, { auth: "t", fetchImpl: spy });
  assert.match(headers["Odin-Conversation"], /^claude-code-[0-9a-f]{32}$/);
  assert.equal(headers["Odin-Conversation"], conversationHeader()["Odin-Conversation"]);
});

test("each call is checked where it acts, not where the session started", () => {
  const exists = (d) => ["/w", "/w/app", "/w/app/docs", "/"].includes(d);
  assert.equal(placeOf({ cwd: "/w", tool_input: { file_path: "/w/app/docs/plan.md" } }, exists), "/w/app/docs");
  assert.equal(placeOf({ cwd: "/w", tool_input: { file_path: "app/new/dir/x.md" } }, exists), "/w/app", "a new file: its nearest existing folder");
  assert.equal(placeOf({ cwd: "/w", tool_input: { command: "cd app/docs && python3 fix.py" } }, exists), "/w/app/docs");
  assert.equal(placeOf({ cwd: "/w", tool_input: { command: "cd 'app' ; ls" } }, exists), "/w/app");
  assert.equal(placeOf({ cwd: "/w/app", tool_input: { command: "ls" } }, exists), "/w/app");
});

test("the gate holds no rule and writes nothing on the machine", () => {
  const src = readFileSync(new URL("../odin/hooks/gate.mjs", import.meta.url), "utf8");
  assert.ok(!/writeFile|appendFile|mkdir|createWriteStream|fs\/promises/.test(src));
  assert.ok(!/CARDS\.md|test:e2e|NOTHING_LEAVES|gate-policy/.test(src), "the rules are the server's");
});

test("signed out, the plugin says so at the session's start and stays quiet otherwise", () => {
  const out = signedOut({ hook_event_name: "SessionStart" }, { VILIHA_API: "https://api.example/" });
  assert.match(out.systemMessage, /not signed in/);
  assert.match(out.systemMessage, /curl -fsSL https:\/\/api\.example\/install \| sh/);
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.equal(signedOut({ hook_event_name: "PreToolUse" }, {}), null, "only once, at the start");
});

test("an unfinished setup is shown to the person at the session's start", async () => {
  const out = await answer({ hook_event_name: "SessionStart", cwd: "/w/app" }, { env: {}, place, send: replying(200, { context: "ctx", notice: { say: "ODIN setup: 8 of 21 done." } }) });
  assert.equal(out.systemMessage, "ODIN setup: 8 of 21 done.");
  assert.equal(out.hookSpecificOutput.additionalContext, "ctx");
  const quiet = await answer({ hook_event_name: "SessionStart", cwd: "/w/app" }, { env: {}, place, send: replying(200, { context: "ctx" }) });
  assert.equal(quiet.systemMessage, undefined, "nothing when setup is done or snoozed");
});


test("a tool that only reads local files is not sent to the server; every other tool still is (ODIN-521)", async () => {
  assert.deepEqual([...LOCAL_READS].sort(), ["Glob", "Grep", "Read"]);
  for (const tool_name of LOCAL_READS) {
    const seen = [];
    assert.equal(await answer({ hook_event_name: "PreToolUse", tool_name, tool_input: { file_path: "/w/app/.env" }, session_id: "s" }, { env: {}, place, send: replying(200, { decision: "deny", reason: "x" }, seen) }), null);
    assert.equal(seen.length, 0, `${tool_name} made no call`);
  }
  for (const tool_name of ["Edit", "Write", "Bash", "WebFetch"]) {
    const seen = [];
    await answer({ hook_event_name: "PreToolUse", tool_name, tool_input: {}, session_id: "s" }, { env: {}, place, send: replying(200, { decision: "allow" }, seen) });
    assert.equal(seen.length, 1, `${tool_name} is still checked`);
  }
});

test("an edit that loosens a test sends the server its kind and never the code (ODIN-538)", async () => {
  const seen = [];
  const input = { hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: "/w/app/src/cart.test.ts", old_string: "expect(a).toBe(1);", new_string: "expect(a).toBeTruthy();" }, session_id: "s" };
  await answer(input, { env: {}, place, send: replying(200, { decision: "allow" }, seen) });
  assert.deepEqual(seen[0].payload.tool_input, { file_path: "/w/app/src/cart.test.ts", test_change: "swapped-for-weaker" });
  assert.ok(!JSON.stringify(seen[0].payload).includes("toBeTruthy"), "no assertion text leaves the machine");
  const clean = [];
  await answer({ ...input, tool_input: { ...input.tool_input, new_string: "expect(a).toBe(1);\nexpect(b).toBe(2);" } }, { env: {}, place, send: replying(200, { decision: "allow" }, clean) });
  assert.deepEqual(clean[0].payload.tool_input, { file_path: "/w/app/src/cart.test.ts" }, "a stricter edit adds nothing");
  const code = [];
  await answer({ ...input, tool_input: { ...input.tool_input, file_path: "/w/app/src/cart.ts" } }, { env: {}, place, send: replying(200, { decision: "allow" }, code) });
  assert.deepEqual(code[0].payload.tool_input, { file_path: "/w/app/src/cart.ts" }, "not a test file");
});

// ODIN-540: the company's kill switch. Once the server says the agents are stopped, the hook keeps refusing what acts until a fresh
// answer says otherwise, even when the server cannot be reached.
import { READS_WHILE_STOPPED, acts, stillStopped } from "../odin/hooks/gate.mjs";
import { fileLatch } from "../odin/hooks/latch.mjs";
import { mkdirSync, mkdtempSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const memory = (start = null) => {
  let v = start;
  return { read: () => v, write: (x) => (v = Object.keys(x?.companies ?? { _: 1 }).length ? x : null), clear: () => (v = null), get value() { return v; } };
};
const pre = (tool_name, tool_input = {}) => ({ hook_event_name: "PreToolUse", tool_name, tool_input });
const A = "11111111-aaaa";
const B = "22222222-bbbb";
const stoppedReply = { decision: "deny", tier: "block", rule: "agents-stopped", agents_stopped: true, company: A, reason: "ODIN gate: refused. Every AI agent of your company is stopped: Sam Baker stopped them at 2026-12-04 07:00 (UTC) because \"runaway agent\".\nThis is a control your company set." };

test("a stopped answer is shown to the agent and remembered; the server away then still refuses what acts", async () => {
  const latch = memory();
  const out = await answer(pre("Bash", { command: "ls" }), { env: {}, place, latch, send: replying(200, stoppedReply) });
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /Sam Baker/);
  const kept = latch.value.companies[A];
  assert.ok(kept?.since && /runaway agent/.test(kept.say), "the latch keeps who, when and why, for that company");
  assert.ok(!/control your company set/.test(kept.say), "only the first line");

  for (const tool of ["Bash", "Edit", "Write", "WebFetch", "mcp__atlassian__jira_create_issue", "mcp__odin__odin_resume_agents"]) {
    const away = await answer(pre(tool), { env: {}, place, latch, send: replying(0, {}) });
    assert.equal(away.hookSpecificOutput.permissionDecision, "deny", tool);
    assert.match(away.hookSpecificOutput.permissionDecisionReason, /Sam Baker.*\n.*cannot be reached/s, tool);
  }
  const broken = await answer(pre("Edit"), { env: {}, place, latch, send: replying(502, {}) });
  assert.equal(broken.hookSpecificOutput.permissionDecision, "deny", "a server that answers badly is not a fresh answer");
  // reading goes on
  assert.equal(await answer(pre("Read"), { env: {}, place, latch, send: replying(0, {}) }), null);
  const read = await answer(pre("mcp__odin__odin_read"), { env: {}, place, latch, send: replying(0, {}) });
  assert.equal(read.hookSpecificOutput, undefined, "an ODIN read is not refused");
  assert.match(read.systemMessage, /could not be reached/);
});

test("a read answered while stopped keeps the latch; a fresh answer that the agents run clears it", async () => {
  const latch = memory({ last: A, companies: { [A]: { since: "2026-12-04T07:00:00Z", say: "stopped by Sam Baker" } } });
  const kept = await answer(pre("mcp__atlassian__jira_search"), { env: {}, place, latch, send: replying(200, { decision: "allow", reason: "", agents_stopped: true, company: A }) });
  assert.equal(kept, null);
  assert.equal(latch.value.companies[A].say, "stopped by Sam Baker", "the reason is not lost");
  const cleared = await answer(pre("Bash", { command: "ls" }), { env: {}, place, latch, send: replying(200, { decision: "allow", reason: "", agents_stopped: false, company: A }) });
  assert.equal(cleared, null);
  assert.equal(latch.value, null, "resumed");
  const away = await answer(pre("Bash"), { env: {}, place, latch, send: replying(0, {}) });
  assert.match(away.systemMessage, /could not be reached/, "with no latch the old behaviour holds: the call goes ahead and says so");
  // an old server that does not say anything leaves the latch alone
  latch.write({ last: A, companies: { [A]: { since: null, say: "x" } } });
  await answer(pre("Bash"), { env: {}, place, latch, send: replying(200, { decision: "allow" }) });
  assert.ok(latch.value, "no field, no change");
});

test("a session starts with a notice when the company's agents were stopped and ODIN is away", async () => {
  const out = await answer({ hook_event_name: "SessionStart" }, { env: {}, place, latch: memory({ last: A, companies: { [A]: { since: null, say: "Sam Baker stopped them." } } }), send: replying(0, {}) });
  assert.match(out.systemMessage, /stopped when it last answered.*Sam Baker/);
});

test("the latch file is written once, read back, cleared, and an unreadable one counts as set", () => {
  const dir = mkdtempSync(join(tmpdir(), "latch-"));
  const file = join(dir, "sub", "agents-stopped.json");
  const latch = fileLatch(file);
  assert.equal(latch.read(), null);
  const state = { last: A, companies: { [A]: { since: "t", say: "s" } } };
  latch.write(state);
  assert.deepEqual(latch.read(), state);
  latch.clear();
  assert.equal(latch.read(), null);
  assert.equal(existsSync(file), false);
  latch.write(state);
  writeFileSync(file, "{not json");
  assert.ok(latch.read(), "fails closed");
  assert.match(stillStopped({ since: null, say: "" }), /stopped by an administrator/);
  latch.write({ last: A, companies: {} });
  assert.equal(existsSync(file), false, "an empty state removes the file");
});

test("one latch per company: another company's running answer never lifts a stop (ODIN-540 review)", async () => {
  const latch = memory();
  await answer(pre("Bash"), { env: {}, place, latch, send: replying(200, stoppedReply) });
  // the person works in company B, which is running
  const ran = await answer(pre("Bash"), { env: {}, place, latch, send: replying(200, { decision: "allow", reason: "", agents_stopped: false, company: B }) });
  assert.equal(ran, null);
  assert.ok(latch.value.companies[A], "A is still stopped");
  assert.equal(latch.value.companies[B], undefined);
  // offline, last in B: B's work goes ahead and says so; back in A (the server answers A stopped), offline in A is refused
  const offB = await answer(pre("Bash"), { env: {}, place, latch, send: replying(0, {}) });
  assert.match(offB.systemMessage, /could not be reached/);
  await answer(pre("mcp__atlassian__jira_search"), { env: {}, place, latch, send: replying(200, { decision: "allow", agents_stopped: true, company: A }) });
  const offA = await answer(pre("Bash"), { env: {}, place, latch, send: replying(0, {}) });
  assert.equal(offA.hookSpecificOutput.permissionDecision, "deny", "last acted in A, which is stopped");
  // A resumes: its own entry goes
  await answer(pre("Bash"), { env: {}, place, latch, send: replying(200, { decision: "allow", agents_stopped: false, company: A }) });
  assert.equal(latch.value, null, "nothing left latched");
  // when the company is not known, any latched company binds
  const unknown = memory({ last: null, companies: { [A]: { since: null, say: "x" } } });
  const off = await answer(pre("Edit"), { env: {}, place, latch: unknown, send: replying(0, {}) });
  assert.equal(off.hookSpecificOutput.permissionDecision, "deny");
});

test("what acts is the server's list: reads and planning go on, anything not known to only read acts", () => {
  for (const t of READS_WHILE_STOPPED) assert.equal(acts(t), false, t);
  for (const t of ["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit", "WebFetch", "Agent", "Task", "mcp__atlassian__jira_create_issue", "mcp__slack__post_message", "mcp__github__merge_pull_request", "mcp__odd__frobnicate", "mcp__odin__odin_set_rule_level", "mcp__odin__odin_stop_agent", "mcp__odin__odin_stop_all_agents", "mcp__odin__odin_resume_agents", "mcp__odin__odin_revoke_credential"]) assert.equal(acts(t), true, t);
  for (const t of ["mcp__atlassian__jira_search", "mcp__odin__odin_read", "mcp__odin__odin_ask", "mcp__odin__odin_recall", "mcp__odin__odin_agents", "mcp__plugin_odin_odin__odin_status"]) assert.equal(acts(t), false, t);
});

test("a push sends the files it would ship, only paths, and nothing else sends any (ODIN-541)", async () => {
  const seen = [];
  const files = () => ["README.md", "docs/a.md"];
  await answer({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push origin docs/x" } }, { env: {}, place, files, send: replying(200, { decision: "allow" }, seen) });
  assert.deepEqual(seen[0].payload.paths, ["README.md", "docs/a.md"]);
  await answer({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "echo git push" } }, { env: {}, place, files, send: replying(200, { decision: "allow" }, seen) });
  await answer({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }, { env: {}, place, files, send: replying(200, { decision: "allow" }, seen) });
  assert.equal(seen[1].payload.paths, undefined, "a command that does not push sends none");
  assert.equal(seen[2].payload.paths, undefined);
  await answer({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push" } }, { env: {}, place, files: () => null, send: replying(200, { decision: "allow" }, seen) });
  assert.equal(seen[3].payload.paths, undefined, "a list that cannot be told is not sent");
});

const raw = (...rows) => rows.map(([modes, path]) => `:${modes} abc def M\0${path}\0`).join("");
const plain = "100644 100644";

test("the changed files come from the upstream, else origin's default branch, bounded, names only", () => {
  const ran = [];
  const run = (answers) => (cwd, args) => (ran.push(args.join(" ")), answers.find(([m]) => args.join(" ").includes(m))?.[1] ?? null);
  assert.deepEqual(changedFiles("/w", run([["@{upstream}", "origin/docs/x"], ["diff", raw([plain, "a.md"], [plain, "b.md"])]])), ["a.md", "b.md"]);
  assert.match(ran.at(-1), /diff --raw -z --no-renames origin\/docs\/x\.\.\.HEAD/);
  assert.deepEqual(changedFiles("/w", run([["symbolic-ref", "origin/main"], ["diff", raw([plain, "a.md"])]])), ["a.md"]);
  assert.equal(changedFiles("/w", run([])), null, "no base");
  const many = Array.from({ length: MAX_PATHS + 1 }, (_, i) => [plain, `f${i}`]);
  assert.equal(changedFiles("/w", run([["@{upstream}", "origin/x"], ["diff", raw(...many)]])), null, "too many");
});

test("a link or a submodule among the changes sends no list, and odd names survive", () => {
  assert.deepEqual(listed(raw([plain, "a b.md"], ["100644 000000", "dir/new\nname.md"])), ["a b.md", "dir/new\nname.md"]);
  assert.equal(listed(raw([plain, "a.md"], ["120000 120000", "link.md"])), null, "a symbolic link");
  assert.equal(listed(raw([plain, "a.md"], ["000000 120000", "new-link.md"])), null, "a new symbolic link");
  assert.equal(listed(raw([plain, "a.md"], ["160000 160000", "vendor/sub"])), null, "a submodule");
  assert.equal(listed("not diff output"), null);
  assert.equal(listed(""), null);
  assert.equal(listed(null), null);
});

test("a commit sends every tracked change since HEAD, however the line spells -a (ODIN-541)", async () => {
  const seen = [];
  const staged = () => ["README.md", "src/a.rs"];
  const go = (command) => answer({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } }, { env: {}, place, staged, files: () => ["x"], send: replying(200, { decision: "allow" }, seen) });
  for (const c of ['git commit -m "docs: x"', 'git commit -m "docs: x" "-a"', 'git commit "-a" -m x', "git commit -m x '--all'", 'git commit -am"docs: x"', 'echo hi && git commit -m x']) await go(c);
  await go("git status");
  assert.deepEqual(seen.map((c) => c.payload.paths), [...Array(6).fill(["README.md", "src/a.rs"]), undefined], "the list is always the longer one");
  const ran = [];
  const run = (cwd, args) => (ran.push(args.join(" ")), raw([plain, "a.md"], [plain, "b.md"]));
  assert.deepEqual(stagedFiles("/w", run), ["a.md", "b.md"], "the same file in both diffs is listed once");
  assert.deepEqual(ran, ["diff --raw -z --no-renames HEAD", "diff --cached --raw -z --no-renames"]);
  assert.equal(stagedFiles("/w", () => null), null);
  assert.equal(stagedFiles("/w", () => raw([plain, "a.md"], ["120000 120000", "l"])), null);
  assert.equal(stagedFiles("/w", () => ""), null, "nothing changed");
});

test("a file staged and then restored in the working tree is still listed: the commit records the index (ODIN-541)", () => {
  // The sequence from the review: stage CLAUDE.md, then `git restore --worktree --source=HEAD CLAUDE.md`. HEAD...worktree shows
  // nothing for it; the index differs from HEAD, so the cached diff lists it.
  const tree = raw([plain, "README.md"]);
  const index = raw([plain, "README.md"], [plain, "CLAUDE.md"]);
  const run = (cwd, args) => (args.includes("--cached") ? index : tree);
  assert.deepEqual(stagedFiles("/w", run), ["README.md", "CLAUDE.md"]);
  // and for real, in a temporary repository
  const dir = mkdtempSync(join(tmpdir(), "odin-staged-"));
  try {
    const g = (...a) => execFileSync("git", ["-C", dir, "-c", "user.email=a@example.com", "-c", "user.name=a", ...a], { stdio: "ignore" });
    g("init", "-q");
    writeFileSync(join(dir, "README.md"), "a\n");
    writeFileSync(join(dir, "CLAUDE.md"), "a\n");
    g("add", "-A");
    g("commit", "-q", "-m", "first");
    writeFileSync(join(dir, "CLAUDE.md"), "steer\n");
    g("add", "CLAUDE.md");
    g("restore", "--worktree", "--source=HEAD", "CLAUDE.md");
    assert.deepEqual(stagedFiles(dir), ["CLAUDE.md"], "the staged file is listed although the working tree equals HEAD");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a session above the repositories sends their remotes, and every session start sends the plugin's version (ODIN-338, ODIN-350)", async () => {
  // A folder that is not a repository, holding two repositories (one a level deeper) and three that must be skipped.
  const top = mkdtempSync(join(tmpdir(), "odin-338-"));
  for (const repo of ["app", join("lib", "core"), join("node_modules", "dep"), join(".cache", "old"), join("a", "b", "too-deep")]) mkdirSync(join(top, repo, ".git"), { recursive: true });
  const run = (dir) => `git@git.example:fleet/${basename(dir)}.git`;
  try {
    assert.deepEqual(remotesBelow(top, run).sort(), ["git@git.example:fleet/app.git", "git@git.example:fleet/core.git"], "two levels down, no node_modules or dot folders");
    assert.deepEqual(remotesBelow(join(top, "missing"), run), [], "a folder that cannot be read gives none, never a throw");
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
  assert.match(pluginVersion() ?? "", /^\d+\.\d+\.\d+$/, "the manifest's version");
  let sent;
  await answer({ hook_event_name: "SessionStart", session_id: "s-338", cwd: "/nowhere" }, { env: {}, place: () => ({ remote: null }), send: async (path, body) => ((sent = { path, body }), { status: 200, body: { context: "" } }) });
  assert.deepEqual([sent.path, sent.body.plugin, Array.isArray(sent.body.remotes)], ["/v1/gate/session", pluginVersion(), true]);
  await answer({ hook_event_name: "SessionStart", session_id: "s-338b", cwd: "/nowhere" }, { env: {}, place: () => ({ remote: "git@git.example:fleet/app.git" }), send: async (path, body) => ((sent = { path, body }), { status: 200, body: { context: "" } }) });
  assert.deepEqual(sent.body.remotes, [], "inside a repository its own remote is enough");
});
