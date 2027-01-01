/**
 * Source text as tokens, without its comments, and with strings kept apart (ODIN-1039): what reads the structure of code must not be
 * misled by a brace in a string or a name in a comment. Nothing is run and nothing is downloaded. Standard library only.
 * A token is { t, v, line, at, end }: t is "id", "str", "num", or "p" for one character of punctuation (and `=>`, `::`, `->` as one).
 */
import { sha256 } from "./files.mjs";

const ID = /[\p{ID_Start}$_][\p{ID_Continue}$]*/uy;
const NUM = /\d(?:[\w.]*\w)?/y;
const ENDS = /[ \t]*(?:\/\/[^\n]*)?\r?\n(?!\s*\})/y;
const PAIRS = new Set(["=>", "::", "->"]);
const REGEX_AFTER = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do", "yield", "await"]);

/** Elements of JSX inside one another that are read as such. */
const DEEPEST = 200;
/** A text of Python with code in its braces is read as one up to this length; beyond it, as a plain text. */
const LONGEST_CODED = 2000;

/** A token as text that is another one when the code is. */
export const saidBy = (t) => `${t.t}\u0000${t.v}${t.h ? `\u0000${t.h}` : ""}\u0001`;

/** Comments that a tool of Go obeys, and a file that takes in C: there the comments are C. */
const GO_OBEYS = /\/\/(?:go:\w|export \w|extern \w|line \S)|\/\/[ \t]*\+build\s/y;
/** What an example has to print, with the lines that follow: `go test` compares it. */
const GO_OUTPUT = /\/\/[ \t]*(?:unordered )?output:[^\n]*(?:\n[ \t]*\/\/[^\n]*)*|\/\*\s*(?:unordered )?output:/iy;
const TAKES_C = /^[ \t]*(?:import[ \t]+)?"C"/m;

