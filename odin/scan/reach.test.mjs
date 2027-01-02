/**
 * A change must reach the test that would notice it. Each case is a repository, a change, and a test that fails with it. The walk is the
 * server's (`map_tests.rs`: take, close, pick), written again here in short, with the map as the scanner sends it.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { changeOf } from "./change.mjs";
import { resolveRepo } from "./resolve.mjs";
import { read } from "./symbols.mjs";

const write = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    if (text === null) rmSync(join(root, name));
    else {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
  }
};
function change(t, was, now, first = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "odin-reach-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  write(root, was);
  first(root);
  git("add", "-A");
  git("commit", "-qm", "start");
  git("checkout", "-qb", "work");
  write(root, now);
  return changeOf(root, { name: "app" });
}

const bare = (name) => name.replace(/~\d+$/, "").split(/[.:]/).at(-1);
/** What a definition stands in, by its name. */
const holder = (name) => [" > ", "::", "."].map((s) => name.lastIndexOf(s)).filter((i) => i > 0).map((i) => name.slice(0, i))[0];
/** Whether a call the scanner could not tell can run this definition: `.save` what stands inside something, `@pay/src` in that folder. */
function canMean(said, from, d) {
  const [name, folder] = said.split("@");
  if (bare(name) !== bare(d.name) || [".rs", ".py", ".go"].some((x) => from.endsWith(x) !== d.path.endsWith(x))) return false;
  return (!/[.:]/.test(name) || d.kind === "method" || /::|\./.test(d.name)) && (!folder || d.path === folder || d.path.startsWith(`${folder}/`));
}
/** The tests a change reaches: whoever uses what changed, whoever may, and every definition that was not read whole. */
const reached = (c) => picked(c).map((d) => d.name);
function picked({ scan, files }) {
  const defs = new Map();
  const def = (path, name) => {
    const key = `${path}\0${name}`;
    if (!defs.has(key)) defs.set(key, { path, name, kind: "", maybe: [], cut: false, users: new Set() });
    return defs.get(key);
  };
  const put = (path, s, links) => {
    const d = def(path, s.name ?? "");
    d.kind ||= s.kind ?? "";
    d.maybe.push(...(s.maybe ?? []));
    // The server's rule: calls that are counted as unknown and not named leave it not known in full.
    d.cut ||= Boolean(s.cut) || (s.unknown > 0 && !s.maybe?.length);
    for (const [p, n] of links) def(p, n).users.add(d);
  };
  const onMap = (links) => (links ?? []).map((l) => [l.to.replace("code:app/", ""), l.name]);
  const sent = (links) => (links ?? []).map((l) => [l.path, l.name]);
  for (const i of scan.items) {
    if (!i.symbols) continue;
    put(i.path, { maybe: i.maybe, cut: i.cut, unknown: i.unknown }, onMap(i.refs));
    for (const s of i.symbols) put(i.path, s, onMap(s.links));
  }
  for (const f of files) for (const s of [{ ...f, name: "", kind: "" }, ...f.symbols]) put(f.path, s, sent(s.links));
  for (const d of [...defs.values()]) {
    if (!d.name) continue;
    def(d.path, "").users.add(d);
    // What stands in a class or a suite uses it: `cart > adds` runs what `cart` prepares.
    for (let inner = holder(d.name); inner; inner = holder(inner)) {
      const outer = defs.get(`${d.path}\0${inner}`);
      if (!outer) continue;
      outer.users.add(d);
      break;
    }
  }
  const seen = new Set();
  const add = (d) => d && seen.add(d);
  for (const f of files) for (const n of [...f.symbols.map((s) => s.name), ...(f.rest || f.read === false ? [""] : [])]) add(defs.get(`${f.path}\0${n}`));
  if (seen.size) for (const d of defs.values()) if (d.cut) add(d);
  for (const d of seen) {
    d.users.forEach(add);
    if (d.name && !["test", "suite"].includes(d.kind)) for (const x of defs.values()) if (x.maybe.some((m) => canMean(m, x.path, d))) add(x);
  }
  return [...seen].filter((d) => d.kind === "test");
}
const cases = (all) => {
  // `file`: the one test file to run. Without it, any whose name says so, where the case has one.
  for (const [name, was, now, file] of all) test(`a change reaches the test that notices it: ${name}`, (t) => {
    const got = [...new Set(picked(change(t, was, now)).map((d) => d.path))];
    if (file) return assert.deepEqual(got, [file]);
    const named = Object.keys({ ...was, ...now }).some((p) => /\.(test|spec)\./.test(p));
    assert.ok(got.some((p) => !named || /\.(test|spec)\./.test(p)), `picked ${got.join(", ") || "nothing"}`);
  });
};

