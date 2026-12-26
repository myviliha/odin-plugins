// Run: node --test test/ (moved from viliha/odin, ODIN-353). The ODIN plugin's hook (odin/hooks/stream.mjs, ODIN-61): each Claude Code step becomes one
// event sent to the server, and nothing is ever written on the machine.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { workOut, askOut, clock, eventsBody, fetchContext, lastAnswer, stateOut, stateOwed, stopOut, took, turnStart, send, toEvent, token } from "../odin/hooks/stream.mjs";

test("each hook becomes one event; edits name only the file, prompts send their length and text", () => {
  assert.equal(toEvent({ hook_event_name: "SessionStart", session_id: "s1", cwd: "/work/rainbow", source: "startup" }, "eop").kind, "session_start");
  const p = toEvent({ hook_event_name: "UserPromptSubmit", session_id: "s1", prompt: "fix the lockout" });
  assert.deepEqual([p.kind, p.summary, p.text, p.detail.length], ["prompt", "prompt of 15 characters", "fix the lockout", 15]);
  const linked = toEvent({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "tu-9", tool_input: { command: "ls" }, tool_response: { stdout: "x" } });
  assert.deepEqual([linked.detail.tool_use_id, linked.detail.ok], ["tu-9", true], "the outcome links to the gate's decision (ODIN-436)");
  assert.equal(toEvent({ hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_use_id: "tu-10", tool_input: {} }).detail.ok, false);
  assert.equal(toEvent({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "tu-11", tool_input: {}, tool_response: { is_error: true } }).detail.ok, false);
  const e = toEvent({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: "/work/rainbow/apps/api/a.rs" } });
  assert.deepEqual([e.kind, e.detail.file], ["edit", "a.rs"], "a file's name, not its path or content");
  assert.equal(toEvent({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "export SECRET=x" } }).summary, "Bash", "a command is not sent");
  assert.equal(toEvent({ hook_event_name: "Stop" }).kind, "finish");
  assert.equal(toEvent({ hook_event_name: "Notification" }), null);
  assert.equal(toEvent({ hook_event_name: "Stop" }, null, "git@git.example:fleet/app.git").remote, "git@git.example:fleet/app.git", "the server decides from the remote whether it is company work");
});

test("the event goes to the server with the token; no token or no server means nothing happens, and nothing throws", async () => {
  let seen;
  const ok = async (url, init) => ((seen = { url, auth: init.headers.authorization, body: JSON.parse(init.body) }), new Response("{}", { status: 200 }));
  assert.equal(await send({ kind: "finish" }, { api: "https://api.example/", auth: "odink_x", fetchImpl: ok }), 200);
  assert.deepEqual([seen.url, seen.auth, seen.body.events[0].kind], ["https://api.example/v1/events", "Bearer odink_x", "finish"]);
  // ODIN-551: the session's chosen company goes beside the events, so a personal token files them there; none without a choice
  await send({ kind: "finish" }, { api: "https://api.example/", auth: "t", fetchImpl: ok, company: "acme" });
  assert.deepEqual(seen.body, { events: [{ kind: "finish" }], company: "acme" });
  assert.deepEqual(eventsBody({ kind: "finish" }), { events: [{ kind: "finish" }] });
  assert.equal(await send({ kind: "finish" }, { auth: null, fetchImpl: ok }), 0);
  assert.equal(await send({ kind: "finish" }, { auth: "t", fetchImpl: async () => { throw new Error("down"); } }), 0);
  assert.equal(token({ VILIHA_TOKEN: "from-env" }), "from-env");
  const none = () => { throw new Error("none"); };
  assert.equal(token({}, none, none), null);
  assert.equal(token({}, none, () => "from-file"), "from-file", "off macOS: the file the installer wrote");
  assert.equal(token({}, () => "from-keychain", () => "from-file"), "from-keychain");
});

test("the hook writes nothing on the machine", () => {
  const src = readFileSync(new URL("../odin/hooks/stream.mjs", import.meta.url), "utf8");
  assert.ok(!/writeFile|appendFile|mkdir|createWriteStream|fs\/promises/.test(src));
});

