/**
 * The clear signs of an algorithm in an edit (ODIN-1066), found here because the code stays on this machine: only their names go to
 * ODIN's server (`{ algorithm_signs: "loop-in-loop own-sort" }`), which decides what each means. It reads lines and their indentation,
 * not the program, so it can miss one; what is small, fixed or a test is left alone. Standard library only.
 */

const CODE = /\.(?:rs|tsx?|[mc]?jsx?|py|go|java|kt|rb|php|cs|swift|dart|scala)$/;
const SCREEN = /\.(?:tsx|jsx)$/;
const TEST = /(?:^|\/)(?:tests?|__tests__|spec|e2e|fixtures|benches|examples)\/|[._-](?:test|spec)\.\w+$|(?:^|\/)test_[^/]+$|(?:^|\/)conftest\.py$/i;

/** `for x in xs`, `for (const x of xs)`, `for _, x := range xs`: the names it binds and what it goes over. */
const FOR_IN = /^\s*(?:async\s+)?for\s*(?:await\s*)?\(?\s*(?:const\s+|let\s+|var\s+|final\s+|auto\s+)?(\S.*?)\s+(?:in|of|:=\s*range)\s+(\S.*?)\s*[{:]?\s*$/;
/** `for (let i = 0; i < n; i++)`: its counter and its bound. */
const FOR_COUNT = /^\s*for\s*\(?\s*(?:\w+\s+)?(\w+)\s*:?=\s*[^;]*;([^;]*);/;
const ASSIGN = /^\s*(?:let\s+(?:mut\s+)?|const\s+|var\s+|final\s+)?([A-Za-z_]\w*)\s*(?::[^=]+)?:?=\s*([^=\s].*)$/;
/** A list written out, a range of known length, or a constant: it does not grow with the data. */
const FIXED = [/^&?\s*[[(]/, /^\(?\d+\s*\.\.=?\s*\d+/, /^range\(\s*(?:\d+\s*,\s*)?\d+\s*$/, /^&?(?:\w+(?:::|\.))*[A-Z][A-Z0-9_]+(?:\.\w+\(\)?)?$/, /[<>]=?\s*\d+\s*$/];

const QUERIES = /sqlx::query|\.fetch_(?:one|all|optional)\(|cursor\.execute\(|\bdb\.(?:query|execute|get)\(|\bprisma\.\w+\.\w+\(|\.objects\.(?:get|filter)\(|\bSELECT\b.+\bFROM\b/;
const OWN_SORT = /\b(?:fn|def|function|func|fun)\s+\w*(?:bubble|quick|merge|insertion|selection|heap)_?sort/i;
const NEIGHBOURS = /(\w+)\[(\w+)\]\s*[<>]=?\s*\1\[\2\s*\+\s*1\]/;
const SWAP = /\.swap\(|\]\s*,\s*\w+\[[^\]]+\]\s*\]?\s*=|\b(?:temp|tmp)\s*=\s*\w+\[/;
const LOW = "(?:lo|low|left|l|start)";
const HIGH = "(?:hi|high|right|r|end)";
const HALF = "\\s*(?:/{1,2}\\s*2|>>>?\\s*1)";
const MIDDLE = new RegExp(`\\(\\s*${LOW}\\s*\\+\\s*${HIGH}\\s*\\)${HALF}|\\b${LOW}\\s*\\+\\s*\\(\\s*${HIGH}\\s*-\\s*${LOW}\\s*\\)${HALF}`);
const SORT_SLICE = /\.(?:sort|toSorted)\([^;]*\)\s*\.slice\(\s*0\s*,|\bsorted\([^\n]*\)\[\s*:\s*\w+\s*\]/;
const SORT_CALL = /\.(?:sort|sort_by|sort_by_key|sort_unstable\w*|toSorted|sorted|orderBy)\(|\bsorted\(/;
const TAKE = /\.(?:truncate|take)\(/;
const ALL_ROWS = /\.findAll\(\s*\)|\.findMany\(\s*\)|\.find\(\s*\{\s*\}\s*\)|\.objects\.all\(\)|\bSELECT\s+[^"'`;]*\bFROM\s+\w+\s*["'`;]/;

const names = (text) => text.match(/[A-Za-z_]\w*/g) ?? [];

/** A loop inside a loop over other data (not over a part of the outer item), and a query inside a loop. */
function loops(code) {
  const open = []; // { indent, names: what it binds and what was made from that, grows }
  const held = (n) => open.some((l) => l.names.has(n));
  const found = new Set();
  for (const line of code.split("\n")) {
    const text = line.trimStart();
    if (!text || /^(?:\/\/|#|\*)/.test(text)) continue;
    const indent = line.length - text.length;
    while (open.length && indent <= open.at(-1).indent) open.pop();
    const head = line.match(FOR_COUNT) ?? line.match(FOR_IN);
    if (head) {
      const over = head[2].trim().replace(/\)+$/, "");
      const grows = !FIXED.some((f) => f.test(over));
      if (grows && !names(over).some(held) && open.some((l) => l.grows)) found.add("loop-in-loop");
      open.push({ indent, names: new Set(names(head[1])), grows });
    } else if (open.some((l) => l.grows)) {
      if (QUERIES.test(line)) found.add("query-in-loop");
      const made = line.match(ASSIGN);
      if (made && names(made[2]).some(held)) open.at(-1).names.add(made[1]);
    }
  }
  return found;
}

function signsIn(path, text) {
  const code = text.split("#[cfg(test)]")[0]; // a Rust file's own tests come last
  const found = loops(code);
  if (OWN_SORT.test(code) || (SWAP.test(code) && NEIGHBOURS.test(code))) found.add("own-sort");
  else if (MIDDLE.test(code)) found.add("own-binary-search");
  // what is on a screen is short already
  if (!SCREEN.test(path)) {
    const lines = code.split("\n");
    if (SORT_SLICE.test(code) || lines.some((l, i) => SORT_CALL.test(l) && lines.slice(i, i + 3).some((x) => TAKE.test(x)))) found.add("sort-then-first-few");
    if (ALL_ROWS.test(code) && SORT_CALL.test(code)) found.add("whole-table-then-sort");
  }
  return found;
}

const text = (v) => (typeof v === "string" ? v.slice(0, 200_000) : "");

/** The signs an edit adds, in its new text and not in the old, as one line of names; null when there are none. */
export function algorithmSigns(tool, input = {}) {
  const path = input.file_path;
  if (typeof path !== "string" || !CODE.test(path) || TEST.test(path)) return null;
  const edits = tool === "Write" ? [{ new_string: input.content }] : tool === "MultiEdit" ? (Array.isArray(input.edits) ? input.edits : []) : tool === "Edit" ? [input] : [];
  const added = new Set();
  for (const e of edits) {
    const before = signsIn(path, text(e?.old_string));
    for (const s of signsIn(path, text(e?.new_string))) if (!before.has(s)) added.add(s);
  }
  return added.size ? [...added].sort().join(" ") : null;
}
