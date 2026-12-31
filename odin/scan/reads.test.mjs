import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { follow, keptIn, receipts } from "./reads.mjs";

const { NODE_TEST_CONTEXT: _, ...own } = process.env;
const HEAD = 'import { test } from "node:test";\nimport { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";\nimport { tmpdir } from "node:os";\nimport { join } from "node:path";\n';
/** `read` asks for a file, for one that is not there, and for a folder, and keeps a folder of its own while it runs. */
const FILES = {
  "price.json": '{ "secret-price": 41 }', "list/a.txt": "a", "part.mjs": "export const n = 1;\n",
  "read.test.mjs": `${HEAD}import { n } from "./part.mjs";\ntest("one", () => { JSON.parse(readFileSync("price.json", "utf8")); existsSync("more.json"); readdirSync("list"); const d = mkdtempSync(join(tmpdir(), "x-")); writeFileSync(join(d, "f"), String(n)); readFileSync(join(d, "f")); rmSync(d, { recursive: true }); });\n`,
};

function place(t, files) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "odin-reads-test-")));
  const home = mkdtempSync(join(tmpdir(), "odin-reads-home-"));
  t.after(() => [root, home].forEach((d) => rmSync(d, { recursive: true, force: true })));
  const put = (name, text) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  for (const [name, text] of Object.entries(files)) put(name, text);
  const env = { ...own, VILIHA_FAST_LOOP_DIR: home };
  const at = join(keptIn(root, env), "reads.json");
  return { root, env, put, at, has: (file, more) => receipts(root, { env, ...more }).has({ file, name: "one", print: "p1", ...more }) };
}
/** Run test files with node and keep what they read. */
async function go(p, files, { failed = [], complete = true, print = () => "p1" } = {}) {
  // A file written in this same moment counts as changed while the test ran.
  await new Promise((done) => setTimeout(done, 30));
  const kept = receipts(p.root, { env: p.env });
  const notes = follow(["node", "--test", ...files], { repo: p.root, env: p.env, own: (f) => relative(p.root, f), kept, print });
  execFileSync(process.execPath, ["--test", ...files], { cwd: p.root, env: { ...p.env, ...notes.env }, stdio: "pipe" });
  return notes.done(files.filter((f) => !failed.includes(f)).map((file) => ({ file, name: "one" })), failed.map((file) => ({ file, name: "one" })), complete);
}
const modern = Number(process.versions.node.split(".")[0]) >= 24;

test("a test runs again when a file it read changes, one it looked for appears, or a folder it listed has another (ODIN-1150)", { skip: !modern }, async (t) => {
  const p = place(t, FILES);
  assert.equal(p.has("read.test.mjs"), false, "nothing is kept yet");
  for (const [name, text] of [["price.json", "{}"], ["more.json", "{}"], ["list/b.txt", "b"], ["part.mjs", "export const n = 2;\n"]]) {
    assert.equal(await go(p, ["read.test.mjs"]), 1);
    assert.equal(p.has("read.test.mjs"), true, `before ${name}`);
    p.put(name, text);
    assert.equal(p.has("read.test.mjs"), false, name);
  }
});

test("a receipt holds for the very code the test passed on, and one ODIN says no print of has none", { skip: !modern }, async (t) => {
  const p = place(t, FILES);
  await go(p, ["read.test.mjs"]);
  assert.deepEqual([undefined, "p2", "", "p1"].map((print) => p.has("read.test.mjs", { print })), [false, false, false, true]);
  assert.equal(await go(p, ["read.test.mjs"], { print: () => "p2" }), 1);
  assert.deepEqual(["p1", "p2"].map((print) => p.has("read.test.mjs", { print })), [false, true]);
  await go(p, ["read.test.mjs"], { print: () => undefined });
  assert.equal(p.has("read.test.mjs", { print: "p2" }), false);
});

test("who may start a file, and a file of the repository's own package behind a link, are noted", { skip: !modern || process.platform === "win32" }, async (t) => {
  const p = place(t, {
    hook: "x", "kit/data.json": "{}", "node_modules/far/data.json": "{}",
    "a.test.mjs": `${HEAD}import { accessSync } from "node:fs";\ntest("one", () => { accessSync("hook"); for (const k of ["kit", "far"]) readFileSync("node_modules/" + k + "/data.json"); });\n`,
  });
  symlinkSync(join(p.root, "kit"), join(p.root, "node_modules/kit"));
  const run = async () => {
    await go(p, ["a.test.mjs"]);
    assert.equal(p.has("a.test.mjs"), true);
  };
  await run();
  chmodSync(join(p.root, "hook"), 0o755);
  assert.equal(p.has("a.test.mjs"), false, "the hook");
  await run();
  p.put("node_modules/far/data.json", "[]");
  assert.equal(p.has("a.test.mjs"), true, "what is installed is told by its lock");
  p.put("kit/data.json", "[]");
  assert.equal(p.has("a.test.mjs"), false, "the package of its own");
});