const NPM = { "package.json": '{"name":"x","devDependencies":{"vitest":"4"}}' };
const js = (take, call, before = "") => `${before}import { test, expect } from "vitest";\n${take}\ntest("t", () => {\n  expect(${call}).toBe(1);\n});\n`;
const f = (n) => `export function f() {\n  return ${n};\n}\n`;
const H = 'import { test, expect } from "vitest";\nimport { f } from "./a.js";\n';
const page = (inside) => `import { name } from "./n.js";\nexport function Page({ n }) {\n  return (\n    ${inside}\n  );\n}\n`;
const PAGE = js('import { Page } from "./page.jsx";', "render(<Page n={1} />).text");
/** The same file `a` before and after, with a test of it. */
const inTest = (text) => [{ ...NPM, "a.js": f(1), "a.test.js": text }, { "a.js": f(2) }];

test("a definition nobody touched counts as changed where its call leads elsewhere now, in a file that changed too", (t) => {
  const lib = (from) => `pub mod a;\npub mod b;\npub mod c;\npub mod d;\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn t() {\n        assert_eq!(crate::a::y(), 1);\n    }\n}\n${from}`;
  const a = (x) => `use crate::b::foo;\npub fn x() -> i32 {\n    ${x}\n}\npub fn y() -> i32 {\n    foo()\n}\n`;
  const foo = (n) => `pub fn foo() -> i32 {\n    ${n}\n}\n`;
  const was = { "Cargo.toml": '[package]\nname = "x"\n', "src/lib.rs": lib(""), "src/a.rs": a(1), "src/b.rs": "pub use crate::c::foo;\n", "src/c.rs": foo(1), "src/d.rs": foo(2) };
  const c = change(t, was, { "src/a.rs": a(2), "src/b.rs": "pub use crate::d::foo;\n" });
  assert.deepEqual(c.files.find((f) => f.path === "src/a.rs").symbols.map((s) => s.name).sort(), ["x", "y"]);
  assert.deepEqual(reached(c), ["t"]);
});

test("an import that is only new does not make the whole file count as changed", (t) => {
  const was = { ...NPM, "a.js": f(1), "b.js": "export const g = () => 1;\n", "a.test.js": js('import { f } from "./a.js";', "f()") };
  const c = change(t, was, { "a.js": `import { g } from "./b.js";\n${f(1)}export const h = () => g();\n` });
  assert.deepEqual([c.files[0].rest, c.files[0].symbols.map((s) => s.name)], [undefined, ["h"]]);
});

// Many more, one a line: [name, files before, files after]. They stand beside the plugin, which is sent without them.
cases(JSON.parse(readFileSync(new URL("../../test/reach-cases.json", import.meta.url), "utf8")));

test("what a change does not touch is not picked", (t) => {
  assert.deepEqual(reached(change(t, { ...NPM, "a.js": f(1), "b.js": f(1), "a.test.js": js('import { f } from "./a.js";', "f()") }, { "b.js": f(2) })), []);
});

