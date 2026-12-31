/**
 * Python in Fast Loop (ODIN-1151). Which test a change reaches is in test/reach-cases.json; here stands what the parts give by themselves,
 * and that no text makes them slow.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileChange } from "./change.mjs";
import { LANGUAGES, languageOf } from "./languages.mjs";
import { tokens } from "./lex.mjs";
import { pythonSettings } from "./python-settings.mjs";
import { resolveRepo } from "./resolve.mjs";
import { commandsFor } from "./runner.mjs";
import { langOf, read } from "./symbols.mjs";

const names = (path, text) => read(path, text).symbols.map((s) => `${s.kind} ${s.name}`);
/** One state of a file, as changeOf hands it to fileChange. */
const side = (path, text) => ({ item: { symbols: read(path, text).symbols.map((s) => ({ ...s, links: [] })) }, text });
const resolved = (files, manifests = {}) => resolveRepo(new Map(Object.entries(files).map(([p, text]) => [p, read(p, text)])), { manifests, all: new Set([...Object.keys(files), ...Object.keys(manifests)]) }).files;

test("every language with a module of its own gives all that the scanner asks for", () => {
  for (const [name, l] of Object.entries(LANGUAGES)) {
    for (const part of ["owns", "read", "repository"]) assert.equal(typeof l[part], "function", `${name}.${part}`);
    assert.ok(l.manifest instanceof RegExp && typeof l.unfollowed === "string", name);
    for (const part of ["mark", "comment", "importEnd", "names", "loads", "wholeLines"]) assert.ok(part in l.change, `${name}.change.${part}`);
  }
  assert.deepEqual([languageOf("a/b.py"), langOf("a/b.py"), languageOf("a.rs")], ["python", "python", undefined]);
});

test("each statement says how deep it stands, whatever its lines and spaces are", () => {
  const deep = (text) => tokens(text, "python").tokens.filter((t) => t.deep !== undefined).map((t) => `${t.deep} ${t.v}`);
  assert.deepEqual(deep("def f(a,\n  b):\n    x = (1 +\n2)\n    if a: y = 1; z = 2\n    w = 1; q = 2\nr = 0 + \\\n    1\n"), ["1 def", "2 x", "2 if", "3 z", "2 w", "2 q", "1 r"]);
  assert.deepEqual(deep("class A:\n\tdef f(self):\n\t\treturn 1\n"), deep("class A:\n  def f(self):\n    return 1\n"));
});

test("a definition is a function, a method, a class, a value or a test; what stands in a function belongs to it", () => {
  assert.deepEqual(names("shop.py", "RATE = 1\n\n\ndef f():\n    def inner():\n        pass\n\n\nclass A:\n    n = 1\n\n    def go(self):\n        pass\n"), ["constant RATE", "function f", "class A", "method A.go"]);
  assert.deepEqual(names("tests/test_a.py", "def test_a():\n    pass\n\n\ndef helper():\n    pass\n"), ["test test_a", "function helper"]);
  assert.deepEqual(names("shop.py", "def test_rate():\n    return 1\n"), ["function test_rate"], "no test file, and nothing of pytest's in it");
});

test("the settings give the folders, the programs and the plugins of a project", () => {
  const s = pythonSettings({
    "pyproject.toml": '[project.scripts]\nshop = "shop.cli:main"\n\n[tool.pytest.ini_options]\npythonpath = ["lib"]\naddopts = [\n  "-p",\n  "shop.testing",\n]\npython_functions = ["check_*"]\n',
    "web/pytest.ini": "[pytest]\naddopts =\n  --doctest-modules\n\n  # ours\n  -p web.plugin\n",
  });
  assert.deepEqual([s.roots, s.scripts.get("shop")], [["lib"], [{ target: "shop.cli:main" }]]);
  assert.deepEqual([s.plugins("tests/test_a.py"), s.plugins("web/test_b.py")], [["shop.testing"], ["shop.testing", "web.plugin"]]);
  assert.deepEqual([s.tests("tests/test_a.py").doctest, s.tests("web/test_b.py").doctest, s.tests("a.py").functions], [false, true, ["check_*"]]);
});

