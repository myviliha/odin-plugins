import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newFunctions } from "./adds.mjs";
import { changed } from "./gate.mjs";

const NOW = "export function charge(n) {\n  return n;\n}\n";
const adds = (tool, input, now = NOW) => newFunctions(tool, input, () => now);

test("an edit's new functions are named, by name only; what the file has already is not new", () => {
  const both = `${NOW}export const chargeCard = (n) => charge(n);\n`;
  assert.deepEqual(adds("Edit", { file_path: "/w/pay.ts", old_string: NOW, new_string: both }), ["chargeCard"]);
  assert.deepEqual(adds("Write", { file_path: "/w/pay.ts", content: both }), ["chargeCard"]);
  assert.deepEqual(adds("MultiEdit", { file_path: "/w/pay.rs", edits: [{ old_string: "", new_string: "fn a_one() {}\n" }, { old_string: "", new_string: "impl Pay {\n    fn b_two(&self) {}\n}\n" }] }, ""), ["a_one", "b_two"]);
  assert.equal(adds("Edit", { file_path: "/w/pay.ts", old_string: "return n", new_string: "return n + 1" }), null);
  assert.equal(newFunctions("Write", { file_path: "/w/new.py", content: "def pay_bill():\n    pass\n" }, () => { throw new Error("not there"); })[0], "pay_bill");
});

test("tests, other files and other tools say nothing, and a long list is cut", () => {
  const input = (file_path) => ({ file_path, content: "export function a() {}\n" });
  for (const path of ["/w/pay.test.ts", "/w/tests/pay.ts", "/w/README.md"]) assert.equal(adds("Write", input(path), ""), null, path);
  assert.equal(adds("Read", input("/w/a.ts"), ""), null);
  assert.equal(adds("Write", { file_path: "/w/a.ts", content: Array.from({ length: 9 }, (_, i) => `export function f${i}() {}\n`).join("") }, "").length, 5);
});

test("a very long edit or file is not read, and a Windows path to a test is one", () => {
  const pad = (n) => `// ${"x".repeat(n)}\n`;
  const edits = Array.from({ length: 4 }, (_, i) => ({ old_string: "", new_string: `export function f${i}() {}\n${pad(20_000)}` }));
  assert.equal(adds("MultiEdit", { file_path: "/w/a.ts", edits }, ""), null);
  assert.deepEqual(adds("MultiEdit", { file_path: "/w/a.ts", edits: edits.slice(0, 2) }, ""), ["f0", "f1"]);
  assert.equal(adds("Edit", { file_path: "/w/a.ts", old_string: "", new_string: "export function g() {}\n" }, pad(200_001)), null);
  assert.equal(adds("Write", { file_path: "C:\\w\\tests\\pay.ts", content: "export function g() {}\n" }, ""), null);
});

test("a link, a pipe or a folder in the file's place is not opened", { skip: process.platform === "win32" }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "odin-adds-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "real.ts"), NOW);
  symlinkSync(join(dir, "real.ts"), join(dir, "link.ts"));
  execFileSync("mkfifo", [join(dir, "pipe.ts")]);
  mkdirSync(join(dir, "folder.ts"));
  const input = (name) => ({ file_path: join(dir, name), old_string: "", new_string: "export function g() {}\n" });
  for (const name of ["link.ts", "pipe.ts", "folder.ts"]) assert.equal(newFunctions("Edit", input(name)), null, name);
  assert.deepEqual(newFunctions("Edit", input("real.ts")), ["g"]);
});

test("a path that cannot be looked at says nothing, and the gate still asks", () => {
  for (const name of [`${"x".repeat(300)}.ts`, "a\0b.ts"]) assert.equal(newFunctions("Write", { file_path: join(tmpdir(), name), content: "export function g() {}\n" }), null);
});

test("the longest file it reads is read at once, whatever it holds", () => {
  for (const [path, line] of [["/w/a.py", (i) => `X${i} = 1\n`], ["/w/a.py", (i) => `def f${i}(a):\n    return a\n\n`], ["/w/a.rs", (i) => `pub fn f${i}(a: u8) -> u8 {\n    a\n}\n`], ["/w/a.ts", (i) => `x${i}${".y".repeat(50)}.z();\n`]]) {
    let text = "";
    for (let i = 0; text.length < 199_000; i++) text += line(i);
    const from = process.cpuUsage();
    adds("Edit", { file_path: path, old_string: "", new_string: path.endsWith("py") ? "def g():\n    pass\n" : path.endsWith("rs") ? "fn g() {}\n" : "function g() {}\n" }, text);
    assert.ok(process.cpuUsage(from).user < 2_000_000, path);
  }
});

test("only the names leave with the question", () => {
  const sent = changed({ tool_name: "Edit", tool_input: { file_path: "/w/pay.ts", old_string: "", new_string: "export function chargeCard(secretRate) { return 7; }\n" } }, () => NOW, () => true);
  assert.deepEqual(sent, { new_functions: ["chargeCard"] });
});
