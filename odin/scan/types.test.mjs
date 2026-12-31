import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { changeOf } from "./change.mjs";
import { foldersOf, typesReach, untouched } from "./types.mjs";

const PRICE = "export function price(n: number): number {\n  return n * 2;\n}\nexport function guess(n: number) {\n  return n * 5;\n}\n";
const REPO = { "a/price.ts": PRICE, "b/use.ts": 'import { price } from "../a/price";\nexport const x = price(1);\n', "b/far.ts": 'import { x } from "./use";\nexport const y = x;\n', "b/lone.ts": "export const z = 1;\n" };

/** The files an error of types can come up in after this change, or null for all. */
function reach(t, now, was = REPO) {
  const root = mkdtempSync(join(tmpdir(), "odin-types-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", stdio: "pipe" });
  const put = (files) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
  };
  git("init", "-q", "-b", "main");
  put(was);
  git("add", "-A");
  git("commit", "-qm", "start");
  git("checkout", "-qb", "work");
  put(now);
  const paths = git("ls-files", "-c", "-o").trim().split("\n");
  const got = typesReach(changeOf(root), { paths, text: (p) => readFileSync(join(root, p), "utf8") });
  return got && [...got].sort();
}
const ALL = ["a/price.ts", "b/far.ts", "b/use.ts"];

test("the inside of a function whose return type is written gives no error anywhere else (ODIN-1150)", (t) => {
  assert.deepEqual(reach(t, { "a/price.ts": PRICE.replace("n * 2", "n * 3") }), ["a/price.ts"]);
  assert.deepEqual(reach(t, { "a/price.ts": PRICE.replace("n * 5", "n * 6") }), ALL, "one without a written type is told by its inside");
  assert.deepEqual(reach(t, { "a/price.ts": PRICE.replace("price(n: number)", "price(n: string)") }), ALL);
  assert.deepEqual(reach(t, { "a/price.ts": `import { z } from "../b/lone";\n${PRICE}` }), ALL, "nor one of a file that takes in something else");
  assert.deepEqual(reach(t, { "b/lone.ts": "export const z = 2;\n" }), ["b/lone.ts"]);
});

test("what can say something to every file asks for every check", (t) => {
  for (const [name, text] of Object.entries({ "a/new.ts": "export {};\n", "a/x.d.ts": "declare const a: 1;\n", "a/x.json": "{}", "tsconfig.json": "{}", "a/App.vue": "<script></script>" })) assert.equal(reach(t, { [name]: text }), null, name);
  assert.equal(reach(t, { "b/lone.ts": "export const z = 2;\ndeclare global { interface Window { a: 1 } }\n" }), null);
  assert.equal(reach(t, { "s.ts": "const all = 2;\n" }, { ...REPO, "s.ts": "const all = 1;\n" }), null, "a file that takes in and gives nothing is one with all the others");
  assert.deepEqual(reach(t, { "README.md": "x", "a/x.css": "a {}" }), []);
});

test("a file that takes in something of ours that leads nowhere counts as reached", (t) => {
  assert.ok(reach(t, { "b/lone.ts": "export const z = 2;\n" }, { ...REPO, "c/odd.ts": 'import "./no-such";\nexport {};\n' }).includes("c/odd.ts"));
});

test("a component that takes in what changed counts, as does what a file says no more to all the others", (t) => {
  const use = (text) => ({ ...REPO, "c/App.vue": text });
  const now = { "b/lone.ts": "export const z = 2;\n" };
  assert.deepEqual(reach(t, now, use('<script setup lang="ts">\nimport { z } from "../b/lone";\n</script>\n')), ["b/lone.ts", "c/App.vue"]);
  assert.deepEqual(reach(t, now, use('<script lang="ts" src="../b/lone.ts"></script>\n')), ["b/lone.ts", "c/App.vue"]);
  assert.equal(reach(t, now, { ...REPO, "b/lone.ts": "export const z = 2;\ndeclare global { interface Window { a: 1 } }\n" }), null);
  assert.equal(reach(t, { "s.ts": "export interface Cart { n: 1 }\n" }, { ...REPO, "s.ts": "interface Cart { n: 1 }\n" }), null);
});

test("what a constructor gives a field without a written type is told to whoever uses the class", (t) => {
  const cart = (x) => `export class Cart {\n  x;\n  constructor() {\n    this.x = ${x};\n  }\n}\n`;
  assert.deepEqual(reach(t, { "c.ts": cart('"a"') }, { ...REPO, "c.ts": cart("1"), "d.ts": 'import { Cart } from "./c";\nexport const n = new Cart().x;\n' }), ["c.ts", "d.ts"]);
});

test("a check of types is left out only where each reached file belongs to one that stays", () => {
  const folder = (line) => ({ a: ["a"], b: ["b"], top: [""] })[line];
  assert.deepEqual(untouched(["a", "b", "lint"], new Set(["b/x.ts"]), folder), ["a"]);
  assert.deepEqual(untouched(["a", "b"], new Set(["b/x.ts", "c/y.ts"]), folder), [], "nobody would look at c");
  assert.deepEqual(untouched(["a", "top"], new Set(["b/x.ts"]), folder), ["a"]);
  assert.deepEqual(untouched(["a", "b"], null, folder), []);
  assert.deepEqual(untouched(["a", "b"], new Set(["b/x.ts"]), (line) => ({ a: ["a", "b"], b: ["b"] })[line]), [], "a reads b's files, too");
});

test("the settings of one folder can name the files of another", () => {
  const of = (files, dir) => foldersOf(dir, { paths: Object.keys(files), text: (p) => files[p] });
  assert.deepEqual(of({ "a/tsconfig.json": '{ "include": ["src", "../b/src/**/*.ts"], "files": ["../c/x.ts"] }' }, "a"), ["a", "b/src", "c/x.ts"]);
  assert.deepEqual(of({ "a/tsconfig.json": '{ "extends": "../base", "references": [{ "path": "../d" }] }', "base.json": '{ "include": ["e"] }' }, "a"), ["a", "d", "e"]);
  assert.deepEqual(of({ "a/tsconfig.json": "{ not this" }, "a"), [""], "one that cannot be read names everything");
  assert.ok(of({ "a/tsconfig.json": '{ "include": [".."] }' }, "a").includes(""));
});

test("only the inside of a function changed: the check of another folder can be stricter", (t) => {
  const was = { ...REPO, "a/tsconfig.json": "{}", "b/tsconfig.json": "{}" };
  assert.deepEqual(reach(t, { "a/price.ts": PRICE.replace("n * 2", "n * 3") }, was), ALL);
});

test("what is taken in behind a remark or in a text of its own is found", (t) => {
  for (const take of ['import(/* webpackChunkName: "z" */ "../b/lone")', "import(`../b/lone`)"]) assert.deepEqual(reach(t, { "b/lone.ts": "export const z = 2;\n" }, { ...REPO, "c/late.ts": `export const late = () => ${take};\n` }), ["b/lone.ts", "c/late.ts"], take);
});
