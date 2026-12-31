import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { argv } from "./check.mjs";
import { findings, measure, parseArgs, run, told } from "./doctor.mjs";

const found = (files) => findings({ paths: Object.keys(files), text: (p) => files[p] });
const ids = (files) => found(files).map((f) => f.id);

test("only a setting that is missing is named, and one that may stand elsewhere is not", () => {
  assert.deepEqual(ids({ "Cargo.toml": "[workspace]\n", "a/Cargo.toml": "[package]\n" }), ["cargo-debug"]);
  assert.deepEqual(ids({ "Cargo.toml": "[profile.dev]\nopt-level = 1\ndebug = 1\n" }), []);
  assert.deepEqual(ids({ "Cargo.toml": '[profile.dev]\nrustflags = ["-C"]\ndebug = 0\n' }), []);
  assert.deepEqual(ids({ "Cargo.toml": "[profile]\ndev.debug = 0\n" }), []);
  assert.deepEqual(ids({ "package.json": '{"scripts":{"lint":"eslint src"}}', "tsconfig.json": '{ // ours\n "compilerOptions": { "strict": true, }, }' }), ["ts-incremental", "ts-skip-lib", "eslint-cache"]);
  assert.deepEqual(ids({ "package.json": '{"scripts":{"lint":"eslint --cache"}}', "tsconfig.json": '{"extends":"./base.json","compilerOptions":{"strict":true}}' }), []);
  assert.deepEqual(ids({ "web/package.json": '{"devDependencies":{"vitest":"4"}}', "web/vitest.config.ts": "export default {}" }), ["vitest-threads:web"]);
  assert.deepEqual(ids({ "package.json": '{"scripts":{"lint":"eslint . && rm -rf x"}}' }), [], "a script of several commands is left alone");
});

test("the same setting in many packages is told once, and examples are left alone", () => {
  const pack = { "package.json": '{"devDependencies":{"vitest":"4"}}', "vitest.config.ts": "" };
  const files = Object.fromEntries(["a", "b", "c", "d", "e", "f", "g", "examples/x", "tests/fixtures/y"].flatMap((d) => Object.entries(pack).map(([n, t]) => [`${d}/${n}`, t])));
  const all = found(files);
  assert.equal(all.length, 7);
  const said = told({ findings: all });
  assert.equal(said.match(/Each test file starts/g).length, 1);
  assert.match(said, /vitest-threads:e \(e\/vitest\.config\.ts\) and 2 more/);
});

test("every command it would run is a known tool's, started without a shell", () => {
  const all = found({ "my app/Cargo.toml": "", "package.json": '{"scripts":{"lint":"eslint"},"devDependencies":{"vitest":"4"}}', "tsconfig.json": '{"compilerOptions":{"strict":true}}', "vitest.config.ts": "" });
  assert.equal(all.length, 5);
  for (const f of all) for (const line of [f.before, f.after]) assert.ok(argv(line).args.length > 1, line);
  assert.deepEqual(argv(all[0].after), { dir: "my app", args: ["cargo", "test", "--no-run", "--locked", "--config", 'profile.dev.debug="line-tables-only"'] });
});

test("a lint script that writes, or has a flag ODIN does not know, is left alone", () => {
  const cached = (lint) => ids({ "package.json": JSON.stringify({ scripts: { lint } }) }).length === 1;
  for (const lint of ["eslint", "eslint .", "eslint src tests --quiet", "eslint --max-warnings=0 src", "eslint --max-warnings 0 --ext .ts,.tsx src"]) assert.ok(cached(lint), lint);
  for (const lint of ["eslint --fix", "eslint . --fix-type problem", "eslint -o out.txt .", "eslint --output-file x", "eslint --cache", "eslint . ; ls", "eslint $(ls)", "next lint"]) assert.ok(!cached(lint), lint);
});

