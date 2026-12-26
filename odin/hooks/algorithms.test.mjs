// ODIN-1066: the signs of an algorithm in an edit, found on this machine; only their names are sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { algorithmSigns } from "./algorithms.mjs";
import { changed } from "./gate.mjs";

const signs = (file_path, content) => algorithmSigns("Write", { file_path, content }) ?? "";

test("a loop over other data inside a loop is told from one over its own parts", () => {
  assert.equal(signs("src/a.py", "for o in orders:\n    for c in customers:\n        use(o, c)\n"), "loop-in-loop");
  assert.equal(signs("src/a.ts", "for (const o of orders) {\n  for (let i = 0; i < customers.length; i++) {\n    use(o, i);\n  }\n}\n"), "loop-in-loop");
  assert.equal(signs("src/a.go", "for _, o := range orders {\n\tfor _, c := range customers {\n\t}\n}\n"), "loop-in-loop");
  for (const [file, code] of [
    ["src/a.rs", "for o in &orders {\n    for l in &o.lines {\n        add(l);\n    }\n}\n"],
    ["src/a.py", "for o in orders:\n    lines = o.lines\n    for l in lines:\n        add(l)\n"],
    ["src/a.py", "for o in orders:\n    for k in ['a', 'b']:\n        add(o, k)\n"],
    ["src/a.py", "for o in orders:\n    for k in range(3):\n        add(o, k)\n"],
    ["src/a.rs", "for o in &orders {\n    for i in 0..3 {\n        add(o, i);\n    }\n    for k in KINDS {\n        add(o, k);\n    }\n}\n"],
    ["src/a.py", "for o in orders:\n    add(o)\nfor c in customers:\n    add(c)\n"],
  ])
    assert.equal(signs(file, code), "", code);
});

test("a query in a loop is seen, one query before it is not", () => {
  assert.equal(signs("src/a.rs", 'for id in &ids {\n    let row = sqlx::query("SELECT name FROM people WHERE id = $1").fetch_one(&db).await?;\n}\n'), "query-in-loop");
  assert.equal(signs("src/a.rs", 'let rows = sqlx::query("SELECT name FROM people WHERE id = ANY($1)").fetch_all(&db).await?;\nfor r in rows {\n    add(r);\n}\n'), "");
});

test("a sort or a search written by hand, and sorting everything for a few", () => {
  assert.equal(signs("src/a.py", "def bubble_sort(a):\n    pass\n"), "own-sort");
  assert.equal(signs("src/a.js", "for (let i = 0; i < a.length; i++) {\n  if (a[i] > a[i + 1]) {\n    [a[i], a[i + 1]] = [a[i + 1], a[i]];\n  }\n}\n"), "own-sort");
  assert.equal(signs("src/a.py", "ok = all(a[i] <= a[i + 1] for i in range(len(a) - 1))\n"), "", "a check of the order swaps nothing");
  assert.equal(signs("src/a.rs", "let mid = lo + (hi - lo) / 2;"), "own-binary-search");
  const best = "const best = sales.sort((a, b) => b.n - a.n).slice(0, 10);";
  assert.equal(signs("src/a.ts", best), "sort-then-first-few");
  assert.equal(signs("src/a.tsx", best), "", "a screen's list is short already");
  assert.equal(signs("src/a.rs", "sales.sort_by_key(|s| s.n);\nsales.truncate(10);\n"), "sort-then-first-few");
  assert.equal(signs("src/a.ts", "const all = await repo.findAll();\nall.sort(byName);"), "whole-table-then-sort");
});

test("text, tests and what was there already are left alone", () => {
  const sort = "def bubble_sort(a):\n    pass\n";
  for (const file of ["README.md", "src/a.css", "tests/a.py", "src/test_a.py", "src/a.test.ts"]) assert.equal(signs(file, sort), "", file);
  assert.equal(signs("src/a.rs", "fn a() {}\n#[cfg(test)]\nmod tests {\n    fn quick_sort() {}\n}\n"), "");
  assert.equal(algorithmSigns("Edit", { file_path: "src/a.py", old_string: sort, new_string: `# faster\n${sort}` }), null);
  assert.equal(algorithmSigns("Edit", { file_path: "src/a.py" }), null);
  assert.equal(algorithmSigns("Bash", { command: "ls" }), null);
});

test("the gate is sent the names and never the code", () => {
  const input = { hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: "src/secret.py", content: "def bubble_sort(prices):\n    pass\n" } };
  const sent = changed(input, () => null, () => true);
  assert.equal(sent.algorithm_signs, "own-sort");
  assert.ok(!JSON.stringify(sent).includes("prices"));
});
