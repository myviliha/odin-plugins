import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveRepo } from "./resolve.mjs";
import { read } from "./symbols.mjs";

const repo = (files, manifests) => resolveRepo(new Map(Object.entries(files).map(([p, text]) => [p, read(p, text)])), { manifests });
const sym = (r, path, name) => r.files.get(path).symbols.find((s) => s.name === name);
const links = (r, path, name) => sym(r, path, name).links.map((l) => `${l.kind} ${l.path}#${l.name} ${l.sure}`);

test("TypeScript: an import is certain, a written receiver type inferred, a lone method name guessed, a callback a value", () => {
  const r = repo({
    "a.ts": "export function helper() {}\nexport class Store { find() {} flushAll() {} }\n",
    "b.ts": 'import { helper, Store } from "./a";\nexport function run(s: Store, other: any, done: () => void) {\n  helper();\n  s.find();\n  other.flushAll();\n  done();\n  console.log(1);\n}\n',
  });
  assert.deepEqual(links(r, "b.ts", "run"), ["uses a.ts#Store certain", "calls a.ts#helper certain", "calls a.ts#Store.find inferred", "calls a.ts#Store.flushAll guessed"]);
  // What `done` runs is linked where it is handed over, so the call itself leaves nothing open.
  assert.deepEqual([sym(r, "b.ts", "run").unknown, r.counts.value], [0, 1]);
});

test("a name that is local in one block still links the definition of that name", () => {
  const r = repo({
    "a.ts": "export function price() {}\n",
    "b.ts": 'import { price } from "./a";\nexport function total(items: any[]) {\n  const list = items.map((price) => price.n);\n  return price(list);\n}\n',
    "src/lib.rs": "fn price(n: u8) -> u8 {\n    n\n}\nfn total(l: &[u8]) -> u8 {\n    l.iter().map(|price| *price).sum::<u8>() + price(1)\n}\n",
  });
  assert.deepEqual(links(r, "b.ts", "total").filter((l) => l.includes("#price")), ["calls a.ts#price guessed"]);
  assert.ok(links(r, "src/lib.rs", "total").includes("calls src/lib.rs#price guessed"));
});

test("Rust: modules that take in each other are read in time, and one `*` can begin with what another brings", { timeout: 60_000 }, () => {
  const each = (make) => Array.from({ length: 9 }, (_, i) => make(i)).join("");
  const ring = { "src/lib.rs": `${each((i) => `pub mod m${i};\npub use m${i}::*;\n`)}pub fn go() {\n    f8();\n    foo();\n}\n` };
  for (let i = 0; i < 9; i++) ring[`src/m${i}.rs`] = `${each((j) => (j === i ? "" : `pub use super::m${j}::*;\n`))}${each((j) => `use far${j}::*;\n`)}use super::*;\npub fn f${i}() {\n    foo();\n    Vec2::new();\n}\n`;
  const began = process.cpuUsage().user;
  const r = repo(ring, { "Cargo.toml": '[package]\nname = "ring"\n' });
  // It took minutes when each question was asked anew.
  assert.ok(process.cpuUsage().user - began < 10_000_000, `${process.cpuUsage().user - began}`);
  assert.deepEqual(links(r, "src/lib.rs", "go").filter((l) => l.includes("#f8")), ["calls src/m8.rs#f8 certain"]);
  const two = repo({ "src/lib.rs": "mod a;\nuse a::*;\nuse b::*;\nfn go() {\n    fee();\n}\n", "src/a.rs": "pub mod b;\n", "src/a/b.rs": "pub fn fee() {}\n" }, { "Cargo.toml": '[package]\nname = "two"\n' });
  assert.deepEqual(links(two, "src/lib.rs", "go").filter((l) => l.includes("#fee")), ["calls src/a/b.rs#fee certain"]);
});