cases([
  ["a function", ...inTest(js('import { f } from "./a.js";', "f()"))],
  ["a re-export that leads to another definition", { ...NPM, "v1.js": "export const p1 = () => 1;\n", "v2.js": "export const p2 = () => 2;\n", "index.js": 'export { p1 as price } from "./v1.js";\n', "a.test.js": js('import { price } from "./index.js";', "price()") }, { "index.js": 'export { p2 as price } from "./v2.js";\n' }],
  ["export * of another file", { ...NPM, "v1.js": "export const price = () => 1;\n", "v2.js": "export const price = () => 2;\n", "index.js": 'export * from "./v1.js";\n', "a.test.js": js('import { price } from "./index.js";', "price()") }, { "index.js": 'export * from "./v2.js";\n' }],
  ["what a re-exporting file loads for its effect", { ...NPM, "v1.js": "export const price = () => globalThis.r;\n", "rates.js": "globalThis.r = 1;\n", "index.js": 'import "./rates.js";\nexport { price } from "./v1.js";\n', "a.test.js": js('import { price } from "./index.js";', "price()") }, { "rates.js": "globalThis.r = 2;\n" }],
  ["the order of two imports made for their effect", { ...NPM, "x.js": "globalThis.r = 1;\n", "y.js": "globalThis.r = 2;\n", "a.js": 'import "./x.js";\nimport "./y.js";\nexport const f = () => globalThis.r;\n', "a.test.js": js('import { f } from "./a.js";', "f()") }, { "a.js": 'import "./y.js";\nimport "./x.js";\nexport const f = () => globalThis.r;\n' }],
  ["a new file that takes another's place", { ...NPM, "a/index.js": f(1), "a.test.js": js('import { f } from "./a";', "f()") }, { "a.js": f(2) }],
  ["text in JSX behind //", { ...NPM, "n.js": "", "page.jsx": page("<p>See https://a.example/docs</p>"), "a.test.jsx": PAGE }, { "page.jsx": page("<p>See https://b.example/help</p>") }],
  ["a space in JSX", { ...NPM, "n.js": "", "page.jsx": page("<p>Total:{n}</p>"), "a.test.jsx": PAGE }, { "page.jsx": page("<p>Total: {n}</p>") }],
  ["a call between two apostrophes of JSX", { ...NPM, "n.js": "export const name = () => 1;\n", "page.jsx": page("<p>Don't worry, {name()} won't change</p>"), "a.test.jsx": PAGE }, { "n.js": "export const name = () => 2;\n" }],
  ["a comment the test tool obeys", { ...NPM, "a.js": f(1), "a.test.js": js('import { f } from "./a.js";', "f()", "// @vitest-environment jsdom\n") }, { "a.test.js": js('import { f } from "./a.js";', "f()", "// @vitest-environment node\n") }],
  ["return at the end of a line", { ...NPM, "a.js": "export function f() {\n  return\n  1;\n}\n", "a.test.js": js('import { f } from "./a.js";', "f()") }, { "a.js": "export function f() {\n  return 1;\n}\n" }],
  ["a path alias of tsconfig.json", { ...NPM, "tsconfig.json": '{\n  // where @app is\n  "compilerOptions": { "paths": { "@app/*": ["./src/*"], } }\n}\n', "src/a.ts": f(1), "src/a.test.ts": js('import { f } from "@app/a";', "f()") }, { "src/a.ts": f(2) }],
  ["$lib", { ...NPM, "src/lib/a.ts": f(1), "src/a.test.ts": js('import { f } from "$lib/a";', "f()") }, { "src/lib/a.ts": f(2) }],
  ["a package of the same workspace", { ...NPM, "packages/pay/package.json": '{"name":"@shop/pay","main":"dist/index.js"}', "packages/pay/src/index.ts": f(1), "packages/web/package.json": '{"name":"@shop/web","dependencies":{"@shop/pay":"workspace:*"}}', "packages/web/src/a.test.ts": js('import { f } from "@shop/pay";', "f()") }, { "packages/pay/src/index.ts": f(2) }],
  ["an own name that leads nowhere", { ...NPM, "tsconfig.json": '{"compilerOptions":{"paths":{"@gen/*":["gen/*"]}}}', "src/a.ts": f(1), "src/a.test.ts": js('import { f } from "@gen/a";', "f()") }, { "src/a.ts": f(2) }],
  [".mts asked for as .mjs", { ...NPM, "a.mts": f(1), "a.test.mts": js('import { f } from "./a.mjs";', "f()") }, { "a.mts": f(2) }],
  ["a namespace", { ...NPM, "a.ts": "export namespace Money {\n  export function add() {\n    return 1;\n  }\n}\n", "a.test.ts": js('import { Money } from "./a";', "Money.add()") }, { "a.ts": "export namespace Money {\n  export function add() {\n    return 2;\n  }\n}\n" }],
  ["a worker named by its URL", { ...NPM, "w.js": "export const x = 1;\n", "a.js": 'export const f = () => new Worker(new URL("./w.js", import.meta.url));\n', "a.test.js": js('import { f } from "./a.js";', "f()") }, { "w.js": "export const x = 2;\n" }],
  ["what the file run before every test takes in", { ...NPM, "src/setupTests.js": 'import "./fill.js";\n', "src/fill.js": "globalThis.r = 1;\n", "src/a.test.js": js("", "globalThis.r") }, { "src/fill.js": "globalThis.r = 2;\n" }],
  ["a file the tool's settings run before every test", { ...NPM, "vitest.config.js": 'export default { test: { setupFiles: ["./test/begin.js"] } };\n', "test/begin.js": 'import "../src/fill.js";\n', "src/fill.js": "globalThis.r = 1;\n", "src/a.test.js": js("", "globalThis.r") }, { "src/fill.js": "globalThis.r = 2;\n" }],
  ["a title made while running", ...inTest(`${H}for (const n of [1, 2]) {\n  test(\`f is \${n}\`, () => {\n    expect(f()).toBe(n);\n  });\n}\n`)],
  ["a title from a variable", ...inTest(`${H}for (const c of CASES) {\n  test(c.name, () => {\n    expect(f()).toBe(c.n);\n  });\n}\n`)],
  ["a table", ...inTest(`${H}test.each\`\n  a | b\n  \${1} | \${2}\n\`("f $a", ({ a }) => {\n  expect(f()).toBe(a);\n});\n`)],
  ["a test for some machines", ...inTest(`${H}test.skipIf(process.platform === "win32")("f", () => {\n  expect(f()).toBe(1);\n});\n`)],
  ["a test by another name", ...inTest('import { test as check } from "vitest";\nimport { f } from "./a.js";\ncheck("f", () => {\n  f();\n});\n')],
  ["a test tool of the project's own", ...inTest('import { base } from "./base.js";\nimport { f } from "./a.js";\nconst it = base.extend({ n: 1 });\nit("f", () => {\n  f();\n});\n')],
  ["a file whose tests are made in a way that is not read", ...inTest('import { f } from "./a.js";\nimport { suite } from "./mine.js";\nsuite.add(() => f());\n')],
]);

