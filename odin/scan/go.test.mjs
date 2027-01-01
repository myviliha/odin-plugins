/**
 * Go in Fast Loop (ODIN-1151). Which test a change reaches is in test/reach-cases.json; here stands what the parts give by themselves, and
 * that no text makes them slow.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileChange } from "./change.mjs";
import { goModules } from "./go-links.mjs";
import { tokens } from "./lex.mjs";
import { resolveRepo } from "./resolve.mjs";
import { commandsFor, endedOf, readable } from "./runner.mjs";
import { langOf, read } from "./symbols.mjs";

const names = (path, text) => read(path, text).symbols.map((s) => `${s.kind} ${s.name}`);
/** One state of a file, as changeOf hands it to fileChange. */
const side = (path, text) => ({ item: { symbols: read(path, text).symbols.map((s) => ({ ...s, links: [] })) }, text });
const resolved = (files, manifests = {}) => resolveRepo(new Map(Object.entries(files).map(([p, text]) => [p, read(p, text)])), { manifests, all: new Set([...Object.keys(files), ...Object.keys(manifests)]) }).files;

test("Go's files are read, and those its command leaves out are not", () => {
  assert.deepEqual(["a/b.go", "a/b_test.go", "a/testdata/b.go", "_old/b.go", ".gen/b.go", "a/_b.go", "go.mod"].map(langOf), ["go", "go", null, null, null, null, null]);
});

test("a text of Go is one token, a comment its tools obey is code, and any other is none", () => {
  const said = (text) => tokens(text, "go").tokens.map((t) => `${t.t} ${t.v || t.h}`);
  assert.deepEqual(said("`a\\` + \"b\\\"c\" + '\"' // no\n/* } */"), ["str a\\", "p +", 'str b\\"c', "p +", "str '\"'"]);
  assert.deepEqual(said("//go:build linux\n// why\nx\n"), ["str //go:build linux", "id x"]);
  assert.deepEqual(said('// int a;\nimport "C"\n'), ["str // int a;", "id import", "str C"]);
  assert.deepEqual(tokens("a := `1\n2`\nb", "go").tokens.at(-1).line, 3);
});

test("a definition is a function, a method, a type, a value or a test; what stands in a function belongs to it", () => {
  const text = "package a\n\nconst Rate = 1\n\nvar (\n\tx, y = 1, 2\n\tz int\n)\n\ntype (\n\tCart struct{ n int }\n\tPayer interface{ Pay() }\n\tFee[T any] map[string]T\n)\n\nfunc (c *Cart) Go() {\n\ttype in struct{}\n\tvar k int\n}\n\nfunc (Fee[T]) Get() {}\n\nfunc f() {}\n";
  assert.deepEqual(names("a.go", text), ["constant Rate", "variable x", "variable y", "variable z", "class Cart", "interface Payer", "type Fee", "method Cart.Go", "method Fee.Get", "function f"]);
  const tests = "package a\n\nfunc TestMain(m *testing.M) {}\nfunc TestA(t *testing.T) {}\nfunc Test_b(t *testing.T) {}\nfunc Testing() {}\nfunc BenchmarkA(b *testing.B) {}\nfunc ExampleA() {}\nfunc (s S) TestC() {}\n";
  assert.deepEqual(names("a_test.go", tests), ["function TestMain", "test TestA", "test Test_b", "function Testing", "function BenchmarkA", "function ExampleA", "method S.TestC"]);
  assert.deepEqual(names("a_test.go", "package a\n\nfunc ExampleA() {\n\tf()\n\t// Output:\n}\n\nfunc ExampleB() {\n\tf() // no output\n}\n"), ["test ExampleA", "function ExampleB"], "one that says no output is built and not run");
  assert.deepEqual(names("a.go", "package a\nfunc TestA() {}\n"), ["function TestA"], "no test file");
});

test("a link says how sure it is, and what cannot be told is a name or a cut", () => {
  const f = resolved({
    "cart/cart.go": "package cart\n\ntype Cart struct{}\n\nfunc (c Cart) TotalOf() int { return 1 }\n\nfunc (c Cart) Add() {}\n",
    "shop.go": 'package shop\n\nimport (\n\t"os/exec"\n\n\t"acme.dev/shop/cart"\n)\n\nfunc a(c cart.Cart) { c.Add() }\n\nfunc b() { x().TotalOf() }\n\nfunc d() { x().Add() }\n\nfunc e(n string) { exec.Command(n).Run() }\n\nfunc g() { exec.Command("git", "status").Run() }\n\nfunc h(c *exec.Cmd) {}\n',
  }, { "go.mod": "module acme.dev/shop\n" }).get("shop.go");
  const of = (name) => f.symbols.find((s) => s.name === name);
  const to = (name) => of(name).links.map((l) => `${l.name} ${l.sure}`);
  assert.deepEqual(to("a").sort(), ["Cart certain", "Cart.Add inferred"]);
  assert.deepEqual([to("b"), to("d")], [[], []], "a method is not guessed by its name: whoever has the value has come by its type");
  assert.deepEqual(["e", "g", "h"].map((n) => Boolean(of(n).cut)), [true, false, false]);
});