test("JavaScript: a folder taken in that stands for no file is not known; the address of one takes in nothing", () => {
  const r = repo({
    "lib/f.js": "export const f = 1;\n",
    "t/a.js": 'export function takes() {\n  return require("../lib");\n}\nexport function names() {\n  return [new URL("../lib", import.meta.url), new URL("..", import.meta.url)];\n}\nexport function none() {\n  return require("../gone");\n}\n',
  });
  assert.deepEqual(["takes", "names", "none"].map((n) => Boolean(sym(r, "t/a.js", n).cut)), [true, false, false]);
});

test("TypeScript: a re-export is followed, and a name declared inside a function leads nowhere else", () => {
  const r = repo({
    "lib/a.ts": "export const go = () => 1;\n",
    "lib/index.ts": 'export * from "./a";\n',
    "b.ts": 'import { go } from "./lib";\nexport function f() { const go2 = () => go(); go2(); }\n',
  });
  assert.deepEqual(links(r, "b.ts", "f"), ["calls lib/a.ts#go certain"]);
  assert.equal(sym(r, "b.ts", "f").unknown, 0);
});

test("Rust: module paths, use, pub use, Self and self are certain; a field's written type is inferred", () => {
  const r = repo(
    {
      "c/src/lib.rs": "mod db;\npub use db::open;\nfn top() { crate::open(); db::Pool::new(); }\n",
      "c/src/db.rs": "pub fn open() {}\npub struct Pool;\nimpl Pool { pub fn new() -> Self { Self::check(); Pool }\n fn check() {} pub fn ping(&self) { self.pong(); }\n fn pong(&self) {} }\nstruct App { pool: Pool }\nimpl App { fn run(&self) { self.pool.ping(); } }\n",
    },
    { "c/Cargo.toml": '[package]\nname = "my-c"\n' },
  );
  assert.deepEqual(links(r, "c/src/lib.rs", "top"), ["calls c/src/db.rs#open certain", "uses c/src/db.rs#Pool certain", "calls c/src/db.rs#Pool::new certain"]);
  assert.deepEqual(links(r, "c/src/db.rs", "Pool::ping"), ["calls c/src/db.rs#Pool::pong certain"]);
  assert.deepEqual(links(r, "c/src/db.rs", "App::run"), ["calls c/src/db.rs#Pool::ping inferred"]);
});

test("Rust: a pattern's own name is not a local, so Some and Ok are never unknown", () => {
  const r = repo({ "src/lib.rs": "fn f(x: Option<u8>) -> Result<u8, ()> { if let Some(v) = x { return Ok(v); } Err(()) }\n" });
  assert.equal(sym(r, "src/lib.rs", "f").unknown, 0);
});

test("Python: imports and self are certain, a test case is a symbol", () => {
  const r = repo({
    "a.py": 'def helper():\n    """Adds one."""\n    return 1\n',
    "test_a.py": "from a import helper\n\nclass TestIt:\n    def test_one(self):\n        self.check()\n        helper()\n    def check(self):\n        pass\n",
  });
  assert.equal(sym(r, "a.py", "helper").doc, "Adds one.");
  assert.equal(sym(r, "test_a.py", "TestIt.test_one").kind, "test");
  assert.deepEqual(links(r, "test_a.py", "TestIt.test_one"), ["calls test_a.py#TestIt.check certain", "calls a.py#helper certain"]);
});

test("tests and suites of JavaScript are symbols, and a member called test is none", () => {
  const s = read("x.test.ts", 'describe("sum", () => { it("adds", () => { /re/.test("a"); }); });\n').symbols;
  assert.deepEqual(s.map((x) => `${x.kind} ${x.name}`), ["suite sum", "test sum > adds"]);
});

test("a file's own word for a test gives its title to those written with it", () => {
  const s = read("x.test.ts", 'for (const a of AGENTS) {\n  const it = (name, fn) => test(`${a.id}: ${name}`, fn);\n  it("reads", () => {});\n  it("writes", () => {});\n}\ntest("alone", () => {});\n').symbols;
  assert.deepEqual(s.filter((x) => x.kind === "test").map((x) => x.name), ["${...}: reads", "${...}: writes", "alone"]);
});

