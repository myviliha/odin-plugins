/**
 * Source text as tokens, without its comments, and with strings kept apart (ODIN-1039): what reads the structure of code must not be
 * misled by a brace in a string or a name in a comment. Nothing is run and nothing is downloaded. Standard library only.
 * A token is { t, v, line, at, end }: t is "id", "str", "num", or "p" for one character of punctuation (and `=>`, `::`, `->` as one).
 */

const ID = /[\p{ID_Start}$_][\p{ID_Continue}$]*/uy;
const NUM = /\d(?:[\w.]*\w)?/y;
const PAIRS = new Set(["=>", "::", "->"]);
const REGEX_AFTER = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do", "yield", "await"]);

/** @param {string} lang "js", "rust" or "python" */
export function tokens(text, lang) {
  const out = [];
  const comments = [];
  let i = 0;
  let line = 1;
  const n = text.length;
  // Where a template literal's ${ was opened: the brace depth to come back to.
  const templates = [];
  let depth = 0;
  const push = (t, v, at, end) => out.push({ t, v, line, at, end });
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
  const quoted = (q, multi) => {
    let k = i + 1;
    while (k < n && text[k] !== q) {
      if (text[k] === "\\") k += 1;
      else if (text[k] === "\n" && !multi) return false;
      k += 1;
    }
    if (k >= n) return false;
    push("str", text.slice(i + 1, k), i, k + 1);
    lines(i, k + 1);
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
  while (i < n) {
    const c = text[i];
    if (c === "\n") {
      line += 1;
      i += 1;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      i += 1;
      continue;
    }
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
      } else if (!quoted(c, false)) i += 1;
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
        push("str", text.slice(from, to < 0 ? n : to), i, end);
        lines(i, end);
        i = end;
        continue;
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
          push("str", "", i, i + ch[0].length);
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
        // In the text between JSX tags an apostrophe opens nothing: it does not close on its line.
        if (!quoted(c, false)) i += 1;
        continue;
      }
      if (c === "`") {
        i += 1;
        template();
        continue;
      }
      if (c === "/") {
        const p = out.at(-1);
        const starts = !p || (p.t === "p" ? !(p.v === ")" || p.v === "]" || p.v === "}" || p.v === "<") : p.t === "id" && REGEX_AFTER.has(p.v));
        if (starts && text[i + 1] !== ">") {
          let k = i + 1;
          let set = false;
          while (k < n && text[k] !== "\n" && (set || text[k] !== "/")) {
            if (text[k] === "\\") k += 1;
            else if (text[k] === "[") set = true;
            else if (text[k] === "]") set = false;
            k += 1;
          }
          if (text[k] === "/") {
            push("str", "", i, k + 1);
            i = k + 1;
            ID.lastIndex = i;
            const flags = text.match(ID);
            if (flags) i += flags[0].length;
            continue;
          }
        }
      }
    }
    ID.lastIndex = i;
    const id = text.match(ID);
    if (id) {
      push("id", id[0], i, i + id[0].length);
      i += id[0].length;
      continue;
    }
    if (c >= "0" && c <= "9") {
      // `0..n` is a range, not a number with dots.
      NUM.lastIndex = i;
      let v = text.match(NUM)[0];
      const dots = v.indexOf("..");
      if (dots > 0) v = v.slice(0, dots);
      push("num", v, i, i + v.length);
      i += v.length;
      continue;
    }
    if (PAIRS.has(c + text[i + 1])) {
      push("p", c + text[i + 1], i, i + 2);
      i += 2;
      continue;
    }
    if (c === "{") depth += 1;
    if (c === "}") {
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
  return { tokens: out, comments };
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