/** A class of `a.ts` and what a test does with it; the change is inside `go`, whatever way it is run. */
const inClass = (name, text, does) => [name, { ...NPM, "a.ts": text, "a.test.ts": js('import { Cart, use } from "./a";', does) }, { "a.ts": text.replace("return 1;", "return 2;") }];
cases([
  inClass("a private method", "export class Cart {\n  #go() {\n    return 1;\n  }\n  run() {\n    return this.#go();\n  }\n}\n", "new Cart().run()"),
  inClass("a private static method", "export class Cart {\n  static #go() {\n    return 1;\n  }\n  static run() {\n    return Cart.#go();\n  }\n}\n", "Cart.run()"),
  inClass("a getter", "export class Cart {\n  get go() {\n    return 1;\n  }\n}\n", "new Cart().go"),
  inClass("a getter read by its own class", "export class Cart {\n  get go() {\n    return 1;\n  }\n  run() {\n    return this.go + 1;\n  }\n}\n", "new Cart().run()"),
  inClass("a method handed on", "export class Cart {\n  go() {\n    return 1;\n  }\n  run() {\n    return [1].map(this.go);\n  }\n}\n", "new Cart().run()"),
  inClass("a method bound", "export class Cart {\n  go() {\n    return 1;\n  }\n  run() {\n    return this.go.bind(this);\n  }\n}\n", "new Cart().run()()"),
  inClass("a method of a value handed on", "export class Cart {\n  go() {\n    return 1;\n  }\n}\nexport const use = (c) => [1].map(c.go);\n", "use(new Cart())"),
  inClass("a method taken out of a value", "export class Cart {\n  go() {\n    return 1;\n  }\n}\nexport function use(c) {\n  const { go } = c;\n  return go();\n}\n", "use(new Cart())"),
  inClass("a method taken out of a parameter", "export class Cart {\n  go() {\n    return 1;\n  }\n}\nexport const use = ({ go }) => go();\n", "use(new Cart())"),
  inClass("a call that is said to be there", "export class Cart {\n  go?() {\n    return 1;\n  }\n}\nexport const use = (c: Cart) => c.go!();\n", "use(new Cart())"),
  inClass("the constructor of what a class extends", "class Base {\n  n: number;\n  constructor() {\n    this.n = go();\n  }\n}\nfunction go() {\n  return 1;\n}\nexport class Cart extends Base {\n  constructor() {\n    super();\n  }\n}\n", "new Cart().n"),
  ["an entry a package builds from a folder further down", { ...NPM, "sdk/package.json": '{"name":"@shop/sdk","exports":{"./define":{"import":"./dist/define/index.mjs"}}}', "sdk/src/kit/define/index.ts": f(1), "sdk/src/kit/other/index.ts": f(3), "a.test.ts": js('import { f } from "@shop/sdk/define";', "f()") }, { "sdk/src/kit/define/index.ts": f(2) }],
]);

