/**
 * One file's structure (ODIN-1039, requirements/company-map/code-map.md): its classes, functions, methods, types, shared constants and
 * test cases, with their lines, doc comments and a hash of each definition, and every call and use with the name it was made by. Who a
 * name stands for is told in resolve.mjs. A function's body, a constant's value and a default value are read and never kept.
 * TypeScript, JavaScript, Rust and Python (ODIN-1045). Standard library only; nothing is run.
 */
import { createHash } from "node:crypto";
import { brackets, tokens } from "./lex.mjs";
import { holdsSecret } from "./health.mjs";

export const langOf = (path) => (/\.(m?[jt]sx?|cjs|cts|mts)$/.test(path) && !/\.d\.[cm]?ts$/.test(path) ? "js" : path.endsWith(".rs") ? "rust" : path.endsWith(".py") ? "python" : null);

const words = (s) => new Set(s.split(" "));
const JS_KEY = words("if for while switch catch return typeof function await yield delete void throw new in of do else case instanceof super import export default class extends const let var this as satisfies keyof readonly infer is asserts");
const RS_KEY = words("if for while match return fn let mut pub use mod impl trait struct enum type const static loop else in as ref move where unsafe async await dyn break continue crate super self Self");
const PY_KEY = words("if for while return def class lambda with except raise yield await not and or in is elif else from import as assert del global nonlocal pass try finally break continue async print");

const DOC_CHARS = 300;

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
  for (let i = from; i <= to && i < toks.length; i++) h.update(`${toks[i].t}\u0000${toks[i].v}\u0001`);
  return h.digest("hex").slice(0, 16);
};

/** What the three readers share: the tokens, their brackets, and the lists they fill. */
function reading(text, lang) {
  const { tokens: t, comments } = tokens(text, lang);
  const to = brackets(t);
  const r = { lang, symbols: [], refs: [], imports: [], exports: [], bindings: [], uses: [], mods: [], fields: {}, locals: [] };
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
  /** A symbol from token `from` to token `end`; `name` sits at token `at` (-1 when it has none of its own). */
  const add = (kind, name, from, end, at, more = {}) => {
    const s = { name, kind, line: t[more.lineAt ?? from].line, end: t[Math.min(end, t.length - 1)].line, hash: hashOf(t, from, end), from, to: end, ...more };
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

function readJs(text) {
  const C = reading(text, "js");
  const { t, to, r, v, is, id, skip, angle, add, decl, comments } = C;
  const docFor = (i) => docAbove(comments, t[i].line, jsDoc);
  const newLine = (i) => i > 0 && i < t.length && t[i].line > t[i - 1].line;
  /** True where a statement can end before token i with no `;`. */
  const breaks = (i) => {
    if (!newLine(i)) return false;
    const p = t[i - 1];
    const n = t[i];
    const ends = p.t === "str" || p.t === "num" || (p.t === "id" && !JS_KEY.has(p.v)) || p.v === ")" || p.v === "]" || p.v === "}" || p.v === ">" || p.v === "this";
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
    return n && /^[A-Z]/.test(n) && !is(i + 1, ".") ? n : null;
  };
  /** The names a destructuring pattern binds. */
  const patternNames = (i) => {
    const out = [];
    for (let k = i + 1; k < to.get(i); k++) if (t[k].t === "id" && !is(k + 1, ":") && !is(k - 1, ".")) out.push(t[k].v);
    return out;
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
        for (const n of patternNames(i)) r.locals.push({ from, name: n });
        i = skip(i);
      } else if (id(i)) {
        const n = id(i);
        r.locals.push({ from, name: n });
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
        if (is(i + 1, "new") && named(i + 2)) annotated = named(i + 2);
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
        if (is(k, "type") && !is(k + 1, "from") && !is(k + 1, ",")) k += 1;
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
        if (t[k]?.t === "str") r.imports.push({ spec: t[k].v, names, star, default: def, line: t[start].line });
        i = k + 1;
        if (is(i, ")")) i += 1;
        continue;
      }
      if (is(i, "export")) {
        exported = true;
        i += 1;
        if (is(i, "type") && (is(i + 1, "{") || is(i + 1, "*"))) i += 1;
        if (is(i, "*")) {
          let k = i + 1;
          let as;
          if (is(k, "as")) {
            as = id(k + 1);
            k += 2;
          }
          if (is(k, "from")) r.exports.push({ star: true, as, from: t[k + 1]?.v });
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
          for (const s of list) r.exports.push({ name: s.local, local: s.imported, from });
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
        statements(k + 1, (to.get(k) ?? t.length) - 1);
        i = skip(k);
      } else if (word === "const" || word === "let" || word === "var") {
        let k = i + 1;
        for (;;) {
          const pattern = is(k, "{") || is(k, "[") ? k : -1;
          const name = pattern < 0 ? id(k) : null;
          const nameAt = k;
          if (pattern < 0 && !name) break;
          k = pattern >= 0 ? skip(k) : k + 1;
          if (is(k, "!")) k += 1;
          let annotated = null;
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
              const s = flags(add(kind, name, start, end, nameAt));
              if (fn?.open !== undefined) params(fn.open, s.from);
              if (is(k + 1, "new") && named(k + 2)) annotated = named(k + 2);
              // An object's own functions are told apart by nothing else: a call to one stays a guess.
            } else if (pattern >= 0) for (const n of patternNames(pattern)) add("constant", n, start, end, -1, { quiet: true });
            k = end + 1;
          } else if (name) flags(add("variable", name, start, end, nameAt));
          if (name && annotated) r.bindings.push({ from: -1, name, type: annotated });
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
        } else if (id(i)) r.exports.push({ name: "default", local: id(i) });
        i = end + 1;
      } else i = Math.max(stmtEnd(i) + 1, i + 1);
      if (is(i, ";")) i += 1;
      if (i <= start) i = start + 1;
    }
  };
  statements(0, t.length - 1);
  jsTests(C);
  jsInner(C);
  jsRefs(C);
  return C.r;
}