test("a check that keeps what it knows is timed without that, and writes nothing beside the output", () => {
  const skip = (compilerOptions) => found({ "package.json": "{}", "tsconfig.json": JSON.stringify({ compilerOptions }) }).find((f) => f.id === "ts-skip-lib");
  assert.deepEqual([skip({ incremental: true }).before, skip({ incremental: true }).after], ["npx tsc --noEmit --incremental false", "npx tsc --noEmit --incremental false --skipLibCheck"]);
  assert.equal(skip({ composite: true }), undefined);
});

test("stopped halfway, the tool it started and its folder are gone", async (t) => {
  const root = work(t, { "slow.mjs": "setInterval(() => {}, 1000);\n" });
  const temp = mkdtempSync(join(tmpdir(), "odin stop "));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const at = new URL("./doctor.mjs", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `import { measure } from ${JSON.stringify(at)};\nsetTimeout(() => process.kill(process.pid, "SIGTERM"), 700);\nawait measure(${JSON.stringify(root)}, { before: "node slow.mjs {tmp}/x", after: "node slow.mjs", cached: true });`], { env: { ...process.env, TMPDIR: temp }, stdio: "ignore" });
  const code = await new Promise((done) => child.on("close", done));
  assert.deepEqual([code, readdirSync(temp)], [130, []]);
});

function work(t, files) {
  const root = mkdtempSync(join(tmpdir(), "odin-doctor-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  execFileSync("git", ["-C", root, "init", "-q"]);
  execFileSync("git", ["-C", root, "add", "-A"]);
  return root;
}
const TS = { "package.json": "{}", "tsconfig.json": '{"compilerOptions":{"strict":true}}' };

test("before and after are timed in turns, a cached one after its first run, and no file is changed", async (t) => {
  const root = work(t, TS);
  const lines = [];
  const time = async (line) => (lines.push(line), line.includes("--incremental") ? 100 : 900);
  const r = await run({ root, measure: "ts-incremental", rounds: 3 }, { time });
  assert.deepEqual([r.before_ms, r.after_ms, r.faster, lines.length], [900, 100, true, 8]);
  assert.match(told(r), /0\.9 s before, 0\.1 s after \(the middle of 3 runs each, on this machine\)\.\nChange, once you say yes/);
  assert.equal(execFileSync("git", ["-C", root, "status", "--porcelain", "-uall"], { encoding: "utf8" }).split("\n").filter((l) => l && !l.startsWith("A ")).length, 0);
});

test("runs that overlap are not called faster, and a command that fails shows no number", async (t) => {
  const root = work(t, TS);
  let n = 0;
  const wavy = await run({ root, measure: "ts-skip-lib", rounds: 3 }, { time: async () => [500, 500, 400, 450, 480, 390, 520][n++] });
  assert.equal(wavy.faster, false);
  assert.match(told(wavy), /not worth changing here/);
  const broken = await run({ root, measure: "ts-skip-lib", rounds: 3 }, { time: async () => null });
  assert.deepEqual([Object.keys(broken), /nothing was measured/.test(broken.error)], [["error"], true]);
  assert.match((await run({ root, measure: "no-such" })).error, /was not found here: ts-incremental/);
  assert.throws(() => parseArgs(["--rounds", "0"]), /1 to 20/);
});

test("a Rust build is timed after one source file was touched, each side in a folder of its own", async (t) => {
  const root = work(t, { "Cargo.toml": "[workspace]\n", "pay/Cargo.toml": '[package]\nname = "pay"\n', "pay/src/lib.rs": "" });
  const lines = [];
  const was = statSync(join(root, "pay/src/lib.rs")).mtimeMs;
  const finding = findings({ paths: ["Cargo.toml"], text: () => "[workspace]\n" })[0];
  const r = await measure(root, finding, { rounds: 1, pack: "pay", time: async (line) => (lines.push(line), 10) });
  assert.equal(r.error, undefined);
  assert.ok(lines.every((l) => l.includes("-p pay") && l.includes("--target-dir")) && new Set(lines).size === 2, lines.join("\n"));
  assert.ok(statSync(join(root, "pay/src/lib.rs")).mtimeMs >= was);
  assert.match((await measure(root, finding, { rounds: 1, time: async () => 10 })).error, /--package/);
});