test("a test of a file called setup runs before no other test (ODIN-1168)", (t) => {
  const own = 'import { test, expect } from "vitest";\nimport { begin } from "./setup";\ntest("begins", () => {\n  expect(begin()).toBe(1);\n});\n';
  const other = 'import { test, expect } from "vitest";\ntest("adds", () => {\n  expect(1 + 1).toBe(2);\n});\n';
  const files = { "package.json": '{"devDependencies":{"vitest":"4"}}', "src/setup.ts": "export function begin() {\n  return 1;\n}\n", "src/setup.test.ts": own, "src/a.test.ts": other };
  const c = change(t, files, { "src/setup.ts": "export function begin() {\n  return 2;\n}\n" });
  assert.deepEqual(reached(c), ["begins"]);
});

test("a method or a function that is only called like taking in a module leaves nothing unknown", (t) => {
  const was = { ...NPM, "a.ts": "export class Files {\n  async import(file: string): Promise<void> {}\n}\nexport const run = (f) => f.import(name);\n", "b.ts": 'const require = (field: string, v: unknown) => v;\nexport const g = () => require("email", 1);\n', "c.js": 'import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);\nexport const h = (n) => require(n);\n' };
  const { scan } = change(t, was, { "z.js": "export const z = 1;\n" });
  const cut = scan.items.filter((i) => i.symbols && (i.cut || i.symbols.some((s) => s.cut))).map((i) => i.path);
  assert.deepEqual(cut, ["c.js"]);
});

test("what stands behind a folder that is a link is not known, and the file that takes it in says so", (t) => {
  const was = { ...NPM, "real/a.js": f(1), "a.test.js": js('import { f } from "./linked/a.js";', "f()") };
  const c = change(t, was, { "z.js": "export const z = 1;\n" }, (root) => symlinkSync("real", join(root, "linked")));
  assert.ok(c.scan.items.some((i) => i.path === "a.test.js" && (i.cut || i.symbols.some((s) => s.cut))));
});

test("text that looks like elements of JSX, without an end, is read in time", () => {
  for (const [name, text] of [["open", "<a>{".repeat(4000)], ["generics", "const a = <T,>(x) => f<".repeat(3000)], ["signs", "a < b && ".repeat(20000)]]) {
    // The work it takes, not the time that passes: other programs may keep the machine busy.
    const from = process.cpuUsage();
    read("a.tsx", `${text}\nexport const f = () => 1;\n`);
    assert.ok(process.cpuUsage(from).user < 10_000_000, name);
  }
});