test("a file put into the program is linked where it is code, or counts for another package", () => {
  const to = (embed, more) => {
    const code = { "web/web.go": `package web\n\nimport "embed"\n\n//go:embed ${embed}\nvar Files embed.FS\n`, "web/ui/app.js": "export const a = 1;\n" };
    const f = resolveRepo(new Map(Object.entries(code).map(([p, text]) => [p, read(p, text)])), { manifests: { "go.mod": "module a\n", ...more }, all: new Set([...Object.keys(code), "web/ui/app.css", "web/other.css", ...Object.keys(more)]) }).files.get("web/web.go");
    return [...new Set(f.refs.map((l) => `${l.path} ${l.name}`.trim()))].sort();
  };
  const own = { "web/ui/package.json": '{"name":"ui"}' };
  assert.deepEqual(to("ui", {}), ["web/ui/app.js", "web/ui/app.js a"], "what is no code counts for its package as a whole");
  assert.deepEqual(to("ui/*", own), ["web/ui/app.css", "web/ui/app.js", "web/ui/app.js a", "web/ui/package.json"]);
  assert.deepEqual(to("ui/app.css", own), ["web/ui/app.css"]);
});

test("a name that leads nowhere is a cut only where a tool would have to make it", () => {
  const cut = (body) => resolved({ "a.go": `package a\n\n${body}\n` }, { "go.mod": "module a\n" }).get("a.go").symbols.some((s) => s.cut);
  for (const own of [
    "func f(to ...any) { *to[0].(*string) = \"a\" }", "func f[T any](x T) []T { var y *T; _ = y; return []T{x} }", "type Set[T comparable] struct{ m map[T]bool }\n\nfunc (s *Set[T]) Add(x T) {}",
    "func f() { type in struct{ n int }; _ = []in{} }", "func f() (out map[string]error, err error) { return out, err }", "type P interface {\n\tPay(n int) error\n\tGive()\n}",
    "func f(x any) { switch y := x.(type) {\n\tcase int:\n\t\t_ = 2 * y\n\tcase nil:\n\t\t_ = y\n\t}\n}", "const (\n\tA = 1 << iota\n\tB = 2 *iota\n)", "func f(n int) { for i := range n { _ = 2 *i } }", "type A = []map[string]int\n\ntype B = C[int]\n\nfunc f(do func()) { do() }\n\ntype C[T any] []T",
    "func f(c chan int) { select {\n\tcase one := <-c:\n\t\t_ = one\n\tcase two, ok := <-c:\n\t\t_, _ = two, ok\n\t}\n}", "func f() func(n int) int { return func(m int) int { return 2 *m } }",
    ..."any bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr".split(" ").map((type) => `var x []${type}`),
    ..."append cap clear close complex copy delete imag len make max min new panic print println real recover".split(" ").map((name) => `func f() { ${name}() }`),
  ]) assert.equal(cut(own), false, own);
  for (const made of ["func f(x Made) {}", "func f() Made { return nil }", "func f() { Made() }", "var x []Made", "type A struct{ m *Made }", "func f(x any) { switch x.(type) {\n\tcase Made:\n\t}\n}"])assert.equal(cut(made), true, made);
});

test("the modules are those of the repository, and those a folder of it stands in for", () => {
  const found = goModules({ "go.mod": 'module acme.dev/shop // ours\n\nreplace (\n\texample.com/a v1.2.0 => ./third/a\n\texample.com/b => example.com/c v1.0.0\n)\n', "tools/go.mod": 'module "acme.dev/shop/tools"\nreplace acme.dev/shop => ../\n' });
  assert.deepEqual(found, [{ name: "acme.dev/shop/tools", dir: "tools", by: "tools" }, { name: "acme.dev/shop", dir: "", by: "" }, { name: "example.com/a", dir: "third/a", by: "" }, { name: "acme.dev/shop", dir: "", by: "tools" }]);
});