test("a link says how sure it is, and what cannot be told is a name or a cut", () => {
  const f = resolved({
    "cart.py": "class Cart:\n    def total_of(self):\n        return 1\n\n    def add(self):\n        return 1\n",
    "shop.py": "from cart import Cart\nimport importlib\n\n\ndef a():\n    c = Cart()\n    return c.add()\n\n\ndef b(c):\n    return c.total_of()\n\n\ndef d(c):\n    return c.add()\n\n\ndef e(name):\n    return importlib.import_module(name)\n",
  }).get("shop.py");
  const of = (name) => f.symbols.find((s) => s.name === name);
  const to = (name) => of(name).links.map((l) => `${l.name} ${l.sure}`);
  assert.deepEqual(to("a"), ["Cart certain", "Cart.add inferred"]);
  assert.deepEqual(to("b"), ["Cart.total_of guessed"]);
  assert.deepEqual([to("d"), of("d").maybe], [[], [".add"]]);
  assert.equal(of("e").cut, true);
});

test("two states of a file differ in what was changed, and in nothing for a comment or another spacing", () => {
  const was = "import os\nfrom a import one\n\n\ndef f():\n    return one()\n\n\ndef g():\n    return 1\n";
  const now = (text) => fileChange("shop.py", side("shop.py", was), side("shop.py", text));
  const changed = (text) => now(text).symbols.map((s) => s.name);
  assert.deepEqual(changed(was.replace("return 1", "return 2")), ["g"]);
  assert.deepEqual([changed(was.replace("    return 1", "  # why\n  return 1")), now(was.replace("import os\n", "import os  # why\n")).rest], [[], undefined]);
  assert.equal(now(was.replace("from a", "from b")).rest, true, "another module is taken in");
  assert.equal(now(was.replace("import os\n", "import os\nimport effect\n")).rest, true, "taking it in can do something");
});

test("pytest is given the whole file where the name of a test is made while running", () => {
  const repo = (text) => ({ has: () => false, text: (p) => (p.endsWith(".py") ? text : "") });
  const line = (text, name) => commandsFor(repo(text), { tests: [{ file: "tests/test_a.py", name }] }).commands;
  assert.deepEqual(line("", "TestA.test_b"), ["pytest tests/test_a.py::TestA::test_b"]);
  assert.deepEqual(line("", "(whole file)"), ["pytest tests/test_a.py"]);
  assert.deepEqual(line("from parameterized import parameterized\n", "TestA.test_b"), ["pytest tests/test_a.py"]);
});

test("a text made to be slow is read in time that grows with its length", () => {
  const n = 40000;
  const texts = {
    "a.py": "x = " + "(".repeat(n),
    "b.py": "f'{" + "{a".repeat(n),
    "c.py": "a" + ".b".repeat(n) + "\n",
    "d.py": "import a" + ", b as c".repeat(n) + "\n",
    "e.py": Array.from({ length: 2000 }, (_, i) => `${" ".repeat(i % 90)}if a:`).join("\n"),
    "f.py": `x = "${"a.".repeat(n)}"\ny = "${"python ".repeat(n)}"\n`,
    "g.py": "@a\n".repeat(n) + "def f(): pass\n",
  };
  const slow = { "pyproject.toml": `[${"a.".repeat(n)}\nx = ${"[".repeat(n)}\n`, "setup.py": `package_dir${" ".repeat(n)}\nwhere${" ".repeat(n)}\n${"a".repeat(n)}`, "setup.cfg": `[options]\npackage_dir =${" ".repeat(n)}x\na${" ".repeat(n)}b\n${" ".repeat(n)}\n${"a".repeat(n)}` };
  const started = process.cpuUsage();
  resolved(texts, slow);
  for (const [p, text] of Object.entries(texts)) fileChange(p, side(p, text), side(p, `${text}\nz = 1\n`));
  assert.ok(process.cpuUsage(started).user < 10e6, `it took ${process.cpuUsage(started).user / 1e6} s`);
});