/** `it("…")`, `test("…")` and `describe("…")`, wherever they stand. */
function jsTests({ t, to, r, v, is, id, skip, add, comments }) {
  const suites = [];
  for (let i = 0; i < t.length; i++) {
    const word = id(i);
    if (word !== "it" && word !== "test" && word !== "describe") continue;
    if (is(i - 1, ".")) continue;
    let k = i + 1;
    let how = "";
    while (is(k, ".") && id(k + 1)) {
      how = id(k + 1);
      k += 2;
    }
    if (["step", "extend", "use", "beforeEach", "afterEach", "beforeAll", "afterAll", "configure", "setTimeout", "slow", "info"].includes(how)) continue;
    if (how === "each" && (is(k, "(") || t[k]?.t === "str")) k = is(k, "(") ? skip(k) : k + 1;
    if (!is(k, "(") || t[k + 1]?.t !== "str" || !(is(k + 2, ",") || is(k + 2, ")"))) continue;
    const end = to.get(k) ?? t.length - 1;
    const title = t[k + 1].v.slice(0, 160);
    const suite = word === "describe" || how === "describe";
    while (suites.length && suites.at(-1).to < i) suites.pop();
    const under = suites.map((s) => s.title);
    const name = holdsSecret(title) ? "(title not sent)" : [...under, title].join(" > ").slice(0, 240) || "(untitled)";
    add(suite ? "suite" : "test", name, i, end, -1, { doc: docAbove(comments, t[i].line, jsDoc) });
    if (suite) suites.push({ to: end, title: name === "(title not sent)" ? name : title });
  }
}