test("two states of a file differ in what was changed, and in nothing for a comment or another layout", () => {
  const was = 'package a\n\nimport (\n\t"os"\n\n\t"acme.dev/one"\n)\n\n// F is.\nfunc F() int {\n\treturn one.One(os.Args)\n}\n\nfunc G() int { return 1 }\n\nconst (\n\tA = iota\n\tB\n)\n';
  const now = (text) => fileChange("a.go", side("a.go", was), side("a.go", text));
  const changed = (text) => now(text).symbols.map((s) => `${s.name} ${s.was}`);
  assert.deepEqual(changed(was.replace("return 1 ", "return 2 ")), ["G inside"]);
  assert.deepEqual(changed(was.replace("func G() int", "func G(n int) int")), ["G outside"]);
  assert.deepEqual([changed(was.replace("F is", "F was").replace("return 1 ", "return 1 /* one */ ")), now(was.replace("F is", "F was")).rest], [[], undefined]);
  assert.deepEqual(changed(was.replace("\tB\n", "\tB\n\tC\n")).sort(), ["A outside", "B outside", "C new"]);
  assert.deepEqual([now(was.replace('dev/one"', 'dev/two/one"')).rest, now(was.replace('"os"\n', '"os"\n\t_ "acme.dev/effect"\n')).rest], [true, true]);
  assert.equal(now(`//go:build linux\n\n${was}`).rest, true, "what it is built for");
  assert.deepEqual(changed(was.replace("func G", "//go:noinline\nfunc G")), ["G outside"]);
});

test("a package's tests are run in one go, each by its whole name, in its module and with the tags it asks for", () => {
  const files = { "go.mod": "module acme.dev/shop\n", "tools/go.mod": "module acme.dev/tools\n", "cart/db_test.go": "//go:build integration && linux\n\npackage cart\n" };
  const repo = { has: (p) => p in files || p.endsWith("_test.go"), text: (p) => files[p] ?? "", own: (p) => p };
  const T = [{ file: "cart/a_test.go", name: "TestA" }, { file: "cart/b_test.go", name: "TestB" }, { file: "shop_test.go", name: "TestTop" }, { file: "tools/gen/a_test.go", name: "TestA" }, { file: "cart/db_test.go", name: "TestDb" }];
  assert.deepEqual(commandsFor(repo, { tests: T }).commands, ["go test ./cart -run '^(TestA|TestB)$'", "go test . -run '^TestTop$'", "go test -tags integration ./cart -run '^TestDb$'", "(cd tools && go test ./gen -run '^TestA$')"]);
  assert.deepEqual(commandsFor(repo, { tests: [{ file: "cart/a_test.go", name: "" }] }).commands, ["go test ./cart"]);
  assert.deepEqual(commandsFor(repo, { tests: [], whole: true }, T).commands, ["go test ./...", "go test -tags integration ./...", "(cd tools && go test ./...)"]);
  assert.equal(readable("(cd tools && go test ./gen -run '^TestA$')"), "(cd tools && go test -json ./gen -run '^TestA$')");
  const e = (Action, Package, Test) => JSON.stringify({ Action, Package, Test });
  const out = [e("pass", "acme.dev/shop/cart", "TestA/large"), e("fail", "acme.dev/shop/cart", "TestB/small"), e("fail", "acme.dev/shop/cart", "TestB"), e("fail", "acme.dev/shop/cart"), e("pass", "acme.dev/tools/gen", "TestA"), e("pass", "acme.dev/shop/cart", "TestA")].join("\n");
  const ended = endedOf(out, repo, T);
  assert.deepEqual([[...new Set(ended.failed.map((t) => `${t.file} ${t.name}`))], ended.passed, ended.broken], [["cart/b_test.go TestB"], [{ file: "tools/gen/a_test.go", name: "TestA" }, { file: "cart/a_test.go", name: "TestA" }], undefined]);
});

test("a test file is asked for with the fewest tags that build it here, whatever way it says so", () => {
  const asks = (...head) => {
    const files = { "go.mod": "module a\n", "c/a_test.go": `${head.join("\n")}\n\npackage c\n` };
    const repo = { has: (p) => p in files, text: (p) => files[p] ?? "", own: (p) => p };
    return commandsFor(repo, { tests: [{ file: "c/a_test.go", name: "TestA" }] }).commands[0].match(/^go test(?: -tags (\S+))? \.\/c /)[1] ?? "";
  };
  for (const [says, tags] of [
    ["integration || e2e", "integration"], ["integration && !windows", "integration"], ["(integration)", "integration"], ["!race && (a && (b || c))", "a,b"],
    ["!integration", ""], ["go1.22", ""], ["cgo && unix || integration", process.platform === "win32" ? "integration" : ""], ["plan9 && integration", "integration"],
    ["((((", ""], ["a b ) && c", "a"],
  ]) assert.equal(asks(`//go:build ${says}`), tags, says);
  assert.deepEqual([asks("// +build integration"), asks("// +build a,b c", "// +build d"), asks("//go:build a", "// +build b")], ["integration", "c,d", "a"]);
});

