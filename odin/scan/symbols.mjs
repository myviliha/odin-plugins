/**
 * One file's structure (ODIN-1039, requirements/company-map/code-map.md): its classes, functions, methods, types, shared constants and
 * test cases, with their lines, doc comments and a hash of each definition, and every call and use with the name it was made by. Who a
 * name stands for is told in resolve.mjs. A function's body, a constant's value and a default value are read and never kept.
 * TypeScript, JavaScript and Rust (ODIN-1045); the others stand in a module each (languages.mjs). Standard library only; nothing is run.
 */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { isTestPath } from "./files.mjs";
import { brackets, saidBy, tokens } from "./lex.mjs";
import { holdsSecret } from "./health.mjs";
import { LANGUAGES, languageOf } from "./languages.mjs";
import { GIT_ENV, GIT_SAYS, gitRuns, harmless, LONGEST_LINE, shellWords, startedBy, startsOf, startsPrograms } from "./starts.mjs";

export const langOf = (path) => (/\.(m?[jt]sx?|cjs|cts|mts)$/.test(path) && !/\.d\.[cm]?ts$/.test(path) ? "js" : path.endsWith(".rs") ? "rust" : (languageOf(path) ?? null));

/** The settings of a JavaScript test tool that name files it runs before the tests, or around them. */
export const TEST_SETTING = /^(setupFiles(After\w+)?|globalSetup|globalTeardown|testEnvironment|environment|snapshotSerializers|resolver|runner|testRunner|require|import)$/;

/** Of those, the ones that name nothing but such files: one that cannot be told means any file. */
const SETUP_KEY = /^(setupFiles(After\w+)?|globalSetup|globalTeardown)$/;

/** Functions that give the path they are given, or a list as it is. */
const GIVES_PATH = /^(join|resolve|normalize|URL|fileURLToPath|filter|flat|concat)$/;

const words = (s) => new Set(s.split(" "));
const JS_KEY = words("if for while switch catch return typeof function await yield delete void throw new in of do else case instanceof super import export default class extends const let var this as satisfies keyof readonly infer is asserts");
/** Of those, the ones with brackets and a block that is no function's. */
const JS_BLOCK = words("if for while switch catch await with");
/** Of those, the ones a function can be called by. */
const JS_SOFT = words("of as satisfies keyof infer is asserts readonly");
const RS_KEY = words("if for while match return fn let mut pub use mod impl trait struct enum type const static loop else in as ref move where unsafe async await dyn break continue crate super self Self");

const DOC_CHARS = 300;
/** Of `a.b.c.d()` this many names are read back: what stands further away says nothing more, and each call would read it all again. */
const LONGEST_CHAIN = 32;