test("no body, value, default or key leaves in what is read", () => {
  const key = `ghp_${"a1".repeat(20)}`;
  const text = `/** Token ${key} */\nexport function f(x = "DEFAULT-SECRET-VALUE") { const y = "BODY-VALUE"; return y; }\nexport const C = "CONSTANT-VALUE";\n`;
  const sent = JSON.stringify(read("a.ts", text).symbols);
  for (const v of [key, "DEFAULT-SECRET-VALUE", "BODY-VALUE", "CONSTANT-VALUE"]) assert.ok(!sent.includes(v), v);
});

test("the hash changes with the code and not with a comment or its layout", () => {
  const h = (t) => read("a.ts", t).symbols[0].hash;
  assert.equal(h("function f() { return 1; }"), h("// new\nfunction f() {\n  return 1; // one\n}"));
  assert.notEqual(h("function f() { return 1; }"), h("function f() { return 2; }"));
});

test("Rust: a receiver is typed by what a function returns, a library's value is never linked, and a one-word name is not guessed", () => {
  const r = repo(
    {
      "c/src/lib.rs": "mod db;\nuse crate::db::{Pool, open};\nuse reqwest::Client;\npub fn run(rows: Vec<u8>, o: Value, wait: Box<dyn Fn()>) {\n  let p = open().unwrap();\n  p.ping();\n  o[\"a\"].as_str();\n  let c = Client::new();\n  c.ping();\n  rows.iter().ping();\n  if false || missing() {}\n  wait();\n  thing().header();\n  thing().flush_all();\n}\n",
      "c/src/db.rs": "pub struct Pool;\nimpl Pool {\n  pub fn ping(&self) {}\n  pub fn as_str(&self) {}\n  pub fn header(&self) {}\n  pub fn flush_all(&self) {}\n}\npub fn open() -> Result<Pool, ()> { Ok(Pool) }\n",
    },
    { "c/Cargo.toml": '[package]\nname = "c"\n' },
  );
  const calls = links(r, "c/src/lib.rs", "run").filter((l) => l.startsWith("calls"));
  assert.deepEqual(calls, ["calls c/src/db.rs#open certain", "calls c/src/db.rs#Pool::ping inferred", "calls c/src/db.rs#Pool::flush_all guessed"]);
  assert.equal(r.counts.value, 1);
  // `header` is one word: left unknown rather than guessed. So is `c.ping()`: a library's type can hold one of ours, as `Arc` does.
  assert.equal(r.counts.unknown, 2);
});

