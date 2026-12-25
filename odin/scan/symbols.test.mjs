import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveRepo } from "./resolve.mjs";
import { read } from "./symbols.mjs";

const repo = (files, manifests) => resolveRepo(new Map(Object.entries(files).map(([p, text]) => [p, read(p, text)])), { manifests });
const sym = (r, path, name) => r.files.get(path).symbols.find((s) => s.name === name);
const links = (r, path, name) => sym(r, path, name).links.map((l) => `${l.kind} ${l.path}#${l.name} ${l.sure}`);

test("TypeScript: an import is certain, a written receiver type inferred, a lone method name guessed, a callback unknown", () => {
  const r = repo({
    "a.ts": "export function helper() {}\nexport class Store { find() {} flushAll() {} }\n",
    "b.ts": 'import { helper, Store } from "./a";\nexport function run(s: Store, other: any, done: () => void) {\n  helper();\n  s.find();\n  other.flushAll();\n  done();\n  console.log(1);\n}\n',
  });
  assert.deepEqual(links(r, "b.ts", "run"), ["uses a.ts#Store certain", "calls a.ts#helper certain", "calls a.ts#Store.find inferred", "calls a.ts#Store.flushAll guessed"]);
  assert.equal(sym(r, "b.ts", "run").unknown, 1);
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
  assert.deepEqual(links(r, "c/src/lib.rs", "top"), ["calls c/src/db.rs#open certain", "calls c/src/db.rs#Pool::new certain"]);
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
  // `header` is one word: left unknown rather than guessed.
  assert.equal(r.counts.unknown, 1);
});