/** A comment as plain text: its markers and tags off, its first paragraph, and nothing that holds a known kind of key. */
export function plainDoc(raw) {
  const lines = raw.split("\n").map((l) => l.replace(/^\s*(?:\/\*\*+!?|\/\*!?|\*\/|\*(?!\/)|\/\/[/!]?|#+!?)\s?/, "").replace(/\*\/\s*$/, "").trim());
  const out = [];
  for (const l of lines) {
    if (l.startsWith("@")) break;
    if (!l) {
      if (out.length) break;
      continue;
    }
    out.push(l);
  }
  const text = out.join(" ").replace(/\s+/g, " ").trim();
  if (!text || holdsSecret(text)) return undefined;
  return text.length > DOC_CHARS ? `${text.slice(0, DOC_CHARS - 1)}\u2026` : text;
}

/** The comment block that ends on the line above `line`. */
function docAbove(comments, line, keep) {
  const got = [];
  let next = line;
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i];
    if (c.end >= line) continue;
    if (c.end !== next - 1) {
      if (c.end < next - 1) break;
      continue;
    }
    if (!keep(c.text)) break;
    got.unshift(c.text);
    next = c.line;
  }
  return got.length ? plainDoc(got.join("\n")) : undefined;
}

const hashOf = (toks, from, to) => {
  const h = createHash("sha256");
  for (let i = from; i <= to && i < toks.length; i++) h.update(saidBy(toks[i]));
  return h.digest("hex").slice(0, 16);
};

const mixed = (a, b) => createHash("sha256").update(`${a} ${b}`).digest("hex").slice(0, 16);

const TESTS = new Set(["test", "suite"]);
const RUNS = new Set(["function", "method", ...TESTS]);

/**
 * Where the inside of a function begins and ends in its tokens: what may change without its callers noticing (ODIN-1138). Null when that
 * cannot be told, and always when the language works out what it returns from its inside: TypeScript with no written return type, and a
 * Rust `-> impl Trait`.
 */
function inside(t, to, lang, typed, s) {
  const is = (i, x) => t[i]?.t === "p" && t[i].v === x;
  const last = is(s.to, ";") || is(s.to, ",") ? s.to - 1 : s.to;
  /** The first `x` outside every bracket. */
  const first = (x, end = last) => {
    for (let i = s.from; i <= end; i = to.has(i) ? to.get(i) + 1 : i + 1) if (is(i, x)) return i;
    return -1;
  };
  if (LANGUAGES[lang]?.change.wholeLines) {
    const colon = first(":");
    return colon < 0 ? null : [colon + 1, s.to];
  }
  let open = -1;
  if (is(last, "}")) for (let i = s.from; i < last && open < 0; i = to.has(i) ? to.get(i) + 1 : i + 1) if (to.get(i) === last) open = i;
  if (open < 0) return null;
  if (lang === "rust") {
    const arrow = first("->", open);
    for (let i = arrow; arrow >= 0 && i < open; i++) if (t[i].t === "id" && t[i].v === "impl") return null;
  } else if (typed && !/(?:^|\.)constructor$/.test(s.name) && !TESTS.has(s.kind) && first(":", open) < 0) return null;
  return [open + 1, last - 1];
}

/**
 * A definition's outside: its tokens without the inside of the functions in it, itself included. Undefined when that is all of it.
 * `insides` are in the order they begin, the longer first.
 */
function outside(t, insides, s) {
  let [low, high] = [0, insides.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    if (insides[mid][0] < s.from) low = mid + 1;
    else high = mid;
  }
  const holes = [];
  for (; low < insides.length && insides[low][0] <= s.to; low++) if (insides[low][1] <= s.to) holes.push(insides[low]);
  if (!holes.length) return undefined;
  const h = createHash("sha256");
  let i = s.from;
  for (const [a, b] of [...holes, [s.to + 1, s.to + 1]]) {
    for (; i < a && i < t.length; i++) h.update(saidBy(t[i]));
    i = Math.max(i, b + 1);
  }
  return h.digest("hex").slice(0, 16);
}

/** What the readers of all languages share: the tokens, their brackets, and the lists they fill. */
function reading(text, lang) {
  const { tokens: t, comments } = tokens(text, lang);
  const to = brackets(t);
  const r = { lang, symbols: [], refs: [], imports: [], exports: [], bindings: [], uses: [], within: [], mods: [], fields: {}, locals: [] };
  const v = (i) => (t[i]?.t === "p" || t[i]?.t === "id" ? t[i].v : "");
  const is = (i, x) => v(i) === x;
  const id = (i) => (t[i]?.t === "id" ? t[i].v : null);
  /** Past the bracket that opens at i, or past i. */
  const skip = (i) => (to.has(i) ? to.get(i) + 1 : i + 1);
  /** From a `<`, past its matching `>`; i itself when it is not a list of types. */
  const angle = (i) => {
    let d = 0;
    for (let k = i; k < t.length && k < i + 400; k++) {
      if (is(k, "<")) d += 1;
      else if (is(k, ">")) {
        d -= 1;
        if (!d) return k + 1;
      } else if (is(k, "(") || is(k, "[") || is(k, "{")) k = to.get(k) ?? k;
      else if (is(k, ";") || is(k, ")") || is(k, "}") || is(k, "]")) return i;
    }
    return i;
  };
  const decl = new Set();
  /** Many names can be given in one text (a group of constants in Go): it is worked out once. */
  let last = {};
  const hashed = (from, end) => {
    if (last.from !== from || last.end !== end) last = { from, end, hash: hashOf(t, from, end) };
    return last.hash;
  };
  /** A symbol from token `from` to token `end`; `name` sits at token `at` (-1 when it has none of its own). */
  const add = (kind, name, from, end, at, more = {}) => {
    const s = { name, kind, line: t[more.lineAt ?? from].line, end: t[Math.min(end, t.length - 1)].line, hash: hashed(from, end), from, to: end, ...more };
    delete s.lineAt;
    if (at >= 0) decl.add(at);
    r.symbols.push(s);
    return s;
  };
  r.tokens = t;
  return { t, comments, to, r, v, is, id, skip, angle, add, decl };
}

// ---------------------------------------------------------------- TypeScript and JavaScript

const jsDoc = (c) => c.startsWith("/**") || c.startsWith("//");

/** Where the names stand that a pattern binds, `{ a, b: c = X.y, ...d }`, `[a]`, or a list of parameters: never one inside a default. */
function patternNames(C, open) {
  const { to, is, id, skip, angle } = C;
  const out = [];
  const end = to.get(open) ?? open;
  for (let k = open + 1; k < end; k++) {
    while (is(k, ".")) k += 1;
    const key = is(open, "{") ? skip(k) : k;
    if (is(open, "{") && is(key, ":")) k = key + 1;
    if (is(k, "{") || is(k, "[")) out.push(...patternNames(C, k));
    else if (id(k)) out.push(k);
    // To the next one: past its type and its default.
    while (k < end && !is(k, ",")) k = to.has(k) ? skip(k) : is(k, "<") && angle(k) > k ? angle(k) : k + 1;
  }
  return out;
}

/** The class of what stands at k, when that is `new Name(…)` and nothing is asked of it at once: `new Client().connect()` is no Client. */
function madeOf({ is, id, v, skip, angle }, k) {
  if (!is(k, "new") || !/^[A-Z]/.test(id(k + 1) ?? "")) return null;
  let end = k + 2;
  if (is(end, "<")) end = angle(end);
  if (is(end, "(")) end = skip(end);
  return [".", "?", "[", "!"].includes(v(end)) ? null : id(k + 1);
}

function readJs(text, path) {
  const C = reading(text, "js");
  const { t, to, r, v, is, id, skip, angle, add, decl, comments } = C;
  const docFor = (i) => docAbove(comments, t[i].line, jsDoc);
  const newLine = (i) => i > 0 && i < t.length && t[i].line > t[i - 1].line;
  /** True where a statement can end before token i with no `;`. */
  const breaks = (i) => {
    if (!newLine(i)) return false;
    const p = t[i - 1];
    const n = t[i];
    // A key word that is a name here: `lib.default`, `as const`, `= of`.
    const named = p.t === "id" && (!JS_KEY.has(p.v) || is(i - 2, ".") || (p.v === "const" && is(i - 2, "as")) || (/^(=|=>|[?:+*/%&|!(,[-])$/.test(v(i - 2)) && /^(is|of|as|satisfies)$/.test(p.v)) || (/^(=|=>)$/.test(v(i - 2)) && p.v === "asserts") || (is(i - 2, "return") && /^(is|of|as|satisfies)$/.test(p.v)));
    // `map.get("a")!` with nothing after it on its line.
    const sure = p.v === "!" && i > 1 && t[i - 2].line === p.line && (t[i - 2].t === "id" || is(i - 2, ")") || is(i - 2, "]"));
    // `n++`, whether it is read as one mark or as two.
    const counted = /^(\+\+?|--?)$/.test(p.v) && p.t === "p" && (p.v.length === 2 || (is(i - 2, p.v) && t[i - 2].line === p.line)) && ((k) => k > 0 && t[k].line === p.line && (t[k].t === "id" || is(k, ")") || is(k, "]")))(i - (p.v.length === 2 ? 2 : 3));
    const ends = counted || p.t === "str" || p.t === "num" || named || sure || p.v === ")" || p.v === "]" || p.v === "}" || p.v === ">" || p.v === "this";
    const starts = (n.t === "id" && !words("in instanceof as satisfies extends of").has(n.v)) || n.v === "@" || n.v === "}";
    return ends && starts;
  };
  /** From token i: past a type annotation, stopping before a body, `=`, `,`, `;` or a closing bracket. */
  const type = (i, stop = []) => {
    let operand = true;
    while (i < t.length) {
      const x = v(i);
      if (operand) {
        if (x === "{" || x === "(" || x === "[") i = skip(i);
        else if (x === "<") {
          i = angle(i);
          continue;
        } else if (x === "|" || x === "&" || x === "-") {
          i += 1;
          continue;
        } else i += 1;
        operand = false;
        if (words("typeof keyof readonly unique infer new asserts abstract").has(x)) operand = true;
        continue;
      }
      if (stop.includes(x) || breaks(i)) return i;
      if (x === "|" || x === "&" || x === "." || x === "=>" || x === "is" || x === "extends" || x === "?" || x === ":") {
        operand = true;
        i += 1;
      } else if (x === "<") {
        const after = angle(i);
        if (after === i) return i;
        i = after;
      } else if (x === "[") i = skip(i);
      else return i;
    }
    return i;
  };
  /** From token i: the end of an expression statement (the last token of it). */
  const stmtEnd = (i, stopComma = false) => {
    while (i < t.length) {
      const x = v(i);
      if (x === ";" || (stopComma && x === ",")) return i - 1;
      if (x === ")" || x === "]" || x === "}") return i - 1;
      if (to.has(i)) {
        i = to.get(i) + 1;
      } else i += 1;
      if (breaks(i)) return i - 1;
    }
    return t.length - 1;
  };
  /** The type a plain annotation or `new X(` names: what a receiver can be told by. */
  const named = (i) => {
    const n = id(i);
    if (!n || !/^[A-Z]/.test(n) || is(i + 1, ".")) return null;
    // `Cart | null` is a Cart; `Cart | Order` can be either.
    const past = is(i + 1, "<") ? angle(i + 1) : i + 1;
    return (is(past, "|") && !/^(null|undefined)$/.test(v(past + 1))) || is(past, "&") || is(past, "[") ? null : n;
  };
  /** A parameter list at `open`: its names and their types, for the holder `from`. */
  const params = (open, from, owner) => {
    const end = to.get(open) ?? open;
    let i = open + 1;
    while (i < end) {
      let kept = false;
      while (is(i, "@")) i = skip(skip(i + 1) - 1);
      while (words("private public protected readonly override").has(v(i))) {
        kept = true;
        i += 1;
      }
      if (is(i, ".")) i += 3;
      if (is(i, "{") || is(i, "[")) {
        for (const k of patternNames(C, i)) r.locals.push({ from, name: id(k) });
        i = skip(i);
      } else if (id(i)) {
        const n = id(i);
        r.locals.push({ from, name: n, at: i });
        decl.add(i);
        i += 1;
        if (is(i, "?")) i += 1;
        if (is(i, ":") && named(i + 1)) {
          r.bindings.push({ from, name: n, type: named(i + 1) });
          if (kept && owner) r.fields[`${owner}.${n}`] = named(i + 1);
        }
      }
      // To the next parameter: past its type and its default.
      while (i < end && !is(i, ",")) i = to.has(i) ? to.get(i) + 1 : is(i, "<") && angle(i) > i ? angle(i) : i + 1;
      i += 1;
    }
  };
  /** From `(` of a function: [the last token of the function, whether it has a body]. */
  const fnRest = (open) => {
    let i = skip(open);
    if (is(i, ":")) i = type(i + 1, ["{", "=>", ";", ",", "="]);
    if (is(i, "=>")) i += 1;
    if (is(i, "{")) return [to.get(i) ?? i, true];
    return [i - 1, false];
  };
  /** An arrow function or `function` expression starting at i: { open } or { param } or null. */
  const fnValue = (i) => {
    if (is(i, "async") && !is(i + 1, "=>")) i += 1;
    if (is(i, "function")) {
      let k = i + 1;
      while (k < t.length && !is(k, "(")) k += 1;
      return { open: k };
    }
    if (is(i, "<")) i = angle(i);
    if (is(i, "(")) {
      let k = skip(i);
      if (is(k, ":")) k = type(k + 1, ["=>", "{", ";", ",", "="]);
      return is(k, "=>") ? { open: i } : null;
    }
    if (id(i) && is(i + 1, "=>")) return { param: i };
    return null;
  };
  const heritage = (i, holder, owner) => {
    while (i < t.length && !is(i, "{")) {
      const word = v(i);
      if (word === "extends" || word === "implements") {
        let k = i + 1;
        for (;;) {
          let n = id(k);
          if (!n) break;
          let receiver;
          k += 1;
          while (is(k, ".") && id(k + 1)) {
            receiver = receiver ? `${receiver}.${n}` : n;
            n = id(k + 1);
            k += 2;
          }
          r.refs.push({ at: k - 1, name: n, kind: word, receiver, owner, line: t[k - 1].line, from: holder });
          decl.add(k - 1);
          if (is(k, "<")) k = angle(k);
          if (is(k, "(")) k = skip(k);
          if (!is(k, ",")) break;
          k += 1;
        }
        i = k;
      } else i = is(i, "<") && angle(i) > i ? angle(i) : skip(i);
    }
    return i;
  };
  const members = (open, cls) => {
    const end = to.get(open) ?? t.length - 1;
    let i = open + 1;
    while (i < end) {
      if (is(i, ";") || is(i, ",")) {
        i += 1;
        continue;
      }
      const start = i;
      while (is(i, "@")) {
        i += 2;
        while (is(i, ".")) i += 2;
        if (is(i, "(")) i = skip(i);
      }
      while (words("public private protected static readonly abstract override declare async get set accessor").has(v(i)) && !["(", "=", ":", ";", "<", "?"].includes(v(i + 1))) i += 1;
      if (is(i, "*")) i += 1;
      if (is(i, "{")) {
        i = skip(i);
        continue;
      }
      if (is(i, "#")) i += 1;
      let name = id(i);
      const nameAt = i;
      if (!name && t[i]?.t === "str") name = t[i].v;
      if (is(i, "[")) {
        i = skip(i);
        name = null;
      } else i += 1;
      if (is(i, "?") || is(i, "!")) i += 1;
      if (is(i, "<")) i = angle(i);
      if (is(i, "(")) {
        const [last, body] = fnRest(i);
        if (body && name) {
          const s = add("method", `${cls}.${name}`, start, last, nameAt, { owner: cls, doc: docFor(start) });
          params(i, s.from, cls);
        } else if (name) decl.add(nameAt);
        i = last + 1;
        continue;
      }
      let annotated = null;
      if (is(i, ":")) {
        annotated = named(i + 1);
        i = type(i + 1, ["=", ";", ",", "}"]);
      }
      if (is(i, "=")) {
        const fn = fnValue(i + 1);
        const last = stmtEnd(i + 1);
        if (fn && name) {
          const s = add("method", `${cls}.${name}`, start, last, nameAt, { owner: cls, doc: docFor(start) });
          if (fn.open !== undefined) params(fn.open, s.from, cls);
        }
        annotated = madeOf(C, i + 1) ?? annotated;
        i = last + 1;
      }
      if (name) {
        decl.add(nameAt);
        if (annotated) r.fields[`${cls}.${name}`] = annotated;
      }
      if (i === start) i += 1;
    }
  };
  const specifiers = (open) => {
    const out = [];
    let i = open + 1;
    const end = to.get(open) ?? open;
    while (i < end) {
      if (is(i, "type") && (id(i + 1) || t[i + 1]?.t === "str")) i += 1;
      const imported = id(i) ?? t[i]?.v;
      let local = imported;
      decl.add(i);
      i += 1;
      if (is(i, "as")) {
        local = id(i + 1) ?? t[i + 1]?.v;
        decl.add(i + 1);
        i += 2;
      }
      out.push({ imported, local });
      while (i < end && !is(i, ",")) i += 1;
      i += 1;
    }
    return out;
  };
  const statements = (first, last) => {
    let i = first;
    while (i <= last) {
      const start = i;
      let exported = false;
      let dflt = false;
      while (is(i, "@")) {
        i += 2;
        while (is(i, ".")) i += 2;
        if (is(i, "(")) i = skip(i);
      }
      if (is(i, "import") && !is(i + 1, "(") && !is(i + 1, ".")) {
        let k = i + 1;
        const typeOnly = is(k, "type") && !is(k + 1, "from") && !is(k + 1, ",");
        if (typeOnly) k += 1;
        const names = [];
        let star;
        let def;
        while (k <= last && t[k].t !== "str" && !is(k, ";")) {
          if (is(k, "{")) {
            names.push(...specifiers(k));
            k = skip(k);
          } else if (is(k, "*")) {
            star = id(k + 2);
            decl.add(k + 2);
            k += 3;
          } else if (id(k) && !is(k, "from") && !is(k, "require")) {
            def = id(k);
            decl.add(k);
            k += 1;
          } else k += 1;
        }
        if (t[k]?.t === "str") r.imports.push({ spec: t[k].v, names, star, default: def, line: t[start].line, ...(typeOnly ? { type: true } : {}) });
        i = k + 1;
        if (is(i, ")")) i += 1;
        continue;
      }
      if (is(i, "export")) {
        exported = true;
        i += 1;
        const typeOnly = is(i, "type") && (is(i + 1, "{") || is(i + 1, "*")) ? { type: true } : {};
        if (typeOnly.type) i += 1;
        if (is(i, "*")) {
          let k = i + 1;
          let as;
          if (is(k, "as")) {
            as = id(k + 1);
            k += 2;
          }
          if (is(k, "from")) r.exports.push({ star: true, as, from: t[k + 1]?.v, line: t[start].line, ...typeOnly });
          i = k + 2;
          continue;
        }
        if (is(i, "{")) {
          const list = specifiers(i);
          let k = skip(i);
          let from;
          if (is(k, "from")) {
            from = t[k + 1]?.v;
            k += 2;
          }
          for (const s of list) r.exports.push({ name: s.local, local: s.imported, from, line: t[start].line, ...typeOnly });
          i = k;
          continue;
        }
        if (is(i, "default")) {
          dflt = true;
          i += 1;
        }
        if (is(i, "=")) i += 1;
      }
      while ((is(i, "declare") || is(i, "abstract") || is(i, "async")) && !is(i + 1, "(") && !is(i + 1, "=>")) i += 1;
      const word = v(i);
      const flags = (s) => {
        if (exported) s.exported = true;
        if (dflt) s.default = true;
        s.doc = docFor(start);
        return s;
      };
      if (word === "function") {
        let k = i + 1;
        if (is(k, "*")) k += 1;
        const nameAt = id(k) ? k : -1;
        const name = id(k) ?? "default";
        if (nameAt >= 0) k += 1;
        if (is(k, "<")) k = angle(k);
        const [end, body] = fnRest(k);
        if (body) params(k, flags(add("function", name, start, end, nameAt)).from);
        else if (nameAt >= 0) decl.add(nameAt);
        i = end + 1;
      } else if (word === "class") {
        const nameAt = id(i + 1) && !words("extends implements").has(id(i + 1)) ? i + 1 : -1;
        const name = nameAt >= 0 ? id(i + 1) : "default";
        let k = nameAt >= 0 ? i + 2 : i + 1;
        if (is(k, "<")) k = angle(k);
        const refsBefore = r.refs.length;
        const body = heritage(k, -1, name);
        const end = to.get(body) ?? t.length - 1;
        const s = flags(add("class", name, start, end, nameAt));
        for (const ref of r.refs.slice(refsBefore)) ref.from = s.from;
        members(body, name);
        i = end + 1;
      } else if ((word === "interface" || word === "enum" || (word === "const" && is(i + 1, "enum"))) && id(i + (word === "const" ? 2 : 1))) {
        const nameAt = i + (word === "const" ? 2 : 1);
        let k = nameAt + 1;
        if (is(k, "<")) k = angle(k);
        const refsBefore = r.refs.length;
        const body = heritage(k, -1, id(nameAt));
        const end = to.get(body) ?? t.length - 1;
        const s = flags(add(word === "interface" ? "interface" : "enum", id(nameAt), start, end, nameAt));
        for (const ref of r.refs.slice(refsBefore)) ref.from = s.from;
        i = end + 1;
      } else if (word === "type" && id(i + 1) && (is(i + 2, "=") || is(i + 2, "<"))) {
        let k = i + 2;
        if (is(k, "<")) k = angle(k);
        const end = type(k + 1, [";"]);
        flags(add("type", id(i + 1), start, end - 1, i + 1));
        i = end;
      } else if ((word === "namespace" || word === "module") && (id(i + 1) || t[i + 1]?.t === "str")) {
        let k = i + 2;
        while (k < t.length && !is(k, "{")) k += 1;
        // `Money.add` is told by the first of its names: a namespace is one definition, whatever it holds.
        if (id(i + 1) && !(is(i + 1, "global") && is(start, "declare"))) flags(add("class", id(i + 1), start, to.get(k) ?? t.length - 1, i + 1));
        else statements(k + 1, (to.get(k) ?? t.length) - 1);
        i = skip(k);
      } else if (word === "const" || word === "let" || word === "var") {
        let k = i + 1;
        const head = hashOf(t, start, i);
        for (let first = true; ; first = false) {
          // Each name after the first stands by itself, with the words before the first (`export const`) as its own.
          const from = first ? start : k;
          const whole = (s) => {
            if (first) return s;
            s.head = head;
            s.hash = mixed(head, s.hash);
            return s;
          };
          const pattern = is(k, "{") || is(k, "[") ? k : -1;
          const name = pattern < 0 ? id(k) : null;
          const nameAt = k;
          if (pattern < 0 && !name) break;
          k = pattern >= 0 ? skip(k) : k + 1;
          if (is(k, "!")) k += 1;
          let annotated = null;
          let fixed = false;
          if (is(k, ":")) {
            annotated = named(k + 1);
            k = type(k + 1, ["=", ";", ","]);
          }
          let end = k - 1;
          if (is(k, "=")) {
            const fn = fnValue(k + 1);
            end = stmtEnd(k + 1, true);
            if (name) {
              const kind = fn ? "function" : word === "const" ? "constant" : "variable";
              const s = flags(whole(add(kind, name, from, end, nameAt)));
              if (fn?.open !== undefined) params(fn.open, s.from);
              const made = madeOf(C, k + 1);
              if (made) [annotated, fixed] = [made, word === "const"];
              // An object's own functions are told apart by nothing else: a call to one stays a guess.
            } else if (pattern >= 0) for (const k of patternNames(C, pattern)) {
              whole(add("constant", id(k), from, end, -1, { quiet: true }));
              if (exported) (r.gives ??= []).push(id(k));
            }
            k = end + 1;
          } else if (name) flags(whole(add("variable", name, from, end, nameAt)));
          if (name && annotated) r.bindings.push({ from: -1, name, type: annotated, fixed });
          if (!is(k, ",")) break;
          k += 1;
        }
        i = Math.max(k, i + 1);
      } else if (dflt) {
        const fn = fnValue(i);
        const end = stmtEnd(i);
        if (fn) {
          const s = flags(add("function", "default", start, end, -1));
          if (fn.open !== undefined) params(fn.open, s.from);
          // A name alone is that definition. Anything else (`memo(Page)`, `{ … }`) has no name of its own: it is the file's top level.
        } else if (id(i) && (end === i || is(i + 1, ";"))) r.exports.push({ name: "default", local: id(i) });
        else (r.gives ??= []).push("default");
        i = end + 1;
      } else i = Math.max(stmtEnd(i) + 1, i + 1);
      if (is(i, ";")) i += 1;
      if (i <= start) i = start + 1;
    }
  };
  statements(0, t.length - 1);
  jsTests(C, path);
  jsInner({ ...C, named });
  jsRefs(C);
  return C.r;
}

/** The modules a test takes its words from, and the words; the second list only where a file is one of tests. */
/** Of what Rust starts: a script by its file, alone or in a line of words, and the programs that run what other files say. */
const SCRIPT_FILE = /(^|[\s/"'=])[\w.-]+\.(sh|bash|zsh|ps1|bat|cmd|py|rb|pl|[cm]?js|[cm]?ts)(?=$|[\s"';|&)])/;
/** Crates whose own functions start a program that is named first. */
const RUN_CRATES = /^(duct|xshell|run_script|subprocess)$/;
const TEST_TOOL = /^(node:test|vitest|bun:test|mocha|ava|tap|uvu|@jest\/globals|@playwright\/test|@std\/testing\/bdd)$/;
/** Tools whose tests are written another way: `tape("adds", …)`, `t.test(…)`, `new RuleTester().run(…)`. */
const OTHER_TOOL = /^(tape|tap|ava|uvu|zora|qunit|eslint|@typescript-eslint\/rule-tester|(node:)?assert(\/strict)?)$/;
const TEST_WORD = { test: /^(it|test)$/, suite: /^describe$/ };
const MORE_WORDS = { test: /^([xf]it|x?test|specify)$|^(it|test)[A-Z_]/, suite: /^([xf]describe|suite|context)$|^describe[A-Z_]/ };
/** What hangs on those words and is no test: a step inside one, what is done around them, their settings. */
const NO_TEST = new Set(["step", "extend", "use", "before", "after", "beforeEach", "afterEach", "beforeAll", "afterAll", "configure", "setTimeout", "slow", "info", "mock"]);
/** A title no text says, and the one test a file of tests has where none is recognised: it stands for whatever runs there. */
const UNSAID = "${...}";
const ANY_TEST = "(whole file)";

/** `it("…")`, `test("…")` and `describe("…")`, wherever they stand. */
function jsTests({ t, to, r, v, is, id, skip, angle, add, comments }, path) {
  /** `Deno.test(…)`: the one tool whose word hangs on a name. */
  const deno = (i) => is(i, "test") && is(i - 1, ".") && is(i - 2, "Deno");
  const tests = isTestPath(path) || r.imports.some((m) => TEST_TOOL.test(m.spec)) || t.some((_, i) => deno(i));
  /** What a file calls them itself: `import { test as check }`, `const it = base.extend(…)`, `const d = on ? describe : describe.skip`. */
  const called = new Map();
  const kindOf = (name) => {
    if (called.has(name)) return called.get(name);
    for (const kind of ["test", "suite"]) if (TEST_WORD[kind].test(name) || (tests && MORE_WORDS[kind].test(name))) return kind;
    return null;
  };
  if (tests) {
    for (const m of r.imports) {
      if (m.default && TEST_TOOL.test(m.spec)) called.set(m.default, "test");
      for (const n of m.names) if (n.imported !== n.local && kindOf(n.imported ?? "")) called.set(n.local, kindOf(n.imported));
    }
    for (let i = 0; i < t.length; i++) {
      if (!(is(i, "const") || is(i, "let") || is(i, "var")) || !id(i + 1) || !is(i + 2, "=")) continue;
      for (let k = i + 3; k < Math.min(t.length, i + 24) && !is(k, ";") && !(k > i + 3 && t[k].line > t[k - 1].line && !is(k, ".") && !is(k, "?") && !is(k, ":")); k = skip(k)) {
        if (id(k) && kindOf(id(k)) && !is(k - 1, ".") && !is(k + 1, "(")) called.set(id(i + 1), kindOf(id(k)));
      }
    }
  }
  /** Where the value of a key stands in the object that opens at `open`; -1 for none. */
  const inObject = (open, key) => {
    for (let j = open + 1; j < (to.get(open) ?? open); j = skip(j)) if (is(j, key) && is(j + 1, ":")) return j + 2;
    return -1;
  };
  const suites = [];
  const within = []; // every suite, with where it stands
  // A test written in a function is one of whoever calls that function, often from another file: here it is what the function does.
  const inside = new Int32Array(t.length + 2);
  for (const s of r.symbols) {
    if (s.kind !== "function" && s.kind !== "method") continue;
    inside[s.from + 1] += 1;
    inside[Math.min(s.to, t.length) + 1] -= 1;
  }
  for (let i = 1; i < inside.length; i++) inside[i] += inside[i - 1];
  const titled = new Map(); // a word of the file's own -> how its title is put together
  let found = 0;
  let deeper = 0; // tests written in a function
  for (let i = 0; i < t.length; i++) {
    const word = id(i);
    const kind = word && kindOf(word);
    if (!kind || (is(i - 1, ".") && !is(i - 2, ".") && !deno(i)) || is(i - 1, "function")) continue;
    let k = i + 1;
    const how = [];
    // Past `.only`, `.each([…])`, `.skipIf(…)` and a table written in a template, to the bracket with the title.
    for (;;) {
      if (is(k, ".") && id(k + 1)) {
        how.push(id(k + 1));
        k += 2;
      } else if (is(k, "<") && angle(k) > k) k = angle(k);
      else if (how.length && t[k]?.t === "str") {
        k += 1;
        while (is(k, "{") && t[skip(k)]?.t === "str") k = skip(k) + 1;
      } else if (is(k, "(") && is(skip(k), "(") && (how.length || tests)) k = skip(k);
      else break;
    }
    if (!is(k, "(") || how.some((h) => NO_TEST.has(h))) continue;
    const end = to.get(k) ?? t.length - 1;
    // A method or a function called so, not a call of one.
    if (is(end + 1, "{")) continue;
    let stop = k + 1;
    while (stop < end && !is(stop, ",")) stop = skip(stop);
    // `Deno.test({ name: "adds", fn() { … } })` has its title inside.
    const named = deno(i) && is(k + 1, "{");
    const titleAt = named ? inObject(k + 1, "name") : k + 1;
    const said = t[titleAt]?.t === "str";
    const made = named || is(k + 1, "async") || is(k + 1, "function") || is(k + 1, "(") || is(k + 2, "=>");
    if (!named && !(said && stop === k + 2) && !(is(stop, ",") && (said || tests)) && !(tests && made)) continue;
    // A title put together while running keeps the parts that are written: `f is ${n}`.
    let whole = "";
    for (let j = said ? titleAt : k + 1; j < (named ? titleAt + 1 : stop); j = skip(j)) {
      if (t[j].t === "str") whole += t[j].v;
      else if (is(j, "{") && id(j + 1) && is(j + 2, "}")) whole += `\${${id(j + 1)}}`;
      else if (!is(j, "+") && !whole.endsWith(UNSAID)) whole += UNSAID;
    }
    // `const it = (name, fn) => test(`claude: ${name}`, fn)` is no test: it says how those written with it are called.
    let args = is(i - 1, "=>") && is(i - 2, ")") ? i - 3 : -1;
    while (args > 2 && to.get(args) !== i - 2) args = i - args > 40 ? -1 : args - 1;
    const slot = args > 2 && is(args - 1, "=") && kindOf(id(args - 2) ?? "") === "test" ? `\${${id(args + 1)}}` : null;
    if (slot && whole.includes(slot)) {
      titled.set(id(args - 2), (own) => whole.split(slot).join(own));
      continue;
    }
    const title = (titled.get(word) ?? String)(made && !said ? UNSAID : whole).slice(0, 160);
    if (inside[i]) {
      deeper += 1;
      continue;
    }
    const suite = kind === "suite" || how.includes("describe");
    if (!suite) found += 1;
    while (suites.length && suites.at(-1).to < i) suites.pop();
    const under = suites.map((s) => s.title);
    const name = holdsSecret(title) ? "(title not sent)" : [...under, title].join(" > ").slice(0, 240) || "(untitled)";
    add(suite ? "suite" : "test", name, i, end, -1, { doc: docAbove(comments, t[i].line, jsDoc) });
    if (suite) suites.push({ to: end, title: name === "(title not sent)" ? name : title });
    if (suite) within.push({ from: i, to: end, title: name });
  }
  // Its tests are made in a way that is not read. It stands at the file's end and depends, as every definition, on the file's top level.
  // So is a program among the tests that gives nothing to others, and one that takes in a tool whose tests have words of their own.
  const gives = r.exports.length || r.symbols.some((s) => s.exported || s.default) || t.some((x, i) => (is(i, "export") && is(i + 1, "default")) || (is(i, "module") && is(i + 1, ".") && is(i + 2, "exports")) || (is(i, "exports") && is(i + 1, ".")));
  const other = t.some((x, i) => x.t === "str" && OTHER_TOOL.test(x.v) && (is(i - 1, "from") || (is(i - 1, "(") && is(i - 2, "require"))));
  const runs = isTestPath(path) && (other || !gives) && ((deeper && !gives) || !/(^|[/._-])(set-?up|teardown|config|global|helpers?|utils?|fixtures?|mocks?|__mocks__|support|common)([/._-]|$)/i.test(path));
  if (!found && t.length && (/\.(test|spec)\.[cm]?[jt]sx?$/.test(path) || runs)) {
    r.symbols = r.symbols.filter((s) => s.kind !== "suite");
    add("test", ANY_TEST, t.length - 1, t.length - 1, -1);
  }
  // `describe("B", () => behaves(makeB))`: its tests stand in a function, under titles that are not read here.
  else for (const s of within) if (!r.symbols.some((x) => x.kind === "test" && x.from > s.from && x.from <= s.to)) add("test", `${s.title} > ${UNSAID}`, s.to, s.to, -1);
  // `module.exports = { "adds": function () { … } }` is a file of tests for mocha's `exports` and a helper for any other tool: which one it
  // is stands in the settings of the package (ODIN-1154).
  if (!r.symbols.some((s) => s.kind === "test") && isTestPath(path) && t.some((_, i) => (is(i, "module") && is(i + 1, ".") && is(i + 2, "exports")) || (is(i, "exports") && (is(i + 1, ".") || is(i + 1, "["))))) r.exported = { name: ANY_TEST, kind: "test", line: t.at(-1).line, end: t.at(-1).line, hash: hashOf(t, 0, t.length - 1) };
}

/** Names declared inside a definition: they belong to it, and a call to one of them leads nowhere else. */
function jsInner(C) {
  const { t, r, v, is, id, to, skip, named } = C;
  const opens = new Map([...to].map(([a, b]) => [b, a]));
  for (const s of r.symbols) {
    if (!["function", "method", "test", "suite", "constant", "variable"].includes(s.kind)) continue;
    for (let i = s.from + 1; i <= s.to && i < t.length; i++) {
      const word = v(i);
      if ((word === "function" || word === "catch") && (is(i + 1, "(") || is(i + 2, "("))) {
        if (id(i + 1)) r.locals.push({ from: s.from, name: id(i + 1), fn: true });
        const open = is(i + 1, "(") ? i + 1 : i + 2;
        for (const k of patternNames(C, open)) r.locals.push({ from: s.from, name: id(k), at: k });
      } else if (word === "function" && id(i + 1)) r.locals.push({ from: s.from, name: id(i + 1), fn: true });
      // `{ name(user) { … } }`: a method of an object inside, with or without the type it gives.
      else if (word === "(" && ((is(skip(i), "{") && !JS_BLOCK.has(v(i - 1))) || (is(skip(i), ":") && id(i - 1) && ["{", ",", ";", "}", "async"].includes(v(i - 2))))) for (const k of patternNames(C, i)) r.locals.push({ from: s.from, name: id(k), at: k });
      else if (word === "const" || word === "let" || word === "var") {
        if (id(i + 1)) {
          const fn = is(i + 2, "=") && (is(i + 3, "(") || is(i + 3, "async") || is(i + 3, "function") || is(i + 4, "=>"));
          r.locals.push({ from: s.from, name: id(i + 1), fn, at: i + 1 });
          let type = null;
          const made = is(i + 2, "=") && madeOf(C, i + 3);
          if (is(i + 2, ":") && named(i + 3)) type = id(i + 3);
          else if (made) type = made;
          // `fixed`: it is that for good, and not only at first or by what is said of it.
          if (type && i + 1 !== s.from) r.bindings.push({ from: s.from, name: id(i + 1), type, fixed: Boolean(made) && word === "const" });
        } else if (is(i + 1, "{") || is(i + 1, "[")) {
          const close = to.get(i + 1) ?? i + 2;
          // `const [open, setOpen] = useState(…)`: the setter is React's own, not something that cannot be told.
          const state = is(i + 1, "[") && is(close + 1, "=") && /^use(State|Reducer|Transition|OptimisticState)$/.test(id(close + 2) ?? "");
          for (const k of patternNames(C, i + 1)) r.locals.push({ from: s.from, name: id(k), fn: state });
        }
      } else if (word === "=>" && i > 1) {
        // Parameters of a function inside: `x =>` and `(a, b) =>`.
        if (id(i - 1)) r.locals.push({ from: s.from, name: id(i - 1), at: i - 1 });
        else if (is(i - 1, ")")) for (const k of patternNames(C, opens.get(i - 1) ?? i)) r.locals.push({ from: s.from, name: id(k), at: k });
      }
    }
  }
}

/** A path whose last part has no extension: `bin/cart`, `../lib/worker`. */
const SCRIPT = /^(\.{0,2}\/)*[\w@-]+(\/[\w@-]+)*$/;

/** A line that begins with a program that runs files or scripts, or has one behind a sign of the shell. */
const COMMAND = /^(node|npx|npm|pnpm|yarn|bunx|tsx|ts-node|bun|deno|python3?)\s/;
const LONG_COMMAND = /(^|[\s;&|(])(node|npx|npm|pnpm|yarn|bunx|tsx|ts-node|bun|deno|python3?)\s/;
/** A text that begins with the address of another machine, by its name: what stands behind it is no file of this repository. */
const ELSEWHERE = /^(https?|wss?|ftp):\/\/(?![^/:]{0,250}\b(localhost|test|local|internal|lan|home)(:\d+)?(\/|$))[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}(:\d+)?(\/|$)/i;

function jsRefs({ t, r, v, is, id, skip, angle, decl, to }) {
  const known = new Set(r.symbols.filter((s) => !s.owner).map((s) => s.name));
  for (const i of r.imports) for (const n of [...i.names.map((x) => x.local), i.star, i.default]) if (n) known.add(n);
  // `const require = (field, value) => …`: a function of the file's own, unless it is Node's under its usual name.
  const ownRequire = t.some((_, i) => is(i, "require") && (is(i - 1, "function") || (/^(const|let|var)$/.test(v(i - 1)) && is(i + 1, "=") && (is(i + 2, "(") || is(i + 2, "async") || is(i + 2, "function") || is(i + 3, "=>")))));
  // `const load = createRequire(import.meta.url)`: Node's `require` under another name.
  const loads = new Set();
  const stubs = new Set();
  t.forEach((_, i) => {
    if (!is(i, "createRequire")) return;
    const at = is(i - 1, ".") ? i - 3 : i - 1; // `module.createRequire`
    if (is(at, "=") && id(at - 1)) loads.add(id(at - 1));
  });
  // Tools that load a module with some of what it takes in replaced: `const proxyquire = require("proxyquire").noCallThru()`.
  const STUBS = /^(proxyquire|rewire|rewiremock|esmock|sandboxed-module|mock-require|import-fresh)$/;
  /** Behind such a tool and what is set on it, `proxyquire.noCallThru()`: its call, or the end where it is only given a name. 0: no tool. */
  const stubAt = (i) => {
    // By its name, too: a helper of the repository can give it, already set.
    let k = (stubs.has(id(i)) || /^(proxyquire|rewire|esmock)/i.test(id(i) ?? "")) && !decl.has(i) && !is(i - 1, ".") ? i + 1 : is(i, "require") && is(i + 1, "(") && t[i + 2]?.t === "str" && STUBS.test(t[i + 2].v) && is(i + 3, ")") ? i + 4 : 0;
    const past = (n) => (is(n, "<") && is(angle(n), "(") ? angle(n) : n); // `proxyquire<Cart>("./cart", {})`
    while (k && is(k, ".") && id(k + 1)) {
      const next = past(k + 2);
      if (/^(load|p|strict|proxy|around|module|require|reRequire)$/.test(id(k + 1))) return is(next, "(") ? next : 0;
      k = is(next, "(") ? skip(next) : k + 2;
    }
    return k && past(k);
  };
  t.forEach((x, i) => x.t === "str" && STUBS.test(x.v) && is(i - 1, "from") && id(i - 2) && stubs.add(id(i - 2)));
  t.forEach((_, i) => {
    const name = is(i - 2, ":") ? id(i - 3) : id(i - 1); // `const proxyquire: any = …`
    // `const { default: x } = require("esmock")`: its name stands inside.
    const inner = is(i, "=") && is(i - 1, "}") && id(i - 2) && is(i - 3, ":") && is(i - 4, "default") ? id(i - 2) : null;
    if (!is(i, "=") || !(name || inner)) return;
    // The same taken in by `await import(…)`.
    const awaited = is(i + 1, "await") && is(i + 2, "import") && is(i + 3, "(") && t[i + 4]?.t === "str" && STUBS.test(t[i + 4].v) && is(i + 5, ")");
    const end = awaited ? i + 6 : stubAt(i + 1);
    if (end && !is(end, "(")) stubs.add(inner ?? name);
  });
  // Whether the file starts programs or workers: a text without an extension can then name a module they begin in.
  const starts = t.some((x) => (x.t === "str" ? startsPrograms(x.v) : /^(fork|Worker|Bun|Deno)$/.test(x.v)));
  const started = startsOf({ t, to, is, id, v, skip }, r, starts);
  for (const at of started.cuts) r.refs.push({ at, name: "", kind: "module", line: t[at].line });
  // A file is told by its text, below; in another folder it is told here, too.
  for (const { at, ...ref } of started.refs) if (ref.kind !== "file" || ref.open || ref.cwd !== undefined) r.refs.push({ at, ...ref, line: t[at].line, ...(ref.kind === "file" ? { runs: true } : ref.kind === "script" ? { node: true } : {}) });
  /** A program or module by its path without an extension: `bin/cart`. */
  const script = (at, name, run = starts || /^\.{1,2}\//.test(name), more = {}) => {
    r.refs.push({ at, name, kind: "script", line: t[at].line, ...(run ? { module: true } : {}), ...more, ...started.inside.get(at) });
  };
  /** What a line of words starts by a name: a script of the package, a program of the repository, a folder. */
  const line = (at, text, more) => {
    const { found, cut } = startedBy(text);
    if (cut) r.refs.push({ at, name: "", kind: "module", line: t[at].line });
    for (const ref of found) if (ref.kind !== "file") r.refs.push({ at, ...ref, line: t[at].line, ...(ref.kind === "script" ? { node: true } : {}), text: true, ...more });
  };
  /** Whether a text is the rest of an address on another machine: `https://cdn.example.com/${v}/cart.js`, `new URL("/cart.js", "https://…")`. */
  const away = (i) => {
    if (is(i - 1, "(") && is(i - 2, "URL") && is(i + 1, ",") && t[i + 2]?.t === "str" && is(i + 3, ")")) return ELSEWHERE.test(t[i + 2].v);
    let k = i;
    for (let n = 0; n < 20 && k > 0 && is(k - 1, "}") && opened.has(k - 1); n++) k = opened.get(k - 1) - 1;
    return k !== i && t[k]?.t === "str" && ELSEWHERE.test(t[k].v);
  };
  const opened = new Map([...to].map(([a, b]) => [b, a]));
  /** `path.join(__dirname, "..", "src", "index.js")`: the path its written parts give, "" where there is none. */
  const joined = (i) => {
    if (!/^(join|resolve)$/.test(id(i) ?? "") || !is(i + 1, "(") || !to.has(i + 1)) return "";
    const close = to.get(i + 1);
    const parts = [];
    for (let k = i + 2; k < close; k = skip(k)) if (t[k].t === "str") parts.push(t[k].v);
    const path = parts.length ? posix.join(...parts) : "";
    return path.length <= 200 ? path : "";
  };
  /**
   * The same with where it begins: { path, open }. `join(CLI, "src/index.js")` with `CLI` written in this file is that folder's; where it is
   * worked out (`open`), the file can stand in any folder, though one of that name stands beside this one, too (ODIN-1154).
   */
  const placed = (i) => {
    const path = joined(i);
    if (!path) return { path };
    const first = i + 2;
    let end = first;
    while (end < to.get(i + 1) && !is(end, ",")) end = skip(end);
    if (t[first].t === "str" || is(first, "__dirname") || (is(first, "process") && is(first + 2, "cwd"))) return { path };
    const whole = started.place(i, to.get(i + 1) + 1);
    if (whole !== null && whole.length <= 200) return { path: whole };
    return { path, ...(started.place(first, end) === null ? { open: true } : {}) };
  };
  /** The files a setting names, as { said } or { from }, a constant of another file; `r.untold` where one is worked out. */
  const looked = new Set();
  let readTo = 0;
  const setting = (key, first, depth = 0) => {
    if (depth && looked.has(`${key} ${first}`)) return;
    looked.add(`${key} ${first}`);
    // `resolver: { … resolver: … }`: the outer one was read to its end.
    if (!SETUP_KEY.test(key) && first < readTo) return;
    let end = first;
    while (end < t.length && !/^[,;)\]}]$/.test(v(end)) && !(end > first && t[end].line > t[end - 1].line && depth)) end = skip(end);
    const put = (x) => (r.setups ??= []).push(x);
    if (is(first, "[") && skip(first) === end) {
      for (let k = first + 1; k < to.get(first); ) {
        let next = k;
        while (next < to.get(first) && !is(next, ",")) next = skip(next);
        if (next > k) setting(key, is(k, ".") && is(k + 1, ".") ? k + 3 : k, depth + 1);
        k = next + 1;
      }
      return;
    }
    let some = false;
    if (!SETUP_KEY.test(key)) readTo = Math.max(readTo, end);
    for (let k = first; k < end; k++) {
      // `setupFiles: find("begin")`: what a function gives is not read.
      if (SETUP_KEY.test(key) && id(k) && is(k + 1, "(") && !GIVES_PATH.test(id(k))) r.untold = true;
      const said = t[k].t === "str" ? t[k].v : placed(k).path;
      // A name that stands for itself: a constant of this file, or of another one.
      const name = !said && id(k) && !is(k - 1, ".") && !is(k + 1, ".") && !is(k + 1, "(") && !is(k + 1, ":") ? id(k) : null;
      const at = name && depth < 6 ? constant(name) : undefined;
      if (said) put({ said });
      else if (at !== undefined) setting(key, at, depth + 1);
      else if (name && r.imports.some((m) => m.default === name || m.names.some((n) => n.local === name))) put({ from: name, ...(SETUP_KEY.test(key) ? { sure: true } : {}) });
      else continue;
      some = true;
    }
    if (!some && SETUP_KEY.test(key) && end > first && !(end === first + 1 && /^(undefined|null|false|true)$/.test(v(first)))) r.untold = true;
  };
  /** Where the value of a constant of this file begins. */
  const constant = (name) => (constants ??= new Map(t.flatMap((_, k) => (/^(const|let|var)$/.test(v(k)) && id(k + 1) ? valueAt(k + 1) : [])))).get(name);
  let constants;
  const valueAt = (k) => {
    let at = k + 1;
    if (is(at, ":")) while (at < k + 40 && at < t.length && !is(at, "=") && !is(at, ";")) at = skip(at);
    return is(at, "=") ? [[id(k), at + 1]] : [];
  };
  let within = 0; // where the call ends whose parts were put together
  for (let i = 0; i < t.length; i++) {
    const name = id(i);
    // A module taken in while running: which of its names are used is not followed, so all of them are. Where the code works out which
    // module that is, nothing says what is reached.
    const atOnce = name === "createRequire" && is(i + 1, "(") && is((to.get(i + 1) ?? i) + 1, "(") ? to.get(i + 1) + 1 : 0;
    const stub = stubAt(i);
    if (atOnce || is(stub, "(") || ((/^(import|require)(Actual|Mock)?$/.test(name ?? "") || loads.has(name)) && !decl.has(i) && !(name === "require" && ownRequire) && (/(Actual|Mock)$/.test(name) || !is(i - 1, ".") || is(i - 2, ".")))) {
      const open = atOnce || stub || (is(i + 1, "<") ? angle(i + 1) : i + 1);
      const close = is(open, "(") ? to.get(open) : undefined;
      const written = t[open + 1]?.t === "str" && (is(open + 2, ")") || is(open + 2, ","));
      if (written && close !== undefined) r.refs.push({ at: i, name: t[open + 1].v, kind: "module", line: t[i].line });
      else if (close > open + 1 && !is(close + 1, "{")) r.refs.push({ at: i, name: "", kind: "module", line: t[i].line });
    }
    if (name === "import" && is(i + 1, ".") && is(i + 2, "meta") && is(i + 3, ".") && /^glob/.test(id(i + 4) ?? "")) r.refs.push({ at: i, name: "", kind: "module", line: t[i].line });
    // A file named beside this one: a worker, or one another program is given to run. `..` says only where to begin.
    if (name === "URL" && is(i + 1, "(") && t[i + 2]?.t === "str" && is(i + 3, ",") && is(i + 4, "import") && is(i + 6, "meta") && /^\.\.?\/(?!((.*\/)?\.{1,2}\/?)?$)/.test(t[i + 2].v)) r.refs.push({ at: i, name: t[i + 2].v, kind: "module", address: true, line: t[i].line });
    // The files a test tool runs before every test, where its settings name them.
    if (TEST_SETTING.test(name ?? "") && !/^(require|import)$/.test(name) && !is(i - 1, ".")) {
      if (is(i + 1, ":")) setting(name, i + 2);
      // `{ setupFiles }`
      else if (SETUP_KEY.test(name) && (is(i - 1, "{") || is(i - 1, ",")) && (is(i + 1, ",") || is(i + 1, "}"))) setting(name, i);
    }
    // mocha's other way to write tests: `ui: "exports"`.
    if (name === "ui" && is(i + 1, ":") && t[i + 2]?.t === "str" && t[i + 2].v === "exports") r.exportsUi = true;
    // Where jest's `<rootDir>` is, when a setting moves it.
    if (name === "rootDir" && is(i + 1, ":")) {
      let end = i + 2;
      while (end < t.length && !/^[,;)\]}]$/.test(v(end))) end = skip(end);
      const at = end === i + 3 && t[i + 2].t === "str" ? t[i + 2].v : started.place(i + 2, end);
      (r.roots ??= []).push(at);
    }
    // A program or a worker started by the name of its file: `join(here, "worker.mjs")`.
    const said = t[i].t === "str" ? t[i].v : null;
    const taken = is(i - 1, "from") || is(i - 1, "import") || (is(i - 1, "(") && /^(import|require)$/.test(id(i - 2) ?? "")); // An import, read as one.
    if (said !== null && !taken && said.length <= 200 && /^[\w@.\-/]+\.([cm]?[jt]sx?|py)$/.test(said)) {
      if (!away(i)) r.refs.push({ at: i, name: said, kind: "file", line: t[i].line, ...(starts && i > within ? { runs: true } : {}), ...started.inside.get(i) });
    }
    // One without an extension: `bin/cart`, or a module `fork` finds as an import does.
    else if (said !== null && !taken && said.length <= 200 && said.includes("/") && SCRIPT.test(said)) script(i, said);
    // The same in a line of words: `execSync("node build.mjs --fast")`, `run("A=1 ./src/cli.js | cat")`, `./bin/cart --help`.
    else if (said !== null && !taken && said.length <= LONGEST_LINE && /[\s"']/.test(said)) {
      const command = starts || COMMAND.test(said);
      // Behind `cd packages/a` a path begins there.
      const moved = command && /(^|[\s;&|(])cd\s/.test(said) ? { open: true } : {};
      if (/[./]/.test(said)) for (const w of new Set(said.replace(/\\(?=["'`])/g, "").split(/[\s"'`;|&()=<>]+/))) {
        if (!w.includes("/") && !command) continue;
        if (/^[\w@.\-/]+\.([cm]?[jt]sx?|py)$/.test(w)) r.refs.push({ at: i, name: w, kind: "file", line: t[i].line, ...(command ? { node: true } : {}), ...started.inside.get(i), ...moved });
        else if (w.includes("/") && SCRIPT.test(w)) script(i, w, command, moved);
      }
      if (command && !started.read.has(i)) line(i, said, { ...started.inside.get(i), ...moved });
    }
    // One too long to be read: what it starts cannot be told.
    else if (said !== null && !taken && said.length > LONGEST_LINE && LONG_COMMAND.test(said.slice(0, LONGEST_LINE))) r.refs.push({ at: i, name: "", kind: "module", line: t[i].line });
    // `path.join(__dirname, "..", "bin", "cart")`: a path in its parts.
    const { path, open } = placed(i);
    if (path && SCRIPT.test(path)) script(i, path, undefined, open ? { open } : {});
    else if (/^[\w@.\-/]+\/[\w@.-]+\.([cm]?[jt]sx?|py)$/.test(path)) {
      r.refs.push({ at: i, name: path, kind: "file", line: t[i].line, ...(starts ? { runs: true } : {}), ...(open ? { open } : {}) });
      within = to.get(i + 1);
    }
    // `require.resolve("./cli")`: whoever asks where a module stands is about to run it.
    if (name === "resolve" && is(i - 1, ".") && /^(require|meta)$/.test(id(i - 2) ?? "") && is(i + 1, "(") && t[i + 2]?.t === "str" && /^[./#@~]/.test(t[i + 2].v)) r.refs.push({ at: i, name: t[i + 2].v, kind: "module", line: t[i].line });
    // `cart["total"]()` and `cart[name]()`: a method called without its name behind a dot. A number picks one of a list, which is used as it is.
    if (is(i, "[") && (is(i - 1, ")") || is(i - 1, "]") || (id(i - 1) && (!JS_KEY.has(id(i - 1)) || is(i - 1, "this")))) && is((to.get(i) ?? i) + 1, "(") && t[i + 1]?.t !== "num") {
      const [only, on] = [t[i + 1]?.t === "str" && to.get(i) === i + 2, id(i - 1) && !is(i - 2, ".") ? id(i - 1) : "?"];
      r.refs.push({ at: i, ...(only ? { name: t[i + 1].v, kind: "call", member: true } : { name: "", kind: "computed" }), receiver: on, line: t[i].line });
    }
    // `this.#go`: a name of the class's own, written with a mark before it.
    const dot = is(i - 1, "#") ? i - 2 : i - 1;
    const member = is(dot, ".") && !is(dot - 1, ".");
    // `super(…)` runs the constructor of what the class extends.
    if (name === "super" && is(i + 1, "(")) r.refs.push({ at: i, name: "constructor", kind: "call", member: true, receiver: "super", line: t[i].line });
    // `is(1)` and `list.filter(is)`: some words belong to the language only between two names, as in `x is string`.
    const named = JS_SOFT.has(name) && (!id(i - 1) || JS_KEY.has(id(i - 1)) || (t[i].line > t[i - 1].line && is(i + 1, "("))) && ["(", "<", ")", ",", ";", "]", "}", ".", ":", "?"].includes(v(i + 1));
    if (!name || decl.has(i) || (JS_KEY.has(name) && !member && !named)) continue;
    let after = i + 1;
    if (is(after, "!") && is(after + 1, "(")) after += 1;
    if (is(after, "<")) {
      const past = angle(after);
      if (past > after && is(past, "(")) after = past;
    }
    if (is(after, "?") && is(after + 1, ".")) after += 2;
    const called = is(after, "(") || (t[i + 1]?.t === "str" && text(t[i + 1]));
    let receiver;
    let begins = i;
    if (member) {
      const chain = [];
      let k = dot;
      // `...CFG.list` begins after the three dots.
      while (is(k, ".") && !is(k - 1, ".")) {
        if (is(k - 1, "?") || is(k - 1, "!")) k -= 1;
        const x = id(k - 1);
        if (!x || chain.length >= LONGEST_CHAIN) {
          chain.unshift("?");
          break;
        }
        chain.unshift(x);
        k -= is(k - 2, "#") ? 3 : 2;
      }
      begins = k;
      receiver = chain.join(".");
    }
    const first = receiver ? receiver.split(".")[0] : name;
    const isNew = is(i - 1, "new") || (member && is(begins, "new"));
    if (called) {
      // `name(…) {` after `{` or `,` defines a method of an object: it calls nothing.
      const close = to.get(after);
      if (!member && close !== undefined && is(close + 1, "{") && (is(i - 1, "{") || is(i - 1, ",") || is(i - 1, "async") || is(i - 1, "get") || is(i - 1, "set"))) continue;
      r.refs.push({ at: i, name, kind: isNew ? "new" : "call", member, receiver, line: t[i].line });
    } else if (isNew) r.refs.push({ at: i, name, kind: "new", member, receiver, line: t[i].line });
    // Before a colon it is a key of an object, unless what stands before it makes it a value: `a ? rate : 0`.
    // `free`: a name the file says nothing of. It counts where a tool brings the repository's own names in.
    else if (!member && !(is(i + 1, ":") && (is(i - 1, "{") || is(i - 1, ","))) && !is(i + 1, ".")) r.refs.push({ at: i, name, kind: "use", member: false, ...(known.has(first) ? {} : { free: true }), line: t[i].line });
    else if (member) {
      const told = known.has(first) && !is(i + 1, ".") && receiver !== "?";
      // `cart.total`, `map(this.go)`, `this.go.bind(this)`: reading it runs a getter, or hands a method on. `loose`: it counts where the
      // repository has a method of that name.
      r.refs.push({ at: i, name, kind: "use", member, receiver, ...(told ? {} : { loose: true }), line: t[i].line });
    }
  }
  // `const { go } = cart` and `({ go }) => …` read them the same way.
  const taken = (open) => {
    const close = to.get(open) ?? open;
    for (let k = open + 1; k < close; k++) {
      if (is(k, "(") || is(k, "[")) k = to.get(k) ?? k;
      else if (id(k) && (is(k - 1, "{") || is(k - 1, ",")) && !is(k + 1, "(")) r.refs.push({ at: k, name: id(k), kind: "use", member: true, receiver: "?", loose: true, line: t[k].line });
    }
  };
  for (let i = 0; i < t.length; i++) {
    if (is(i, "{") && (is((to.get(i) ?? i) + 1, "=") || is((to.get(i) ?? i) + 1, "of"))) taken(i);
    else if (is(i, "(")) {
      const past = (to.get(i) ?? i) + 1;
      if (is(past, "=>") || is(past, "{") || is(past, ":")) for (let k = i + 1; k < past - 1; k = skip(k)) if (is(k, "{") && (is(k - 1, "(") || is(k - 1, ","))) taken(k);
    }
  }
  function text() {
    // A template right after a name calls it (`sql\`…\``); a plain string does not.
    return false;
  }
}

// ---------------------------------------------------------------- Rust

const rsDoc = (c) => (c.startsWith("///") && !c.startsWith("////")) || c.startsWith("/**");

/** Attributes that make a function a test, by the last word of their name: `tokio::test`, `rstest`, `wasm_bindgen_test`. */
const ATTR_TEST = /^(test|rstest|test_case|test_matrix|quickcheck|parameterized|gtest)$|_test$/;

/** Macros of the language and of testing that only read what they are given. */
const PLAIN_MACRO = /^((debug_)?assert(?!_matches)\w*|print|println|eprint|eprintln|format|format_args|write|writeln|panic|todo|unimplemented|unreachable|vec|dbg|json|concat|stringify|env|option_env|include\w*|cfg|line|file|column|bail|ensure|anyhow|trace|debug|info|warn|error)$/;

/** What gives a program of the crate by its name, and what builds one of its examples. */
const OWN_PROGRAM = /^(get_)?cargo_bin|^(main_binary|get_test_bin)$/;
const OWN_EXAMPLE = /^compile_examples?$/;
/** Macros whose text is only shown to a person. */
const PRINTS = /^(e?print(ln)?|panic|todo|unimplemented|unreachable|bail|trace|debug|info|warn|error)$/;

function readRust(text) {
  const C = reading(text, "rust");
  const { t, to, r, v, is, id, skip, angle, add, decl, comments } = C;
  /** The plain name of a type, with its path where one is written (`db::User`): `&'a mut Vec<Foo>` is Vec, `Arc<Foo>` is Foo, a slice and a primitive are themselves. */
  const typeName = (i) => {
    while (is(i, "&") || is(i, "mut") || is(i, "dyn") || is(i, "*") || is(i, "impl")) i += 1;
    if (is(i, "[")) return "slice";
    let n = id(i);
    if (/^(str|bool|char|[iu](8|16|32|64|128|size)|f32|f64)$/.test(n ?? "")) return n;
    const path = [n];
    while (is(i + 1, "::") && id(i + 2)) {
      i += 2;
      n = id(i);
      path.push(n);
    }
    if (["Arc", "Box", "Rc"].includes(n) && (path.length === 1 || /^(std|alloc)$/.test(path[0])) && is(i + 1, "<")) return typeName(i + 2);
    // `Self::Item` is whatever the trait's own says.
    if (!n || !/^[A-Z]/.test(n) || (path.length > 1 && path[0] === "Self")) return null;
    n = path.join("::");
    // `Guard<`: it holds another type, which it can hand on.
    const past = is(i + 1, "<") ? angle(i + 1) : i + 1;
    for (let k = i + 2; k < past; k++) if (/^[A-Z]/.test(id(k) ?? "")) return `${n}<`;
    return n;
  };
  /** From token i: past `…;` or a `{…}` block; returns the last token of the item. */
  const itemEnd = (i, last, blockEnds = true) => {
    while (i <= last) {
      if (is(i, ";")) return i;
      if (is(i, "{") && blockEnds) return to.get(i) ?? last;
      if (to.has(i)) i = to.get(i) + 1;
      else i += 1;
    }
    return last;
  };
  /**
   * An expression as the steps that give it its type, from i: a name or a path (maybe called), then fields, method calls and `?`;
   * `.await` changes nothing. `whole`: it is all that a `let` is given. What is read in part (`self.0`, `n * card`, `*card`) has a type of its
   * own, so it is null.
   */
  const steps = (i, stop = Infinity, whole = false) => {
    for (; is(i, "&") || is(i, "mut") || is(i, "*"); i += 1) if (whole && is(i, "*")) return null;
    const text = t[i]?.t === "str";
    if (!text && !id(i)) return null;
    const path = [text ? "" : id(i)];
    while (is(i + 1, "::") && id(i + 2)) {
      i += 2;
      path.push(id(i));
    }
    i += 1;
    if (is(i, "::") && is(i + 1, "<")) i = angle(i + 1);
    const out = [{ path, call: is(i, "("), ...(text ? { text: true } : {}) }];
    if (is(i, "(")) i = skip(i);
    else if (is(i, "{") && /^[A-Z]/.test(path.at(-1))) {
      out[0].literal = true;
      i = skip(i);
    }
    for (;;) {
      if (is(i, "?")) {
        out.push({ try: true });
        i += 1;
      } else if (i < stop && is(i, "[")) {
        out.push({ index: true, key: t[i + 1]?.t === "str" });
        i = skip(i);
      } else if (i < stop && is(i, ".") && id(i + 1)) {
        const name = id(i + 1);
        i += 2;
        if (name === "await") {
          out.push({ awaited: true });
          continue;
        }
        if (is(i, "::") && is(i + 1, "<")) i = angle(i + 1);
        out.push({ name, call: is(i, "(") });
        if (is(i, "(")) i = skip(i);
      } else return whole && !is(i, ";") && !is(i, "else") ? null : out;
    }
  };
  /** Where each closing bracket opened, made once for the file. */
  let opens;
  /** The same, read backwards from the `.` before a method's name: what the method is called on. */
  const receiverSteps = (dot) => {
    let i = dot - 1;
    opens ??= new Map([...to].map(([a, b]) => [b, a]));
    for (let guard = 0; guard < 40 && i >= 0; guard++) {
      if (is(i, "?")) i -= 1;
      else if (is(i, ")") || is(i, "]")) i = (opens.get(i) ?? 0) - 1;
      else if (t[i]?.t === "str") return steps(i, dot);
      else if (is(i, ">")) return null;
      else if (id(i)) {
        if (is(i - 1, ".") && !is(i - 2, ".")) i -= 2;
        else if (is(i - 1, "::") && id(i - 2)) i -= 2;
        else return steps(i, dot);
      } else return null;
    }
    return null;
  };
  /** A return type: its name, and whether it comes wrapped in a Result or an Option. */
  const returned = (i) => {
    while (is(i, "&") || is(i, "mut")) i += 1;
    const start = i;
    const path = [id(i)];
    for (; is(i + 1, "::") && id(i + 2); i += 2) path.push(id(i + 2));
    if (/(Result|^Option)$/.test(id(i) ?? "") && is(i + 1, "<")) {
      const inner = typeName(i + 2);
      return { type: inner, wrapped: path };
    }
    const type = typeName(start);
    return type ? { type } : null;
  };
  const params = (open, from) => {
    const end = to.get(open) ?? open;
    for (let i = open + 1; i < end; i++) {
      if (to.has(i)) {
        i = to.get(i);
        continue;
      }
      if (id(i) && is(i + 1, ":") && (is(i - 1, "(") || is(i - 1, ",") || is(i - 1, "mut"))) {
        r.locals.push({ from, name: id(i), param: true });
        decl.add(i);
        const ty = typeName(i + 2);
        if (ty) r.bindings.push({ from, name: id(i), type: ty });
      }
    }
  };
  /** rstest hands a test, or another fixture, what its parameters are called, whether or not its body names them: `fn pays(_db: Db)`. */
  const fixtures = (open) => {
    const end = to.get(open) ?? open;
    for (let i = open + 1; i < end; i++) {
      let given = false;
      while (is(i, "#") && is(i + 1, "[")) {
        given ||= /^(case|values|files)$/.test(id(attrEnd(i + 1)) ?? "");
        i = skip(i + 1);
      }
      if (is(i, "mut")) i += 1;
      const name = id(i)?.replace(/^_+(?=[a-z])/, "");
      if (name && is(i + 1, ":") && !given) r.refs.push({ at: i, name, kind: "use", path: [name], line: t[i].line });
      while (i < end && !is(i, ",")) i = is(i, "<") && angle(i) > i ? angle(i) : skip(i);
    }
  };
  /** Whether a pattern gives the name at k to what stands there: every plain name does but a field's (`source: e`), a path's and a call's. */
  const binds = (k) => /^[a-z_]/.test(id(k) ?? "") && !RS_KEY.has(id(k)) && !["::", "(", ":", "!"].includes(v(k + 1)) && !is(k - 1, "::") && !is(k - 1, ".");
  /** Whether a value ends at k: a `|` behind it is an "or", and opens a closure anywhere else. */
  const ends = (k) => [")", "]", "}", "?"].includes(v(k)) || ["str", "num"].includes(t[k]?.t) || (id(k) && (!RS_KEY.has(id(k)) || /^(self|Self|true|false|await)$/.test(id(k))));
  const inner = (s) => {
    for (let i = s.from + 1; i <= s.to && i < t.length; i++) {
      if (is(i, "fn") && id(i + 1) && i + 1 !== s.nameAt) {
        r.locals.push({ from: s.from, name: id(i + 1), fn: true });
        params(is(i + 2, "<") ? angle(i + 2) : i + 2, s.from);
      }
      // `let_it!(card, Card(1))`: a macro can declare what it is given, so what the name was before says nothing.
      else if (is(i + 1, "!") && id(i) && to.has(i + 2) && !PLAIN_MACRO.test(id(i))) {
        for (let k = i + 3; k < to.get(i + 2); k++) if (/^[a-z_]/.test(id(k) ?? "") && !RS_KEY.has(id(k)) && !is(k - 1, ".") && !is(k - 1, "::") && !["::", "(", ".", "!"].includes(v(k + 1))) r.bindings.push({ from: s.from, name: id(k), hidden: true });
      }
      // `a || b`, and the closure `|| …` that takes nothing: neither names anything, and the second mark opens nothing.
      else if (is(i, "|") && is(i + 1, "|")) i += 1;
      else if (is(i, "|") && !ends(i - 1)) {
        let k = i + 1;
        // `|c: Card|`: a name before its type is one, a field's (`Wrap { inner: e }`) is not; both are taken.
        for (; k < i + 400 && k <= s.to && !is(k, "|") && !is(k, ";"); k++) if (binds(k) || (is(k + 1, ":") && /^[a-z_]/.test(id(k) ?? ""))) r.locals.push({ from: s.from, name: id(k), param: true });
        if (is(k, "|")) i = k;
      } else if (is(i, "for") && !is(i + 1, "<")) {
        for (let k = i + 1; k < i + 400 && k <= s.to && !is(k, "in") && !is(k, ";"); k++) if (id(k) && /^[a-z_]/.test(id(k)) && !RS_KEY.has(id(k))) r.locals.push({ from: s.from, name: id(k) });
      } else if (is(i, "=>") && i > 1) {
        // A match arm's bindings: `Some(x) =>`, `Kind::A { b, .. } =>`.
        // Back to where this arm starts: a `,`, `{` or `;` outside the pattern's own brackets.
        let names = [];
        for (let k = i - 1, depth = 0; k > i - 2000 && k > s.from && !is(k, "=>") && !is(k, ";"); k--) {
          if ([")", "]", "}"].includes(v(k))) depth += 1;
          else if (["(", "[", "{"].includes(v(k))) {
            if (depth === 0) break;
            depth -= 1;
          } else if (depth === 0 && is(k, ",")) break;
          // What stood behind it was the arm's condition, not its pattern; one with a `let` in it gives names of its own.
          else if (depth === 0 && is(k, "if") && !is(k + 1, "let")) names = [];
          else if (binds(k)) names.push(id(k));
        }
        for (const name of new Set(names)) r.locals.push({ from: s.from, name });
      } else if (is(i, "let")) {
        let k = i + 1;
        if (is(k, "mut")) k += 1;
        // `let Some(x)`, `let Point { a, b }` and `let (a, b)` bind the names inside, not the pattern's own.
        // So do `let k::Foo(x)`, `let &Foo { x }` and `let Foo::Bar(x) = … else`.
        if (!(id(k) && /^[a-z_]/.test(id(k)) && ["=", ":", ";"].includes(v(k + 1)))) {
          let end = k;
          while (end < s.to && !is(end, "=") && !is(end, ";") && !is(end, ":")) end = skip(end);
          for (let j = k; j < end; j++) if (id(j) && /^[a-z_]/.test(id(j)) && !RS_KEY.has(id(j)) && !is(j + 1, "::")) r.locals.push({ from: s.from, name: id(j) });
        } else {
          let j0 = k + 1;
          while (j0 < s.to && !is(j0, "=") && !is(j0, ";")) j0 = skip(j0);
          r.locals.push({ from: s.from, name: id(k), fn: is(j0 + 1, "|") || is(j0 + 1, "move") });
          let ty = null;
          if (is(k + 1, ":")) ty = typeName(k + 2);
          else if (is(k + 1, "=") && id(k + 2)) {
            let j = k + 2;
            while (is(j + 1, "::") && id(j + 2) && /^[a-z]/.test(id(j)) ) j += 2;
            // `Card { … }` and nothing behind it. What a call gives is told by its steps: `Shop::new().card()` is no Shop.
            if (/^[A-Z]/.test(id(j)) && is(j + 1, "{") && is((to.get(j + 1) ?? j) + 1, ";")) for (ty = id(k + 2), k += 4; k <= j; k += 2) ty += `::${id(k)}`;
          }
          if (ty) r.bindings.push({ from: s.from, name: id(k), type: ty });
          else if (is(k + 1, "=")) {
            const expr = steps(k + 2, Infinity, true);
            if (expr) r.bindings.push({ from: s.from, name: id(k), expr });
          }
        }
      }
    }
  };
  const outer = new Set(); // where a `use` line of a module begins
  const useTree = (i, end, prefix, out) => {
    const path = [...prefix];
    while (i < end) {
      if (is(i, "{")) {
        const close = to.get(i);
        let k = i + 1;
        while (k < close) {
          k = useTree(k, close, path, out);
          if (is(k, ",")) k += 1;
        }
        return close + 1;
      }
      if (is(i, "*")) {
        out.push({ path, glob: true });
        return i + 1;
      }
      if (is(i, "::")) {
        i += 1;
        continue;
      }
      const seg = id(i);
      if (!seg) return i + 1;
      decl.add(i);
      if (is(i + 1, "::")) {
        path.push(seg);
        i += 2;
        continue;
      }
      let alias = seg === "self" ? path.at(-1) : seg;
      const full = seg === "self" ? path : [...path, seg];
      i += 1;
      if (is(i, "as")) {
        alias = id(i + 1);
        decl.add(i + 1);
        i += 2;
      }
      out.push({ path: full, alias });
      return i;
    }
    return i;
  };
  /** The last token of an attribute's own name: `tokio::test` of `#[tokio::test(flavor = "…")]`. */
  const attrEnd = (open) => {
    let k = open + 1;
    while (is(k + 1, "::") && id(k + 2)) k += 2;
    return k;
  };
  // Inside `quickcheck! { … }` every function is a test.
  let allTests = false;
  /** The file's own macros that make tests. */
  const makesTests = new Set();
  for (let i = 0; i < t.length; i++) {
    if (!is(i, "macro_rules") || !is(i + 1, "!") || !id(i + 2)) continue;
    for (let k = i + 3; k < skip(i + 3); k++) if (is(k, "#") && is(k + 1, "[") && ATTR_TEST.test(v(attrEnd(k + 1)))) makesTests.add(id(i + 2));
  }
  let selfPath = null; // of the `impl card::Card` being read: its type as it is written
  const items = (first, last, mod, owner, testMod, traitName) => {
    let i = first;
    while (i <= last) {
      const start = i;
      let isTest = allTests;
      let handed = false;
      let built;
      let macroOf;
      let cfgTest = false;
      let pathAttr;
      const others = [];
      let exportedMacro = false;
      while (is(i, "#")) {
        const open = is(i + 1, "!") ? i + 2 : i + 1;
        if (!is(open, "[")) break;
        const end = to.get(open) ?? open;
        const names = t.slice(open + 1, end).map((k) => k.v);
        if (ATTR_TEST.test(names.slice(0, attrEnd(open) - open).at(-1) ?? "") || (names[0] === "cfg_attr" && names.at(-2) === "test")) isTest = true;
        if (/^(fixture|apply)$/.test(names[attrEnd(open) - open - 1])) handed = true;
        // `#[builder] fn new` is run by the builder a macro makes of it; `#[builder(name = "Maker")]` says what that one is called.
        if (names[attrEnd(open) - open - 1] === "builder") {
          built ??= true;
          for (let k = attrEnd(open) + 2; k < end; k = skip(k)) if (is(k, "name") && is(k + 1, "=") && t[k + 2]?.t === "str") built = t[k + 2].v;
        }
        if (names[0] === "proc_macro_derive") macroOf = names[2];
        if (/^proc_macro(_attribute)?$/.test(names[0])) macroOf = true;
        if (names[0] === "cfg" && names.includes("test") && !names.includes("not")) cfgTest = true;
        if (names[0] === "path" && t[open + 3]?.t === "str") pathAttr = t[open + 3].v;
        // `#[cfg_attr(windows, path = "win.rs")]`: on another system it is another file.
        if (names[0] === "cfg_attr") for (let k = open + 2; k < end; k++) if (is(k, "path") && is(k + 1, "=") && t[k + 2]?.t === "str") others.push(t[k + 2].v);
        if (names[0] === "macro_export") exportedMacro = true;
        i = end + 1;
      }
      if (i > last) break;
      let exported = false;
      if (is(i, "pub")) {
        exported = true;
        i += 1;
        if (is(i, "(")) {
          exported = false;
          i = skip(i);
        }
      }
      while (is(i, "default") || is(i, "unsafe") || is(i, "async") || (is(i, "const") && (is(i + 1, "fn") || is(i + 1, "unsafe") || is(i + 1, "async"))) || (is(i, "extern") && (t[i + 1]?.t === "str" || is(i + 1, "fn")))) i += t[i + 1]?.t === "str" ? 2 : 1;
      if (is(i, "extern") && is(i + 1, "{")) i += 1;
      const word = v(i);
      const q = (name) => (owner ? `${owner}::${name}` : name);
      const make = (kind, name, end, nameAt, more = {}) => {
        const s = add(kind, q(name), start, end, nameAt, { lineAt: nameAt, mod, ...(owner ? { owner } : {}), ...(owner && selfPath ? { self: selfPath } : {}), ...(built ? { built } : {}), ...more });
        s.doc = docAbove(comments, t[start].line, rsDoc);
        if (exported || (traitName && owner)) s.exported = true;
        return s;
      };
      let end;
      if (word === "{") {
        items(i + 1, (to.get(i) ?? last) - 1, mod, owner, testMod, traitName);
        i = skip(i);
        continue;
      }
      if (word === "fn" && id(i + 1)) {
        let k = i + 2;
        if (is(k, "<")) k = angle(k);
        const open = k;
        end = itemEnd(skip(open), last);
        const s = make(isTest ? "test" : owner ? "method" : "function", id(i + 1), end, i + 1);
        s.nameAt = i + 1;
        if (traitName) s.trait = traitName;
        if (macroOf) s.macro = macroOf === true ? id(i + 1) : macroOf;
        const arrow = skip(open);
        const ret = is(arrow, "->") ? returned(arrow + 1) : null;
        if (ret?.type) s.ret = ret;
        params(open, s.from);
        if (isTest || handed) fixtures(open);
        inner(s);
      } else if ((word === "struct" || word === "enum" || (word === "union" && id(i + 1))) && id(i + 1)) {
        let k = i + 2;
        if (is(k, "<")) k = angle(k);
        while (k <= last && !is(k, "{") && !is(k, "(") && !is(k, ";")) k += 1;
        end = is(k, "(") ? itemEnd(skip(k), last, false) : is(k, "{") ? (to.get(k) ?? last) : k;
        make(word === "enum" ? "enum" : "struct", id(i + 1), end, i + 1);
        if (word !== "enum" && is(k, "{")) {
          for (let f = k + 1; f < (to.get(k) ?? k); f++) {
            if (id(f) && is(f + 1, ":") && (is(f - 1, "{") || is(f - 1, ",") || is(f - 1, "pub") || is(f - 1, ")") || is(f - 1, "]"))) {
              const ty = typeName(f + 2);
              // Two types of one name in two modules of a file: which one's it is, is not told.
              const key = `${id(i + 1)}.${id(f)}`;
              r.fields[key] = !(key in r.fields) || r.fields[key] === ty ? ty : null;
              decl.add(f);
            }
          }
        }
      } else if (word === "trait" && id(i + 1)) {
        let k = i + 2;
        while (k <= last && !is(k, "{") && !is(k, ";")) k = is(k, "<") && angle(k) > k ? angle(k) : skip(k);
        end = is(k, "{") ? (to.get(k) ?? last) : k;
        const s = make("trait", id(i + 1), end, i + 1);
        if (is(i + 2, ":")) {
          for (let f = i + 3; f < k; f++) {
            if (id(f) && (is(f - 1, ":") || is(f - 1, "+"))) r.refs.push({ at: f, name: id(f), kind: "extends", line: t[f].line, from: s.from, path: [id(f)], mod });
          }
        }
        if (is(k, "{")) items(k + 1, end - 1, mod, id(i + 1), testMod, id(i + 1));
      } else if (word === "impl") {
        let k = i + 1;
        if (is(k, "<")) k = angle(k);
        const head = [];
        let forAt = -1;
        while (k <= last && !is(k, "{") && !is(k, "where")) {
          if (is(k, "for") && !is(k + 1, "<")) forAt = head.length;
          else if (is(k, "<") && angle(k) > k) {
            k = angle(k);
            continue;
          } else if (id(k) && !["dyn", "mut", "const"].includes(id(k))) head.push(k);
          k += 1;
        }
        while (k <= last && !is(k, "{")) k = skip(k);
        end = to.get(k) ?? last;
        const self = forAt >= 0 ? head.slice(forAt) : head;
        const name = self.length ? v(self.at(-1)) : null;
        const before = selfPath;
        selfPath = self.length > 1 && self.every((at, n) => !n || (is(at - 1, "::") && at - 2 === self[n - 1])) ? self.map(v) : null;
        let trait;
        if (forAt > 0) {
          const at = head[forAt - 1];
          trait = v(at);
          r.refs.push({ at, name: trait, kind: "implements", line: t[at].line, owner: name, ...(selfPath ? { self: selfPath } : {}), path: head.slice(0, forAt).map(v), mod, from: -1 });
        }
        if (name) items(k + 1, end - 1, mod, name, testMod, trait);
        selfPath = before;
      } else if (word === "mod" && id(i + 1)) {
        if (is(i + 2, "{")) {
          end = to.get(i + 2) ?? last;
          r.mods.push({ name: id(i + 1), mod, inline: true, test: cfgTest });
          items(i + 3, end - 1, [...mod, id(i + 1)], null, testMod || cfgTest);
        } else {
          end = i + 2;
          for (const path of [pathAttr, ...others]) r.mods.push({ name: id(i + 1), mod, inline: false, path });
        }
        decl.add(i + 1);
      } else if (word === "use") {
        end = itemEnd(i + 1, last, false);
        const found = [];
        useTree(i + 1, end, [], found);
        for (const u of found) r.uses.push({ ...u, pub: exported, mod, line: t[i].line });
        outer.add(i);
      } else if ((word === "const" || word === "static") && (id(i + 1) || is(i + 1, "_"))) {
        const nameAt = is(i + 1, "mut") ? i + 2 : i + 1;
        end = itemEnd(nameAt, last, false);
        if (id(nameAt) && id(nameAt) !== "_") {
          const s = make(word === "const" ? "constant" : "variable", id(nameAt), end, nameAt);
          // One written for a trait is read through it: `T::MOST`.
          if (traitName) s.trait = traitName;
        }
      } else if (word === "extern" && is(i + 1, "crate")) {
        // `extern crate pay as money;`
        end = itemEnd(i + 1, last, false);
        if (id(i + 2) && is(i + 3, "as") && id(i + 4)) r.uses.push({ path: [id(i + 2)], alias: id(i + 4), pub: exported, mod, line: t[i].line });
        decl.add(i + 2).add(i + 4);
      } else if (word === "type" && id(i + 1)) {
        end = itemEnd(i + 1, last, false);
        if (!owner) {
          const s = make("type", id(i + 1), end, i + 1);
          let k = i + 2;
          while (k < end && !is(k, "=")) k = is(k, "<") && angle(k) > k ? angle(k) : skip(k);
          const alias = is(k, "=") && !is(k + 1, "dyn") && !is(k + 1, "impl") ? typeName(k + 1) : null;
          if (alias) s.alias = alias.replace(/<$/, "");
          // `type Result<T> = std::result::Result<T, Error>` hands on what it is given; `type Pages<T> = Result<Page<T>>` does not.
          let a = k + 1;
          while (is(a + 1, "::") && id(a + 2)) a += 2;
          if (alias && is(i + 2, "<") && is(a + 1, "<") && id(a + 2) === id(i + 3) && !["<", "::"].includes(v(a + 3))) s.same = true;
        } else decl.add(i + 1);
      } else if (word === "macro_rules" && is(i + 1, "!") && id(i + 2)) {
        end = skip(i + 3) - 1;
        const s = make("macro", id(i + 2), end, i + 2);
        if (exportedMacro) s.exported = true;
        // What it defines under a name of its own.
        s.makes = [];
        // Whether it writes a name it is given behind a path or a dot, or hands one on to another macro: `crate::card::$f()`, `$c.$f()`.
        for (let k = i + 3; k < end && !s.hands; k++) {
          if (/^\$(?!crate$)/.test(id(k) ?? "") && (is(k - 1, "::") || is(k - 1, "."))) s.hands = true;
          if (is(k, "!") && id(k - 1) && to.has(k + 1) && !PLAIN_MACRO.test(id(k - 1))) for (let j = k + 2; j < to.get(k + 1); j++) if (/^\$(?!crate$)/.test(id(j) ?? "")) s.hands = true;
        }
        for (let k = i + 3; k < end; k++) if (/^(fn|const|static|struct|enum|mod)$/.test(id(k) ?? "") && id(k + 1) && !RS_KEY.has(id(k + 1))) s.makes.push(id(k + 1));
      } else if (id(i) && is(attrEnd(i - 1) + 1, "!")) {
        const at = attrEnd(i - 1);
        const open = id(at + 2) ? at + 3 : at + 2;
        end = skip(open) - 1;
        // `include!("prices.rs");`: its text stands here.
        if (is(at, "include") && t[open + 1]?.t === "str" && open + 2 === end) r.mods.push({ name: "", mod, inline: false, include: t[open + 1].v });
        // Any name it is given can be that of a definition it makes: `price!(one, 1)`, `thread_local! { static RATE: … }`.
        if (!is(at, "include")) for (let k = open + 1; k < end; k++) if (id(k) && !RS_KEY.has(id(k)) && !is(k - 1, "::") && (!is(k - 1, ".") || is(k - 2, "."))) (r.made ??= []).push(id(k));
        // What a macro is given can be definitions as they are: `proptest! { #[test] fn … }`, `cfg_if! { … }`.
        let holds = false;
        for (let k = open + 1; k < end && !holds; k++) holds = (is(k, "fn") || is(k, "mod") || (is(k, "use") && !is(k + 1, "<"))) && Boolean(id(k + 1));
        if (holds) {
          const was = allTests;
          allTests ||= is(at, "quickcheck");
          items(open + 1, end - 1, mod, owner, testMod, traitName);
          allTests = was;
        } else if (makesTests.has(id(at)) || /(^|_)tests?(_|$)|_cases$/.test(id(at))) add("test", `(${id(at)}!)`, start, end, -1, { mod });
        if (is(end + 1, ";")) end += 1;
      } else if (word === "if" || word === "else") {
        // The branches of `cfg_if!`.
        let k = i + 1;
        while (k <= last && !is(k, "{")) k = skip(k);
        end = to.get(k) ?? last;
        items(k + 1, end - 1, mod, owner, testMod, traitName);
      } else end = itemEnd(i, last);
      i = Math.max(end + 1, start + 1);
    }
  };
  items(0, t.length - 1, [], null, false, null);
  for (const s of r.symbols) delete s.nameAt;
  // `fn t() { use super::*; … }`: what stands in a body counts in that definition only.
  for (let i = 0; i < t.length; i++) {
    if (!is(i, "use") || outer.has(i) || !/^[{};\]]$/.test(v(i - 1))) continue;
    let end = i + 1;
    while (end < t.length && !is(end, ";")) end = skip(end);
    const found = [];
    useTree(i + 1, end, [], found);
    for (const u of found) r.within.push({ ...u, at: i });
    // The names in it are read as uses, too.
    for (let k = i; k < end; k++) decl.delete(k);
  }
  // Calls and paths.
  const known = new Set(r.symbols.map((s) => s.name.split("::").at(-1)));
  for (const u of [...r.uses, ...r.within]) if (u.alias) known.add(u.alias);
  // Where `use other::*` brings in names this file does not say.
  const globs = [...r.uses, ...r.within].some((u) => u.glob);
  // `use assert_cmd::cargo::cargo_bin_cmd as cart;`
  const renamed = new Map([...r.uses, ...r.within].filter((u) => u.alias && (OWN_PROGRAM.test(u.path.at(-1)) || OWN_EXAMPLE.test(u.path.at(-1)))).map((u) => [u.alias, u.path.at(-1)]));
  const commands = t.some((x) => x.t === "id" && /^(Command|cmd|duct|xshell|run_script)$/.test(x.v));
  const from = new Map([...r.uses, ...r.within].filter((u) => u.alias).map((u) => [u.alias, u.path]));
  /**
   * Whether what is called at `i` starts a program that is not known to be harmless: `Command::new("make")`, under any name; `cmd!(sh, "make
   * e2e")`; `duct::cmd("make", …)`. One of the repository's own, built by cargo, is found below. Another `Command`, clap's, starts nothing.
   */
  const startsOther = (i) => {
    const macro = is(i, "cmd") && is(i + 1, "!");
    const open = macro ? i + 2 : i + 1;
    if (!is(open, "(") && !(macro && (is(open, "[") || is(open, "{")))) return false;
    let first = open + 1;
    if (is(i, "new")) {
      if (!is(i - 1, "::") || !id(i - 2)) return false;
      const said = is(i - 3, "::") ? [id(i - 4), id(i - 2)] : (from.get(id(i - 2)) ?? [id(i - 2)]);
      if (said.at(-1) !== "Command" || said.includes("clap") || (said.length > 1 && from.get(said[0])?.includes("clap"))) return false;
      if (said.length === 1 && [...r.uses, ...r.within].some((u) => u.glob && u.path.includes("clap"))) return false;
    } else if (!macro) {
      const said = is(i - 1, "::") ? [id(i - 2)] : from.get(id(i));
      if (is(i - 1, ".") || !said || !RUN_CRATES.test(said[0] ?? "") || /^[A-Z]/.test(id(i) ?? "A")) return false;
      if (is(i, "new")) return false;
    }
    const end = to.get(open) ?? open;
    // The shell comes first: `cmd!(sh, "make e2e")`.
    if (macro) while (first < end && t[first].t !== "str") first += 1;
    for (let k = open + 1; k < end; k++) if (OWN_PROGRAM.test(id(k) ?? "") || (t[k].t === "str" && /^CARGO$|^CARGO_BIN_EXE_|(^|\/)target\//.test(t[k].v))) return false;
    if (t[first]?.t !== "str" || !(is(first + 1, ")") || is(first + 1, ",") || is(first + 1, "]") || is(first + 1, "}"))) return true;
    const [word = "", ...more] = shellWords(t[first].v)[0] ?? [];
    if (/(^|\/)git(\.exe)?$/.test(word)) return (macro && gitRuns(more.map((w) => (w.includes("{") ? {} : { v: w }))) === true) || "git";
    return !harmless(word) && !/(^|\/)cargo(\.exe)?$/.test(word);
  };
  let attrsRead = 0;
  for (let i = 0; i < t.length; i++) {
    // An attribute runs the macro it names, and the functions it names in quotes: `#[serde(default = "rate")]`. What else stands in it is
    // code like any other: `#[case(Money::new(1), 2)]`, `#[arg(value_parser = parse_port)]`.
    if (is(i, "#") && (is(i + 1, "[") || (is(i + 1, "!") && is(i + 2, "[")))) {
      const open = is(i + 1, "[") ? i + 1 : i + 2;
      const end = to.get(open) ?? i;
      const name = attrEnd(open);
      const plain = is(i + 1, "!") || /^(derive|cfg|doc|allow|warn|deny|forbid|expect|inline|must_use|repr)$/.test(id(open + 1) ?? "");
      if (id(name) && name < end && !is(open + 1, "derive")) r.refs.push({ at: name, name: id(name), kind: "macro", line: t[name].line });
      // What stands in `derive(…)`, also inside `cfg_attr(…)`.
      let derives = -1;
      // Each token once, however many brackets of attributes are never closed.
      for (let k = Math.max(open + 1, attrsRead); k < end; k++) {
        const line = t[k].line;
        if (id(k) === "derive" && is(k + 1, "(")) derives = to.get(k + 1) ?? k;
        if (id(k) && k < derives) r.refs.push({ at: k, name: id(k), kind: "macro", line });
        else if (t[k].t === "str" && is(k - 1, "=")) {
          const said = t[k].v;
          // `with = "money"` names a module with these two in it.
          const alone = /^[A-Za-z_]\w*(::[A-Za-z_]\w*)*(\(\))?$/.test(said);
          for (const [, name, call] of said.matchAll(/(?<![\w.:])([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)\s*(\()?/g)) {
            // Of a sentence only what is written as code: `crate::rate() * 2`.
            const path = name.split("::");
            if (!alone && !call && path.length < 2) continue;
            for (const more of alone ? [[], ["serialize"], ["deserialize"]] : [[]]) r.refs.push({ at: k, name: [...path, ...more].at(-1), kind: "use", path: [...path, ...more], line });
            if (path.length > 1) r.refs.push({ at: k, name: path.at(-2), kind: "use", path: path.slice(0, -1), line });
          }
        }
      }
      attrsRead = Math.max(attrsRead, end);
      i = plain ? end : name;
      continue;
    }
    // `println!("{MAX}")` and `{limit:>4}` name what they print inside the text, and `{:>WIDTH$.DIGITS$}` how wide.
    if (t[i].t === "str" && t[i].v.includes("{")) {
      const wide = [...t[i].v.matchAll(/\{\s*\w*\s*:([{}]?[^{}]*\$[^{}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/([A-Za-z_]\w*)\$/g)]);
      for (const [, said] of [...t[i].v.matchAll(/\{\s*([A-Za-z_]\w*)(?=\s*[:}])/g), ...wide]) if (known.has(said) || (globs && /^[A-Z]/.test(said))) r.refs.push({ at: i, name: said, kind: "use", path: [said], line: t[i].line });
    }
    // A program of the repository that is run: `env!("CARGO_BIN_EXE_pay")`, `Command::new("target/debug/pay")`, `Command::cargo_bin("pay")`.
    // With no name written, as in `cargo_bin(env!("CARGO_PKG_NAME"))`, it is one of the crate's own; `cargo` itself can run any.
    let program = t[i].t === "str" ? t[i].v.match(/^CARGO_BIN_EXE_(.+)$|(?:^|[/\s"'])target\/(?:[\w.-]+\/)?(?:debug|release)\/([\w-]+)(?:\.exe)?(?=$|[\s"';|&])/)?.slice(1).find(Boolean) : undefined;
    const starter = is(i - 1, "fn") ? "" : (renamed.get(id(i)) ?? id(i) ?? "");
    if (OWN_PROGRAM.test(starter)) {
      const open = is(i + 1, "!") ? i + 2 : i + 1;
      if (is(open, "(") || (is(i + 1, "!") && (is(open, "[") || is(open, "{")))) program = t[open + 1]?.t === "str" ? t[open + 1].v : "";
    }
    // `snapbox::cmd::compile_example("cart", [])`, and all of them at once.
    if (OWN_EXAMPLE.test(starter) && is(i + 1, "(")) program = starter === "compile_example" && t[i + 2]?.t === "str" ? `example ${t[i + 2].v}` : "*";
    // What is only shown starts nothing: `panic!("cargo run failed")`, `.expect("cargo build works")`.
    const shown = t[i].t === "str" && is(i - 1, "(") && ((is(i - 2, "!") && PRINTS.test(id(i - 3) ?? "")) || (is(i - 2, "expect") && is(i - 3, ".")));
    // `Command::new(env!("CARGO"))`, `cmd!(sh, "cargo run")`, `.join("target").join("debug").join("pay")`: which one is not read here.
    if (t[i].t === "str" && !shown && (/^CARGO$|(^|\/)cargo(\.exe)?$|(^|[\s;|&(`/])cargo\s([^\n]{0,200}\s)?(run|r|build|b)\b|(^|\/)target\/([\w.-]+\/)?(debug|release)\/?$|(^|[/\s])target\/(\{|([\w.-]+\/)?(debug|release)\/examples\/)/.test(t[i].v) || (/^(debug|release)$/.test(t[i].v) && is(i - 1, "(") && /^(join|push)$/.test(id(i - 2) ?? "")))) program = "*";
    if (/^(escargot|current_exe|trycmd)$/.test(id(i) ?? "")) program = "*";
    // `Command::new("./run.sh")`, `Command::new("bash").arg("tools/run.sh")`, `Command::new("make")`: they can start anything.
    const other = commands && ((t[i].t === "str" && !shown && SCRIPT_FILE.test(t[i].v)) || (id(i) && startsOther(i)));
    if (other) program = other === "git" ? (program ?? "git?") : "?";
    if (is(i, "trybuild")) program = "?"; // It builds files of their own against the whole library.
    if (program !== undefined) r.refs.push({ at: i, name: program, kind: "program", line: t[i].line });
    if (is(i, "include") && is(i + 1, "!") && t[i + 3]?.t === "str") r.refs.push({ at: i, name: t[i + 3].v, kind: "file", line: t[i].line });
    const name = id(i);
    if (!name || decl.has(i) || (RS_KEY.has(name) && name !== "Self")) continue;
    if (is(i + 1, "::") && (id(i + 2) || is(i + 2, "<"))) {
      if (!is(i + 2, "<")) continue;
    }
    if (is(i - 1, "fn")) continue;
    let after = i + 1;
    if (is(after, "::") && is(after + 1, "<")) after = angle(after + 1);
    const called = is(after, "(");
    // `0..MAX` and `..BASE` are no member.
    if (is(i - 1, ".") && !is(i - 2, ".")) {
      if (!called) continue;
      // `a.b.m(`: what stands before the last dot, when it is names only.
      const chain = [];
      let k = i - 1;
      while (is(k, ".") && !is(k - 1, ".")) {
        const x = id(k - 1);
        if (!x || is(k - 2, "::") || chain.length >= LONGEST_CHAIN) {
          chain.unshift("?");
          break;
        }
        chain.unshift(x);
        k -= 2;
      }
      const on = receiverSteps(i - 1);
      r.refs.push({ at: i, name, kind: "call", member: true, receiver: chain.join("."), ...(on ? { on } : {}), line: t[i].line });
      continue;
    }
    const path = [name];
    let k = i - 1;
    while (is(k, "::")) {
      if (id(k - 1)) {
        path.unshift(id(k - 1));
        k -= 2;
      } else if (is(k - 1, ">")) {
        path.unshift("?");
        break;
      } else break;
    }
    if (is(i + 1, "!") && (is(i + 2, "(") || is(i + 2, "[") || is(i + 2, "{"))) {
      const given = new Set();
      if (!PLAIN_MACRO.test(name)) for (let j = i + 3; j < (to.get(i + 2) ?? 0); j++) if (id(j) && !RS_KEY.has(id(j)) && !id(j).startsWith("$")) given.add(id(j));
      r.refs.push({ at: i, name, kind: "macro", line: t[i].line, ...(given.size ? { given: [...given] } : {}) });
      continue;
    }
    // `Money::new` uses the type, too: what was given to it runs without being named.
    if (path.length > 1 && /^[A-Z]/.test(path.at(-2)) && path.at(-2) !== "Self") r.refs.push({ at: i, name: path.at(-2), kind: "use", path: path.slice(0, -1), line: t[i].line });
    if (called) r.refs.push({ at: i, name, kind: "call", path, line: t[i].line });
    // `Page::<u8>::default()`, `Page::<u8> { size }`, `parse::<u8>` handed on: the name before what it is given.
    else if (is(i + 1, "::") && is(i + 2, "<")) r.refs.push({ at: i, name, kind: "use", path, line: t[i].line });
    else if (path.length > 1 && !is(i + 1, "::")) r.refs.push({ at: i, name, kind: "use", path, line: t[i].line });
    else if (path.length === 1 && !is(i + 1, "::") && !(is(i + 1, ":") && !is(i + 2, ":"))) {
      // A function can be handed on wherever a value stands. A name in small letters that is a variable is told apart when it is
      // resolved, and so is one that only `use other::*` can have brought in.
      const value = /^[a-z_]/.test(name) ? known.has(name) || globs : known.has(name) || !(globs ? /^(Some|None|Ok|Err|Self)$/ : /^([A-Z]|Some|None|Ok|Err|Self|String|Vec|Option|Result|Box|Arc|HashMap|Value)$/).test(name);
      if (value) r.refs.push({ at: i, name, kind: "use", path, line: t[i].line });
    }
  }
  return r;
}

/**
 * Which definition each call stands in (the innermost one), and which names are the definition's own. Token positions do not leave
 * this function.
 */
function hold(r, typed) {
  const order = [...r.symbols].sort((a, b) => a.from - b.from || b.to - a.to);
  const index = new Map(r.symbols.map((s, i) => [s, i]));
  const byFrom = new Map();
  for (const s of order) if (!byFrom.has(s.from)) byFrom.set(s.from, index.get(s));
  const open = [];
  let next = 0;
  const refs = [...r.refs, ...r.within].filter((x) => x.from === undefined).sort((a, b) => a.at - b.at);
  const loose = new Set(refs);
  for (const ref of refs) {
    // Those that ended before this place are done with: what comes later stands further down.
    for (; next < order.length && order[next].from <= ref.at; open.push(order[next++])) while (open.length && open.at(-1).to < order[next].from) open.pop();
    let j = open.length - 1;
    while (j >= 0 && (open[j].to < ref.at || open[j].quiet)) j -= 1;
    ref.from = j >= 0 ? index.get(open[j]) : -1;
  }
  for (const ref of r.refs) {
    if (ref.from >= 0 && !loose.has(ref)) ref.from = byFrom.get(ref.from) ?? -1;
    // Where the name stands in the file, for grading (tools/grade-links.mjs). Token indexes do not leave this function.
    if (ref.at !== undefined) ref.off = r.tokens[ref.at].at;
    delete ref.at;
  }
  for (const u of r.within) delete u.at;
  const pairs = brackets(r.tokens);
  const insides = r.symbols.filter((s) => RUNS.has(s.kind)).flatMap((s) => { const at = inside(r.tokens, pairs, r.lang, typed, s); return at && at[0] <= at[1] ? [at] : []; }).sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  for (const s of r.symbols) {
    const sig = outside(r.tokens, insides, s);
    if (sig) s.sig = s.head ? mixed(s.head, sig) : sig;
    delete s.head;
  }
  delete r.tokens;
  for (const list of [r.bindings, r.locals]) for (const x of list) x.from = x.from < 0 ? -1 : (byFrom.get(x.from) ?? -1);
  r.symbols = r.symbols.map((s) => {
    const { from, to, ...rest } = s;
    return rest;
  });
  return r;
}

/** What is in one file, or null for a language this does not read. */
export function read(path, text) {
  const lang = langOf(path);
  if (!lang) return null;
  const r = hold(lang === "js" ? readJs(text, path) : lang === "rust" ? readRust(text) : LANGUAGES[lang].read(text, path, { reading, plainDoc, docAbove }), /\.[cm]?tsx?$/.test(path));
  // A helper that hands its words to git is called from anywhere: whether any file has words with which git runs something.
  if (GIT_SAYS.test(text)) r.git = true;
  if (GIT_ENV.test(text)) r.gitEnv = true;
  return r;
}