test("ODIN's routing question reaches the agent at the prompt, and only there", () => {
  const out = askOut("UserPromptSubmit", { ask: { id: "q1", question: "Is this about Fleet? ODIN is 70% sure." } });
  assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(out.hookSpecificOutput.additionalContext, /Is this about Fleet\?.*odin_route_answer with id q1/);
  assert.equal(askOut("PostToolUse", { ask: { id: "q1", question: "x" } }), null);
  assert.equal(askOut("UserPromptSubmit", { recorded: 1 }), null);
  const told = askOut("UserPromptSubmit", { recorded: 1, updates: "Since this person's last turn: - Sam noted on fleet: billing is in" });
  assert.match(told.hookSpecificOutput.additionalContext, /Sam noted on fleet/, "colleagues' updates reach the prompt (ODIN-137)");
  const both = askOut("UserPromptSubmit", { ask: { id: "q1", question: "Is this about Fleet?" }, updates: "Since: - Ivy handed you X" });
  assert.match(both.hookSpecificOutput.additionalContext, /odin_route_answer[\s\S]*Ivy handed you X/);
  const foreign = askOut("UserPromptSubmit", { recorded: 0, foreign: { name: "Headway Logistics", say: "This looks like work for Headway Logistics, not AVYTRIX." } });
  assert.match(foreign.hookSpecificOutput.additionalContext, /Headway Logistics, not AVYTRIX/, "another company's work: the agent asks whose it is");
});


test("every reply shows who and where: the prompt's context carries ODIN's line, the time sent and that ODIN shows the time taken (ODIN-197, ODIN-1009)", () => {
  const out = askOut("UserPromptSubmit", {}, { line: "Acme · Project FLT Fleet · Sam Baker <sam@acme.test> (Admin)", sent: "23 Nov 14:03 (UTC+05:30)" });
  const text = out.hookSpecificOutput.additionalContext;
  assert.match(text, /^ODIN context: Acme · Project FLT Fleet · Sam Baker <sam@acme\.test> \(Admin\)\nPrompt sent 23 Nov 14:03 \(UTC\+05:30\)\./);
  assert.match(text, /Open your reply with the ODIN context line exactly as given/);
  assert.match(text, /do not write when you finished or how long it took/, "the Stop hook shows the measured time (ODIN-1009)");
  // With ODIN down the agent still gets the prompt's time, and the routing question is not lost.
  const down = askOut("UserPromptSubmit", { ask: { id: "q1", question: "Is this about Fleet?" } }, { line: null, sent: "23 Nov 14:03 (UTC+05:30)" }).hookSpecificOutput.additionalContext;
  assert.match(down, /Prompt sent 23 Nov 14:03 .*could not be reached/);
  assert.match(down, /odin_route_answer/);
  assert.equal(askOut("PostToolUse", {}, { line: "x", sent: "y" }), null, "only at the prompt");
  assert.equal(askOut("UserPromptSubmit", {}), null, "nothing to say without a reply context");
});

test("every prompt carries ODIN's lead, so the person never has to say 'use ODIN' (ODIN-240)", () => {
  const lead = "ODIN: work through ODIN on this without being asked. If it is a new task, call odin_recall ...";
  const out = askOut("UserPromptSubmit", { recorded: 1, lead }, { line: "Acme · Project all", sent: "24 Nov 09:00 (UTC+00:00)" }).hookSpecificOutput.additionalContext;
  assert.match(out, /^ODIN context: Acme/, "the context line still comes first");
  assert.ok(out.includes(lead));
  assert.ok(askOut("UserPromptSubmit", { lead }).hookSpecificOutput.additionalContext.includes("odin_recall"), "even when the context line could not be had");
  assert.equal(askOut("UserPromptSubmit", { recorded: 1, lead: null }), null, "paused: the server sends no lead, and nothing is added");
  assert.equal(askOut("PostToolUse", { lead }), null, "only at the prompt");
});

test("the context line is fetched with the token and the caller's UTC offset, and a dead server is silent", async () => {
  let seen;
  const ok = async (url, init) => ((seen = { url, auth: init.headers.authorization }), { ok: true, json: async () => ({ line: "Project all · Space all" }) });
  assert.deepEqual(await fetchContext({ api: "https://odin.test/", auth: "tok", fetchImpl: ok, offset: "+05:30" }), { line: "Project all · Space all", show: true });
  assert.deepEqual(seen, { url: "https://odin.test/v1/me/context?prompt=true&utc_offset=%2B05%3A30", auth: "Bearer tok" });
  assert.equal(await fetchContext({ api: "https://odin.test", auth: "tok", fetchImpl: async () => { throw new Error("down"); } }), null, "server down");
  assert.equal(await fetchContext({ api: "https://odin.test", auth: "tok", fetchImpl: async () => ({ ok: false }) }), null, "refused");
  assert.equal(await fetchContext({ api: "https://odin.test", auth: null, fetchImpl: ok }), null, "no token");
  assert.match(clock(new Date(2026, 10, 23, 14, 3)).text, /^23 Nov 14:03 \(UTC[+-]\d\d:\d\d\)$/);
});

