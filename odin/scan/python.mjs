/**
 * Python, as one language of the scanner (ODIN-1151, REQ-FAST-LOOP). languages.mjs says what each entry has to give; the parts stand in
 * python-read.mjs (one file), python-links.mjs (the repository), python-settings.mjs (its settings).
 */
import { pythonLinks } from "./python-links.mjs";
import { readPython } from "./python-read.mjs";
import { MANIFEST } from "./python-settings.mjs";

const is = (t, v) => t?.t === "id" && t.v === v;

/** What change.mjs has to know to compare two states of a file. */
const change = {
  mark: /^@/,
  comment: /^#/,
  /** The last token of the import that begins at token `i`; undefined where none does. One in a block is code like any other. */
  importEnd(t, i) {
    if (t[i].deep !== 1 || !(is(t[i], "import") || is(t[i], "from"))) return undefined;
    let k = i;
    while (t[k + 1] && t[k + 1].deep === undefined) k++;
    return k;
  },
  /** The names an import gives, [[name, source]]; null for `*`. */
  names(text) {
    const [, from, list] = text.match(/^from\s*([\w.]+?)\s*import\b\s*\(?([^)]*)\)?$/) ?? [];
    if (list?.includes("*")) return null;
    const parts = (s) => s.split(",").map((p) => p.trim().split(/\s+as\s+/)).filter(([p]) => p);
    if (from) return parts(list).map(([name, as]) => [as ?? name, `${from} ${name}`]);
    const all = text.match(/^import\s+(.+)$/)?.[1];
    return all ? parts(all).map(([name, as]) => [as ?? name.split(".")[0], name]) : null;
  },
  /** Taking in a module runs it, and hands its names on: an import nobody in the file uses is there for that. */
  loads: true,
  /** A definition ends with its line: nothing stands behind its last bracket that is not of it. */
  wholeLines: true,
};

export const python = {
  owns: (path) => path.endsWith(".py"),
  read: readPython,
  manifest: MANIFEST,
  repository: pythonLinks,
  change,
  unfollowed: "Python, whose installed packages ODIN does not read",
};