/** Names declared inside a definition: they belong to it, and a call to one of them leads nowhere else. */
function jsInner({ t, r, v, is, id, to }) {
  for (const s of r.symbols) {
    if (!["function", "method", "test", "suite", "constant", "variable"].includes(s.kind)) continue;
    for (let i = s.from + 1; i <= s.to && i < t.length; i++) {
      const word = v(i);
      if (word === "function" && id(i + 1)) r.locals.push({ from: s.from, name: id(i + 1), fn: true });
      else if (word === "const" || word === "let" || word === "var") {
        if (id(i + 1)) {
          const fn = is(i + 2, "=") && (is(i + 3, "(") || is(i + 3, "async") || is(i + 3, "function") || is(i + 4, "=>"));
          r.locals.push({ from: s.from, name: id(i + 1), fn });
          let type = null;
          if (is(i + 2, ":") && /^[A-Z]/.test(id(i + 3) ?? "")) type = id(i + 3);
          else if (is(i + 2, "=") && is(i + 3, "new") && /^[A-Z]/.test(id(i + 4) ?? "")) type = id(i + 4);
          if (type && i + 1 !== s.from) r.bindings.push({ from: s.from, name: id(i + 1), type });
        } else if (is(i + 1, "{") || is(i + 1, "[")) {
          const close = to.get(i + 1) ?? i + 2;
          // `const [open, setOpen] = useState(…)`: the setter is React's own, not something that cannot be told.
          const state = is(i + 1, "[") && is(close + 1, "=") && /^use(State|Reducer|Transition|OptimisticState)$/.test(id(close + 2) ?? "");
          for (let k = i + 2; k < close; k++) if (id(k) && !is(k + 1, ":")) r.locals.push({ from: s.from, name: id(k), fn: state });
        }
      } else if (word === "=>" && i > 1) {
        // Parameters of a function inside: `x =>` and `(a, b) =>`.
        if (id(i - 1)) r.locals.push({ from: s.from, name: id(i - 1) });
        else if (is(i - 1, ")")) for (let k = i - 2; k > s.from && !is(k, "("); k--) if (id(k) && (is(k - 1, "(") || is(k - 1, ",") || is(k - 1, "{"))) r.locals.push({ from: s.from, name: id(k) });
      }
    }
  }
}

function jsRefs({ t, r, v, is, id, angle, decl, to }) {
  const known = new Set(r.symbols.filter((s) => !s.owner).map((s) => s.name));
  for (const i of r.imports) for (const n of [...i.names.map((x) => x.local), i.star, i.default]) if (n) known.add(n);
  for (let i = 0; i < t.length; i++) {
    const name = id(i);
    if (!name || decl.has(i) || JS_KEY.has(name)) continue;
    const member = is(i - 1, ".") && !is(i - 2, ".");
    let after = i + 1;
    if (is(after, "<")) {
      const past = angle(after);
      if (past > after && is(past, "(")) after = past;
    }
    if (is(after, "?") && is(after + 1, ".")) after += 2;
    const called = is(after, "(") || (t[i + 1]?.t === "str" && text(t[i + 1]));
    let receiver;
    if (member) {
      const chain = [];
      let k = i - 1;
      while (is(k, ".")) {
        if (is(k - 1, "?")) k -= 1;
        const x = id(k - 1);
        if (!x) {
          chain.unshift("?");
          break;
        }
        chain.unshift(x);
        k -= 2;
      }
      receiver = chain.join(".");
    }
    const first = receiver ? receiver.split(".")[0] : name;
    const isNew = is(i - 1, "new") || (member && is(i - 1 - 2 * receiver.split(".").length, "new"));
    if (called) {
      // `name(…) {` after `{` or `,` defines a method of an object: it calls nothing.
      const close = to.get(after);
      if (!member && close !== undefined && is(close + 1, "{") && (is(i - 1, "{") || is(i - 1, ",") || is(i - 1, "async") || is(i - 1, "get") || is(i - 1, "set"))) continue;
      r.refs.push({ at: i, name, kind: isNew ? "new" : "call", member, receiver, line: t[i].line });
    } else if (isNew) r.refs.push({ at: i, name, kind: "new", member, receiver, line: t[i].line });
    else if (!member && known.has(first) && !is(i + 1, ":") && !is(i + 1, ".")) r.refs.push({ at: i, name, kind: "use", member: false, line: t[i].line });
    else if (member && known.has(first) && !is(i + 1, ".") && receiver !== "?") r.refs.push({ at: i, name, kind: "use", member, receiver, line: t[i].line });
  }
  function text() {
    // A template right after a name calls it (`sql\`…\``); a plain string does not.
    return false;
  }
}

// ---------------------------------------------------------------- Rust