test("the Stop hook says how long the turn took, from the last typed prompt in the transcript", () => {
  const rows = [
    { type: "user", timestamp: "2026-11-23T08:00:00.000Z", message: { role: "user", content: "first" } },
    { type: "assistant", timestamp: "2026-11-23T08:00:05.000Z", message: { content: [{ type: "text", text: "ok" }] } },
    { type: "user", timestamp: "2026-11-23T08:10:00.000Z", message: { role: "user", content: [{ type: "text", text: "second" }] } },
    { type: "user", timestamp: "2026-11-23T08:10:20.000Z", message: { role: "user", content: [{ type: "tool_result", content: "x" }] } },
  ];
  const started = turnStart("t.jsonl", () => rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  assert.equal(started.toISOString(), "2026-11-23T08:10:00.000Z", "a tool result is not a prompt");
  assert.deepEqual(stopOut("Stop", started, new Date("2026-11-23T08:11:12.000Z")), { systemMessage: "ODIN · took 1m 12s" });
  assert.equal(stopOut("PostToolUse", started), null);
  assert.equal(turnStart("missing.jsonl", () => { throw new Error("no file"); }), null);
  assert.equal(stopOut("Stop", null), null);
  assert.deepEqual([took(45_000), took(72_000), took(7_380_000)], ["45s", "1m 12s", "2h 3m"]);
});

// Nothing of ODIN's is written into a customer's repository (Suman 2026-12-17): there is no export command, and the import command only reads.
test("there is no export command; the import command uses odin_import_rules and only reads", () => {
  const dir = new URL("../odin/commands/", import.meta.url);
  assert.equal(existsSync(new URL("export.md", dir)), false);
  const back = readFileSync(new URL("import.md", dir), "utf8");
  assert.match(back, /odin_import_rules/);
  assert.match(back, /CLAUDE\.local\.md/);
  for (const f of readdirSync(dir)) assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8"), /odin:export|odin_export_rules/, `${f} offers no export`);
});

test("a turn's end carries the agent's last answer, and a turn that changed work keeps the working state once (ODIN-340, ODIN-343)", () => {
  const line = (o) => JSON.stringify(o);
  const NL = String.fromCharCode(10);
  const said = [line({ type: "user", message: { content: "fix the lockout" } }), line({ type: "assistant", message: { content: [{ type: "text", text: "Fixed: the lockout clears after 15 minutes." }] } }), ""].join(NL);
  assert.equal(lastAnswer("t.jsonl", () => said), "Fixed: the lockout clears after 15 minutes.");
  assert.equal(lastAnswer("t.jsonl", () => "x".repeat(10) + NL + line({ type: "assistant", message: { content: "a".repeat(3000) } })).length, 2000, "at most 2,000 characters");
  assert.equal(lastAnswer("missing.jsonl", () => { throw new Error("no file"); }), null);
  const edited = [line({ type: "user", message: { content: "go" } }), line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: {} }] } })].join(NL);
  const kept = edited + NL + line({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__odin__odin_update_working_state", input: {} }] } });
  const readOnly = [line({ type: "user", message: { content: "what is open?" } }), line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: {} }] } })].join(NL);
  assert.deepEqual([stateOwed("t", () => edited), stateOwed("t", () => kept), stateOwed("t", () => readOnly)], [true, false, false]);
  assert.equal(stateOut("Stop", true, false).decision, "block", "asked once");
  assert.equal(stateOut("Stop", true, true), null, "never twice in a row");
  assert.equal(toEvent({ hook_event_name: "Stop" }).text, undefined, "no transcript, no text");
});

test("the working state is asked for at the turn's first edit, in the turn, not by a warning at its end (ODIN-990)", () => {
  const edit = { tool_name: "Edit", tool_input: {} };
  assert.match(workOut("PostToolUse", edit, false, 1).hookSpecificOutput.additionalContext, /odin_update_working_state/);
  assert.equal(workOut("PostToolUse", edit, false, 2), null, "said once");
  assert.equal(workOut("PostToolUse", edit, true, 1), null, "already kept");
  assert.equal(workOut("PostToolUse", { tool_name: "Read", tool_input: {} }, false, 0), null);
});