const RUST = { "Cargo.toml": '[package]\nname = "pay"\nversion = "0.1.0"\nedition = "2021"\n' };
const one = (n) => `pub fn setup() -> u8 {\n    ${n}\n}\n`;
const IT = "#[test]\nfn t() {\n    assert_eq!(common::setup(), 1);\n}\n";
/** `was` and then the file that holds `setup`, which changes. */
const placed = (name, was, file) => [name, { ...RUST, "src/lib.rs": "", ...was, [file]: one(1) }, { [file]: one(2) }];
cases([
  placed("a helper of two test programs", { "tests/a.rs": `mod common;\n${IT}`, "tests/b.rs": `mod common;\n${IT}` }, "tests/common/mod.rs"),
  placed("a helper named by the crate it is in", { "tests/a.rs": `mod common;\nmod more;\n${IT.replace("common::setup", "more::again")}`, "tests/more.rs": "pub fn again() -> u8 {\n    crate::common::setup()\n}\n" }, "tests/common/mod.rs"),
  placed("a test program in a folder", { "tests/it/main.rs": `mod common;\nmod cases;\n`, "tests/it/cases.rs": `use crate::common;\n${IT}` }, "tests/it/common.rs"),
  placed("a program in a folder of src/bin", { "src/bin/pay/main.rs": `mod common;\nfn main() {}\n${IT}` }, "src/bin/pay/common.rs"),
  placed("#[path]", { "src/lib.rs": `#[path = "odd/place.rs"]\nmod common;\n${IT}` }, "src/odd/place.rs"),
  placed("#[path] for one system", { "src/lib.rs": `#[cfg_attr(unix, path = "unix.rs")]\nmod common;\n${IT}`, "src/common.rs": one(1) }, "src/unix.rs"),
  placed("include!", { "src/lib.rs": `mod common {\n    include!("inc.rs");\n}\n${IT}` }, "src/inc.rs"),
  placed("a file the manifest names", { "Cargo.toml": `${RUST["Cargo.toml"]}[lib]\npath = "lib/entry.rs"\n`, "lib/entry.rs": `mod common;\n${IT}` }, "lib/common.rs"),
  placed("a module git does not hold", { "src/lib.rs": `pub mod common;\nmod gen;\n#[test]\nfn t() {\n    assert_eq!(gen::go(), 1);\n}\n` }, "src/common.rs"),
]);
const rust = (name, lib, use, body, from, to) => [name, { ...RUST, "src/lib.rs": lib, "tests/t.rs": `use pay::${use};\n#[test]\nfn t() {\n    ${body}\n}\n` }, { "src/lib.rs": lib.replace(from, to) }];
const MONEY = "pub struct Money(pub u8);\n";
const tests = (name, text) => [name, { ...RUST, "src/lib.rs": "pub fn f(n: u8) -> u8 {\n    n + 1\n}\n", "tests/t.rs": `use pay::f;\n${text}` }, { "src/lib.rs": "pub fn f(n: u8) -> u8 {\n    n + 2\n}\n" }];

