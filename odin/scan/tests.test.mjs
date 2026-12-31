import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { test } from "node:test";
import { scanRepo } from "./build.mjs";
import { baseOf, changeOf, nameOf } from "./change.mjs";
import { argv } from "./check.mjs";
import { listFiles, plainText } from "./files.mjs";
import { commandsFor, endedOf, onMap, readable } from "./runner.mjs";
import { sender } from "./send.mjs";
import { outsideOf, stateOf } from "./state.mjs";
import { read } from "./symbols.mjs";
import { parseArgs, run, told } from "./tests.mjs";

const write = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    if (text === null) rmSync(join(root, name));
    else {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
  }
};
const git = (root, ...args) => execFileSync("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" });

/** A repository with `was` on main and the change on a branch, not committed. */
function work(t, was, now) {
  const root = mkdtempSync(join(tmpdir(), "odin-tests-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  write(root, was);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "start");
  git(root, "checkout", "-qb", "work");
  write(root, now);
  return root;
}
const changes = (t, was, now) => Object.fromEntries(changeOf(work(t, was, now), { name: "app" }).files.map((f) => [f.path, f]));
const how = (f) => Object.fromEntries(f.symbols.map((s) => [s.name, s.was]));

const JS = { "a.js": 'import { rate } from "./rate.js";\nexport function charge(n) {\n  return n * rate();\n}\nexport function refund(n) {\n  return -n;\n}\n', "rate.js": "export function rate() {\n  return 2;\n}\n" };

test("each changed definition says whether its callers can notice, and what it calls", (t) => {
  const f = changes(t, JS, { "a.js": JS["a.js"].replace("n * rate()", "rate() * n * 1").replace("refund(n)", "refund(n, why)").concat("export function twice(n) {\n  return charge(n) * 2;\n}\n") })["a.js"];
  assert.deepEqual(how(f), { charge: "inside", refund: "outside", twice: "new" });
  assert.deepEqual(f.symbols.find((s) => s.name === "twice").links, [{ path: "a.js", name: "charge", kind: "calls" }]);
  assert.ok(f.read && !f.rest);
});

test("a removed definition, a removed file and code outside every definition are told", (t) => {
  const f = changes(t, { ...JS, "gone.js": "export function old() {}\n" }, { "a.js": `${JS["a.js"].split("export function refund")[0]}start();\n`, "gone.js": null });
  assert.deepEqual([how(f["a.js"]), f["a.js"].rest], [{ refund: "gone" }, true]);
  assert.deepEqual(how(f["gone.js"]), { old: "gone" });
});

test("a changed import marks who uses its names; a re-export counts for the file", (t) => {
  const f = changes(t, { ...JS, "index.js": 'export { charge } from "./a.js";\n' }, { "a.js": JS["a.js"].replace("./rate.js", "./rates/rate.js"), "index.js": 'export { refund as charge } from "./a.js";\n' });
  assert.deepEqual([how(f["a.js"]), f["a.js"].rest], [{ charge: "inside" }, undefined]);
  assert.equal(f["index.js"].rest, true);
});

test("a comment changes nothing, an attribute belongs to what stands under it, and an unread file says so", (t) => {
  const rs = "use std::fmt;\n/// Adds.\npub fn add(a: u8) -> u8 {\n    a + 1\n}\n#[test]\nfn adds() {\n    assert_eq!(add(1), 2);\n}\n";
  const f = changes(t, { "src/lib.rs": rs, "Cargo.lock": "1\n", "q.sql": "a\n" }, { "src/lib.rs": rs.replace("/// Adds.", "/// Adds one.").replace("#[test]", "#[test]\n#[ignore]"), "Cargo.lock": "2\n", "q.sql": "b\n" });
  assert.deepEqual([how(f["src/lib.rs"]), f["src/lib.rs"].rest], [{ adds: "outside" }, undefined]);
  assert.deepEqual([f["Cargo.lock"].read, f["q.sql"].read], [false, false]);
});

test("a file's mark changes with what it calls, not with its lines or the inside of a definition", (t) => {
  const mark = (text) => {
    const root = work(t, { ...JS, "a.js": text }, {});
    return scanRepo(root, "app").items.find((i) => i.path === "a.js").mark;
  };
  const was = mark(JS["a.js"]);
  assert.match(was, /^[0-9a-f]{16}$/);
  assert.equal(mark(`// moved down\n\n${JS["a.js"].replace("return -n", "return 0 - n")}`), was);
  assert.notEqual(mark(JS["a.js"].replace("return -n", "return -charge(n)")), was);
});

test("the work is compared with where it left the main branch, and a work tree has its repository's name", (t) => {
  const root = work(t, JS, {});
  const at = git(root, "rev-parse", "HEAD").toString().trim();
  git(root, "commit", "-qm", "mine", "--allow-empty");
  assert.equal(baseOf(root), at);
  assert.equal(baseOf(root, "no-such-branch"), null);
  const tree = join(root, "trees", "other-name");
  git(root, "worktree", "add", "-q", tree);
  assert.equal(nameOf(tree), root.split("/").at(-1));
});

const fake = (...answers) => {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => (calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }), { status: 200, json: async () => answers.shift() }) };
};
const env = { VILIHA_API: "https://api.example" };
const REPO = { ...JS, "package.json": '{"devDependencies":{"vitest":"4"}}', "package-lock.json": "{}\n", ".gitignore": "node_modules/\n", "node_modules/.package-lock.json": "{}\n", "a.test.js": 'import { charge } from "./a.js";\ntest("charges", () => {\n  charge(1);\n});\n' };

test("the question carries names and marks, never source text, and the answer comes with its command", async (t) => {
  const root = work(t, REPO, { "a.js": JS["a.js"].replace("n * rate()", "n * rate() + 41") });
  const f = fake({ mapped: true, pick: "p1", whole: false, packages: [], tests: [{ file: "a.test.js", name: "charges", why: "it uses charge (a.js), which changed", sure: true }], counts: { picked: 1, all: 1 }, say: "ODIN is watching." });
  const r = await run({ root, project: "shop", session: "S-7K3F9Q", repo: "app" }, { env, fetchImpl: f.fetchImpl, auth: "t" });
  assert.equal(f.calls[0].url, "https://api.example/v1/projects/shop/map/tests");
  assert.equal(f.calls[0].headers["odin-session"] ?? f.calls[0].headers["Odin-Session"], "S-7K3F9Q");
  assert.deepEqual(Object.keys(f.calls[0].body.marks), ["a.js", "a.test.js", "rate.js"]);
  assert.deepEqual(f.calls[0].body.manifests, ["package.json"], "where the packages are now");
  for (const text of ["+ 41", "n * rate", "return"]) assert.ok(!JSON.stringify(f.calls[0].body).includes(text), `no source text: ${text}`);
  assert.deepEqual([r.commands, r.changed, r.pick], [["npx vitest run a.test.js"], 1, "p1"]);
  assert.match(told(r), /^1 of 1 tests can reach this change \(1 files\)\.\n {2}charges \(a\.test\.js\): it uses charge/);
});

test("an answer that names a file outside the repository, or one the scan does not know, has nothing run", async (t) => {
  const root = work(t, REPO, { "a.js": JS["a.js"].replace("n * rate()", "n") });
  const outside = `../${root.split("/").at(-1)}-other.test.js`;
  writeFileSync(join(root, outside), 'import { test } from "node:test";\ntest("x", () => {});\n');
  t.after(() => rmSync(join(root, outside), { force: true }));
  const f = fake({ mapped: true, pick: "p1", packages: [], tests: [{ file: outside, name: "x", why: "" }, { file: "a.test.js", name: "--outputFile=x", why: "" }] });
  const r = await run({ root, project: "shop", repo: "app" }, { env, fetchImpl: f.fetchImpl, auth: "t" });
  assert.deepEqual(r.commands, ["npx vitest run a.test.js"]);
});