const rsDoc = (c) => (c.startsWith("///") && !c.startsWith("////")) || c.startsWith("/**");

function readRust(text) {
  const C = reading(text, "rust");
  const { t, to, r, v, is, id, skip, angle, add, decl, comments } = C;
  /** The last plain name of a type: `&'a mut Vec<Foo>` is Vec, `Arc<Foo>` is Foo, a slice and a primitive are themselves. */
  const typeName = (i) => {
    while (is(i, "&") || is(i, "mut") || is(i, "dyn") || is(i, "*") || is(i, "impl")) i += 1;
    if (is(i, "[")) return "slice";
    let n = id(i);
    if (/^(str|bool|char|[iu](8|16|32|64|128|size)|f32|f64)$/.test(n ?? "")) return n;
    while (is(i + 1, "::") && id(i + 2)) {
      i += 2;
      n = id(i);
    }
    if (["Arc", "Box", "Rc"].includes(n) && is(i + 1, "<")) return typeName(i + 2);
    return n && /^[A-Z]/.test(n) ? n : null;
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
   * `.await` changes nothing. What follows that is not one of these ends it.
   */
  const steps = (i, stop = Infinity) => {
    while (is(i, "&") || is(i, "mut") || is(i, "*")) i += 1;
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
      } else return out;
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
        if (is(i - 1, ".")) i -= 2;
        else if (is(i - 1, "::") && id(i - 2)) i -= 2;
        else return steps(i, dot);
      } else return null;
    }
    return null;
  };
  /** A return type: its name, and whether it comes wrapped in a Result or an Option. */
  const returned = (i) => {
    while (is(i, "&") || is(i, "mut")) i += 1;
    while (is(i + 1, "::") && id(i + 2)) i += 2;
    if (/(Result|^Option)$/.test(id(i) ?? "") && is(i + 1, "<")) {
      const inner = typeName(i + 2);
      return { type: inner, wrapped: true };
    }
    const type = typeName(i);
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
  const inner = (s) => {
    for (let i = s.from + 1; i <= s.to && i < t.length; i++) {
      if (is(i, "fn") && id(i + 1) && i + 1 !== s.nameAt) r.locals.push({ from: s.from, name: id(i + 1), fn: true });
      // A closure opens where a value can stand; a `|` after a name separates the patterns of a match arm.
      else if (is(i, "|") && ["(", ",", "=", "{", "=>", "move", ";", "return"].includes(v(i - 1))) {
        for (let k = i + 1; k < i + 40 && k <= s.to && !is(k, "|") && !is(k, ";"); k++) if (id(k) && /^[a-z_]/.test(id(k)) && !is(k + 1, "::") && ["|", ",", "(", "{", "mut", "&", "["].includes(v(k - 1))) r.locals.push({ from: s.from, name: id(k), param: true });
      } else if (is(i, "for") && !is(i + 1, "<")) {
        for (let k = i + 1; k < i + 16 && !is(k, "in") && !is(k, "{"); k++) if (id(k) && /^[a-z_]/.test(id(k)) && id(k) !== "mut") r.locals.push({ from: s.from, name: id(k) });
      } else if (is(i, "=>") && i > 1) {
        // A match arm's bindings: `Some(x) =>`, `Kind::A { b, .. } =>`.
        // Back to where this arm starts: a `,`, `{` or `;` outside the pattern's own brackets.
        for (let k = i - 1, depth = 0; k > i - 24 && k > s.from && !is(k, "=>") && !is(k, ";"); k--) {
          if ([")", "]", "}"].includes(v(k))) depth += 1;
          else if (["(", "[", "{"].includes(v(k))) {
            if (depth === 0) break;
            depth -= 1;
          } else if (depth === 0 && is(k, ",")) break;
          else if (id(k) && /^[a-z_]/.test(id(k)) && !is(k + 1, "::") && !is(k + 1, "(") && !is(k - 1, ".") && ["(", ",", "{", "|", "[", "mut", "ref", "@", "=>"].includes(v(k - 1))) r.locals.push({ from: s.from, name: id(k) });
        }
      } else if (is(i, "let")) {
        let k = i + 1;
        if (is(k, "mut")) k += 1;
        // `let Some(x)`, `let Point { a, b }` and `let (a, b)` bind the names inside, not the pattern's own.
        const open = is(k, "(") || is(k, "[") ? k : id(k) && /^[A-Z]/.test(id(k)) && (is(k + 1, "(") || is(k + 1, "{")) ? k + 1 : -1;
        if (open >= 0) {
          for (let j = open + 1; j < (to.get(open) ?? open); j++) if (id(j) && /^[a-z_]/.test(id(j)) && !is(j + 1, "::")) r.locals.push({ from: s.from, name: id(j) });
        } else if (id(k)) {
          let j0 = k + 1;
          while (j0 < s.to && !is(j0, "=") && !is(j0, ";")) j0 = skip(j0);
          r.locals.push({ from: s.from, name: id(k), fn: is(j0 + 1, "|") || is(j0 + 1, "move") });
          let ty = null;
          if (is(k + 1, ":")) ty = typeName(k + 2);
          else if (is(k + 1, "=") && id(k + 2)) {
            let j = k + 2;
            while (is(j + 1, "::") && id(j + 2) && /^[a-z]/.test(id(j)) ) j += 2;
            if (/^[A-Z]/.test(id(j)) && (is(j + 1, "{") || (is(j + 1, "::") && ["new", "default", "from", "with_capacity", "open", "connect"].includes(id(j + 2))))) ty = id(j);
          }
          if (ty) r.bindings.push({ from: s.from, name: id(k), type: ty });
          else if (is(k + 1, "=")) {
            const expr = steps(k + 2);
            if (expr) r.bindings.push({ from: s.from, name: id(k), expr });
          }
        }
      }
    }
  };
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
  const items = (first, last, mod, owner, testMod, traitName) => {
    let i = first;
    while (i <= last) {
      const start = i;
      let isTest = false;
      let cfgTest = false;
      let pathAttr;
      let exportedMacro = false;
      while (is(i, "#")) {
        const open = is(i + 1, "!") ? i + 2 : i + 1;
        if (!is(open, "[")) break;
        const end = to.get(open) ?? open;
        const names = t.slice(open + 1, end).map((k) => k.v);
        if (!names.includes("not") && (names[0] === "test" || (names.includes("::") && names[names.indexOf("::") + 1] === "test"))) isTest = true;
        if (names[0] === "cfg" && names.includes("test") && !names.includes("not")) cfgTest = true;
        if (names[0] === "path" && t[open + 3]?.t === "str") pathAttr = t[open + 3].v;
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
        const s = add(kind, q(name), start, end, nameAt, { lineAt: nameAt, mod, ...(owner ? { owner } : {}), ...more });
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
        const arrow = skip(open);
        const ret = is(arrow, "->") ? returned(arrow + 1) : null;
        if (ret?.type) s.ret = ret;
        params(open, s.from);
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
              if (ty) r.fields[`${id(i + 1)}.${id(f)}`] = ty;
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
        let trait;
        if (forAt > 0) {
          const at = head[forAt - 1];
          trait = v(at);
          r.refs.push({ at, name: trait, kind: "implements", line: t[at].line, owner: name, path: head.slice(0, forAt).map(v), mod, from: -1 });
        }
        if (name) items(k + 1, end - 1, mod, name, testMod, trait);
      } else if (word === "mod" && id(i + 1)) {
        if (is(i + 2, "{")) {
          end = to.get(i + 2) ?? last;
          r.mods.push({ name: id(i + 1), mod, inline: true, test: cfgTest });
          items(i + 3, end - 1, [...mod, id(i + 1)], null, testMod || cfgTest);
        } else {
          end = i + 2;
          r.mods.push({ name: id(i + 1), mod, inline: false, path: pathAttr });
        }
        decl.add(i + 1);
      } else if (word === "use") {
        end = itemEnd(i + 1, last, false);
        const found = [];
        useTree(i + 1, end, [], found);
        for (const u of found) r.uses.push({ ...u, pub: exported, mod, line: t[i].line });
      } else if ((word === "const" || word === "static") && (id(i + 1) || is(i + 1, "_"))) {
        const nameAt = is(i + 1, "mut") ? i + 2 : i + 1;
        end = itemEnd(nameAt, last, false);
        if (id(nameAt) && id(nameAt) !== "_") make(word === "const" ? "constant" : "variable", id(nameAt), end, nameAt);
      } else if (word === "type" && id(i + 1)) {
        end = itemEnd(i + 1, last, false);
        if (!owner) make("type", id(i + 1), end, i + 1);
        else decl.add(i + 1);
      } else if (word === "macro_rules" && is(i + 1, "!") && id(i + 2)) {
        end = skip(i + 3) - 1;
        const s = make("macro", id(i + 2), end, i + 2);
        if (exportedMacro) s.exported = true;
      } else if (id(i) && is(i + 1, "!")) {
        const open = id(i + 2) ? i + 3 : i + 2;
        end = skip(open) - 1;
        if (is(end + 1, ";")) end += 1;
      } else end = itemEnd(i, last);
      i = Math.max(end + 1, start + 1);
    }
  };
  items(0, t.length - 1, [], null, false, null);
  for (const s of r.symbols) delete s.nameAt;
  // Calls and paths.
  const known = new Set(r.symbols.map((s) => s.name.split("::").at(-1)));
  for (const u of r.uses) if (u.alias) known.add(u.alias);
  for (let i = 0; i < t.length; i++) {
    // What stands in an attribute calls nothing.
    if (is(i, "#") && (is(i + 1, "[") || (is(i + 1, "!") && is(i + 2, "[")))) {
      i = to.get(is(i + 1, "[") ? i + 1 : i + 2) ?? i;
      continue;
    }
    const name = id(i);
    if (!name || decl.has(i) || (RS_KEY.has(name) && name !== "Self")) continue;
    if (is(i + 1, "::") && (id(i + 2) || is(i + 2, "<"))) {
      if (!is(i + 2, "<")) continue;
    }
    if (is(i - 1, "fn")) continue;
    let after = i + 1;
    if (is(after, "::") && is(after + 1, "<")) after = angle(after + 1);
    const called = is(after, "(");
    if (is(i - 1, ".")) {
      if (!called) continue;
      // `a.b.m(`: what stands before the last dot, when it is names only.
      const chain = [];
      let k = i - 1;
      while (is(k, ".")) {
        const x = id(k - 1);
        if (!x || is(k - 2, "::")) {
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
    if (is(i + 1, "!")) continue;
    if (called) r.refs.push({ at: i, name, kind: "call", path, line: t[i].line });
    else if (path.length > 1 && !is(i + 1, "::")) r.refs.push({ at: i, name, kind: "use", path, line: t[i].line });
    else if (path.length === 1 && known.has(name) && !is(i + 1, ":") && !is(i + 1, "::")) {
      // A name in small letters is a use only where a function is passed as a value: `map(parse)`, never a field or a variable.
      if (/^[a-z_]/.test(name) && !((is(i - 1, "(") || is(i - 1, ",")) && (is(i + 1, ")") || is(i + 1, ",")))) continue;
      r.refs.push({ at: i, name, kind: "use", path, line: t[i].line });
    }
  }
  return r;
}

// ---------------------------------------------------------------- Python

function readPython(text) {
  const C = reading(text, "python");
  const { t, to, r, v, is, id, skip, add, decl, comments } = C;
  const starts = [0];
  for (let k = 0; k < text.length; k++) if (text[k] === "\n") starts.push(k + 1);
  // Token indexes that begin a logical line outside every bracket, with their column.
  const heads = [];
  for (let i = 0, lastLine = 0; i < t.length; i++) {
    if (t[i].line !== lastLine && !(i && t[i - 1].v === "\\")) heads.push({ i, col: t[i].at - starts[t[i].line - 1] });
    lastLine = t[i].line;
    if (to.has(i)) {
      i = to.get(i);
      lastLine = t[i]?.line ?? lastLine;
    }
  }
  const col = new Map(heads.map((h) => [h.i, h.col]));
  const blockEnd = (h) => {
    for (let k = h + 1; k < heads.length; k++) if (heads[k].col <= heads[h].col) return heads[k].i - 1;
    return t.length - 1;
  };
  const params = (open, from) => {
    const end = to.get(open) ?? open;
    for (let i = open + 1; i < end; i++) {
      if (to.has(i)) {
        i = to.get(i);
        continue;
      }
      if (id(i) && (is(i - 1, "(") || is(i - 1, ",") || is(i - 1, "*"))) {
        r.locals.push({ from, name: id(i) });
        decl.add(i);
        if (is(i + 1, ":") && /^[A-Z]/.test(id(i + 2) ?? "")) r.bindings.push({ from, name: id(i), type: id(i + 2) });
      }
    }
  };
  const docstring = (i) => (t[i]?.t === "str" ? plainDoc(t[i].v) : undefined);
  const classes = [];
  let decorated = null;
  for (let h = 0; h < heads.length; h++) {
    const { i, col: c } = heads[h];
    while (classes.length && classes.at(-1).to < i) classes.pop();
    const cls = classes.at(-1);
    let k = i;
    if (is(k, "@")) {
      decorated ??= i;
      continue;
    }
    const from = decorated ?? i;
    decorated = null;
    if (is(k, "async")) k += 1;
    // Something inside a function belongs to it.
    const inFn = r.symbols.some((s) => ["function", "method", "test"].includes(s.kind) && s.from < i && s.to >= i);
    if ((is(k, "def") || is(k, "class")) && id(k + 1) && !inFn && (c === 0 || (cls && c === cls.bodyCol))) {
      const end = blockEnd(h);
      const name = id(k + 1);
      let colon = k + 2;
      while (colon < t.length && !is(colon, ":")) colon = skip(colon);
      if (is(k, "class")) {
        const s = add("class", cls ? `${cls.name}.${name}` : name, from, end, k + 1, { lineAt: from });
        s.doc = docstring(colon + 1) ?? docAbove(comments, t[from].line, () => true);
        s.exported = !name.startsWith("_");
        if (is(k + 2, "(")) {
          for (let b = k + 3; b < (to.get(k + 2) ?? k + 3); b++) if (id(b) && !is(b + 1, "=") && !is(b + 1, ".") && !is(b - 1, "=")) r.refs.push({ at: b, name: id(b), kind: "extends", line: t[b].line, from: s.from, owner: s.name });
        }
        classes.push({ name: s.name, to: end, bodyCol: col.get(heads[h + 1]?.i) ?? c + 4 });
      } else {
        const kind = name.startsWith("test_") || name === "test" ? "test" : cls ? "method" : "function";
        const s = add(kind, cls ? `${cls.name}.${name}` : name, from, end, k + 1, { lineAt: from, ...(cls ? { owner: cls.name } : {}) });
        s.doc = docstring(colon + 1) ?? docAbove(comments, t[from].line, () => true);
        s.exported = !name.startsWith("_");
        if (is(k + 2, "(")) params(k + 2, s.from);
        for (let b = s.from + 1; b <= s.to; b++) {
          if (id(b) && is(b + 1, "=") && !is(b - 1, ".") && !is(b + 2, "=")) {
            r.locals.push({ from: s.from, name: id(b) });
            let j = b + 2;
            while (id(j) && is(j + 1, ".")) j += 2;
            if (/^[A-Z][a-z]/.test(id(j) ?? "") && is(j + 1, "(")) r.bindings.push({ from: s.from, name: id(b), type: id(j) });
          } else if ((is(b, "def") || is(b, "class")) && id(b + 1) && b !== k) r.locals.push({ from: s.from, name: id(b + 1), fn: true });
          else if (is(b, "for") && id(b + 1)) r.locals.push({ from: s.from, name: id(b + 1) });
          else if (is(b, "self") && is(b + 1, ".") && id(b + 2) && is(b + 3, "=") && cls) {
            let j = b + 4;
            while (id(j) && is(j + 1, ".")) j += 2;
            if (/^[A-Z][a-z]/.test(id(j) ?? "") && is(j + 1, "(")) r.fields[`${cls.name}.${id(b + 2)}`] = id(j);
          }
        }
      }
      continue;
    }
    if (is(i, "from") || is(i, "import")) {
      const line = t[i].line;
      let p = i + 1;
      const dotted = () => {
        let s = "";
        while (is(p, ".")) {
          s += ".";
          p += 1;
        }
        while (id(p) && !is(p, "import")) {
          s += id(p);
          decl.add(p);
          p += 1;
          if (is(p, ".")) {
            s += ".";
            p += 1;
          } else break;
        }
        return s;
      };
      if (is(i, "from")) {
        const spec = dotted();
        if (!is(p, "import")) continue;
        p += 1;
        let end = t.length;
        if (is(p, "(")) {
          end = to.get(p) ?? end;
          p += 1;
        }
        const names = [];
        let star;
        while (p < end && (t[p].line === line || end < t.length)) {
          if (is(p, "*")) star = true;
          if (id(p)) {
            const imported = id(p);
            decl.add(p);
            let local = imported;
            if (is(p + 1, "as")) {
              local = id(p + 2);
              decl.add(p + 2);
              p += 2;
            }
            names.push({ imported, local });
          }
          p += 1;
        }
        r.imports.push({ spec, names, star, line });
      } else {
        while (t[p]?.line === line) {
          const spec = dotted();
          let as;
          if (is(p, "as")) {
            as = id(p + 1);
            decl.add(p + 1);
            p += 2;
          }
          if (spec) r.imports.push({ spec, names: [], module: as ?? spec, line });
          if (!is(p, ",")) break;
          p += 1;
        }
      }
      continue;
    }
    if (c === 0 && id(i) && !PY_KEY.has(id(i)) && (is(i + 1, "=") || is(i + 1, ":")) && !is(i + 2, "=") && !r.symbols.some((s) => s.name === id(i))) {
      let end = i;
      while (end + 1 < t.length && !col.has(end + 1)) end += 1;
      const s = add(/^[A-Z][A-Z0-9_]*$/.test(id(i)) ? "constant" : "variable", id(i), i, end, i);
      s.doc = docAbove(comments, t[i].line, () => true);
      s.exported = !id(i).startsWith("_");
    }
  }
  const known = new Set(r.symbols.filter((s) => !s.owner).map((s) => s.name));
  for (const imp of r.imports) for (const n of [...imp.names.map((x) => x.local), imp.module]) if (n) known.add(n.split(".")[0]);
  for (let i = 0; i < t.length; i++) {
    const name = id(i);
    if (!name || decl.has(i) || PY_KEY.has(name) || is(i - 1, "def") || is(i - 1, "class")) continue;
    const member = is(i - 1, ".");
    let receiver;
    if (member) {
      const chain = [];
      let k = i - 1;
      while (is(k, ".")) {
        const x = id(k - 1);
        if (!x) {
          chain.unshift("?");
          break;
        }
        chain.unshift(x);
        k -= 2;
      }
      receiver = chain.join(".");
    }
    if (is(i + 1, "(")) r.refs.push({ at: i, name, kind: "call", member, receiver, line: t[i].line });
    else if (!is(i + 1, "=") && !is(i + 1, ".") && known.has(member ? receiver.split(".")[0] : name)) r.refs.push({ at: i, name, kind: "use", member, receiver, line: t[i].line });
  }
  return r;
}

/**
 * Which definition each call stands in (the innermost one), and which names are the definition's own. Token positions do not leave
 * this function.
 */
function hold(r) {
  const order = [...r.symbols].sort((a, b) => a.from - b.from || b.to - a.to);
  const index = new Map(r.symbols.map((s, i) => [s, i]));
  const byFrom = new Map();
  for (const s of order) if (!byFrom.has(s.from)) byFrom.set(s.from, index.get(s));
  const open = [];
  let next = 0;
  const refs = r.refs.filter((x) => x.from === undefined).sort((a, b) => a.at - b.at);
  const loose = new Set(refs);
  for (const ref of refs) {
    while (next < order.length && order[next].from <= ref.at) open.push(order[next++]);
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
  return hold(lang === "js" ? readJs(text) : lang === "rust" ? readRust(text) : readPython(text));
}
