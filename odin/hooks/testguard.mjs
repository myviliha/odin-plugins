/**
 * Signs of a weakened test beside those of loosened.mjs (ODIN-776): a test skipped, run alone or removed, an expected value changed.
 * Only the names go to ODIN's server (`{ test_signs: "skipped-test" }`); the code stays on this machine. Standard library only.
 */
import { readFileSync } from "node:fs";
import { TEST_FILE } from "./loosened.mjs";

const SKIP = /\b(?:it|test|describe|context|suite)\.(?:skip|skipIf|todo|fixme)\b|\b(?:xit|xtest|xdescribe|xcontext)\s*\(|^\s*#\[ignore\b|@pytest\.mark\.(?:skip|xfail)|@unittest\.(?:skip|expectedFailure)|\bpytest\.skip\(|\bself\.skipTest\(|\bt\.Skip(?:f|Now)?\(|^\s*@(?:Disabled|Ignore)\b|\[(?:Fact|Theory|Test)\([^)]*Skip\s*=|^\s*skip\s*:\s*true|\bmarkTestSkipped\(/gm;
const FOCUS = /\b(?:it|test|describe|context|suite)\.only\b|\b(?:fit|fdescribe|fcontext)\s*\(|^\s*only\s*:\s*true/gm;
const DECLARED = /\b(?:it|test|xit|xtest|fit)(?:\.(?:skip|only|each|concurrent|todo|fixme)\b[^(]*)?\s*\(\s*[`'"]|^\s*#\[(?:\w+::)*test\b|^\s*(?:async\s+)?def\s+test_\w+|^\s*func\s+Test\w+\(|^\s*@(?:Test|ParameterizedTest)\b|\[(?:Fact|Theory|Test|TestMethod)\b/gm;
// An assertion and the last value it names: the matcher and what is asserted stay, the value differs.
const EXPECTED = [
  /^(.*\.(?:toBe|toEqual|toStrictEqual|toHaveLength|toHaveBeenCalledTimes)\()(.*)(\)\s*;?\s*)$/,
  /^(\s*(?:debug_)?assert_(?:eq|ne)!\(.*?,\s*)(.*)(\)\s*;?\s*)$/,
  /^(\s*(?:self\.)?assert(?:Equal|Equals|\.equal|\.strictEqual|\.deepEqual|\.deepStrictEqual)\(.*?,\s*)(.*)(\)\s*;?\s*)$/,
  /^(\s*assert\s+.*?==\s*)(.*?)(\s*)$/,
];

/** The code without its whole-line comments. A Rust attribute starts with `#[`, a comment of Python with `#` and anything else. */
const code = (text) => String(text ?? "").replace(/\r\n/g, "\n").split("\n").filter((l) => !/^\s*(?:\/\/|\/?\*|#(?!\[))/.test(l)).join("\n");
const count = (re, text) => (text.match(re) ?? []).length;

function expected(text) {
  const out = new Map();
  for (const line of text.split("\n")) {
    for (const re of EXPECTED) {
      const m = line.match(re);
      if (!m) continue;
      const key = m[1].trim();
      // The same assertion twice cannot be told apart, so it is left alone.
      out.set(key, out.has(key) ? null : m[2].trim());
      break;
    }
  }
  return out;
}

/** The signs `after` has and `before` had not, in a fixed order. */
export function signsOf(before, after) {
  const [was, now] = [code(before), code(after)];
  const found = [];
  if (count(SKIP, now) > count(SKIP, was)) found.push("skipped-test");
  if (count(FOCUS, now) > count(FOCUS, was)) found.push("focused-test");
  if (count(DECLARED, now) < count(DECLARED, was)) found.push("removed-test");
  const old = expected(was);
  for (const [key, value] of expected(now)) {
    if (value !== null && old.get(key) != null && old.get(key) !== value) {
      found.push("expected-changed");
      break;
    }
  }
  return found;
}

/** What one Edit, MultiEdit or Write does to a test file, as one line of names; null when there is nothing to say. A Rust file holds
 *  its tests itself, so only its part from `#[cfg(test)]` on is read in a Write; an Edit of one is read when it shows a test. */
export function testSigns(tool, input = {}, read = (f) => { try { return readFileSync(f, "utf8"); } catch { return null; } }) {
  const file = typeof input.file_path === "string" ? input.file_path.replace(/\\/g, "/") : "";
  const rust = file.endsWith(".rs") && !TEST_FILE.test(file);
  if (!file || (!TEST_FILE.test(file) && !rust)) return null;
  let pairs = [];
  if (tool === "Edit") pairs = [[input.old_string, input.new_string]];
  else if (tool === "MultiEdit" && Array.isArray(input.edits)) pairs = [[input.edits.map((e) => e?.old_string ?? "").join("\n"), input.edits.map((e) => e?.new_string ?? "").join("\n")]];
  else if (tool === "Write") pairs = [[read(input.file_path), input.content]];
  const found = new Set();
  for (let [before, after] of pairs) {
    if (typeof before !== "string" || typeof after !== "string") continue; // a new file weakens nothing
    if (rust && tool === "Write") [before, after] = [before, after].map((t) => t.split("#[cfg(test)]").slice(1).join("\n"));
    for (const s of signsOf(before, after)) found.add(s);
  }
  return found.size ? [...found].join(" ") : null;
}