test("Rust: a name that stands for one thing on each system is all of them", () => {
  const toml = { "Cargo.toml": '[package]\nname = "x"\n' };
  const term = "pub struct Term;\nimpl Term {\n    pub fn open() -> Self { Term }\n    pub fn go(&self) {}\n}\n";
  const all = (files, name = "run") => links(repo(files, toml), "src/lib.rs", name).map((l) => l.replace(/ \w+$/, "")).sort();
  const pair = (a, b) => `#[cfg(unix)]\n${a}\n#[cfg(windows)]\n${b}\n`;
  // Two methods of one name for one type, called by its path and by `Self`.
  const two = { "src/lib.rs": `pub struct Term;\nimpl Term {\n${pair("    pub fn open() {}", "    pub fn open() {}")}    pub fn go() { Self::open(); }\n}\npub fn run() { Term::open(); }\n` };
  assert.deepEqual(all(two).filter((l) => l.startsWith("calls")), ["calls src/lib.rs#Term::open", "calls src/lib.rs#Term::open~2"]);
  assert.deepEqual(all(two, "Term::go"), ["calls src/lib.rs#Term::open", "calls src/lib.rs#Term::open~2"]);
  // Its methods written in a file for each system.
  const apart = "use crate::Term;\nimpl Term { pub fn open() {} }\n";
  assert.deepEqual(all({ "src/lib.rs": "mod u;\nmod w;\npub struct Term;\npub fn run() { Term::open(); }\n", "src/u.rs": apart, "src/w.rs": apart }).filter((l) => l.startsWith("calls")), ["calls src/u.rs#Term::open", "calls src/w.rs#Term::open"]);
  // Two `use` lines, by name and with a star.
  const open = { "src/a.rs": "pub fn open() {}\n", "src/b.rs": "pub fn open() {}\n" };
  const both = ["calls src/a.rs#open", "calls src/b.rs#open"];
  for (const uses of [pair("pub use a::open;", "pub use b::open;"), pair("pub use a::*;", "pub use b::*;")]) {
    for (const call of ["open()", "crate::open()"]) assert.deepEqual(all({ ...open, "src/lib.rs": `mod a;\nmod b;\n${uses}pub fn run() { ${call}; }\n` }), both, `${uses}${call}`);
  }
  // One written here and one taken in; a module here and one called so.
  assert.deepEqual(all({ ...open, "src/lib.rs": `mod b;\n${pair("pub fn open() {}", "pub use b::open;")}pub fn run() { open(); }\n` }), ["calls src/b.rs#open", "calls src/lib.rs#open"]);
  for (const call of ["a::open()", "crate::a::open()"]) assert.deepEqual(all({ ...open, "src/lib.rs": `mod b;\n${pair("mod a;", "use b as a;")}pub fn run() { ${call}; }\n` }), both, call);
  // Two types: what is called on either is a method of both.
  const types = all({ "src/lib.rs": `mod a;\nmod b;\n${pair("use a::Term;", "use b::Term;")}pub fn run() {\n    let t = Term::open();\n    t.go();\n}\n`, "src/a.rs": term, "src/b.rs": term });
  assert.deepEqual(types.filter((l) => l.startsWith("calls")), ["calls src/a.rs#Term::go", "calls src/a.rs#Term::open", "calls src/b.rs#Term::go", "calls src/b.rs#Term::open"]);
  // Two of one name that are not told apart: a method written elsewhere can be either's, and is a guess.
  const cards = { "src/lib.rs": "mod a;\nmod b;\nmod more;\npub fn run() { a::Card::fee(); }\n", "src/a.rs": "pub struct Card;\n", "src/b.rs": "pub struct Card;\nimpl Card { pub fn fee() {} }\n", "src/more.rs": "use crate::a::Card;\nimpl Card { pub fn fee() {} }\n" };
  assert.ok(links(repo(cards, toml), "src/lib.rs", "run").includes("uses src/more.rs#Card::fee guessed"));
});

test("a folder named with a slash at its end is its index, also beside a file of its name", () => {
  const r = repo({
    "src/index.ts": "export const top = () => 1;\n",
    "src/m.ts": "export const pay = () => 2;\n",
    "src/m/index.ts": "export const pay = () => 1;\n",
    "src/m/a.ts": 'import { top } from "../";\nimport { pay } from "./";\nexport const a = () => top() + pay();\n',
    "src/b.ts": 'import { pay } from "./m/";\nexport const b = () => pay();\n',
    "src/c.ts": 'import { pay } from "./m";\nexport const c = () => pay();\n',
  });
  assert.deepEqual(links(r, "src/m/a.ts", "a"), ["calls src/index.ts#top certain", "calls src/m/index.ts#pay certain"]);
  assert.deepEqual([links(r, "src/b.ts", "b"), links(r, "src/c.ts", "c")], [["calls src/m/index.ts#pay certain"], ["calls src/m.ts#pay certain"]]);
});