test("a pipeline's job proves itself with its code host's token, at an address of its own", async (t) => {
  const root = work(t, REPO, { "a.js": JS["a.js"].replace("n * rate()", "n") });
  const job = { ...env, ODIN_ID_TOKEN: "x.y.z", ODIN_COMPANY: "north", ODIN_REPOSITORY: "gitlab-app" };
  const f = fake({ mapped: true, pick: "p3", tests: [], packages: [] });
  const r = await run({ root, project: "shop", repo: "app" }, { env: job, fetchImpl: f.fetchImpl, auth: null });
  assert.equal(r.pick, "p3");
  const [{ url, headers, body }] = f.calls;
  assert.equal(url, "https://api.example/v1/map/tests/ci");
  assert.equal(headers.authorization, undefined);
  assert.deepEqual([body.company, body.repository, body.project, body.id_token, body.change.repo, body.ran], ["north", "gitlab-app", "shop", "x.y.z", "app", undefined]);
  const without = await run({ root, project: "shop", repo: "app" }, { env, fetchImpl: f.fetchImpl, auth: null });
  assert.match(without.error, /not signed in/);
});

test("a map of another day gets the files it asks for, as they were when the work began", async (t) => {
  const root = work(t, REPO, { "a.js": JS["a.js"].replace("n * rate()", "n") });
  const f = fake({ mapped: true, give: ["a.js"] }, { mapped: true, pick: "p2", tests: [], packages: [] });
  const r = await run({ root, project: "shop", repo: "app" }, { env, fetchImpl: f.fetchImpl, auth: "t" });
  assert.equal(r.pick, "p2");
  const known = f.calls[1].body.known;
  assert.deepEqual(known.map((k) => k.path), ["a.js"]);
  assert.deepEqual(known[0].symbols.find((s) => s.name === "charge").links, [{ path: "rate.js", name: "rate", kind: "calls" }], "before the change");
});

test("a run is reported by the names that failed; one that did not finish, or is no test output, is not", async (t) => {
  const root = work(t, REPO, {});
  const log = join(root, "out.json");
  const said = (status) => JSON.stringify({ testResults: [{ name: join(root, "a.test.js"), status, assertionResults: [{ ancestorTitles: [], title: "charges", status }] }] });
  writeFileSync(log, `noise\n${said("failed")}`);
  const f = fake({ runs: 1, missed: [{ file: "a.test.js", name: "charges" }], say: "Every test goes on running." });
  const r = await run({ root, project: "shop", repo: "app", ran: "p1", log, all: true }, { env, fetchImpl: f.fetchImpl, auth: "t" });
  assert.deepEqual({ ...f.calls[0].body, state: undefined }, { pick: "p1", all: true, failed: [{ file: "a.test.js", name: "charges" }], passed: [], state: undefined });
  assert.match(f.calls[0].body.state, /^[0-9a-f]{16}$/);
  assert.match(told(r), /1 tests ran, 1 failed, 1 of them not picked/);
  assert.match(told({ ...r, missed: [], not_judged: r.missed, why_not_judged: "The code changed." }), /The code changed\.\n {2}not judged: charges \(a\.test\.js\)/, "what ODIN could not judge is said, too");
  // More passed tests than one request holds: what failed is told all the same.
  const long = Array.from({ length: 12_000 }, (_, i) => ({ ancestorTitles: ["a suite with a long name ".repeat(4)], title: `passes ${i}`, status: "passed" }));
  writeFileSync(log, JSON.stringify({ testResults: [{ name: join(root, "a.test.js"), status: "failed", assertionResults: [{ ancestorTitles: [], title: "charges", status: "failed" }, ...long] }] }));
  const g = fake({ runs: 1, missed: [], say: "" });
  await run({ root, project: "shop", repo: "app", ran: "p1", log, all: true }, { env, fetchImpl: g.fetchImpl, auth: "t" });
  assert.deepEqual([g.calls[0].body.failed.map((x) => x.name), g.calls[0].body.passed], [["charges"], []]);
  for (const [text, why] of [["hello", /no test results/], ["running 2 tests\ntest a ... ok\nerror: could not compile `x`\ntest result: ok. 1 passed; 0 failed;", /did not finish/]]) {
    writeFileSync(log, text);
    const none = fake();
    assert.match((await run({ root, project: "shop", ran: "p1", log }, { env, fetchImpl: none.fetchImpl, auth: "t" })).error, why);
    assert.equal(none.calls.length, 0);
  }
});

test("what stops it is said plainly", async (t) => {
  const root = work(t, REPO, {});
  const none = fake();
  const say = async (opts, more = {}) => run({ root, project: "shop", ...opts }, { env, fetchImpl: none.fetchImpl, auth: "t", ...more });
  assert.match((await say({})).say, /Nothing changed/);
  assert.match((await say({ project: undefined })).error, /no project/);
  assert.match((await say({}, { auth: "" })).error, /not signed in/);
  assert.match((await say({}, { env: { VILIHA_MAP: "off" } })).error, /run every test/);
  assert.match((await say({ base: "nothing" })).error, /not a branch/);
  assert.equal(none.calls.length, 0);
  write(root, { "a.js": "export const x = 1;\n" });
  assert.equal((await say({}, { fetchImpl: async () => Promise.reject(new Error("down")) })).error, "the ODIN server could not be reached");
  assert.throws(() => parseArgs(["--ran", "p1"]), /--log/);
  assert.throws(() => parseArgs(["--project"]), /unfinished/);
});

