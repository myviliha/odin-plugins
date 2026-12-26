// Run: node --test test/. The one conformance test every AI agent's adapter passes (ODIN-1076, REQ-AGENT-PARITY 4a): the same cases
// through the real gate, each in the agent's own format. SAMPLES holds only that format: how the agent says what it is about to do,
// and how its answer is read back. An agent in the registry with no samples fails here.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AGENTS, agentOf } from "../odin/hooks/agents/index.mjs";
import { KINDS, TOOLS, faults, within } from "../odin/hooks/agents/port.mjs";
import { answer, signedOut } from "../odin/hooks/gate.mjs";

process.env.VILIHA_MACHINE_FILE = join(mkdtempSync(join(tmpdir(), "odin-agents-")), "machine-id");

const claudeShaped = (names) => ({
  start: { hook_event_name: "SessionStart", session_id: "c1", cwd: "/w/app", source: "startup" },
  command: { hook_event_name: "PreToolUse", session_id: "c1", cwd: "/w/app", tool_name: names.command, tool_input: { command: "ls" } },
  edit: { hook_event_name: "PreToolUse", session_id: "c1", cwd: "/w/app", tool_name: names.edit, tool_input: { file_path: "/w/app/a.ts", old_string: "SECRET", new_string: "x" } },
  read: { hook_event_name: "PreToolUse", session_id: "c1", cwd: "/w/app", tool_name: names.read, tool_input: { file_path: "/w/app/a.ts" } },
  mcp: { hook_event_name: "PreToolUse", session_id: "c1", cwd: "/w/app", tool_name: "mcp__slack__post_message", tool_input: { text: "hi" } },
  unknown: { hook_event_name: "SomethingNew", session_id: "c1" },
  said: (out) => ({ decision: out?.hookSpecificOutput?.permissionDecision ?? "allow", reason: out?.hookSpecificOutput?.permissionDecisionReason, context: out?.hookSpecificOutput?.additionalContext, notice: out?.systemMessage }),
});

const SAMPLES = {
  "claude-code": claudeShaped({ command: "Bash", edit: "Edit", read: "Read" }),
};

const place = () => ({ remote: "git@git.example:fleet/app.git", root: "/w/app", home: "/Users/a", tmp: "/tmp" });
const latchOf = (value = {}) => ({ read: () => value, write() {} });
const run = (id, raw, reply, { latch = latchOf(), seen = [] } = {}) =>
  answer(raw, { agent: id, env: {}, place, latch, conversation: "conv", send: async (path, body) => (seen.push({ path, body }), reply) });
const yes = (body) => ({ status: 200, body });

