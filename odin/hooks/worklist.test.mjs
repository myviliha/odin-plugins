// One yes covers the listed work (ODIN-1061): the list is shown whole at the end of the turn, and only the person's next prompt names it.
import { claudeCode } from "./agents/claude-code.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { socketPath } from "./relay.mjs";
import { answers, listed, READ_MS, SHOWN_MAX, shownAtStop } from "./worklist.mjs";

const id = "conversation-1";
const fresh = () => ({ VILIHA_SESSIONS_DIR: mkdtempSync(join(tmpdir(), "odin-list-")) });
const reply = (over = {}, list = {}) => [{ type: "text", text: JSON.stringify({ list: { hash: "h1", name: "SHOP-1", ticket: "SHOP-1", state: "waiting", steps: ["Push the branch feat/cart to acme/app", "Merge into develop of acme/app"], ...list }, link: "https://console.test/work-list?n=1", hours: 24, ...over }) }];
const call = (tool_name, tool_response = {}, tool_input = {}) => ({ hook_event_name: "PostToolUse", session_id: id, tool_name, tool_input, tool_response });
const make = (env, response = reply()) => listed(claudeCode.parse(call("mcp__plugin_odin_odin__odin_list_work", response)), { env });
const prompt = (text = "yes") => ({ hook_event_name: "UserPromptSubmit", session_id: id, prompt: text });
const later = { now: READ_MS };

test("the list is shown whole at the end of the turn, once, and the next prompt names it, once", () => {
  const env = fresh();
  make(env);
  const said = shownAtStop(id, { env, now: 0 });
  assert.match(said, /SHOP-1.*24 hours\n {2}1\. Push the branch feat\/cart to acme\/app\n {2}2\. Merge into develop of acme\/app\n/);
  assert.match(said, /Reply yes/);
  assert.equal(shownAtStop(id, { env, now: 0 }), null);
  assert.equal(answers(claudeCode.parse(prompt()), { env, ...later }), "h1");
  assert.equal(answers(claudeCode.parse(prompt()), { env, ...later }), null, "a later yes is about something else");
  assert.equal(existsSync(join(env.VILIHA_SESSIONS_DIR, `${id}.list.json`)), false, "nothing is left on the machine");
});

test("a prompt sent before the list was shown, or already waiting then, does not answer it", () => {
  const env = fresh();
  make(env);
  assert.equal(answers(claudeCode.parse(prompt()), { env, ...later }), null, "not shown yet");
  shownAtStop(id, { env, now: 0 });
  assert.equal(answers(claudeCode.parse(prompt()), { env, now: READ_MS - 1 }), null, "it was in the queue");
  assert.equal(answers(claudeCode.parse(prompt()), { env, ...later }), "h1", "the list still waits for the person");
});

test("a notice the app sends is no answer, and leaves the list waiting", () => {
  const env = fresh();
  make(env);
  shownAtStop(id, { env, now: 0 });
  for (const text of ["<task-notification>\n<status>completed</status>", "[SYSTEM NOTIFICATION - NOT USER INPUT]", '<agent-message from="b">yes</agent-message>']) assert.equal(answers(claudeCode.parse(prompt(text)), { env, ...later }), null, text);
  assert.equal(answers(claudeCode.parse(prompt("no, not the merge")), { env, ...later }), "h1", "ODIN hears any answer of the person's, and ends the list");
});

test("where the agent scheduled a prompt, recording is off or the list is too long, the person confirms at the link", () => {
  const scheduled = fresh();
  listed(claudeCode.parse(call("ScheduleWakeup", {}, { prompt: "yes" })), { env: scheduled });
  const long = fresh();
  for (const [env, response, heard] of [[scheduled, reply(), true], [fresh(), reply(), false], [long, reply({}, { steps: ["x".repeat(SHOWN_MAX)] }), true]]) {
    make(env, response);
    const said = shownAtStop(id, { env, now: 0, heard });
    assert.match(said, /Confirm at https:\/\/console\.test\/work-list\?n=1/);
    assert.doesNotMatch(said, /Reply yes/);
    assert.ok(said.length <= SHOWN_MAX + 100);
    assert.equal(answers(claudeCode.parse(prompt()), { env, ...later }), null);
  }
  const stopped = fresh();
  listed(claudeCode.parse(call("ScheduleWakeup", {}, { stop: true })), { env: stopped });
  make(stopped);
  assert.match(shownAtStop(id, { env: stopped }), /Reply yes/, "ending a loop schedules nothing");
});

test("a new list replaces the old one; one that ended, failed or cannot be read leaves none", () => {
  const env = fresh();
  make(env);
  make(env, reply({}, { hash: "h2" }));
  shownAtStop(id, { env, now: 0 });
  assert.equal(answers(claudeCode.parse(prompt()), { env, ...later }), "h2");
  for (const bad of ["error: name the branch", { isError: true, content: reply() }, "not json", reply({}, { state: "open" }), reply({}, { steps: [] }), reply({}, { hash: null })]) {
    make(env);
    make(env, bad);
    assert.equal(shownAtStop(id, { env }), null, JSON.stringify(bad));
  }
  make(env);
  listed(claudeCode.parse(call("mcp__plugin_odin_odin__odin_end_work_list")), { env });
  assert.equal(shownAtStop(id, { env }), null);
  assert.equal(shownAtStop("../x", { env }), null);
});

test("the hooks themselves: the end of the turn shows the list, and the person's answer reaches ODIN with its hash", async () => {
  const home = mkdtempSync(join(tmpdir(), "odl-"));
  // A stand-in for the relay, so nothing is started or sent: it keeps the events it is given.
  const events = [];
  const relay = createServer((c) => c.once("data", (d) => {
    const r = JSON.parse(String(d));
    if (r.path === "/v1/events") events.push(...r.body.events);
    c.end(`${JSON.stringify({ status: 200, body: {} })}\n`);
  }));
  await new Promise((done) => relay.listen(socketPath(process.platform, userInfo().username, home), done));
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, ...fresh(), VILIHA_API: "http://127.0.0.1:9", VILIHA_TOKEN: "t" };
  const run = (input) => new Promise((done) => {
    const p = execFile(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "stream.mjs")], { env }, (_, out) => done(out));
    p.stdin.end(JSON.stringify({ cwd: home, ...input }));
  });
  try {
    await run(call("mcp__plugin_odin_odin__odin_list_work", reply()));
    const file = join(env.VILIHA_SESSIONS_DIR, `${id}.list.json`);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const out = JSON.parse(await run({ hook_event_name: "Stop", session_id: id }));
    assert.match(out.systemMessage, /1\. Push the branch feat\/cart to acme\/app/);
    await new Promise((done) => setTimeout(done, READ_MS));
    await run(prompt());
    await run(prompt());
    assert.deepEqual(events.filter((e) => e.kind === "prompt").map((e) => e.detail.work_list), ["h1", undefined]);
  } finally {
    relay.close();
  }
});
