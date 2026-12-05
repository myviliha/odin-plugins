/**
 * Loosened tests (ODIN-538, from Anthropic's finding of more than 100 weakened assertions in ported tests: agents optimise whatever
 * checks them). Given a test's text before and after a change, name how the change loosens it: an exact assertion replaced by a weaker
 * one, a widened tolerance, an assertion commented out, an assertion removed. One copy of the assertion rules: the plugin's edit-time
 * check (`testChange`, which sends the server a kind, never the code) and the framework's review (review/agentic.mjs) both use it,
 * and so does the one test-file pattern. Standard library only.
 */
import { readFileSync } from "node:fs";

/** The one test-file pattern (the review's `TEST_FILE` is this). */
export const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z]+$|_test\.[a-z]+$|(^|\/)test_[^/]+\.py$/;

/** The kinds `loosening` returns, in the order a person reads them. */
export const KINDS = ["swapped-for-weaker", "widened-tolerance", "commented-out", "removed-assertion"];

// An assertion that names the value it expects.
const EXACT = new RegExp(
  [
    String.raw`\b(debug_)?assert_(eq|ne)!`, String.raw`\bassert_(relative|abs_diff|ulps)_eq!`,
    String.raw`\.(toBe|toEqual|toStrictEqual|toHaveLength|toBeCloseTo|toMatchSnapshot|toMatchInlineSnapshot|toHaveBeenCalledWith|toHaveBeenCalledTimes)\(`,
    String.raw`\.toBe(Null|Undefined|NaN)\(\)`,
    String.raw`\b(assertEqual|assertEquals|assertSame|assertDictEqual|assertListEqual|assertAlmostEqual|assertCountEqual|assertSequenceEqual)\w*\(`,
    String.raw`\bassert\.(equal|strictEqual|deepEqual|deepStrictEqual)\(`, String.raw`\b(assert|require)\.Equal\w*\(`,
    String.raw`^\s*assert\s+.*(==|!=)`,
  ].join("|"),
);
// An assertion that only says something is there, ok, truthy or inside.
const WEAK = new RegExp(
  [
    String.raw`\bassert!\s*\(.*\.(is_ok|is_err|is_some|is_none)\(\)`, String.raw`\bassert!\s*\(\s*!.*\.is_empty\(\)`,
    String.raw`\bassert!\s*\(.*\.len\(\)\s*>\s*0`, String.raw`\bassert!\s*\(.*\.contains\(`,
    String.raw`\.(toBeTruthy|toBeFalsy|toBeDefined|toContain|toContainEqual|toMatchObject|toMatch|toHaveProperty|toBeInstanceOf)\(`,
    String.raw`\.not\.(toBeNull|toBeUndefined|toBe|toEqual|toStrictEqual)\(`,
    String.raw`\.toBeGreaterThan(OrEqual)?\(\s*0\s*\)`, String.raw`\bexpect\.(anything|any)\(`, String.raw`\.toHaveBeenCalled\(\)`,
    String.raw`\b(assertTrue|assertFalse|assertIsNotNone|assertIn|assertNotIn|assertNotEqual|assertNotNull|assertIsInstance)\(`,
    String.raw`\bassertGreater(Equal)?\(.*,\s*0\s*\)`, String.raw`\bassert\.(ok|notEqual|notStrictEqual|notDeepEqual)\(`,
    String.raw`\.(isNotNull|isNotEmpty)\(\)`,
    String.raw`^\s*assert\s+[\w.()\[\]]+\s*$`, String.raw`^\s*assert\s+.*\bis\s+not\s+None\s*$`,
  ].join("|"),
);
// Any assertion at all, including forms that are neither of the above.
const ANY = /\b(assert\w*|expect\s*\(|require\.\w+\(|should\b)/;
const COMMENT = /^\s*(\/\/+|#+|\/\*+|\*+)\s*/;
const COMMENT_END = /\s*\*\/\s*$/;

const kindOf = (line) => (WEAK.test(line) ? "weak" : EXACT.test(line) ? "exact" : null);
const split = (text) => String(text ?? "").replace(/\r\n/g, "\n").split("\n");
/** The code in a comment-only line, or null for a line that is code. */
const commentBody = (line) => (COMMENT.test(line) ? line.replace(COMMENT, "").replace(COMMENT_END, "") : null);

const args = (s) => {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if ("([{".includes(ch)) depth++;
    if (")]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) (out.push(cur), (cur = ""));
    else cur += ch;
  }
  return [...out, cur];
};

/** The tolerances a text states: digits of agreement (more is stricter) and absolute epsilons (smaller is stricter). */
function tolerances(lines) {
  const digits = [];
  const epsilons = [];
  for (const line of lines) {
    const close = line.match(/\.toBeCloseTo\((.*)\)/);
    if (close) {
      const a = args(close[1]);
      digits.push(a[1] !== undefined && /^\s*\d+\s*$/.test(a[1]) ? Number(a[1]) : 2);
    }
    for (const m of line.matchAll(/\bplaces\s*=\s*(\d+)/g)) digits.push(Number(m[1]));
    for (const m of line.matchAll(/\.abs\(\)\s*<=?\s*(\d[\d._]*(?:e-?\d+)?)/gi)) epsilons.push(parseFloat(m[1].replace(/_/g, "")));
    for (const m of line.matchAll(/\b(epsilon|delta|tolerance|tol|eps|abs_tol|rel_tol|max_relative|max_abs_diff|margin|abs|rel)\s*[:=]\s*(\d[\d._]*(?:e-?\d+)?)/gi)) epsilons.push(parseFloat(m[2].replace(/_/g, "")));
  }
  return { digits, epsilons };
}

/** How `after` loosens `before`: any of KINDS, `[]` when it does not. Both are the changed text (an edit's old and new string, or a
 *  diff's removed and added lines), not necessarily whole files. */
export function loosening(before, after) {
  const was = split(before);
  const now = split(after);
  const code = (lines) => lines.filter((l) => commentBody(l) === null);
  const count = (lines, kind) => code(lines).filter((l) => kindOf(l) === kind).length;
  const found = [];
  if (count(was, "exact") > count(now, "exact") && count(now, "weak") > count(was, "weak")) found.push("swapped-for-weaker");
  const t0 = tolerances(code(was));
  const t1 = tolerances(code(now));
  const wider =
    (t0.digits.length && t1.digits.length && Math.min(...t1.digits) < Math.min(...t0.digits)) ||
    (t0.epsilons.length && t1.epsilons.length && Math.max(...t1.epsilons) > Math.max(...t0.epsilons));
  if (wider) found.push("widened-tolerance");
  const oldComments = new Set(was.map(commentBody).filter((b) => b !== null && ANY.test(b)));
  const nowCode = new Set(code(now).map((l) => l.trim()));
  const commented = now.map(commentBody).filter((b) => b !== null && ANY.test(b) && !oldComments.has(b) && !nowCode.has(b.trim()));
  if (commented.length) found.push("commented-out");
  const gone = code(was).filter((l) => ANY.test(l)).length - code(now).filter((l) => ANY.test(l)).length - commented.length;
  if (gone > 0) found.push("removed-assertion");
  return found;
}

/**
 * What one Edit, MultiEdit or Write does to a test file, as a comma-separated list of kinds, or null: not a test file, nothing loosened,
 * or nothing to compare (a Write of a new file). `read` gives a file's current text for a Write.
 */
export function testChange(tool, input = {}, read = (f) => { try { return readFileSync(f, "utf8"); } catch { return null; } }) {
  const file = typeof input.file_path === "string" ? input.file_path.replace(/\\/g, "/") : "";
  if (!file || !TEST_FILE.test(file)) return null;
  let before = null;
  let after = null;
  if (tool === "Edit" && typeof input.old_string === "string" && typeof input.new_string === "string") [before, after] = [input.old_string, input.new_string];
  else if (tool === "MultiEdit" && Array.isArray(input.edits)) {
    const e = input.edits.filter((x) => typeof x?.old_string === "string" && typeof x?.new_string === "string");
    [before, after] = [e.map((x) => x.old_string).join("\n"), e.map((x) => x.new_string).join("\n")];
  } else if (tool === "Write" && typeof input.content === "string") [before, after] = [read(input.file_path), input.content];
  if (before === null || after === null) return null;
  const kinds = loosening(before, after);
  return kinds.length ? kinds.join(",") : null;
}