test("a run of Go that was stopped, did not build, or passed only in part is not one that passed", () => {
  const files = { "go.mod": "module a\n" };
  const repo = { has: (p) => p in files, text: (p) => files[p] ?? "", own: (p) => p };
  const e = (Action, Test, Package = "a/c") => JSON.stringify({ Action, Package, Test });
  const ended = (...lines) => {
    const r = endedOf(lines.join("\n"), repo, [{ file: "c/a_test.go", name: "TestA" }, { file: "c/b_test.go", name: "TestA" }]);
    return [r.passed.map((t) => t.file), r.failed.map((t) => t.file), r.broken ?? false];
  };
  const both = ["c/a_test.go", "c/b_test.go"];
  assert.deepEqual(ended(e("start"), e("run", "TestA"), e("run", "TestA/one"), e("pass", "TestA/one"), e("pass", "TestA"), e("pass")), [both, [], false]);
  assert.deepEqual(ended(e("run", "TestA"), e("run", "TestA/one"), e("pass", "TestA/one"), e("run", "TestA/two")), [[], [], true], "cut off");
  assert.deepEqual(ended(e("run", "TestZ"), e("fail", "TestZ"), e("run", "TestA"), e("pass", "TestA/one"), e("fail")), [[], ["a/c"], true], "ended by the time limit");
  assert.deepEqual(ended(e("run", "TestA"), e("pass", "TestA"), e("run", "TestA"), e("fail", "TestA"), e("fail")), [[], both, false], "one of two by that name failed");
  assert.deepEqual(ended(e("run", "TestA"), e("pass", "TestA"), e("pass"), "FAIL\ta/d [build failed]")[2], true);
  assert.deepEqual(ended(e("run", "TestA"), e("pass", "TestA"), e("pass"), e("build-fail", undefined, undefined))[2], true);
});

test("a text made to be slow is read in time that grows with its length", () => {
  const made = (n) => ({
    "a/a.go": `package a\nvar x = ${"(".repeat(n)}`,
    "a/b.go": `package a\nfunc f() { a${".b".repeat(n)} }\n`,
    "a/c.go": `package a\nimport (${'\n_ "x"'.repeat(n / 10)}\n)\n`,
    "a/d.go": `package a\nconst (${"\nA = iota".repeat(n / 10)}\n)\n`,
    "a/e.go": `package a\n${"var a, b = f(), 1\n".repeat(n / 20)}`,
    "a/f.go": `package a\n${"`".repeat(n + 1)}${"'".repeat(n)}`,
    "a/g.go": `package a\n${"func (c *C) M() {}\n".repeat(n / 20)}type C struct{}\n`,
    "a/h.go": `package a\n//go:embed ${"a* ".repeat(n / 10)}\nvar f embed.FS\n`,
    "a/i.go": `package a\nvar x = ${"func() {".repeat(n / 10)}`,
    "a/j.go": `package a\nvar ${Array.from({ length: n / 2 }, (_, i) => `v${i}`).join(", ")} = f()\n`,
    "a/k.go": `package a\n\nimport ${"a".repeat(2 * n)}\n`,
    "a/l.go": `package a\n//go:embed ${"a".repeat(2 * n)}\nvar g embed.FS\n`,
    "a/m.go": `package a\nvar y = "${'\\"'.repeat(n)}\n`,
    "a/n.go": `package a\nfunc h() {${"\nif x := a(); x {\nx.B()\n}".repeat(n / 20)}\n}\n`,
    "a/o.go": `package a\nfunc h() {\n${"if x := a ".repeat(n / 10)}\n}\n`,
    "a/p.go": `package a\n${"func ".repeat(n / 5)}\n`,
    "go.mod": `module a\n${"replace a ".repeat(n)}\n${"a ".repeat(n)}=> ./b\n`,
  });
  /** The milliseconds of work one of them takes, alone. */
  const took = (p, text) => {
    const started = process.cpuUsage();
    const code = p.endsWith(".go");
    resolved(code ? { [p]: text } : { "a/a.go": "package a\n" }, { "go.mod": code ? "module a\n" : text });
    if (code) fileChange(p, side(p, text), side(p, `${text}\nvar z = 1\n`));
    return process.cpuUsage(started).user / 1000;
  };
  // Names said together again and again: each leads to its partners once, and not each to each.
  const again = resolved({ "a/e.go": made(20000)["a/e.go"] }).get("a/e.go").symbols;
  assert.equal(again.length, 2000);
  assert.equal(again.reduce((sum, s) => sum + s.links.length, 0), 1000, "the first `a` leads to every `b`");
  // Against itself and not against a clock: a machine may be slow, a text four times as long may not take sixteen times as long.
  const [short, long] = [made(10000), made(40000)];
  for (const p of Object.keys(short)) {
    const [one, four] = [took(p, short[p]), took(p, long[p])];
    assert.ok(four < 10 * Math.max(one, 100), `${p}: ${Math.round(one)} ms, and ${Math.round(four)} ms for four times as much`);
  }
});