/** @param {string} lang "js", "rust", "python" or "go" */
export function tokens(text, lang) {
  const out = [];
  const comments = [];
  let i = 0;
  let line = 1;
  const n = text.length;
  // Where a template literal's ${ was opened: the brace depth to come back to.
  const templates = [];
  let depth = 0;
  // `h` tells one literal from another where its text is not handed on: a pattern, a character.
  const push = (t, v, at, end, h) => out.push({ t, v, line, at, end, ...(h ? { h } : {}) });
  const lines = (from, to) => {
    for (let k = from; k < to; k++) if (text.charCodeAt(k) === 10) line += 1;
  };
  const comment = (from, to) => {
    const at = line;
    lines(from, to);
    comments.push({ text: text.slice(from, to), line: at, end: line });
    i = to;
  };
  /** A quoted string from `i` that must close on its own line unless `multi`; false when it does not close. */
  const unclosed = {}; // how far no text of this kind closes: each quote in between was looked at once, and is not again
  const quoted = (q, multi) => {
    const kind = `${q}${multi}`;
    if (i < unclosed[kind]) return false;
    let k = i + 1;
    while (k < n && text[k] !== q && (multi || text[k] !== "\n")) k += text[k] === "\\" ? 2 : 1;
    if (k >= n || text[k] !== q) {
      unclosed[kind] = k;
      return false;
    }
    push("str", text.slice(i + 1, k), i, k + 1);
    lines(i, k + 1);
    i = k + 1;
    return true;
  };
  /** Whether the text that begins at `i` has code in its braces: `f"…"` of Python. */
  const coded = () => out.at(-1)?.end === i && /^(r?[ft]|[ft]r)$/i.test(out.at(-1).v);
  /** Such a text, whose braces can hold its own quotes: `f"{cart["fee"]}"`. False when it does not close on its line. */
  const braced = (q) => {
    let deep = 0;
    let k = i + 1;
    const last = Math.min(n, i + LONGEST_CODED);
    for (; k < last && text[k] !== "\n" && (deep || text[k] !== q); k++) {
      if (text[k] === "\\") k += 1;
      else if (text[k] === "{" && !deep && text[k + 1] === "{") k += 1;
      else if (text[k] === "{") deep += 1;
      else if (text[k] === "}" && deep) deep -= 1;
      else if (text[k] === q) {
        let end = k + 1;
        while (end < last && text[end] !== q && text[end] !== "\n") end += 1;
        if (text[end] !== q) return false;
        k = end;
      }
    }
    if (text[k] !== q) return false;
    push("str", text.slice(i + 1, k), i, k + 1);
    i = k + 1;
    return true;
  };
  /** From just after a backtick or a closing }: up to the next ${ or the closing backtick. */
  const template = () => {
    const from = i;
    let k = i;
    while (k < n && text[k] !== "`" && !(text[k] === "$" && text[k + 1] === "{")) k += text[k] === "\\" ? 2 : 1;
    k = Math.min(k, n);
    push("str", text.slice(from, k), from, k);
    lines(from, k);
    if (text[k] === "$") {
      templates.push(depth);
      depth += 1;
      push("p", "{", k + 1, k + 2);
      i = k + 2;
    } else i = k + 1;
  };
  // The `if`, `while`, `for` or `with` whose condition each open `(` holds, or "": behind such a one a `/` begins a pattern.
  const conditions = [];
  /** Whether the token `back` from the end is such a word of the language: behind a dot or a `#` (`price.in`, `x?.new`, `this.#in`) it is a property, a value. */
  const word = (back, is) => {
    const p = out.at(-back);
    return p?.t === "id" && is(p.v) && out.at(-back - 1)?.v !== "#" && !(out.at(-back - 1)?.v === "." && out.at(-back - 2)?.v !== ".");
  };
  // `of` is a word of the language only in the head of a `for`.
  const opens = (v) => (v === "of" ? conditions.at(-1) === "for" : REGEX_AFTER.has(v));
  let condition = "";
  // Where a `<` was tried as an element and is none.
  const plain = new Set();
  const space = () => {
    while (i < n && /\s/.test(text[i])) {
      if (text[i] === "\n") line += 1;
      i += 1;
    }
  };
  const one = (c) => {
    push("p", c, i, i + 1);
    i += 1;
  };
  /** `{ … }` inside an element: code again. False when it does not close. */
  const braces = () => {
    one("{");
    if (!code(depth) || text[i] !== "}") return false;
    one("}");
    return true;
  };
  /** An element's name (`Card.Title`, `svg:path`), "" for a fragment; undefined when none stands here. */
  const tag = () => {
    let name = "";
    while (i < n && /[\p{ID_Continue}$.:-]/u.test(text[i])) {
      ID.lastIndex = i;
      const id = text.match(ID)?.[0];
      if (id) {
        push("id", id, i, i + id.length);
        i += id.length;
      } else one(text[i]);
      name += id ?? text[i - 1];
    }
    return name;
  };
  /** The types an element is given (`<List<number>>`), from their `<` to the `>` that closes it. */
  const types = () => {
    let shape = 0; // how many `{` of a type written out are open: its parts end with `;`
    for (let deep = 0; i < n; ) {
      space();
      const c = text[i];
      if ((c === '"' || c === "'") && quoted(c, false)) continue;
      if ((c === ";" && !shape) || c === undefined) return false;
      ID.lastIndex = i;
      const id = text.match(ID)?.[0];
      if (id) {
        push("id", id, i, i + id.length);
        i += id.length;
        continue;
      }
      one(c);
      if (c === "{") shape += 1;
      else if (c === "}" && (shape -= 1) < 0) return false;
      else if (c === "<") deep += 1;
      else if (c === ">" && text[i - 2] !== "=" && (deep -= 1) === 0) return true;
    }
    return false;
  };
  /**
   * An element of JSX from its `<`: the text between tags is one token, as React reads it, so no apostrophe opens a string there and no
   * `//` a comment. False when it is none (a comparison, a list of types): then nothing was read.
   */
  const element = () => {
    one("<");
    const name = tag();
    if (name && text[i] === "<" && !types()) return false;
    for (;;) {
      space();
      if (text.startsWith("/*", i) || text.startsWith("//", i)) {
        const block = text[i + 1] === "*";
        const end = text.indexOf(block ? "*/" : "\n", i);
        if (end < 0) return false;
        comment(i, block ? end + 2 : end);
      } else if (text[i] === "/" && text[i + 1] === ">" && name) {
        one("/");
        one(">");
        return true;
      } else if (text[i] === ">") {
        one(">");
        break;
      } else if (text[i] === "{") {
        if (!braces()) return false;
      } else if (text[i] === "=") {
        one("=");
        space();
        if (text[i] === '"' || text[i] === "'") {
          const end = text.indexOf(text[i], i + 1);
          if (end < 0) return false;
          push("str", text.slice(i + 1, end), i, end + 1);
          lines(i, end + 1);
          i = end + 1;
        } else if (text[i] === "<" ? !tried() : text[i] !== "{" || !braces()) return false;
      } else {
        const from = i;
        if (!name || !tag() || i === from) return false;
      }
    }
    while (i < n) {
      const from = i;
      while (i < n && text[i] !== "<" && text[i] !== "{") i += 1;
      const said = text.slice(from, i).split("\n").map((l, k, all) => (k ? (k < all.length - 1 ? l.trim() : l.trimStart()) : all.length > 1 ? l.trimEnd() : l)).filter(Boolean).join(" ");
      if (said) push("str", said, from, i, "text");
      lines(from, i);
      if (text[i] === "{") {
        if (!braces()) return false;
      } else if (text[i + 1] === "/") {
        one("<");
        one("/");
        space();
        if (tag() !== name) return false;
        space();
        if (text[i] !== ">") return false;
        one(">");
        return true;
      } else if (!tried()) return false;
    }
    return false;
  };
  // What was read in vain, and how deep one element stands in another: past either limit a `<` is a sign like any other.
  let spare = 4 * n + 100_000;
  let nested = 0;
  /** `element`, and everything as it was where there is none. */
  const tried = () => {
    if (spare < 0 || nested >= DEEPEST || plain.has(i) || !/[\p{ID_Start}$_>]/u.test(text[i + 1] ?? "")) return false;
    const was = [out.length, comments.length, i, line, depth, templates.length, conditions.length];
    nested += 1;
    const read = element();
    nested -= 1;
    if (read) return true;
    spare -= i - was[2];
    [out.length, comments.length, i, line, depth, templates.length] = was;
    conditions.length = Math.min(conditions.length, was[6]);
    plain.add(i);
    return false;
  };
  /**
   * What Go alone writes from `i`, when that is what stands there: its three kinds of text, and the comments its tools obey (`//go:build`,
   * the C in front of `import "C"`), which are code and not said to nobody.
   */
  const takesC = lang === "go" && TAKES_C.test(text);
  const goText = (c) => {
    const put = (v, end, h) => {
      push("str", v, i, end, h);
      lines(i, end);
      i = end;
      return true;
    };
    if (c === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      const [close, long] = text[i + 1] === "*" ? [text.indexOf("*/", i + 2), 2] : [text.indexOf("\n", i), 0];
      const end = close < 0 ? n : close + long;
      GO_OBEYS.lastIndex = GO_OUTPUT.lastIndex = i;
      const prints = text.match(GO_OUTPUT)?.[0];
      if (prints) return put(text.slice(i, long ? end : i + prints.length).replace(/[ \t\r]*\n[ \t]*/g, "\n").trimEnd(), long ? end : i + prints.length, "directive");
      return (takesC || GO_OBEYS.test(text)) && put(text.slice(i, end).trimEnd(), end, "directive");
    }
    if (c === "`") {
      const close = text.indexOf("`", i + 1);
      const end = close < 0 ? n : close + 1;
      return put(text.slice(i + 1, close < 0 ? n : close), end);
    }
    if (c === '"') return quoted(c, false);
    if (c !== "'") return false;
    const from = i;
    if (!quoted(c, false)) return false;
    const rune = out.at(-1);
    [rune.v, rune.h] = ["", text.slice(from, i)];
    return true;
  };
  /** Code up to the end, or to the bracket that closes the depth `base`. */
  const code = (base) => {
  while (i < n) {
    const c = text[i];
    if (c === "\n") {
      line += 1;
      i += 1;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r" || (c === "\uFEFF" && !i)) {
      i += 1;
      continue;
    }
    if (lang === "go" && goText(c)) continue;
    if (lang === "python" ? c === "#" : c === "/" && text[i + 1] === "/") {
      const to = text.indexOf("\n", i);
      comment(i, to < 0 ? n : to);
      continue;
    }
    if (lang !== "python" && c === "/" && text[i + 1] === "*") {
      let k = i + 2;
      let deep = 1;
      while (k < n && deep) {
        if (text[k] === "*" && text[k + 1] === "/") {
          deep -= 1;
          k += 2;
        } else if (lang === "rust" && text[k] === "/" && text[k + 1] === "*") {
          deep += 1;
          k += 2;
        } else k += 1;
      }
      comment(i, k);
      continue;
    }
    if (lang === "python" && (c === '"' || c === "'")) {
      const three = c + c + c;
      if (text.startsWith(three, i)) {
        let k = i + 3;
        while (k < n && !text.startsWith(three, k)) k += text[k] === "\\" ? 2 : 1;
        k = Math.min(n, k + 3);
        push("str", text.slice(i + 3, k - 3), i, k);
        lines(i, k);
        i = k;
      } else if (!(coded() && braced(c)) && !quoted(c, false)) i += 1;
      continue;
    }
    if (lang === "rust") {
      const raw = /(?:b|c)?r(#*)"/y;
      raw.lastIndex = i;
      const r = text.match(raw);
      if (r) {
        const close = `"${r[1]}`;
        const from = i + r[0].length;
        const to = text.indexOf(close, from);
        const end = to < 0 ? n : to + close.length;
        push("str", text.slice(from, to < 0 ? n : to), i, end, r[0].replace(/#*"$/, ""));
        lines(i, end);
        i = end;
        continue;
      }
      // `r#type`: a word of the language used as a name.
      if (c === "r" && text[i + 1] === "#") {
        ID.lastIndex = i + 2;
        const own = text.match(ID);
        if (own) {
          push("id", `r#${own[0]}`, i, i + 2 + own[0].length);
          i += 2 + own[0].length;
          continue;
        }
      }
      if (c === '"') {
        if (!quoted(c, true)) i += 1;
        continue;
      }
      if (c === "'") {
        // 'a' is a character; 'a without a closing quote is a lifetime.
        const m = /'(?:\\(?:u\{[^}]*\}|x..|.)|[^\\'\n])'/uy;
        m.lastIndex = i;
        const ch = text.match(m);
        if (ch) {
          push("str", "", i, i + ch[0].length, sha256(ch[0]).slice(0, 16));
          i += ch[0].length;
        } else {
          i += 1;
          ID.lastIndex = i;
          const life = text.match(ID);
          if (life) i += life[0].length;
        }
        continue;
      }
    }
    if (lang === "js") {
      if (c === '"' || c === "'") {
        if (!quoted(c, false)) i += 1;
        continue;
      }
      if (c === "<") {
        const p = out.at(-1);
        const starts = !p || (p.t === "p" ? !(p.v === ")" || p.v === "]") : word(1, (v) => v === "default" || opens(v)));
        if (starts && tried()) continue;
      }
      if (c === "`") {
        i += 1;
        template();
        continue;
      }
      if (c === "/") {
        const p = out.at(-1);
        // Behind `n!` and `n++` stands a value, and a `/` divides it.
        const value = (back) => {
          const x = out.at(-back);
          return Boolean(x) && (x.t === "p" ? x.v === ")" || x.v === "]" : !word(back, opens));
        };
        const twice = p && /^[+-]$/.test(p.v) && out.at(-2)?.v === p.v && out.at(-2).end === p.at;
        const behind = p?.t === "p" && ((/^(!|\+\+|--)$/.test(p.v) && value(2)) || (twice && value(3)));
        const starts = !behind && (!p || (p.t === "p" ? !((p.v === ")" && !condition) || p.v === "]" || p.v === "}" || p.v === "<") : word(1, opens)));
        if (starts) {
          let k = i + 1;
          let set = false;
          while (k < n && text[k] !== "\n" && (set || text[k] !== "/")) {
            if (text[k] === "\\") k += 1;
            else if (text[k] === "[") set = true;
            else if (text[k] === "]") set = false;
            k += 1;
          }
          if (text[k] === "/") {
            ID.lastIndex = k + 1;
            const end = k + 1 + (text.match(ID)?.[0].length ?? 0);
            push("str", "", i, end, sha256(text.slice(i, end)).slice(0, 16));
            i = end;
            continue;
          }
        }
      }
    }
    ID.lastIndex = i;
    const id = text.match(ID);
    if (id) {
      // `return` at the end of its line gives nothing back, whatever stands on the next one.
      ENDS.lastIndex = i + id[0].length;
      push("id", id[0], i, i + id[0].length, (lang === "js" || lang === "go") && /^(return|throw|break|continue|yield)$/.test(id[0]) && ENDS.test(text) ? "ends" : undefined);
      i += id[0].length;
      continue;
    }
    if (c >= "0" && c <= "9") {
      // `0..n` is a range, not a number with dots.
      NUM.lastIndex = i;
      let v = text.match(NUM)[0];
      const dots = v.indexOf("..");
      if (dots > 0) v = v.slice(0, dots);
      // `self.0.fee()` and `1u8.fee()`: a name behind a dot is no part of the number.
      const name = v.search(/\.[\p{ID_Start}_]/u);
      if (name > 0) v = v.slice(0, name);
      push("num", v, i, i + v.length);
      i += v.length;
      continue;
    }
    if (PAIRS.has(c + text[i + 1])) {
      push("p", c + text[i + 1], i, i + 2);
      i += 2;
      continue;
    }
    if (c === "(") {
      const back = word(1, (v) => v === "await") ? 2 : 1;
      conditions.push(word(back, (v) => v === "for" || (back === 1 && /^(if|while|with)$/.test(v))) ? out.at(-back).v : "");
    }
    if (c === ")") condition = conditions.pop() ?? "";
    if (c === "{") depth += 1;
    if (c === "}") {
      if (depth === base) return true;
      depth -= 1;
      if (templates.length && templates.at(-1) === depth) {
        templates.pop();
        push("p", "}", i, i + 1);
        i += 1;
        template();
        continue;
      }
    }
    push("p", c, i, i + 1);
    i += 1;
  }
  return false;
  };
  code();
  if (lang === "python") statements(out, text);
  return { tokens: out, comments };
}

/** Words that begin a statement with a block behind its colon. */
const OPENS = new Set("def class if elif else for while with try except finally async match case".split(" "));
/**
 * Where lines and what stands in front of them mean something (Python, ODIN-1151): the first token of each statement gets `deep`, how many
 * blocks it stands in, itself counted. It is part of what the token says, so a statement moved into a block is another one, and one written
 * with other spaces is not.
 */
function statements(toks, text) {
  const columns = [];
  let brackets = 0;
  let base = 0;
  let block = false;
  const head = (t, deep) => {
    t.deep = deep;
    t.h = `\n${deep}`;
  };
  toks.forEach((t, i) => {
    const p = toks[i - 1];
    const gap = text.slice(p?.end ?? 0, t.at);
    if (!brackets && (!p || (gap.includes("\n") && p.v !== "\\"))) {
      const before = text.slice(text.lastIndexOf("\n", t.at - 1) + 1, t.at);
      const column = [...before].reduce((n, c) => (c === "\t" ? n + 8 - (n % 8) : n + 1), 0);
      while (columns.length && columns.at(-1) > column) columns.pop();
      if (columns.at(-1) !== column) columns.push(column);
      base = columns.length;
      block = t.t === "id" && OPENS.has(t.v);
      head(t, base);
    } else if (!brackets && p.t === "p" && p.v === ";") head(t, block ? base + 1 : base);
    if (t.t !== "p") return;
    if (/^[([{]$/.test(t.v)) brackets += 1;
    else if (/^[)\]}]$/.test(t.v)) brackets = Math.max(0, brackets - 1);
  });
}

const CLOSE = { "(": ")", "[": "]", "{": "}" };

/** For each opening bracket's index, its closing one's; an unclosed one closes at the end of the file. */
export function brackets(toks) {
  const to = new Map();
  const open = [];
  toks.forEach((k, i) => {
    if (k.t !== "p") return;
    if (CLOSE[k.v]) open.push(i);
    else if (k.v === ")" || k.v === "]" || k.v === "}") {
      // A bracket that does not match closes the nearest one it can: a file being edited is still read.
      for (let j = open.length - 1; j >= 0; j--) {
        if (CLOSE[toks[open[j]].v] === k.v) {
          for (const o of open.splice(j)) to.set(o, i);
          break;
        }
      }
    }
  });
  for (const o of open) to.set(o, toks.length - 1);
  return to;
}