cases([
  rust("Display by to_string", `${MONEY}impl std::fmt::Display for Money {\n    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {\n        write!(f, "a{}", self.0)\n    }\n}\n`, "Money", 'assert_eq!(Money(1).to_string(), "a1");', '"a{}"', '"b{}"'),
  rust("an operator", `${MONEY}impl std::ops::Add for Money {\n    type Output = Money;\n    fn add(self, o: Money) -> Money {\n        Money(self.0 + o.0)\n    }\n}\n`, "Money", "assert_eq!((Money(1) + Money(2)).0, 3);", "self.0 + o.0", "self.0 - o.0"),
  rust("From by into", `${MONEY}impl From<u8> for Money {\n    fn from(n: u8) -> Money {\n        Money(n)\n    }\n}\n`, "Money", "let m: Money = 3.into();\n    assert_eq!(m.0, 3);", "Money(n)\n", "Money(n + 1)\n"),
  rust("FromStr by parse", `${MONEY}impl std::str::FromStr for Money {\n    type Err = ();\n    fn from_str(s: &str) -> Result<Money, ()> {\n        Ok(Money(1))\n    }\n}\n`, "Money", 'let m: Money = "3".parse().unwrap();\n    assert_eq!(m.0, 1);', "Ok(Money(1))", "Ok(Money(2))"),
  rust("Default", "pub struct Conf { pub n: u8 }\nimpl Default for Conf {\n    fn default() -> Self {\n        Conf { n: 1 }\n    }\n}\npub fn conf() -> u8 {\n    let c: Conf = Default::default();\n    c.n\n}\n", "conf", "assert_eq!(conf(), 1);", "n: 1", "n: 2"),
  rust("Drop", `${MONEY}impl Drop for Money {\n    fn drop(&mut self) {\n        println!("a");\n    }\n}\n`, "Money", "let _m = Money(1);", '"a"', '"b"'),
  rust("a loop over an own iterator", "pub struct Up(pub u8);\nimpl Iterator for Up {\n    type Item = u8;\n    fn next(&mut self) -> Option<u8> {\n        self.0 += 1;\n        if self.0 > 3 { None } else { Some(self.0) }\n    }\n}\n", "Up", "for n in Up(0) { assert!(n < 4); }", "> 3", "> 4"),
  rust("an own trait on a type of the language", 'pub trait Slug {\n    fn slug(&self) -> String;\n}\nimpl Slug for str {\n    fn slug(&self) -> String {\n        self.replace(\' \', "-")\n    }\n}\npub fn page(title: &str) -> String {\n    title.slug()\n}\n', "page", 'assert_eq!(page("a b"), "a-b");', '"-")', '"_")'),
  rust("a function in a table", "fn short(s: &str) -> bool {\n    s.len() < 3\n}\nconst RULES: &[fn(&str) -> bool] = &[short];\npub fn odd(s: &str) -> bool {\n    RULES.iter().any(|r| r(s))\n}\n", "odd", 'assert!(odd("ab"));', "< 3", "< 2"),
  rust("a function in a field", "fn twice(n: u8) -> u8 {\n    n * 2\n}\npub struct Rule { pub run: fn(u8) -> u8 }\npub fn rule() -> Rule {\n    Rule { run: twice }\n}\n", "rule", "assert_eq!((rule().run)(2), 4);", "n * 2", "n * 3"),
  rust("a macro of the library", "macro_rules! price {\n    ($n:expr) => { $n * 2 };\n}\npub fn f() -> u8 {\n    price!(2)\n}\n", "f", "assert_eq!(f(), 4);", "$n * 2", "$n * 3"),
  rust("a function an attribute names", 'use serde::Deserialize;\nfn rate() -> u8 {\n    1\n}\n#[derive(Deserialize)]\npub struct Conf {\n    #[serde(default = "rate")]\n    pub rate: u8,\n}\n', "Conf", 'let c: Conf = serde_json::from_str("{}").unwrap();\n    assert_eq!(c.rate, 1);', "    1\n", "    2\n"),
  rust("a constant named inside a text", 'const MAX: u8 = 1;\npub fn f() -> String {\n    format!("at most {MAX:>4}")\n}\n', "f", 'assert_eq!(f(), "at most    1");', "u8 = 1", "u8 = 2"),
  rust("a name that is a word of the language", `${MONEY}impl Money {\n    pub fn r#type(&self) -> u8 {\n        1\n    }\n}\n`, "Money", "assert_eq!(Money(1).r#type(), 1);", "        1\n", "        2\n"),
  rust("a raw string","pub fn f() -> &'static str {\n    \"a\\tb\"\n}\n", "f", "assert_eq!(f().len(), 3);", '"a\\tb"', 'r"a\\tb"'),
  tests("rstest", "use rstest::rstest;\n#[rstest]\n#[case(1, 2)]\nfn adds(#[case] a: u8, #[case] b: u8) {\n    assert_eq!(f(a), b);\n}\n"),
  tests("a test of a runtime with settings", '#[tokio::test(flavor = "multi_thread")]\nasync fn adds() {\n    assert_eq!(f(1), 2);\n}\n'),
  tests("proptest", "use proptest::prelude::*;\nproptest! {\n    #[test]\n    fn grows(n in 0u8..100) {\n        prop_assert!(f(n) > n);\n    }\n}\n"),
  tests("quickcheck", "quickcheck::quickcheck! {\n    fn grows(n: u8) -> bool {\n        f(n) > n\n    }\n}\n"),
  tests("tests an own macro makes", "macro_rules! adds {\n    ($n:ident, $a:expr) => {\n        #[test]\n        fn $n() {\n            assert_eq!(f($a), $a + 1);\n        }\n    };\n}\nadds!(one, 1);\n"),
]);

test("a question that would take too long is given up, and who asked is picked for any change", () => {
  // Each module takes in all the others: every name can be anywhere, over ever longer ways.
  const names = Array.from({ length: 30 }, (_, i) => `m${i}`);
  const files = { "src/lib.rs": names.map((m) => `mod ${m};\npub use ${m}::*;\n`).join("") };
  for (const m of names) files[`src/${m}.rs`] = `${names.filter((n) => n !== m).map((n) => `pub use super::${n}::*;\n`).join("")}use far::*;\npub fn f_${m}() -> u8 {\n    nowhere_${m}()\n}\n`;
  const started = process.cpuUsage();
  const { files: out } = resolveRepo(new Map(Object.entries(files).map(([p, text]) => [p, read(p, text)])), { manifests: { "Cargo.toml": '[package]\nname = "pay"\nversion = "0.1.0"\n' } });
  assert.ok(process.cpuUsage(started).user < 20e6, "it ends");
  assert.deepEqual(names.filter((m) => !out.get(`src/${m}.rs`).symbols[0].cut), []);
});