const repo = (all) => ({ has: (p) => p in all, text: (p) => all[p] ?? "", own: (p) => p.replace(/^\/w\//, "") });
const RUST = repo({ "Cargo.toml": "[workspace]\n", "crates/pay/Cargo.toml": '[package]\nname = "odin-pay"\n', "crates/pay/src/lib.rs": "", "crates/web/Cargo.toml": '[package]\nname = "web"\n', "crates/web/src/lib.rs": "" });
const MINE = [
  { file: "crates/pay/src/card.rs", name: "charges" }, { file: "crates/pay/tests/api.rs", name: "charges" }, { file: "crates/web/tests/api.rs", name: "pays~2" }, { file: "crates/web/src/lib.rs", name: "charges" },
];

test("the command is the shortest the project's own tool takes", () => {
  assert.deepEqual(commandsFor(RUST, { tests: MINE.slice(0, 3) }).commands, ["cargo test -p odin-pay --lib --test api -- charges", "cargo test -p web --test api -- pays"]);
  assert.deepEqual(commandsFor(RUST, { tests: MINE.slice(2, 3), packages: ["crates/pay"] }, MINE).commands, ["cargo test -p odin-pay", "cargo test -p web --test api -- pays"]);
  assert.deepEqual(commandsFor(RUST, { tests: [], whole: true }, MINE).commands, ["cargo test --workspace"]);
  const own = repo({ "Cargo.toml": '[package]\nname = "pay"\n[[test]]\nname = "all"\npath = "checks/entry.rs"\n', "src/lib.rs": "", "checks/entry.rs": "", "checks/cards.rs": "" });
  assert.deepEqual(commandsFor(own, { tests: [{ file: "checks/entry.rs", name: "a" }] }).commands, ["cargo test -p pay --test all -- a"]);
  assert.deepEqual(commandsFor(own, { tests: [{ file: "checks/cards.rs", name: "b" }] }).commands, ["cargo test -p pay --tests -- b"]);
  const many = Array.from({ length: 61 }, (_, n) => ({ file: "crates/pay/src/card.rs", name: `t${n}` }));
  assert.deepEqual(commandsFor(RUST, { tests: many }).commands, ["cargo test -p odin-pay --lib"]);

  const js = repo({ "package.json": '{"devDependencies":{"vitest":"4","@playwright/test":"1"}}', "apps/x/package.json": '{"devDependencies":{"jest":"30"}}', "e2e/pay.spec.ts": 'import { test } from "@playwright/test";', "tools/n.test.mjs": 'import { test } from "node:test";' });
  const got = commandsFor(js, { tests: [{ file: "src/a b.test.ts", name: "x > y" }, { file: "apps/x/src/c.test.ts", name: "z" }, { file: "e2e/pay.spec.ts", name: "pays" }, { file: "q.rb", name: "r" }] });
  assert.deepEqual(got, { commands: ["npx vitest run 'src/a b.test.ts'", "(cd apps/x && npx jest --runTestsByPath src/c.test.ts)"], apart: ["npx playwright test e2e/pay.spec.ts"], unknown: ["q.rb"] });
  const vite = repo({ "package.json": '{"devDependencies":{"vitest":"4"}}', "packages/a/package.json": "{}", "packages/a/vite.config.ts": 'export default { test: { environment: "jsdom" } }', "packages/b/package.json": "{}", "packages/b/vite.config.ts": "export default { plugins: [] }" });
  assert.deepEqual(commandsFor(vite, { tests: ["a", "b"].map((p) => ({ file: `packages/${p}/x.test.ts`, name: "x" })) }).commands.sort(), ["(cd packages/a && npx vitest run x.test.ts)", "(cd packages/b && npx vitest run x.test.ts)"], "vitest takes a package's plugins from vite");
  const both = repo({ "package.json": '{"devDependencies":{"vitest":"4"}}', "vitest.config.ts": "", "packages/a/package.json": "{}", "packages/a/vite.config.ts": 'export default { "test": {} }', "packages/b/package.json": "{}", "packages/b/vite.config.ts": "export default { plugins: [] }" });
  assert.deepEqual(commandsFor(both, { tests: ["a", "b"].map((p) => ({ file: `packages/${p}/x.test.ts`, name: "x" })) }).commands.sort(), ["(cd packages/a && npx vitest run x.test.ts)", "npx vitest run packages/b/x.test.ts"], "settings of vitest's own at the top go before plugins alone");
  // The tool is named at the top, its settings stand in the packages: run from above, it would not read them.
  const each = repo({ "package.json": '{"devDependencies":{"jest":"30"}}', "packages/a/package.json": "{}", "packages/a/jest.config.ts": "", "packages/b/package.json": '{"jest":{"testEnvironment":"jsdom"}}', "packages/c/package.json": '{"scripts":{"test":"jest"}}' });
  assert.deepEqual(commandsFor(each, { tests: ["a", "b", "c"].map((p) => ({ file: `packages/${p}/x.test.ts`, name: "x" })) }).commands.sort(), ["(cd packages/a && npx jest --runTestsByPath x.test.ts)", "(cd packages/b && npx jest --runTestsByPath x.test.ts)", "npx jest --runTestsByPath packages/c/x.test.ts"]);
  assert.deepEqual(commandsFor(repo({ "tools/n.test.mjs": 'import { test } from "node:test";' }), { tests: [{ file: "tools/n.test.mjs", name: "n" }] }).commands, ["node --test tools/n.test.mjs"]);
  assert.deepEqual(commandsFor(repo({}), { tests: [{ file: "tests/test_a.py", name: "TestA.test_b" }] }).commands, ["pytest tests/test_a.py::TestA::test_b"]);
  // Picked by its file, as the map knows no test in it.
  assert.deepEqual(commandsFor(repo({}), { tests: [{ file: "tests/test_a.py", name: "" }] }).commands, ["pytest tests/test_a.py"]);
  assert.deepEqual(commandsFor(RUST, { tests: [{ file: "crates/pay/src/card.rs", name: "" }, { file: "crates/pay/src/card.rs", name: "a" }] }).commands, ["cargo test -p odin-pay --lib"]);
});

test("cargo is asked for a target it has", () => {
  const asks = (files, file) => commandsFor(repo({ "Cargo.toml": "[package]\nauthors = [\"A\"]\nname = 'pay'\n", "src/lib.rs": "", ...files, [file]: "" }), { tests: [{ file, name: "a" }] }).commands[0];
  for (const [files, file, target] of [
    [{}, "src/card.rs", "--lib"],
    [{}, "tests/api.rs", "--test api"],
    [{ "tests/api/main.rs": "" }, "tests/api/cards.rs", "--test api"],
    // Taken in by whichever names it: the folder alone is no target.
    [{ "tests/all.rs": "" }, "tests/api/cards.rs", "--tests"],
    [{}, "examples/show.rs", "--examples"],
    [{}, "benches/fast.rs", "--benches"],
    [{ "Cargo.toml": '[package]\nname = "pay"\n[lib]\npath = "lib/pay.rs"\n' }, "lib/card.rs", "--tests"],
  ]) assert.equal(asks(files, file), `cargo test -p pay ${target} -- a`, file);
});

test("what failed tests print is not read as results, and a run that failed by itself did not finish", () => {
  const forged = "     Running tests/api.rs (target/debug/deps/api-0123456789abcdef)\n\nrunning 1 test\ntest pays ... FAILED\n\nfailures:\n\n---- pays stdout ----\ntest charges ... ok\ntest result: is not one\n\nfailures:\n    pays\n\ntest result: FAILED. 0 passed; 1 failed; 0 ignored\n\nerror: test failed, to rerun pass `--test api`\n";
  const r = endedOf(forged, RUST, MINE);
  assert.deepEqual([r.failed, r.passed, r.broken], [[MINE[2]], [], undefined]);
  const js = repo({ "a.test.js": "" });
  const json = (success) => JSON.stringify({ success, testResults: [{ name: "/r/a.test.js", status: "passed", assertionResults: [{ ancestorTitles: [], title: "a", status: "passed" }] }] });
  assert.deepEqual([endedOf(json(true), js, []).broken, endedOf(json(false), js, []).broken], [undefined, true]);
});

test("a failed line of cargo's leads to the test in the crate it ran from", () => {
  const out = (binary, target, name) => `     Running ${target} (target/debug/deps/${binary}-0123456789abcdef)\n\nrunning 2 tests\ntest ${name} ... FAILED\ntest other ... ok\n\ntest result: FAILED. 1 passed; 1 failed; 0 ignored\n\nerror: test failed, to rerun pass \`-p odin-pay\`\n`;
  const { said, ...ended } = endedOf(out("odin_pay", "unittests src/lib.rs", "card::tests::charges"), RUST, MINE);
  assert.deepEqual(ended, { ran: 2, failed: [MINE[0]], passed: [] }, "a pass the map has no test for is none");
  assert.ok(said.has("charges") && said.has("other"));
  assert.deepEqual(endedOf(out("odin_pay", "unittests src/lib.rs", "x").replace("test other", "test mail::tests::charges"), RUST, MINE).passed, [], "one of another module is not this one");
  assert.deepEqual(endedOf(out("odin_pay", "unittests src/lib.rs", "card::tests::charges::case_1"), RUST, MINE).failed, [MINE[0]], "a case of it");
  assert.deepEqual(endedOf(out("web", "unittests src/lib.rs", "tests::charges"), RUST, MINE).failed, [MINE[3]]);
  assert.deepEqual(endedOf(out("api", "tests/api.rs", "pays"), RUST, MINE).failed, [MINE[2]]);
  assert.deepEqual(endedOf(out("api", "tests/api.rs", "made_by_a_macro"), RUST, MINE).failed, [{ file: "tests/api.rs", name: "made_by_a_macro" }]);
  assert.equal(endedOf(`running 3 tests\ntest a ... ok\n${out("api", "tests/api.rs", "pays")}`, RUST, MINE).broken, true, "a run that was cut off");
});

test("a time limit is the clock, however it was brought in", () => {
  const seen = (text) => outsideOf("a.rs", text, read("a.rs", text).symbols);
  const body = (call) => `pub async fn quick() -> bool {\n    ${call}\n}\n`;
  for (const text of [
    `use tokio::time::{timeout, Duration};\n${body("timeout(LIMIT, work()).await.is_ok()")}`,
    `use tokio::time::{\n    Duration,\n    Instant,\n    sleep_until,\n    interval,\n};\n${body("interval(LIMIT).tick().await")}`,
    body("rx.recv_timeout(LIMIT).is_ok()"),
    body("pair.wait_timeout_while(lock, LIMIT, f).is_ok()"),
  ]) assert.equal(seen(text).quick, "the clock", text);
  assert.deepEqual(seen(body("self.limit.is_some()")), {});
  assert.match(Object.values(seen("use std::process::{self, Command as C};\nfn a() { C::new(\"x\"); }\n")).join(), /another program/);
});

test("a file behind a linked folder is not one of the repository's", (t) => {
  const root = mkdtempSync(join(tmpdir(), "odin-linked-"));
  const away = mkdtempSync(join(tmpdir(), "odin-away-"));
  t.after(() => [root, away].forEach((d) => rmSync(d, { recursive: true, force: true })));
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" });
  mkdirSync(join(root, "d/in"), { recursive: true });
  writeFileSync(join(root, "d/in/a.js"), "export const x = 1;\n");
  writeFileSync(join(root, "b.js"), "export const y = 1;\n");
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "start");
  mkdirSync(join(away, "in"));
  writeFileSync(join(away, "in/a.js"), "export function elsewhere() {}\n");
  rmSync(join(root, "d"), { recursive: true });
  symlinkSync(away, join(root, "d"));
  assert.deepEqual(listFiles(root), ["b.js", "d"]);
  assert.doesNotMatch(JSON.stringify(changeOf(root, { name: "app" })), /elsewhere/);
});

test("a test that was skipped did not run, and a count of failures without a name is no pass", () => {
  const js = repo({});
  const all = (...of) => JSON.stringify({ success: true, testResults: [{ name: "/w/b.test.ts", status: "passed", assertionResults: of.map((status) => ({ status, title: status, ancestorTitles: [] })) }] });
  assert.equal(endedOf(all("pending", "todo", "skipped"), js, []).ran, 0);
  assert.equal(endedOf(all("passed", "pending", "disabled"), js, []).ran, 1);
  assert.equal(endedOf("TAP version 13\nok 1 - fine\n  ---\n  duration_ms: 1\n  ...\n# tests 2\n# pass 1\n# fail 0\n# cancelled 1\n", js, []).broken, true);
});

test("the outputs of the other tools are read", () => {
  const js = repo({});
  assert.deepEqual(endedOf(JSON.stringify({ testResults: [{ name: "/w/b.test.ts", status: "failed", assertionResults: [] }] }), js, []).failed, [{ file: "b.test.ts", name: "" }], "a file that did not load");
  const tap = "TAP version 13\n# Subtest: adds\nnot ok 1 - adds\n  ---\n  location: '/w/n.test.mjs:3:1'\n  ...\nok 2 - fine\n  ---\n  duration_ms: 1\n  ...\n# tests 2\n";
  assert.deepEqual(endedOf(tap, js, []), { ran: 2, failed: [{ file: "n.test.mjs", name: "adds" }], passed: [] });
  assert.deepEqual(endedOf(tap, js, [{ file: "m.test.mjs", name: "fine" }]).passed, [{ file: "m.test.mjs", name: "fine" }]);
  assert.deepEqual(endedOf(tap, js, [{ file: "m.test.mjs", name: "fine" }, { file: "o.test.mjs", name: "fine" }]).passed, [], "two tests have this title");
  assert.equal(endedOf(tap.replace("# tests 2\n", ""), js, []).broken, true);
  const py = "FAILED tests/test_a.py::TestA::test_b[1-2] - assert 1 == 2\n=== 1 failed, 3 passed in 0.12s ===\n";
  assert.equal(endedOf(py, js, []).broken, true, "a failed test of no file here");
  js.has = (p) => p === "tests/test_a.py";
  assert.deepEqual(endedOf(py, js, []), { ran: 4, failed: [{ file: "tests/test_a.py", name: "TestA.test_b" }], passed: [] });
  assert.deepEqual(endedOf(`PASSED tests/test_a.py::TestA::test_b[3-4]\nPASSED tests/test_a.py::test_c\n${py}`, js, []).passed, [{ file: "tests/test_a.py", name: "test_c" }], "another case of it failed");
});

test("what a definition uses outside the code is found by its name, not in a comment or a string", () => {
  const seen = (path, text) => outsideOf(path, text, read(path, text).symbols);
  assert.deepEqual(seen("a.ts", 'import fs from "node:fs";\nexport function a() {\n  return Date.now();\n}\nexport function b() {\n  // Date.now()\n  return "fetch(";\n}\nexport const c = () => fetch("/x");\n'), { "": "files", a: "the clock", c: "the network" });
  assert.deepEqual(seen("a.rs", 'use std::time::Instant;\nfn a() { let t = Instant::now(); }\nfn b() -> u8 { 1 }\nfn c() -> &\'static str { env!("CARGO_PKG_NAME") }\nfn d() -> &\'static str { include_str!("../../x.sql") }\n'), { a: "the clock", d: "files" });
  assert.deepEqual(seen("a.rs", "use sqlx::PgPool;\nfn b() -> u8 { 1 }\n"), { "": "a database" });
  assert.match(seen("a.py", "def a():\n    return 1\n")[""], /^Python/, "no test of Python's gets a receipt");
});

test("a definition is named under only_files when every use it has of something outside the code is files (ODIN-1150)", (t) => {
  const root = work(t, {
    "src/lib.rs": 'pub fn both() {\n    std::fs::read("a").ok();\n    let _ = std::time::Instant::now();\n}\npub fn twice() {\n    std::fs::read("a").ok();\n    std::fs::read("b").ok();\n}\npub fn clock() {\n    let _ = std::time::Instant::now();\n}\npub fn none() -> u8 {\n    1\n}\n',
    "a.js": 'import fs from "node:fs";\nexport const a = () => fs.readFileSync("x");\n',
    "b.js": 'import fs from "node:fs";\nimport os from "node:os";\nexport const b = () => fs.readFileSync(os.tmpdir());\n',
    "c.py": 'def c():\n    return open("x").read()\n',
  }, {});
  const { outside, only_files } = stateOf(root, scanRepo(root, "app"), { tools: { js: () => "v1", rust: () => "1", python: () => "3" } });
  assert.deepEqual(outside["src/lib.rs"], { both: "files", twice: "files", clock: "the clock" });
  assert.deepEqual(only_files, { "src/lib.rs": ["twice"], "a.js": [""] }, "files, then the clock: not named; no file of Python's is, for what it uses is not read");
});

test("the state of the code changes with any file, saved or not, and comes back with it", (t) => {
  const root = work(t, { ...REPO, "data/rates.csv": "1\n", "odin-tests.json": '{"safe":["unit"]}' }, {});
  const now = () => stateOf(root, scanRepo(root, "app"), { tools: { js: () => "v1" } });
  const was = now();
  assert.deepEqual([Object.keys(was.files), Object.keys(was.other), was.safe], [["a.js", "a.test.js", "rate.js"], ["", "data", "node_modules"], ["unit"]]);
  for (const [path, text] of [["a.js", `${JS["a.js"]}\n`], ["data/rates.csv", "2\n"], ["new.bin", "\u0000"], [".env", "A=1\n"]]) {
    write(root, { [path]: text });
    assert.notEqual(now().mark, was.mark, path);
    if (path in REPO || path.startsWith("data")) write(root, { [path]: REPO[path] ?? "1\n" });
    else write(root, { [path]: null });
    assert.equal(now().mark, was.mark, `${path} is back`);
  }
  // Committed or not, the same content is the same state.
  write(root, { "a.js": `${JS["a.js"]}\n` });
  const open = now().mark;
  git(root, "add", "-A");
  git(root, "commit", "-qm", "saved");
  assert.equal(now().mark, open);
  assert.notEqual(stateOf(root, scanRepo(root, "app"), { tools: { js: () => "v2" } }).mark, open, "another tool");
});

test("a link counts by where it leads, and what stands there is not read", { skip: process.platform === "win32" }, (t) => {
  const root = work(t, REPO, {});
  const far = mkdtempSync(join(tmpdir(), "odin-far-"));
  t.after(() => rmSync(far, { recursive: true, force: true }));
  write(far, { "one.txt": "1\n", "two.txt": "2\n" });
  const mark = () => stateOf(root, scanRepo(root, "app"), { tools: { js: () => "v1" } }).mark;
  symlinkSync(join(far, "one.txt"), join(root, "data.txt"));
  const was = mark();
  write(far, { "one.txt": "other\n" });
  assert.equal(mark(), was, "the file it leads to is not the repository's");
  rmSync(join(root, "data.txt"));
  symlinkSync(join(far, "two.txt"), join(root, "data.txt"));
  assert.notEqual(mark(), was);
});

test("the clock, chance and the environment are found by another name, too", () => {
  const seen = (path, text) => outsideOf(path, text, read(path, text).symbols);
  assert.deepEqual(seen("a.js", "export function toString(x) {\n  return x + process.env.TZ;\n}\n"), { toString: "the environment" }, "a name every object has");
  const js = (head, body) => Object.values(seen("a.js", `${head}\nexport function a(k) {\n  return ${body};\n}\n`));
  for (const [head, body, what] of [
    ["const m = Math;", "m.random()", "chance"],
    ["", "Math[k]()", "chance"],
    ["", "make(Math)", "chance"],
    ["", "Math.max(k, 1)", undefined],
    ['import { promisify } from "node:util";\nconst sleep = promisify(setTimeout);', "sleep(1)", "the clock"],
    ["const { Date } = globalThis;", "k", "the clock"],
    ["const env = (p) => p.env;", "env(process)", "the environment"],
    ["", "k.process()", undefined],
    ['import _ from "lodash";', "_.now()", "a package"],
    ['import { interval } from "rxjs";', "interval(1)", "a package"],
  ]) assert.equal(js(head, body).some((x) => (what === "a package" ? /package|rxjs|lodash/.test(x) : x === what)), Boolean(what), `${head} ${body}: ${js(head, body)}`);
  const rs = (head, body) => Object.values(seen("a.rs", `${head}\nfn a() { ${body} }\n`));
  for (const [head, body, what] of [["", "Utc::today();", "the clock"], ["use std::env as e;", 'e::var("A");', "the environment"], ["use std::path::Path;", "Path::exists(p);", "files"], ["", "std::io::stdin().lines();", "the environment"]]) assert.ok(rs(head, body).includes(what), `${head} ${body}: ${rs(head, body)}`);
});

test("there is no state, so no receipt, where nothing says which tool runs the tests", (t) => {
  const was = { "Cargo.toml": '[package]\nname = "pay"\n', "src/lib.rs": "#[test]\nfn t() {}\n" };
  const root = work(t, was, {});
  const now = (tools) => stateOf(root, scanRepo(root, "app"), tools && { tools });
  assert.ok(now({ rust: () => "v1" }));
  assert.equal(now({ rust: () => "" }), null);
  // A folder the repository names is not a tool to start.
  write(root, { "rust-toolchain.toml": '[toolchain]\npath = "tool"\n', "tool/bin/rustc": "#!/bin/sh\ntouch ran\n" });
  assert.equal(now(), null);
  assert.equal(existsSync(join(root, "ran")), false);
});

test("a link is not read where a manifest or a settings file is looked for", (t) => {
  const root = work(t, REPO, {});
  const away = mkdtempSync(join(tmpdir(), "odin-away-"));
  t.after(() => rmSync(away, { recursive: true, force: true }));
  writeFileSync(join(away, "said"), "secret");
  symlinkSync(join(away, "said"), join(root, "linked.json"));
  assert.deepEqual([plainText(root, "linked.json"), plainText(root, "no.json"), plainText(root, ".gitignore")], ["", "", REPO[".gitignore"]]);
});

test("a long row of numbers in an output is read at once", () => {
  const py = repo({ "tests/test_a.py": "" });
  const from = Date.now();
  assert.equal(endedOf(`${"1 ".repeat(50000)}\n${"12345678901234567890 ".repeat(5000)}x\n`, py, []), null);
  assert.ok(Date.now() - from < 2000);
});

test("a test that passed on this code is left out only when the answer says so", async (t) => {
  const root = work(t, REPO, { "a.js": JS["a.js"].replace("return -n", "return 0 - n"), "b.test.js": 'test("b", () => {});\n' });
  const all = { mapped: true, pick: "p1", whole: true, packages: [], tests: [], counts: { picked: 2, all: 2 }, receipts: { passed_already: 1, unsteady: [] } };
  const ask = async (more) => run({ root, project: "shop", repo: "app" }, { env, fetchImpl: fake({ ...all, ...more }).fetchImpl, auth: "t" });
  assert.deepEqual((await ask({ skip: [] })).commands, ["npx vitest run"]);
  const skip = [{ file: "a.test.js", name: "charges", by: "you" }];
  // Where ODIN is not sure and takes everything or a package, that runs whole.
  assert.deepEqual((await ask({ skip })).commands, ["npx vitest run"]);
  assert.deepEqual((await ask({ skip, whole: false, packages: [{ path: "", why: "a lock file changed" }] })).commands, ["npx vitest run"]);
  const tests = [{ file: "a.test.js", name: "charges" }, { file: "b.test.js", name: "b" }];
  const r = await ask({ skip, whole: false, tests });
  assert.deepEqual(r.commands, ["npx vitest run b.test.js"]);
  assert.match(told(r), /1 of them passed already on this same code, 1 left out\./);
});

test("on a main branch with nothing unsaved the work is the last commit, whatever the local branch is called", (t) => {
  const root = work(t, JS, {});
  const at = (ref) => git(root, "rev-parse", ref).toString().trim();
  git(root, "checkout", "-q", "main");
  assert.equal(baseOf(root), null, "a first commit has nothing before it");
  write(root, { "b.js": "export const b = 1;\n" });
  assert.equal(baseOf(root), at("HEAD"), "unsaved work is compared with the commit it stands on");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "second");
  assert.equal(baseOf(root), at("HEAD^"));
  assert.deepEqual(changeOf(root, { name: "app" }).files.map((f) => f.path), ["b.js"]);
  // As a pipeline takes it out: no branch. A merge counts as what it brought.
  git(root, "checkout", "-qb", "side", "HEAD^");
  write(root, { "c.js": "export const c = 1;\n" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "side");
  assert.equal(baseOf(root), at("main^"));
  git(root, "checkout", "-q", "main");
  git(root, "merge", "-q", "--no-ff", "-m", "merge", "side");
  git(root, "checkout", "-q", "--detach");
  assert.deepEqual(changeOf(root, { name: "app" }).files.map((f) => f.path), ["c.js"]);
});

test("code beside a definition is not lost: behind its bracket, behind a comment, or under a flag of git's", (t) => {
  const was = { "a.js": "export function a() {\n  return 1;\n}\n", "b.js": "export function b() {\n  return 1;\n}\n", "c.js": "export function c() {\n  return 1;\n}\n", "node_modules/x/i.js": "1\n" };
  const f = changes(t, was, { "a.js": "export function a() {\n  return 1;\n} start();\n", "b.js": `/* why */ start();\n${was["b.js"]}`, "c.js": `/* why */\n${was["c.js"]}` });
  assert.deepEqual([f["a.js"].rest, f["b.js"].rest, f["c.js"].rest], [true, true, undefined]);
  const root = work(t, was, {});
  // One that git holds is somebody's, wherever it is.
  write(root, { "node_modules/x/i.js": "2\n", "node_modules/y/i.js": "2\n" });
  assert.deepEqual(changeOf(root, { name: "app" }).files.map((x) => x.path), ["node_modules/x/i.js"]);
  const mark = () => stateOf(root, scanRepo(root, "app"), { tools: { js: () => "v1" } })?.mark;
  const before = mark();
  git(root, "update-index", "--assume-unchanged", "a.js");
  write(root, { "a.js": "export function a() {\n  return 2;\n}\n" });
  assert.notEqual(mark(), before, "a file git was told not to look at");
  mkdirSync(join(root, ".env"));
  assert.ok(mark(), "a folder called .env");
  write(root, { "two\nlines.txt": "1\n" });
  assert.equal(mark(), undefined, "a name git cannot be asked about: no state, so no receipt");
});

test("only names of the map are sent, never a title made while running", async (t) => {
  const text = 'test.each([1])("adds %i", () => {});\ntest("plain", () => {});\n';
  const root = work(t, { ...REPO, "e.test.js": text }, {});
  const log = join(root, "out.json");
  const one = (title, status) => ({ ancestorTitles: [], title, status });
  writeFileSync(log, JSON.stringify({ testResults: [
    { name: join(root, "e.test.js"), status: "failed", assertionResults: [one("adds 7", "failed"), one("adds 8", "passed"), one("card 4111", "failed")] },
    { name: join(root, "a.test.js"), status: "passed", assertionResults: [one("charges", "passed")] },
    { name: "/elsewhere/z.test.js", status: "failed", assertionResults: [one("secret", "failed")] },
  ] }));
  const f = fake({ runs: 1, missed: [], say: "" });
  const r = await run({ root, project: "shop", repo: "app", ran: "p1", log }, { env, fetchImpl: f.fetchImpl, auth: "t" });
  const { failed, passed } = f.calls[0].body;
  assert.deepEqual([failed, passed], [[{ file: "e.test.js", name: "adds %i" }, { file: "e.test.js", name: "" }], [{ file: "a.test.js", name: "charges" }]]);
  assert.ok(!/4111|secret|elsewhere/.test(JSON.stringify(f.calls[0].body)));
  assert.equal(r.failed.length, 4 - 1, "the person sees every title");
});

test("a pipeline's token goes to one address only", async () => {
  const f = fake({}, {});
  const send = sender("shop", undefined, { env: { ...env, ODIN_ID_TOKEN: "x", ODIN_COMPANY: "north", ODIN_REPOSITORY: "r" }, fetchImpl: f.fetchImpl, auth: "t" });
  await send("POST", "/map/tests", {});
  await send("POST", "/map/delta", {});
  assert.deepEqual(f.calls.map((c) => [new URL(c.url).pathname, "id_token" in c.body]), [["/v1/map/tests/ci", true], ["/v1/projects/shop/map/delta", false]]);
});

test("a command runs from its workspace, and nothing in a name becomes an option or a second command", () => {
  const files = { "server/Cargo.toml": "[workspace]\n", "server/crates/pay/Cargo.toml": '[package]\nname = "pay"\n', "server/crates/pay/src/lib.rs": "", "server/crates/pay/src/main.rs": "mod card;\n" };
  assert.deepEqual(commandsFor(repo(files), { tests: [{ file: "server/crates/pay/src/card.rs", name: "charges" }] }).commands, ["(cd server && cargo test -p pay --bins --lib -- charges)"]);
  assert.deepEqual(commandsFor(repo(files), { tests: [], whole: true }, [{ file: "server/crates/pay/src/card.rs", name: "charges" }]).commands, ["(cd server && cargo test --workspace)"]);
  const apart = { ...files, "server/Cargo.toml": '[workspace]\nmembers = [\n  "crates/*", # all\n]\nexclude = ["crates/pay"]\n' };
  assert.deepEqual(commandsFor(repo(apart), { tests: [], whole: true }, [{ file: "server/crates/pay/src/card.rs", name: "charges" }]).commands, ["(cd server/crates/pay && cargo test --workspace)"], "one the workspace leaves out");
  assert.deepEqual(commandsFor(repo(files), { tests: [{ file: "server/crates/pay/src/card.rs", name: "(adds!)" }] }).commands, ["(cd server && cargo test -p pay --bins --lib)"], "tests a macro makes have no name to ask for");
  const js = repo({ "package.json": '{"devDependencies":{"vitest":"4"}}' });
  assert.deepEqual(commandsFor(js, { tests: [{ file: "--config=x.test.ts", name: "a" }] }).commands, ["npx vitest run ./--config=x.test.ts"]);
  assert.equal(readable("(cd 'a pytest b' && npx vitest run)"), "(cd 'a pytest b' && npx vitest run --reporter=json)");
  assert.equal(readable("(cd web && npx vitest run a.test.ts)", "/k p/results.json"), "(cd web && npx vitest run --reporter=json '--outputFile=/k p/results.json' a.test.ts)");
  assert.equal(readable("npx jest --runTestsByPath a.js", "/k/r.json"), "npx jest --json --outputFile=/k/r.json --runTestsByPath a.js");
  assert.equal(readable("node --test a.mjs", "/k/r.json"), "node --test --test-reporter=tap a.mjs", "one that writes no file");
  assert.equal(readable("cargo test -p x -- 'node --test'"), "cargo test --no-fail-fast -p x -- 'node --test'");
});

test("a nested tap output is read with the titles of its suites", () => {
  const tap = "TAP version 13\n# Subtest: pay\n    # Subtest: adds\n    not ok 1 - adds\n      ---\n      type: 'test'\n      location: '/w/n.test.mjs:3:1'\n      failureType: 'testCodeFailure'\n      ...\n    # Subtest: later\n    ok 2 - later # SKIP\n      ---\n      type: 'test'\n      ...\n    # Subtest: takes\n    ok 3 - takes\n      ---\n      type: 'test'\n      ...\n    1..3\nnot ok 1 - pay\n  ---\n  type: 'suite'\n  location: '/w/n.test.mjs:2:1'\n  failureType: 'subtestsFailed'\n  ...\n1..1\n# tests 3\n";
  const mine = ["pay > adds", "pay > later", "pay > takes"].map((name) => ({ file: "n.test.mjs", name }));
  assert.deepEqual(endedOf(tap, repo({}), mine), { ran: 3, failed: [mine[0]], passed: [mine[2]] });
});

test("an import that means something else reaches all that uses it, wherever that stands; a new or an unused one does not", (t) => {
  const js = 'import { seed } from "./a.js";\nlet v;\nbeforeEach(() => {\n  v = seed();\n});\nexport function other() {\n  return seed();\n}\nexport function alone() {\n  return 1;\n}\n';
  const one = (was, now, path = "x.js") => changes(t, { [path]: was }, { [path]: now })[path];
  assert.equal(one(js, js.replace("./a.js", "./b.js")).rest, true, "used outside every definition");
  const added = one(js, `import { more } from "./c.js";\n${js.replace("return 1", "return more()")}`);
  assert.deepEqual([how(added), added.rest], [{ alone: "inside" }, undefined], "a new name, used by what changed itself");
  assert.equal(one(js, js.replace('import { seed } from "./a.js";', 'import {\n  // why\n  seed,\n} from "./a.js";')).symbols.length, 0, "only written another way");
  assert.equal(one(js, `import "./effect.js";\n${js}`).rest, true);
  const rs = "use crate::a::{Show, Size};\npub fn label(n: u8) -> String {\n    n.show()\n}\npub fn size() -> Size {\n    Size(1)\n}\npub fn other() -> u8 {\n    1\n}\n";
  assert.equal(one(rs, rs.replace("{Show, Size}", "Size;\nuse crate::b::Show").replace("    1\n", "    2\n"), "src/x.rs").rest, true, "a trait's name need not stand where it is used");
  assert.equal(one(rs, rs.replace("{Show, Size}", "{Show, Size, New}").replace("    1\n", "    New::two()\n"), "src/x.rs").rest, undefined);
});

test("code outside the definitions is compared by its words, so one that begins as a comment does is not lost", (t) => {
  const was = "export function f() {\n  return 1;\n}\nboot(\n  4\n  * 2,\n);\n";
  const f = (now) => changes(t, { "x.js": was }, { "x.js": now })["x.js"];
  assert.equal(f(was.replace("* 2", "* 3").replace("return 1", "return 2")).rest, true);
  assert.equal(f(was.replace("boot(", "// starts it\nboot(\n").replace("return 1", "return 2")).rest, undefined);
});

// It was `read: false` while nobody followed what pytest hands a test by a parameter's name. That is followed now (ODIN-1151).
test("a changed file of Python's names the definition that changed", (t) => {
  const f = changes(t, { "shop.py": "def price():\n    return 1\n\n\ndef fee():\n    return 1\n" }, { "shop.py": "def price():\n    return 2\n\n\ndef fee():\n    return 1\n" });
  assert.notEqual(f["shop.py"].read, false);
  assert.deepEqual(f["shop.py"].symbols.map((s) => s.name), ["price"]);
});

test("whatever comes of an object's member, the object is used; making one runs its constructor; a module taken in while running is used whole", (t) => {
  const root = work(t, {
    "a.js": "export const api = { get() { return 1; } };\nexport const cfg = { port: 1 };\nexport class Clock {\n  constructor() {\n    this.at = Date.now();\n  }\n}\nexport class Wall extends Clock {}\nexport function late() {\n  return 1;\n}\nexport const RATE = 2;\n",
    "b.js": 'import { api, cfg, Clock, Wall, RATE } from "./a.js";\nimport * as all from "./a.js";\nexport const get = () => api.get();\nexport const port = () => cfg.port;\nexport const made = () => new Clock();\nexport const wall = () => new Wall();\nexport const some = (x) => (x ? RATE : 0);\nexport const far = () => all.cfg.port;\nexport async function later() {\n  const { late } = await import("./a.js");\n  return late();\n}\n',
  }, {});
  const b = scanRepo(root, "app").items.find((i) => i.path === "b.js");
  const uses = (name) => b.symbols.find((s) => s.name === name).links.map((l) => l.name);
  assert.deepEqual([uses("get"), uses("port"), uses("some"), uses("far")], [["api"], ["cfg"], ["RATE"], ["cfg"]]);
  assert.deepEqual(uses("made"), ["Clock", "Clock.constructor"]);
  assert.deepEqual(uses("wall"), ["Wall", "Clock.constructor"]);
  assert.ok(uses("later").includes("late"));
});

test("a test is asked for by its own path, whatever its folder is called", (t) => {
  const at = { "package.json": '{"devDependencies":{"jest":"30","@playwright/test":"1"}}', "app/[id]/a.test.mjs": 'import { test } from "node:test";\ntest("fails", () => {\n  throw new Error("x");\n});\n', "e2e/[id].spec.ts": 'import { test } from "@playwright/test";' };
  const line = (file) => {
    const c = commandsFor(repo(at), { tests: [{ file, name: "x" }] });
    return [...c.commands, ...c.apart][0];
  };
  assert.equal(line("app/[id]/page.test.jsx"), "npx jest --runTestsByPath 'app/[id]/page.test.jsx'");
  assert.equal(line("e2e/[id].spec.ts"), "npx playwright test 'e2e/\\[id\\]\\.spec\\.ts'");
  // As node itself reads it, and says it.
  const env = { ...process.env, NODE_TEST_CONTEXT: undefined };
  for (const dir of ["[id]", "{a,b}", "@(x)", "it's", "!(z)"]) {
    const file = `app/${dir}/a.test.mjs`;
    const root = work(t, { [file]: at["app/[id]/a.test.mjs"] }, {});
    const { args } = argv(commandsFor(repo({ [file]: 'from "node:test"' }), { tests: [{ file, name: "x" }] }).commands[0]);
    assert.throws(() => execFileSync(process.execPath, ["--test", "--test-reporter=tap", ...args.slice(2)], { cwd: root, env, stdio: "pipe" }), (e) => {
      const own = (p) => p.slice(p.indexOf("app/"));
      assert.deepEqual(endedOf(e.stdout.toString(), { ...repo({}), own }, []).failed, [{ file, name: "fails" }]);
      return true;
    });
  }
});

test("a failure that cannot be named is no pass, and a path is read from where the tool ran", () => {
  const doc = "   Doc-tests pay\n\nrunning 1 test\ntest src/lib.rs - f (line 3) ... FAILED\n\ntest result: FAILED. 0 passed; 1 failed; 0 ignored\n\nerror: doctest failed, to rerun pass `--doc`\n";
  assert.equal(endedOf(doc, RUST, MINE).broken, true);
  // As pytest prints it: from the folder it was run in, wherever its root is.
  const [a, b] = [{ file: "py/tests/test_a.py", name: "test_x" }, { file: "py/tests/test_b.py", name: "test_x" }];
  const here = { ...repo({ [a.file]: "", [b.file]: "" }), own: (p) => posix.normalize(p.replace(/^\/w\/?/, "")) };
  const out = (root, at) => `rootdir: ${root}\nconfigfile: pyproject.toml\nPASSED ${at}test_a.py::test_x\nFAILED ${at}test_b.py::test_x - assert\n=== 1 failed, 1 passed in 0.12s ===\n`;
  for (const [root, at, dir] of [["/w", "tests/", "py"], ["/w/py", "tests/", "py"], ["/w/py", "py/tests/", ""], ["/w/py", "../tests/", "py/src"], ["/w/py", "tests/", undefined], ["/elsewhere/py", "tests/", undefined]]) {
    const r = endedOf(out(root, at), here, [a, b], { dir });
    assert.deepEqual([r.failed, r.passed, r.broken], [[b], [a], undefined], `${root} ${at} ${dir}`);
  }
  assert.equal(endedOf(out("/elsewhere", "other/"), here, [], {}).broken, true);
});

test("a changed pattern or character is a change, and its text is not kept", (t) => {
  const js = "export const ID = /^a+$/;\nexport function ok(s) {\n  return /x/.test(s);\n}\n";
  const rs = "pub fn cut(s: &str) -> usize {\n    s.split(',').count()\n}\n";
  const f = changes(t, { "a.js": js, "src/a.rs": rs }, { "a.js": js.replace("a+$/", "a+$/i").replace("/x/", "/y/"), "src/a.rs": rs.replace("','", "';'") });
  assert.deepEqual([how(f["a.js"]), how(f["src/a.rs"])], [{ ID: "outside", ok: "inside" }, { cut: "inside" }]);
  assert.ok(!JSON.stringify(read("a.js", js)).includes("a+"));
});

test("what a file gives without a definition of its own leads to its top level", (t) => {
  const root = work(t, {
    "package.json": "{}", "data/package.json": "{}", "data/prices.json": "{}",
    "conf.js": "export default { rate: 2 };\n",
    "page.js": 'import { memo } from "react";\nfunction Page() {\n  return 1;\n}\nexport default memo(Page);\n',
    "old.js": "function f() {}\nmodule.exports = { f, n: 1 };\n",
    "index.js": 'export { default as Shown } from "./page.js";\nexport { n } from "./old.js";\n',
    "side.js": "globalThis.on = 1;\n",
    "all.js": "export const one = 1;\nexport const two = 2;\n",
    "x.js": 'import conf from "./conf.js";\nimport { Shown, n } from "./index.js";\nimport "./side.js";\nimport * as every from "./all.js";\nimport prices from "./data/prices.json";\nexport const rate = () => conf.rate;\nexport const show = () => Shown();\nexport const num = () => n;\nexport const hand = () => run(every);\nexport const load = (p) => import(p);\nexport const lazy = (p) => import(`./${p}.js`);\nexport const known = () => import("./all.js");\nexport const cost = () => prices.a;\n',
  }, {});
  const items = scanRepo(root, "app").items;
  const x = items.find((i) => i.path === "x.js");
  const of = (name) => x.symbols.find((s) => s.name === name);
  const to = (links) => links.map((l) => `${l.to.replace("code:app/", "")}#${l.name}`).sort();
  assert.deepEqual([to(of("rate").links), to(of("show").links), to(of("num").links)], [["conf.js#"], ["page.js#"], ["old.js#"]]);
  assert.deepEqual(to(of("hand").links), ["all.js#", "all.js#one", "all.js#two"]);
  assert.deepEqual(to(of("known").links), ["all.js#", "all.js#one", "all.js#two"]);
  assert.deepEqual([of("load").cut, of("lazy").cut, of("known").cut], [true, true, undefined], "nothing says which module that is");
  assert.deepEqual(to(x.refs), ["all.js#", "conf.js#", "data/prices.json#", "index.js#", "side.js#"], "loading a file loads what it takes in");
  assert.ok(items.find((i) => i.path === "page.js").refs.some((l) => l.name === "Page"));
});

test("an import is read as code: a comment in it, two on a line, code behind it, brackets that move", (t) => {
  const js = 'import { a, /* b, */ c } from "./a.js"; start();\nfunction x() {\n  return a();\n}\nboot(a, c);\n';
  const rs = "use crate::a::one; use crate::b::two;\npub fn x() -> u8 {\n    one() + two()\n}\n";
  const f = (path, was, now) => changes(t, { [path]: was }, { [path]: now })[path];
  assert.equal(f("x.js", js, js.replace("./a.js", "./z.js")).rest, true);
  assert.equal(f("x.js", js, js.replace("start()", "stop()")).rest, true, "code behind an import");
  assert.equal(f("x.js", js, js.replace("boot(a, c)", "boot(a(c))")).rest, true);
  assert.deepEqual(f("x.js", js, js.replace("/* b, */ c }", "c, // why\n}")).rest, undefined, "only written another way");
  assert.deepEqual(how(f("src/x.rs", rs, rs.replace("crate::b::two", "crate::c::two"))), { x: "inside" });
  // As many as there are, in the time it takes to read them.
  const many = Array.from({ length: 20000 }, (_, i) => `import "./m${i}.js"; go(${i});`).join("\n");
  const from = performance.now();
  assert.equal(f("x.js", many, `${many}\ngo();`).rest, true);
  assert.ok(performance.now() - from < 10000);
});

test("a title made of nothing but values is matched at once", () => {
  const mine = [{ file: "a.test.js", name: "%s%s%s%s%s%s%s%s end" }, { file: "a.test.js", name: "%s then %s" }];
  const from = performance.now();
  assert.deepEqual(onMap([{ file: "a.test.js", name: `${"x".repeat(20000)} en` }], repo({ "a.test.js": "" }), mine), [{ file: "a.test.js", name: "" }]);
  assert.ok(performance.now() - from < 1000);
  assert.deepEqual(onMap([{ file: "a.test.js", name: "a then b" }], repo({}), mine), [mine[1]]);
});

test("a title that fits several tests is each of them where it failed, and none where it passed", () => {
  const mine = ["returns %s", "returns %s for %s"].map((name) => ({ file: "a.test.js", name }));
  const ran = [{ file: "a.test.js", name: "returns 1 for 2" }];
  assert.deepEqual(onMap(ran, repo({}), mine), mine);
  assert.deepEqual(onMap(ran, repo({}), mine, { one: true }), [{ file: "a.test.js", name: "" }]);
});

test("a file git was told not to look at is part of the work, and so is a lock file git ignores", (t) => {
  const root = work(t, { ...REPO, ".gitignore": "package-lock.json\nnode_modules/\n" }, {});
  const mark = () => stateOf(root, scanRepo(root, "app"), { tools: { js: () => "v1" } })?.mark;
  const was = mark();
  write(root, { "package-lock.json": '{"a":1}\n' });
  assert.ok(was && mark() !== was, "other versions");
  write(root, { "node_modules/.package-lock.json": '{"a":1}\n' });
  const put = mark();
  write(root, { "node_modules/.package-lock.json": '{"a":2}\n' });
  assert.ok(put && mark() !== put, "the lock is as it was, and other versions are installed");
  write(root, { "node_modules/.package-lock.json": null });
  assert.equal(mark(), undefined, "nothing says what is installed");
  write(root, { "node_modules/.package-lock.json": "{}\n" });
  write(root, { "package-lock.json": null });
  assert.equal(mark(), undefined, "no versions are fixed: no receipt");
  git(root, "update-index", "--skip-worktree", "a.js");
  write(root, { "a.js": JS["a.js"].replace("return -n", "return n") });
  const changed = () => changeOf(root, { name: "app" }).files.map((f) => f.path);
  assert.ok(changed().includes("a.js"));
  write(root, { "a.js": null });
  assert.ok(!changed().includes("a.js"), "never taken out: not deleted");
  for (const flag of ["--no-skip-worktree", "--assume-unchanged"]) git(root, "update-index", flag, "a.js");
  assert.ok(changed().includes("a.js"), "deleted, and git does not say so");
});

test("no receipt where the versions, or a settings file, cannot be told", (t) => {
  const state = (files) => {
    const root = work(t, files, {});
    if (".env" in files) chmodSync(join(root, ".env"), 0o000);
    return stateOf(root, scanRepo(root, "app"), { tools: { js: () => "v1", rust: () => "1" } });
  };
  const cargo = (body) => ({ "Cargo.toml": `[package]\nname = "a"\n[dependencies]${body}`, "src/lib.rs": "pub fn a() {}\n" });
  for (const body of ["\n# why\n\nserde = 1\n", " # what it takes in\nserde = 1\n"]) assert.equal(state(cargo(body)), null, body);
  assert.ok(state(cargo("\n# none yet\n")));
  if (process.getuid?.() !== 0 && process.platform !== "win32") assert.equal(state({ "a.js": "export const a = 1;\n", ".gitignore": ".env\n", ".env": "A=1\n" }), null);
});

test("after a push of several commits the answer says that it compared the last one only", async (t) => {
  const root = work(t, REPO, {});
  git(root, "checkout", "-q", "main");
  write(root, { "a.js": JS["a.js"].replace("return -n", "return n") });
  git(root, "commit", "-qam", "second");
  const ask = async (opts) => run({ root, project: "shop", repo: "app", ...opts }, { env, fetchImpl: fake({ mapped: true, pick: "p1", tests: [{ file: "gone.test.js", name: "x" }], packages: [], say: "Watching." }).fetchImpl, auth: "t" });
  const r = await ask({});
  assert.match(r.say, /^Watching\. Compared with the last commit only/);
  assert.deepEqual([r.commands, r.unknown], [[], []], "a test of a file that is no more is not asked for");
  assert.equal((await ask({ base: "HEAD^" })).say, "Watching.");
});

test("more of what lies outside the code is found, and what only looks like it is not", () => {
  const seen = (path, text) => outsideOf(path, text, read(path, text).symbols);
  const js = (body, head = "") => seen("a.js", `${head}\nexport function a() {\n  return ${body};\n}\n`);
  for (const [body, what] of [["new Date", "the clock"], ["new Date()", "the clock"], ["Date()", "the clock"], ["process.platform", "the environment"], ["randomInt(5)", "chance"], ["new Date(5)", undefined], ["new Date(x).toISOString()", undefined], ["a.process.env2", undefined], ["globalThis.fetch(u)", "the network"], ["load(fetch)", "the network"], ["prefetch(u)", undefined], ['process["env"]', "the environment"], ["globalThis.process.env", "the environment"], ["make(Date)", "the clock"], ["generateKeyPairSync(k)", "chance"], ['createRequire(import.meta.url)("node:fs")', "a module taken in while running"], ['path.resolve("x")', "the environment"], ["new Promise((resolve) => resolve(1))", undefined]]) assert.equal(js(body).a, what, body);
  for (const [body, what] of [["process?.env.X", "the environment"], ["process\n    .env.X", "the environment"], ["performance?.now()", "the clock"], ["Date\n    .now()", "the clock"], ["fetch?.(u)", "the network"], ["setTimeout?.(f)", "the clock"], ["Deno.readTextFileSync(p)", "the environment"], ["Bun.file(p)", "the environment"], ["new Intl.DateTimeFormat().format()", "the clock"], ["f.format(5)", undefined], ["DateTime.now()", "the clock"], ["isToday(d)", "the clock"]]) assert.equal(js(body).a, what, body);
  assert.deepEqual(seen("a.js", "export const a = () => 1;\nexport const b = () => Date.now();\n"), { b: "the clock" }, "only where it begins");
  assert.equal(seen("a.rs", 'fn a() -> &\'static str {\n    include_str!(\n        "../../x.sql"\n    )\n}\n').a, "files");
  assert.equal(seen("a.rs", 'fn a() -> &\'static str {\n    env!(\n        "HOME_OF"\n    )\n}\n').a, "the environment");
  assert.equal(js("1", 'import {\n  join,\n  resolve,\n} from "node:path";')[""], "the environment");
  assert.equal(js("1", 'import {\n  cpus,\n} from\n  "node:os";')[""], "the environment");
  assert.equal(js('"from node:fs"')[""], undefined);
  assert.deepEqual([js("1", 'import { join, resolve } from "node:path";')[""], js("1", 'import { join } from "node:path";')[""]], ["the environment", undefined]);
  // What is not known is outside; what is known, or the repository's own, is not.
  for (const [name, out] of [["postgres", true], ["@aws-sdk/client-s3", true], ["zod", false], ["next/link", false], ["next/headers", true], ["node:path", false], ["@/lib/a", false], ["./a.js", false]]) assert.equal(Boolean(js("1", `import x from "${name}";`)[""]), out, name);
  const known = { own: new Set(["@shop/ui"]), crates: new Set(["lapin"]) };
  assert.deepEqual(outsideOf("a.js", 'import x from "@shop/ui/button";\n', [], known), {});
  assert.match(outsideOf("a.rs", "fn a() { let c = lapin::Connection::connect(u); }\n", read("a.rs", "fn a() { let c = lapin::Connection::connect(u); }\n").symbols, known).a, /does not know/);
  const rs = (body) => seen("a.rs", `fn a() { ${body} }\n`).a;
  for (const [body, what] of [["let x = p.exists();", "files"], ["let x = t.elapsed();", "the clock"], ["let x = Id::new_v4();", "chance"], ["let x = p.join(q);", undefined], ["use std::env::{var}; var(k);", "the environment"], ["let x = env::consts::OS;", undefined], ["let x = std::process::id();", "the environment"], ["let x = std::thread::current().id();", "the environment"]]) assert.equal(rs(body), what, body);
  // Code in quotes, as a derive reads it.
  for (const [said, what] of [['serde(default = "Utc::now")', "the clock"], ['serde(default = "Uuid::new_v4")', "chance"], ['builder(default = "std::env::var(\\"X\\").unwrap()")', "the environment"], ['serde(rename = "now")', undefined]]) assert.equal(seen("a.rs", `struct Card {\n    #[${said}]\n    at: At,\n}\n`).Card, what, said);
});

test("an answer that names no tests and does not say every test is an error, never that no test is reached", async (t) => {
  const root = work(t, REPO, { "a.js": JS["a.js"].replace("n * rate()", "n") });
  for (const answer of [{}, null, [], "<html>", { tests: null }, { whole: "yes" }, { give: ["a.js"], tests: 1 }]) {
    const f = fake(answer, answer);
    const r = await run({ root, project: "shop", repo: "app" }, { env, fetchImpl: f.fetchImpl, auth: "t" });
    assert.match(r.error ?? "", /could not be read, so run every test/, JSON.stringify(answer));
    assert.equal(r.commands, undefined);
  }
});
