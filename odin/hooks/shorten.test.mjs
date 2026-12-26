import { claudeCode } from "./agents/claude-code.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answer, kindOf, odin, shorten } from "./shorten.mjs";

// Made-up rules: the real ones are ODIN's and are not in the plugin. These exercise the machinery only.
const rules = {
  version: 1,
  min: 2000,
  worth: 0.8,
  always: "error|warn",
  command: { drop: "\\s2>&1", refuse: "[`<>]", split: "&&|;", prefix: "^(?:[A-Z_]+=\\S*\\s+)+", skip: "^cd\\s" },
  kinds: [
    { kind: "test", note: "said nothing", command: "^run-checks(?:\\s|$)", quiet: ["^fine \\d+"], block: { after: "^fine", open: "{", close: "}" } },
    { kind: "log", note: "repeated", command: "^show-log(?:\\s|$)", fold: { stamp: "^t\\d+ ", indented: "^\\s\\s", longer_than: 3, marker: "[{n} more]" } },
  ],
};
const run = [...Array.from({ length: 200 }, (_, i) => `fine ${i} with some words after it`), "warning: one thing", "done"].join("\n");
const call = (stdout, more = {}) => claudeCode.parse({ hook_event_name: "PostToolUse", tool_name: "Bash", session_id: "session-12345678", tool_use_id: "toolu_1", tool_input: { command: "run-checks all" }, tool_response: { stdout, stderr: "", interrupted: false, isImage: false }, ...more });
const setup = () => ({ VILIHA_OUTPUTS_DIR: join(mkdtempSync(join(tmpdir(), "odin-short-")), "outputs"), VILIHA_SESSIONS_DIR: mkdtempSync(join(tmpdir(), "odin-sessions-")) });
/** A server that answers `said` to the question, recording what it was asked and told. */
const server = (said = { on: true, rules }) => {
  const calls = [];
  const send = async (path, body) => (calls.push({ path, body }), path === "/v1/gate/shorten" ? said : { kept: true });
  return { calls, send };
};

test("while ODIN says it is on, the agent reads what was found, can read the full output, and ODIN is sent counts only", async () => {
  const env = setup();
  const s = server();
  const out = (await answer(call(run), { env, send: s.send })).output;
  assert.ok(out.stdout.length < run.length * 0.8);
  assert.match(out.stdout, /warning: one thing/);
  assert.match(out.stdout, /left out 200 lines that said nothing/);
  const path = out.stdout.match(/Full output: (.+)\]$/)[1];
  assert.equal(readFileSync(path, "utf8"), run);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(s.calls, [
    { path: "/v1/gate/shorten", body: null },
    { path: "/v1/gate/shorten/saved", body: { kind: "test", before: run.length, after: out.stdout.length, lines: 200 } },
  ]);
});

test("the agent gets the full output whenever ODIN does not say it is on", async () => {
  const env = setup();
  for (const said of [null, {}, { on: false }, { on: "true", rules }, { on: true }, { on: true, rules: { ...rules, version: 2 } }, { on: false, rules }]) {
    const s = server(said);
    assert.equal(await answer(call(run), { env, send: s.send }), null, JSON.stringify(said));
    assert.equal(s.calls.length, 1, "and nothing is counted");
  }
  await assert.rejects(answer(call(run), { env, send: server({ on: true, rules: { ...rules, kinds: [{ kind: "test", command: "(" }] } }).send }), "broken rules: main catches and prints nothing");
  assert.ok(!existsSync(env.VILIHA_OUTPUTS_DIR), "and nothing was written");
});

test("signed out, refused or unreachable: no answer", async () => {
  const at = (status, body = { on: true, rules }) => async () => ({ status, json: async () => body });
  assert.equal(await odin("/v1/gate/shorten", null, { auth: null, fetchImpl: at(200) }), null);
  for (const status of [401, 402, 403, 404, 500]) assert.equal(await odin("/v1/gate/shorten", null, { auth: "t", fetchImpl: at(status) }), null, `${status}`);
  const down = async () => Promise.reject(new Error("offline"));
  assert.equal(await odin("/v1/gate/shorten", null, { auth: "t", fetchImpl: down }), null);
  let sent;
  await odin("/v1/gate/shorten", null, { env: { VILIHA_API: "https://odin.test/" }, auth: "t", session: "S-ABC123", fetchImpl: async (url, init) => ((sent = { url, ...init }), { status: 200, json: async () => ({ on: false }) }) });
  assert.equal(sent.url, "https://odin.test/v1/gate/shorten");
  assert.deepEqual([sent.method, sent.body, sent.headers["Odin-Session"]], ["GET", undefined, "S-ABC123"]);
});

test("ODIN is not asked when there is nothing to do, and this machine can turn it off", async () => {
  const env = setup();
  const s = server();
  for (const input of [call("short"), call(run, { hook_event_name: "PostToolUseFailure" }), call(run, { tool_name: "Read" }), call(run, { tool_response: "Exit code 1" }), call(run, { tool_response: { stdout: run, persistedOutputPath: "/x" } })]) {
    assert.equal(await answer(input, { env, send: s.send }), null);
  }
  assert.equal(await answer(call(run), { env: { ...env, VILIHA_SHORTEN: "off" }, send: s.send }), null);
  assert.equal(s.calls.length, 0);
});

