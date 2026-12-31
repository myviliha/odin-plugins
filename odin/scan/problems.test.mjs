import assert from "node:assert/strict";
import { test } from "node:test";
import { asked, problemsOf, said } from "./problems.mjs";

/** What a check of this command says of this output, asked as ODIN asks it. */
const of = (line, out, { script = "", dir = "" } = {}) => problemsOf(asked(line, script).read, { out, text: out }, { dir, own: (p) => p.replace("/repo/", "") }).problems;

test("each tool is asked so that its answer can be read, in the folder it was asked in", () => {
  assert.equal(asked("cargo check --workspace").line, "cargo check --message-format=json --workspace");
  assert.equal(asked("(cd web && npx tsc --noEmit)").line, "(cd web && npx tsc --pretty false --noEmit)");
  assert.equal(asked("(cd web && npm run lint)", "eslint .").line, "(cd web && npm run lint -- --format json)");
  assert.equal(asked("pnpm run lint", "eslint src --quiet").line, "pnpm run lint --format json");
  for (const script of ["eslint . && prettier -c .", "eslint --fix", "next lint", ""]) assert.equal(asked("npm run lint", script).line, "npm run lint", script);
  assert.equal(asked("mypy .").line, "mypy .");
});

test("Rust: an error has its file, line and message, once, and its fix is sure only where the compiler says so", () => {
  const message = (applicability, message = "cannot find value `tota`") => JSON.stringify({ reason: "compiler-message", message: { level: "error", message, code: { code: "E0425" }, rendered: `error[E0425]: ${message}\n`, spans: [{ is_primary: true, file_name: "src/lib.rs", line_start: 3 }], children: [{ message: "write", spans: [{ suggested_replacement: "total", suggestion_applicability: applicability }] }] } });
  const warning = JSON.stringify({ reason: "compiler-message", message: { level: "warning", message: "unused", spans: [] } });
  const one = { file: "src/lib.rs", line: 3, message: "cannot find value `tota`", rule: "E0425", fix: { what: "write: total", sure: true } };
  // The library and its tests are built apart, and tell the same error twice.
  assert.deepEqual(of("cargo check", [message("MachineApplicable"), warning, message("MachineApplicable")].join("\n")), [one]);
  assert.equal(of("cargo check", message("MaybeIncorrect"))[0].fix.sure, false);
  const { text } = problemsOf(asked("cargo check").read, { out: message("x"), text: "" });
  assert.match(text, /^error\[E0425\]: cannot find value/, "what a person would have been shown stays");
  const parts = JSON.parse(message("MachineApplicable"));
  parts.message.children = [{ message: "wrap it in `Some`", spans: ["Some(", ")"].map((s) => ({ suggested_replacement: s, suggestion_applicability: "MachineApplicable" })) }];
  assert.deepEqual(of("cargo check", JSON.stringify(parts))[0].fix, { what: "wrap it in `Some`", sure: true }, "in two places");
});

test("ruff and eslint: a safe fix is sure, any other only suggested", () => {
  const ruff = (applicability) => `[\n  {"filename":"/repo/web/a.py","location":{"row":2},"code":"F401","message":"unused import","fix":{"message":"Remove it","applicability":"${applicability}"}}\n]\nFound 1 error.\n`;
  assert.deepEqual(of("ruff check .", ruff("safe")), [{ file: "web/a.py", line: 2, message: "unused import", rule: "F401", fix: { what: "Remove it", sure: true } }]);
  assert.equal(of("ruff check .", ruff("unsafe"))[0].fix.sure, false);
  const eslint = '> web\n> eslint . --format json\n\n[{"filePath":"/repo/web/a.js","messages":[{"ruleId":"semi","severity":2,"message":"Missing semicolon","line":4,"fix":{"range":[1,1],"text":";"}},{"ruleId":"eqeqeq","severity":2,"message":"Use ===","line":5,"suggestions":[{"desc":"write ==="}]},{"severity":1,"message":"only a warning","line":6}]}]\n[ELIFECYCLE] Command failed.\n';
  assert.deepEqual(of("(cd web && npm run lint)", eslint, { script: "eslint .", dir: "web" }), [
    { file: "web/a.js", line: 4, message: "Missing semicolon", rule: "semi", fix: { what: "write ;", sure: true } },
    { file: "web/a.js", line: 5, message: "Use ===", rule: "eqeqeq", fix: { what: "write ===", sure: false } },
  ]);
});

test("TypeScript, mypy, Go and eslint's own text are read, too; a guess of a compiler's is only suggested", () => {
  assert.deepEqual(of("npx tsc --noEmit", "src/a.ts(3,7): error TS2551: Property 'tota' does not exist. Did you mean 'total'?\n", { dir: "web" }), [
    { file: "web/src/a.ts", line: 3, message: "Property 'tota' does not exist. Did you mean 'total'?", rule: "TS2551", fix: { what: "write total", sure: false } },
  ]);
  assert.deepEqual(of("npm run typecheck", "\u001b[96msrc/a.ts\u001b[0m:3:7 - \u001b[91merror\u001b[0m TS2322: no\n"), [{ file: "src/a.ts", line: 3, message: "no", rule: "TS2322" }]);
  assert.deepEqual(of("mypy .", 'a.py:3: error: Name "tota" is not defined; maybe "total"?  [name-defined]\na.py:3: note: x\n')[0].fix, { what: "write total", sure: false });
  assert.deepEqual(of("go vet ./...", "# acme\nvet: ./a.go:3:2: undefined: y\n"), [{ file: "a.go", line: 3, message: "undefined: y" }]);
  assert.deepEqual(of("npm run lint", "/repo/a.js\n  1:2  error  Bad thing  no-bad\n  2:2  warning  Other  no-other\n"), [{ file: "a.js", line: 1, message: "Bad thing", rule: "no-bad" }]);
  assert.deepEqual(of("npm run lint", "something else went wrong\n"), []);
});

test("an answer that is no JSON is read as text, and what is told is short", () => {
  assert.deepEqual(of("ruff check .", "error: a setting is unknown"), []);
  const many = Array.from({ length: 5 }, (_, i) => ({ file: "a.ts", line: i + 1, message: "no", ...(i ? {} : { fix: { what: "write x", sure: false } }) }));
  assert.deepEqual(said(many, 2), ["a.ts:1: no", "  fix, only suggested: write x", "a.ts:2: no", "and 3 more"]);
  assert.ok(of("npx tsc", `a.ts(1,1): error TS1: ${"x".repeat(900)}`)[0].message.length < 400);
});