test("each name of one statement stands by itself, and `n++` ends one", () => {
  const of = (text) => Object.fromEntries(read("a.ts", text).symbols.map((s) => [s.name, s]));
  const was = of("export const a = 1,\n  b = (x: Run): void => { x(); },\n  c = 3;\n");
  assert.deepEqual(Object.values(was).map((s) => [s.name, s.line, s.end, s.exported]), [["a", 1, 1, true], ["b", 2, 2, true], ["c", 3, 3, true]]);
  const now = of("export const a = 2,\n  b = (x: Run): void => { x(1); },\n  c = 3;\n");
  assert.deepEqual(["a", "b", "c"].map((n) => was[n].hash === now[n].hash), [false, false, true]);
  assert.ok(was.b.sig && was.b.sig === now.b.sig, "a change inside a later one stays inside");
  // What stands before the first is said of all of them.
  const inner = of("const a = 1,\n  b = (x: Run): void => { x(); },\n  c = 3;\n");
  assert.deepEqual(["a", "b", "c"].map((n) => was[n].hash === inner[n].hash), [false, false, false]);
  assert.notEqual(was.b.sig, inner.b.sig);
  const many = `var a0=1${Array.from({ length: 20_000 }, (_, i) => `,b${i}=function(c){return c.d(1)}`).join("")};`;
  const began = process.cpuUsage();
  assert.equal(read("a.js", many).symbols.length, 20_001);
  assert.ok(process.cpuUsage(began).user / 1e6 < 5, "it grows with the text, not with its square");
  const counted = of("let n = 0\nconst id = n++\nfunction one() {}\nconst z = m[1]--\nexport function two() {}\n");
  assert.deepEqual([counted.id.end, counted.one?.line, counted.z.end, counted.two?.line], [2, 3, 4, 5]);
});

const sigs = (path, name) => (text) => {
  const s = read(path, text).symbols.find((x) => x.name === name);
  return s.sig ?? s.hash;
};

test("a change inside a function leaves its outside as it was, and a change of its signature does not (ODIN-1138)", () => {
  for (const [path, name, was, inside, outside] of [
    ["a.rs", "f", "pub fn f(a: u8) -> u8 { a }", "pub fn f(a: u8) -> u8 { a + 1 }", "pub fn f(a: u16) -> u8 { a }"],
    ["a.rs", "S::f", "impl S { fn f(&self) -> [u8; 2] { [1, 2] } }", "impl S { fn f(&self) -> [u8; 2] { [2, 2] } }", "impl S { fn f(&self) -> [u8; 3] { [1, 2, 3] } }"],
    ["a.ts", "f", "export function f(a: { x: number }): number { return 1; }", "export function f(a: { x: number }): number { return 2; }", "export function f(a: { y: number }): number { return 1; }"],
    ["a.ts", "f", "export const f = (a: string): string => { return a; };", "export const f = (a: string): string => { return a + a; };", "export const f = (a: string, b = 1): string => { return a; };"],
    ["a.js", "f", "function f(a) { return a; }", "function f(a) { return a + 1; }", "function f(a, b) { return a; }"],
    ["a.py", "f", "def f(a: dict[str, int] = {}) -> int:\n    return 1\n", "def f(a: dict[str, int] = {}) -> int:\n    return 2\n", "def f(a: dict[str, int] = {}, b=2) -> int:\n    return 1\n"],
  ]) {
    const sig = sigs(path, name);
    assert.equal(sig(was), sig(inside), `${path}: ${inside}`);
    assert.notEqual(sig(was), sig(outside), `${path}: ${outside}`);
  }
});

test("where the inside decides what callers see, every change is one of the outside", () => {
  for (const [path, was, now] of [
    ["a.ts", "export function f(a: number) { return a; }", "export function f(a: number) { return String(a); }"],
    ["a.ts", "export const f = (a: number) => a;", "export const f = (a: number) => String(a);"],
    ["a.rs", "fn f() -> impl Iterator<Item = u8> { a() }", "fn f() -> impl Iterator<Item = u8> { b() }"],
    ["a.rs", "const F: u8 = 1;", "const F: u8 = 2;"],
  ]) assert.notEqual(sigs(path, read(path, was).symbols[0].name)(was), sigs(path, read(path, now).symbols[0].name)(now), was);
});

test("a class changes on the outside with a field, not with what a method does", () => {
  const sig = sigs("a.ts", "A");
  const was = "export class A { x = 1; go(): number { return 1; } }";
  assert.equal(sig(was), sig("export class A { x = 1; go(): number { return 2; } }"));
  assert.notEqual(sig(was), sig("export class A { x = 2; go(): number { return 1; } }"));
});

