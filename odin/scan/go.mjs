/**
 * Go, as one language of the scanner (ODIN-1151, REQ-FAST-LOOP). languages.mjs says what each entry has to give; the parts stand in
 * go-read.mjs (one file) and go-links.mjs (the repository).
 */
import { goLinks } from "./go-links.mjs";
import { DIRECTIVE, onlyData, readGo } from "./go-read.mjs";

/** What change.mjs has to know to compare two states of a file. */
const change = {
  mark: DIRECTIVE,
  comment: /^(\/\/|\/\*|\*)/,
  /** The last token of the import that begins at token `i`; undefined where none does. */
  importEnd(t, i) {
    if (t[i].t !== "id" || t[i].v !== "import" || t[i - 1]?.v === ".") return undefined;
    let k = i + 1;
    if (t[k]?.v === "(" && t[k].t === "p") {
      while (t[k + 1] && !(t[k].t === "p" && t[k].v === ")")) k++;
      return k;
    }
    while (t[k] && t[k].t !== "str" && k < i + 3) k++;
    return t[k]?.t === "str" ? k : undefined;
  },
  /** The names an import gives, [[name, source]]; null where one is taken in bare, or only for what it does. */
  names(text) {
    const out = [];
    for (const [, as, one, raw] of text.matchAll(/(?<![\p{L}\w])([\p{L}\w]+[ \t]+|\.[ \t]*)?(?:"([^"\n]*)"|`([^`\n]*)`)/gu)) {
      const [name, spec] = [as?.trim(), one ?? raw];
      if (name === "." || name === "_") return null;
      out.push([name && name !== "import" ? name : spec.replace(/\/v\d+$/, "").split("/").at(-1), spec]);
    }
    return out.length ? out : null;
  },
  /** Taking in a package runs what it does by itself: an import nobody in the file uses is there for that. */
  loads: true,
  wholeLines: false,
};

export const go = {
  owns: (path) => path.endsWith(".go") && !onlyData(path),
  read: readGo,
  manifest: /(^|\/)go\.mod$/,
  repository: goLinks,
  change,
  unfollowed: "Go, whose modules from elsewhere ODIN does not read",
};