test("what is kept holds names and prints, never what stands in a file, and only this person can read it", { skip: !modern }, async (t) => {
  const p = place(t, FILES);
  await go(p, ["read.test.mjs"]);
  const text = readFileSync(p.at, "utf8");
  assert.ok(text.includes("price.json") && !text.includes("secret-price") && !text.includes("41 }"));
  if (process.platform !== "win32") assert.equal(statSync(p.at).mode & 0o777, 0o600);
});

test("a test that starts a program, uses the network or changes a file that is not its own has no receipt", { skip: !modern }, async (t) => {
  const p = place(t, {
    "start.test.mjs": `${HEAD}import { execFileSync } from "node:child_process";\ntest("one", () => { execFileSync(process.execPath, ["-e", ""]); });\n`,
    "net.test.mjs": `${HEAD}import net from "node:net";\ntest("one", () => { net.isIP("1"); });\n`,
    "write.test.mjs": `${HEAD}test("one", () => writeFileSync("out.txt", "1"));\n`,
    "read.test.mjs": `${HEAD}test("one", () => { readFileSync("start.test.mjs"); });\n`,
  });
  assert.equal(await go(p, ["start.test.mjs", "net.test.mjs", "write.test.mjs", "read.test.mjs"]), 1);
  assert.deepEqual(["start", "net", "write", "read"].map((f) => p.has(`${f}.test.mjs`)), [false, false, false, true]);
});

test("the test itself sees nothing of the note taker", { skip: !modern }, async (t) => {
  const p = place(t, { "a.test.mjs": `${HEAD}import assert from "node:assert/strict";\nimport fs from "node:fs";\ntest("one", () => { assert.ok(!Object.keys(process.env).some((k) => k.startsWith("ODIN_READS")) && !process.env.NODE_OPTIONS); assert.equal(fs.readFileSync.name, "readFileSync"); assert.equal(typeof fs.realpathSync.native, "function"); assert.throws(() => fs.readFileSync("none"), { code: "ENOENT" }); });\n` });
  delete p.env.NODE_OPTIONS;
  assert.equal(await go(p, ["a.test.mjs"]), 1);
});

test("a failed run and one that did not finish leave no receipt, and take back the one there was", { skip: !modern }, async (t) => {
  const p = place(t, FILES);
  for (const bad of [{ failed: ["read.test.mjs"] }, { complete: false }]) {
    await go(p, ["read.test.mjs"]);
    assert.equal(p.has("read.test.mjs"), true);
    assert.equal(await go(p, ["read.test.mjs"], bad), 0);
    assert.equal(p.has("read.test.mjs"), false, JSON.stringify(bad));
  }
});

test("a receipt has a longest age, and one that is broken, lost or of another form is none", (t) => {
  const p = place(t, { "a.txt": "a" });
  const since = Date.now() + 1000;
  const keep = () => receipts(p.root, { env: p.env, now: () => since }).keep([{ file: "a.test.mjs", passed: { one: "p1" }, asked: [["read", join(p.root, "a.txt")]] }], since);
  keep();
  const later = (days) => ({ days: 7, now: () => since + days * 24 * 60 * 60 * 1000 });
  assert.deepEqual([1, 6.9, 7, 30].map((d) => p.has("a.test.mjs", later(d))), [true, true, false, false]);
  for (const text of ["{", "null", '{"form":0,"files":{}}', '{"form":1,"files":{"a.test.mjs":{}}}', '{"form":2,"files":{"a.test.mjs":{}}}']) {
    writeFileSync(p.at, text);
    assert.equal(p.has("a.test.mjs", later(1)), false, text);
  }
  rmSync(p.at);
  assert.equal(p.has("a.test.mjs", later(1)), false);
});

test("a file that changed while the test ran, or a question nobody knows, leaves no receipt", (t) => {
  const p = place(t, { "a.txt": "a" });
  const kept = receipts(p.root, { env: p.env });
  const one = (asked, since) => {
    kept.keep([{ file: "a.test.mjs", passed: { one: "p1" }, asked }], since);
    return p.has("a.test.mjs");
  };
  const now = Date.now();
  assert.equal(one([["read", join(p.root, "a.txt")]], now - 60000), false);
  assert.equal(one([["weigh", join(p.root, "none")]], now), false);
  assert.equal(one([["there", join(p.root, "none")]], now), true);
});

test("Vitest, Jest and pytest say nothing of which file read what, so nothing of theirs is followed", (t) => {
  const p = place(t, {});
  for (const args of [["npx", "vitest", "run"], ["npx", "jest"], ["pytest"], ["cargo", "test"], ["node", "x.mjs"]]) assert.equal(follow(args, { repo: p.root, env: p.env }), null, args.join(" "));
});