for (const adapter of AGENTS) {
  const s = SAMPLES[adapter.id];
  const { ask } = adapter.capabilities;
  const it = (name, fn) => test(`${adapter.id}: ${name}`, fn);

  it("meets the contract and has samples", () => {
    assert.deepEqual(faults(adapter), []);
    assert.ok(s, "add its samples to SAMPLES");
    assert.equal(agentOf(adapter.id), adapter);
  });

  it("each action is read into ODIN's own words", () => {
    for (const [name, tool] of [["command", "command"], ["edit", "edit"], ["read", "read"], ["mcp", "mcp-call"]]) {
      const a = adapter.parse(s[name]);
      assert.deepEqual([a.kind, a.agent, a.tool, a.session, a.cwd], ["before-action", adapter.id, tool, "c1", "/w/app"], name);
      assert.ok(KINDS.includes(a.kind) && TOOLS.includes(a.tool));
    }
    assert.equal(adapter.parse(s.start).kind, "session-start");
    for (const odd of [s.unknown, {}, null, undefined, { hook_event_name: "toString" }]) assert.equal(adapter.parse(odd), null);
  });

  it("a command and an edit reach the gate by the gate's names, and an edit's content stays on the machine", async () => {
    const seen = [];
    await run(adapter.id, s.command, yes({ decision: "allow" }), { seen });
    await run(adapter.id, s.edit, yes({ decision: "allow" }), { seen });
    await run(adapter.id, s.mcp, yes({ decision: "allow" }), { seen });
    assert.deepEqual(seen.map((x) => [x.path, x.body.source, x.body.tool_name]), [["/v1/gate", adapter.id, "Bash"], ["/v1/gate", adapter.id, "Edit"], ["/v1/gate", adapter.id, "mcp__slack__post_message"]]);
    assert.equal(seen[0].body.tool_input.command, "ls");
    assert.equal(seen[1].body.tool_input.file_path, "/w/app/a.ts");
    assert.ok(!JSON.stringify(seen).includes("SECRET"));
  });

  it("a read of a file is not asked about", async () => {
    const seen = [];
    assert.equal(await run(adapter.id, s.read, yes({ decision: "deny", reason: "no" }), { seen }), null);
    assert.equal(seen.length, 0);
  });

  it("a deny is a deny, with ODIN's reason", async () => {
    const out = s.said(await run(adapter.id, s.command, yes({ decision: "deny", reason: "read CARDS.md" })));
    assert.equal(out.decision, "deny");
    assert.match(out.reason, /read CARDS\.md/);
  });

  it("an ask is held for the person, or refused with the words to ask them where the agent cannot hold", async () => {
    const out = s.said(await run(adapter.id, s.command, yes({ decision: "ask", reason: "this sends mail" })));
    assert.equal(out.decision, ask ? "ask" : "deny");
    assert.match(out.reason, /this sends mail/);
    if (!ask) assert.match(out.reason, /ask them/);
  });

  it("a decision ODIN does not know is refused", async () => {
    assert.equal(s.said(await run(adapter.id, s.command, yes({ decision: "later", reason: "?" }))).decision, "deny");
  });

  it("a plain allow says nothing; an allow with a reason tells the agent and goes ahead", async () => {
    assert.equal(await run(adapter.id, s.command, yes({ decision: "allow" })), null);
    const out = s.said(await run(adapter.id, s.edit, yes({ decision: "allow", reason: "a colleague changes a.ts" })));
    assert.equal(out.decision, "allow");
    assert.match(out.context, /a colleague changes a\.ts/);
  });

  it("a session starts with ODIN's context", async () => {
    assert.match(s.said(await run(adapter.id, s.start, yes({ context: "This is project Fleet" }))).context, /project Fleet/);
    assert.match(s.said(signedOut(s.start, {}, adapter.id)).notice, /not signed in/);
  });

  it("the kill switch refuses what acts, by ODIN's answer and while ODIN cannot be reached", async () => {
    assert.equal(s.said(await run(adapter.id, s.command, yes({ decision: "deny", rule: "agents-stopped", agents_stopped: true, company: "c", reason: "ODIN gate: refused. Stopped." }))).decision, "deny");
    let kept = {};
    const latch = { read: () => kept, write: (v) => (kept = v) };
    await run(adapter.id, s.command, yes({ decision: "deny", rule: "agents-stopped", agents_stopped: true, company: "c", reason: "ODIN gate: refused. Stopped." }), { latch });
    for (const call of [s.command, s.edit, s.mcp]) assert.equal(s.said(await run(adapter.id, call, { status: 0, body: {} }, { latch })).decision, "deny");
  });

  it("with no answer from ODIN the action goes ahead and the person is told", async () => {
    const out = s.said(await run(adapter.id, s.command, { status: 0, body: {} }));
    assert.equal(out.decision, "allow");
    assert.match(out.notice, /could not be reached/);
  });
}

test("what an agent cannot express is made stricter or left out, never a silent allow of a hold", () => {
  const none = { ask: false, rewrite: false, failClosed: false };
  const held = within({ decision: "ask", reason: "sends mail", notice: "n" }, none);
  assert.deepEqual([held.decision, held.notice], ["deny", "n"]);
  assert.match(held.reason, /sends mail[^]*ask them/);
  assert.deepEqual(within({ decision: "allow", reason: "r", rewrite: { prompt: "p" } }, none), { decision: "allow", reason: "r" });
  assert.equal(within(null, none), null);
  assert.deepEqual(faults({ id: "Bad Id" }).length, 6);
});

test("an adapter has no rule, no network call and no state", () => {
  const dir = new URL("../odin/hooks/agents/", import.meta.url);
  for (const f of readdirSync(dir)) assert.ok(!/\bfetch\b|node:|process\.|\basync\b/.test(readFileSync(new URL(f, dir), "utf8")), f);
});

test("the gate's core reads and prints no agent's format", () => {
  const core = readFileSync(new URL("../odin/hooks/gate.mjs", import.meta.url), "utf8");
  assert.ok(!/hook_event_name|hookSpecificOutput|systemMessage|permissionDecision/.test(core));
});