test("another command, a key, or an output that cannot be kept is left alone", async () => {
  const env = setup();
  const s = server();
  assert.equal(await answer(call(run, { tool_input: { command: "cat file" } }), { env, send: s.send }), null);
  assert.equal(await answer(call(`${run}\nAKIA${"ABCDEFGHIJKLMNOP"}`), { env, send: s.send }), null);
  assert.ok(!existsSync(env.VILIHA_OUTPUTS_DIR));
  const file = join(mkdtempSync(join(tmpdir(), "odin-short-")), "file");
  writeFileSync(file, "");
  await assert.rejects(answer(call(run), { env: { ...env, VILIHA_OUTPUTS_DIR: file }, send: s.send }));
  assert.ok(!s.calls.some((c) => c.body), "nothing counted that was not shortened");
});

test("a command is a kind only when every part of it is", () => {
  for (const c of ["run-checks", "cd x && A=1 run-checks 2>&1", "run-checks; run-checks"]) assert.equal(kindOf(c, rules)?.kind, "test", c);
  for (const c of ["", "other", "run-checks && other", "run-checks > out", "run-checks && show-log"]) assert.equal(kindOf(c, rules), null, c);
});

test("lines the rules never leave out stay, drawn over or in a block; runs are folded and counted", () => {
  const [checks, log] = rules.kinds;
  assert.match(shorten(checks, "error: lost\rdone", rules).text, /error: lost/);
  assert.deepEqual(shorten(checks, "fine 1\n  {\n  error here\n  }\nrest", rules), { text: "  error here\nrest", left: 3 });
  assert.deepEqual(shorten(checks, "fine 1\n{\nnever closed", rules), { text: "fine 1\n{\nnever closed", left: 0 });
  const folded = shorten(log, ["t1 ok", "t2 ok", "t3 ok", "t4 ok", "t5 ok", "t6 error", "t7 error"].join("\n"), rules);
  assert.deepEqual(folded, { text: "t1 ok\n[3 more]\nt5 ok\nt6 error\nt7 error", left: 3 });
});

const search = {
  ...rules,
  command: { ...rules.command, mask: "'[^']*'", skip: "^(?:cd\\s|head(?:\\s+-\\d+)?$)" },
  kinds: [{ kind: "search", note: "were past three matches in one file", command: "^look(?:\\s|$)", group: { hit: "^([^\\s:]+\\.[a-z]+):(\\d+):(.*)$", path: "^[\\w.]+(?:/[\\w.]+)+$", cap: 3, more: "[ODIN: {n} more matches in {file}]", same: "wrote each repeated path once and left nothing out" } }],
};
const file = "src/a/very/long/folder/name/module.rs";
const hits = (n, what = (i) => `  let x${i} = ${i};`) => Array.from({ length: n }, (_, i) => `${file}:${i + 1}:${what(i)}`).join("\n");

test("a search keeps every line's text; past the cap the rest are counted and named, and a warning is never one of them", () => {
  const [kind] = search.kinds;
  const out = shorten(kind, `${hits(5)}\n${file}:9:// error here\nplain`, search);
  assert.equal(out.text, `${file}:\n  1:  let x0 = 0;\n  2:  let x1 = 1;\n  3:  let x2 = 2;\n  9:// error here\nplain\n[ODIN: 2 more matches in ${file}]`);
  assert.equal(out.left, 2);
  assert.equal(shorten(kind, "src/x/one.rs\nsrc/x/two.rs\nsrc/x/six.rs", search).text, "src/x/\n  one.rs\n  two.rs\n  six.rs");
  assert.deepEqual(shorten(kind, "nothing\nof the sort", search), { text: "nothing\nof the sort", left: 0, grouped: false });
  assert.equal(kindOf("look 'a|b' src | head -40", search)?.kind, "search");
  assert.equal(kindOf("look a src && print-file x", search), null);
});

test("a search with nothing cut says so, and what was covered is sent as totals", async () => {
  const env = setup();
  const s = server({ on: true, seen: true, rules: { ...search, kinds: [{ ...search.kinds[0], group: { ...search.kinds[0].group, cap: 1000 } }] } });
  assert.equal(await answer(call("tiny"), { env, send: s.send }), null);
  const stdout = hits(100);
  const out = (await answer(call(stdout, { tool_input: { command: "look let" } }), { env, send: s.send })).output.stdout;
  assert.match(out, /\[ODIN wrote each repeated path once and left nothing out\. Full output: /);
  assert.ok(out.includes("  100:  let x99 = 99;"));
  assert.deepEqual(s.calls.at(-1), { path: "/v1/gate/shorten/seen", body: { outputs: 2, chars: stdout.length + 4, covered: stdout.length } });
});

test("while it is off nothing noted is carried over", async () => {
  const env = setup();
  await answer(call("tiny"), { env, send: server().send });
  await answer(call(run), { env, send: server({ on: false }).send });
  const s = server({ on: true, seen: true, rules });
  await answer(call(run), { env, send: s.send });
  assert.deepEqual(s.calls.at(-1).body, { outputs: 1, chars: run.length, covered: run.length });
});