test("a call that cannot be told keeps its name, in a definition and at the top of a file (ODIN-1137)", () => {
  const r = repo({
    "a.ts": "export class A { load() {} }\nexport class B { load() {} }\n",
    "b.ts": "export function run(x: any) { x.load(); x.load(); }\nglobalThis.thing.load();\n",
  });
  assert.deepEqual(sym(r, "b.ts", "run").maybe, [".load"], "a call on something: only what stands inside something can be meant");
  assert.deepEqual(r.files.get("b.ts").maybe, [".load"]);
  assert.deepEqual(sym(r, "a.ts", "A").maybe, []);
});

test("a program started by its file's name is linked, and not where the name could be many files'", () => {
  const all = Object.fromEntries(["a", "b", "c", "d"].map((d) => [`${d}/main.mjs`, "export const x = 1;\n"]));
  const r = repo({
    ...all,
    "jobs/send.mjs": "function go() {}\ngo();\n",
    "test/send.test.mjs": 'test("sends", () => {\n  execFileSync("node", [join(root, "jobs/send.mjs")]);\n  spawn("node", ["main.mjs"]);\n  fork("none.mjs");\n});\n',
  });
  assert.deepEqual(links(r, "test/send.test.mjs", "sends"), ["uses jobs/send.mjs# certain", "uses jobs/send.mjs#go certain"]);
});

test("Rust: an unsure call means only what its crate is built with, said with the folder", () => {
  const two = (a, b) => `pub struct ${a};\nimpl ${a} {\n    pub fn load(&self) {}\n}\npub struct ${b};\nimpl ${b} {\n    pub fn load(&self) {}\n}\n`;
  const r = repo(
    {
      "low/src/lib.rs": two("A", "B"),
      "mid/src/lib.rs": two("C", "D"),
      "mid/tests/common/mod.rs": two("E", "F"),
      "mid/tests/t.rs": "mod common;\nfn helps(x: &impl common::Any) {\n    x.load();\n}\n",
      "top/src/lib.rs": two("G", "H"),
      "side/src/lib.rs": two("I", "J"),
      "mid/src/run.rs": "pub fn run<T: Any>(x: T) {\n    x.load();\n}\n#[cfg(test)]\nmod tests {\n    fn aid<T: Any>(x: T) {\n        x.load();\n    }\n}\n",
      "low/src/run.rs": "pub fn alone<T: Any>(x: T) {\n    x.load_more();\n}\n",
    },
    {
      "Cargo.toml": '[workspace]\nmembers = ["low", "mid", "top", "side"]\n[workspace.dependencies]\nlower = { path = "low", package = "low" }\n',
      "low/Cargo.toml": '[package]\nname = "low"\n',
      "mid/Cargo.toml": '[package]\nname = "mid"\n[dependencies]\nserde = { version = "1", features = [\n  "derive",\n] }\nlower.workspace = true\n[dev-dependencies]\nside = { path = "../side" }\n',
      "top/Cargo.toml": '[package]\nname = "top"\n[dependencies.mid]\npath = "../mid"\n',
      "side/Cargo.toml": '[package]\nname = "side"\n',
    },
  );
  assert.deepEqual(sym(r, "mid/src/run.rs", "run").maybe, [".load@low/src", ".load@mid/src"], "never the crate built on it, nor what tests alone are built with");
  assert.deepEqual(sym(r, "mid/src/run.rs", "aid").maybe, [".load@low/src", ".load@mid/src", ".load@side/src"]);
  assert.deepEqual(sym(r, "mid/tests/t.rs", "helps").maybe, [".load@low/src", ".load@mid/src", ".load@mid/tests", ".load@side/src"]);
  assert.deepEqual(sym(r, "low/src/run.rs", "alone").maybe, [], "nothing it can see is called so: it is a library's");
});
