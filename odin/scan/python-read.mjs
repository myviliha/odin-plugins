/**
 * What stands in one Python file (ODIN-1151): its functions, classes, tests, fixtures and values, what it takes in, and every name, text and
 * command that can lead somewhere else. Who a name stands for is told in python-links.mjs. Pure functions over tokens; nothing is run.
 * Standard library only.
 */
import { isTestPath } from "./files.mjs";
import { tokens } from "./lex.mjs";
import { GIT_ENV, gitRuns, harmless, shellWords } from "./starts.mjs";

const words = (s) => new Set(s.split(" "));
const KEY = words("if for while return def class lambda with except raise yield await not and or in is elif else from import as assert del global nonlocal pass try finally break continue async True False None");
/** The letters that can stand right before a text, and those of them that make a text with code in it. */
const PREFIX = /^([rbuft]|br|rb|fr|rf|tr|rt)$/i;
const WITH_CODE = /[ft]/i;

/** A test that stands for whatever runs in its file: made while running, so no text names it. */
export const ANY_TEST = "(whole file)";
/** Calls whose first argument names a module or something in one, and those that find some by themselves. */
const TAKES_NAME = /^(import_module|__import__|import_string|import_from_string|import_object|load_object|importorskip|run_module|run_path|locate|load_source|loadTestsFromNames?|spec_from_file_location|SourceFileLoader)$/;
const BY_PATH = /^(spec_from_file_location|SourceFileLoader|load_source)$/;
const FINDS = /^(discover|load_module|execfile|execute_from_command_line)$/;
/** Of the language itself, by a bare name: what they run or hand out is told nowhere. */
const RUNS_TEXT = /^(exec|eval|compile)$/;
/** Calls that take in every module of the packages they are given. */
const TAKES_ALL = /^(autodiscover\w*|scan|wire)$/;
const ENTRIES = /^(iter_entry_points|entry_points|load_entry_point)$/;
const FIXTURE = /^(yield_)?fixture$/;
const ASKS_FIXTURE = /^(usefixtures|getfixturevalue|getfuncargvalue|lazy_fixture|lf|fixture_ref)$/;
/** Modules that start programs, and what of each does. Of the last kind every name can be a program. */
const STARTERS = { subprocess: /^(run|call|check_call|check_output|Popen|getoutput|getstatusoutput)$/, psutil: /^Popen$/, os: /^(system|popen|startfile|posix_spawnp?|exec[lv]\w*|spawn[lv]\w*)$/, pty: /^spawn$/, pexpect: /^(run|runu|spawn\w*)$/, asyncio: /^create_subprocess_(exec|shell)$/, anyio: /^(run_process|open_process)$/, trio: /^(run_process|open_process)$/, sh: /./, plumbum: /./, delegator: /./, invoke: /./, fabric: /./, ptyprocess: /./ };
const ANY_PROGRAM = /^(sh|plumbum|delegator|invoke|fabric|ptyprocess)$/;
/** Fixtures that start programs, and those that run tests of their own with the plugins of the repository. */
const RUNS_SCRIPT = /^(run|launch_script)$/;
const RUNS_TESTS = /^(run|runpytest\w*|runpython\w*|inasLinerun\w*|inasLinegenitems|runitem|spawn\w*|popen)$/;
/** What starts another program. */
const STARTS = /^(subprocess|Popen|check_output|check_call|system|popen|pexpect|create_subprocess_exec|create_subprocess_shell|execv\w*|spawnv?\w*|run_command|script_runner|pytester|testdir)$/;
const COMMAND = /(^|[\s;&|/])python[\d.]*\s|(^|\s)[\w./-]+\.(py|sh)(\s|$)/;
const BLOCK = /^(if|elif|else|for|while|with|try|except|finally|match|case)$/;
/** A text longer than this names nothing. */
const LONGEST = 500;

const DOTTED = /^\.*[A-Za-z_]\w*(\.[A-Za-z_]\w*)*(:[A-Za-z_]\w*(\.[A-Za-z_]\w*)*)?$/;
const FILE = /^[^\s*?<>|"']+\.[A-Za-z]\w{0,9}$/;
const TEST_MADE = { any: true, decos: [], params: [], locals: new Set(), types: new Map() };

/** The code inside the braces of a text, `{price(2)!r:>4}`, each as its tokens. Braces that were not closed count to the end. */
function holes(v) {
  const out = [];
  for (let i = 0; i < v.length; i++) {
    if (v[i] !== "{") continue;
    if (v[i + 1] === "{") {
      i += 1;
      continue;
    }
    let deep = 1;
    let k = i + 1;
    for (; k < v.length && deep; k++) deep += v[k] === "{" ? 1 : v[k] === "}" ? -1 : 0;
    out.push(tokens(v.slice(i + 1, deep ? k : k - 1), "python").tokens);
    i = k - 1;
  }
  return out;
}

/** Every chain of names in a list of tokens, `a.b.c`: `on(names, first, end, literal)`. One that hangs on something else begins with "?". */
function chains(T, on) {
  const dot = (i) => T[i]?.t === "p" && T[i].v === ".";
  for (let i = 0; i < T.length; i++) {
    if (T[i].t !== "id") continue;
    const names = [T[i].v];
    let k = i + 1;
    for (; dot(k) && T[k + 1]?.t === "id"; k += 2) names.push(T[k + 1].v);
    // What is asked of a text is the language's own.
    on(dot(i - 1) ? ["?", ...names] : names, i, k, dot(i - 1) && T[i - 2]?.t === "str");
    i = k - 1;
  }
}

/** `path` says whether it is a file of tests; `kit` is what the readers of all languages share. */
export function readPython(text, path, { reading, plainDoc, docAbove }) {
  const C = reading(text, "python");
  const { t, to, r, v, is, id, skip, add, decl, comments } = C;
  const heads = []; // The tokens that begin a statement.
  t.forEach((k, i) => k.deep !== undefined && heads.push(i));
  const headSet = new Set(heads);
  const isText = (i) => t[i]?.t === "str";
  /** `f` in `f"…"`: a mark of the text, no name. */
  const mark = (i) => Boolean(id(i)) && isText(i + 1) && t[i].end === t[i + 1].at && PREFIX.test(id(i));
  const chainAt = (i) => {
    const names = [id(i)];
    let end = i + 1;
    for (; is(end, ".") && id(end + 1); end += 2) names.push(id(end + 1));
    return { names, end };
  };
  const has = new Set(t.flatMap((x) => (x.t === "id" ? [x.v] : [])));
  const testing = isTestPath(path) || [...has].some((n) => /^(pytest|unittest|testtools)$|TestCase$/.test(n));
  const starting = [...has].some((n) => STARTS.test(n));
  const file = { types: new Map(), plugins: [], entry: [] };
  r.py = file;

  const docOf = (colon, from) => (isText(colon + 1) ? plainDoc(t[colon + 1].v) : undefined) ?? docAbove(comments, t[from].line, () => true);
  /** The colon that ends the head of a definition or of a block. */
  const colonOf = (i) => {
    let k = i;
    while (k < t.length && !is(k, ":")) k = skip(k);
    return k;
  };
  /** The arguments of the bracket at `open`, as [first token, one past the last]. */
  const argsOf = (open) => {
    const end = to.get(open) ?? open;
    const out = [];
    let from = open + 1;
    for (let k = from; k <= end; k = k === end ? k + 1 : skip(k)) {
      if (k !== end && !is(k, ",")) continue;
      if (k > from) out.push([from, k]);
      from = k + 1;
    }
    return out;
  };
  const texts = (a, b) => {
    const out = [];
    for (let k = a; k < b; k++) if (isText(k)) out.push(k);
    return out;
  };
  /** A single text with nothing worked out in it: its value, else null. */
  const plain = ([a, b]) => {
    const at = mark(a) ? a + 1 : a;
    if (b - at !== 1 || !isText(at) || (at > a && WITH_CODE.test(id(a)) && t[at].v.includes("{"))) return null;
    return t[at].v;
  };

  /** The names a pattern binds: `a, (b, *c)`. */
  const named = (a, b, out = []) => {
    for (let k = a; k < b && !is(k, ":"); k = skip(k)) {
      if ((is(k, "(") || is(k, "[")) && (k === a || is(k - 1, ",") || is(k - 1, "*"))) named(k + 1, to.get(k) ?? k, out);
      else if (id(k) && !KEY.has(id(k)) && !is(k - 1, ".") && ![".", "[", "("].includes(v(k + 1))) out.push(id(k));
    }
    return out;
  };
  /** The names the statement from `a` up to `b` gives a value. */
  const bound = (a, b) => {
    const at = is(a, "async") ? a + 1 : a;
    if (is(at, "for")) {
      let k = at + 1;
      while (k < b && !is(k, "in")) k = skip(k);
      return named(at + 1, k);
    }
    const out = [];
    if (is(at, "with") || is(at, "except")) {
      for (let k = at; k < b; k++) if (is(k, "as")) out.push(...named(k + 1, is(k + 1, "(") ? skip(k + 1) : k + 2));
      return out;
    }
    if (is(at, "def") || is(at, "class")) return id(at + 1) ? [id(at + 1)] : out;
    if (is(at, "from") || is(at, "import")) return out;
    let last = a;
    for (let k = a; k < b; k = skip(k)) {
      if (!is(k, "=") || is(k + 1, "=") || /^[=!<>]$/.test(v(k - 1))) continue;
      out.push(...named(last, k));
      last = k + 1;
    }
    return out;
  };
  /** `x = Cart(…)`: x is a Cart, as far as this statement says. */
  const made = (a, b) => {
    let k = a;
    while (k < b && !is(k, "=")) k = skip(k);
    k = is(k + 1, "await") ? k + 2 : k + 1;
    if (k >= b || !id(k)) return null;
    const { names, end } = chainAt(k);
    return is(end, "(") && skip(end) === b && /^[A-Z]/.test(names.at(-1)) ? names : null;
  };

  // ---- the definitions
  const fixtureOf = (decos) => {
    const d = decos.find((x) => FIXTURE.test(x.names.at(-1)));
    if (!d) return undefined;
    const said = is(d.end, "(") ? argsOf(d.end) : [];
    const arg = (name) => said.find(([a]) => is(a, name) && is(a + 1, "="));
    const [name, auto] = [arg("name"), arg("autouse")];
    return { ...(name ? { name: plain([name[0] + 2, name[1]]) ?? "?" } : {}), ...(auto && !is(auto[0] + 2, "False") ? { auto: true } : {}) };
  };
  const paramsOf = (open) => {
    const params = [];
    const types = new Map();
    for (const [a] of is(open, "(") ? argsOf(open) : []) {
      let k = a;
      while (is(k, "*")) k += 1;
      if (!id(k)) continue;
      params.push(id(k));
      decl.add(k);
      if (is(k + 1, ":") && id(k + 2)) types.set(id(k), chainAt(k + 2).names);
    }
    return { params, types };
  };
  const endOf = (h) => {
    let k = h + 1;
    while (k < heads.length && t[heads[k]].deep > t[heads[h]].deep) k += 1;
    return (heads[k] ?? t.length) - 1;
  };
  /** What a function gives names to for itself, from its statement `h` on: those hide a name of the file. */
  const localsOf = (s, h, colon, cls) => {
    const own = new Map();
    const wide = new Set();
    const give = (a, b) => {
      for (const n of bound(a, b)) own.set(n, own.has(n) || s.py.locals.has(n) ? null : made(a, b));
    };
    // On the line of the head itself: `def f(): x = 1`.
    give(colon + 1, Math.min(heads[h + 1] ?? t.length, s.to + 1));
    for (let g = h + 1; g < heads.length && heads[g] <= s.to; g++) {
      const a = heads[g];
      const b = Math.min(heads[g + 1] ?? t.length, s.to + 1);
      if (is(a, "global") || is(a, "nonlocal")) for (let x = a + 1; x < b; x++) if (id(x)) wide.add(id(x));
      give(a, b);
      if (cls && id(a) === s.py.self && is(a + 1, ".") && is(a + 3, "=")) {
        const type = made(a, b) ?? (b === a + 5 ? s.py.types.get(id(a + 4)) : undefined);
        if (type) r.fields[`${cls.name}.${id(a + 2)}`] = type;
      }
      // What a function inside it gives names to is that one's own.
      const x = is(a, "async") ? a + 1 : a;
      if (is(x, "def") || is(x, "class")) while (heads[g + 1] <= s.to && t[heads[g + 1]].deep > t[a].deep) g += 1;
    }
    for (const [n, type] of own) {
      if (wide.has(n)) continue;
      s.py.locals.add(n);
      s.py.types.delete(n);
      if (type) s.py.types.set(n, type);
    }
  };
  const signatures = []; // From the first decorator to the colon: read where the definition stands, not inside it.
  const scopes = []; // What the statement at hand stands in: { deep, kind: "def" | "class" | "block", s }
  const values = new Set();
  const imports = []; // [the token, one past the last]
  /** A statement in the body of a class that is no definition. */
  const inClass = (s, i) => {
    if (!id(i)) return;
    if (is(i + 1, ":") && id(i + 2)) r.fields[`${s.name}.${id(i)}`] ??= chainAt(i + 2).names;
    if (is(i, "__test__") && is(i + 2, "False")) s.py.none = true;
    // A call that stands alone runs once the file is taken in.
    if (is(chainAt(i).end, "(")) s.py.calls = true;
  };
  let marks = [];
  for (let h = 0; h < heads.length; h++) {
    const i = heads[h];
    const { deep } = t[i];
    const past = heads[h + 1] ?? t.length;
    while (scopes.length && scopes.at(-1).deep >= deep) scopes.pop();
    if (is(i, "@")) {
      marks.push(i);
      continue;
    }
    const from = marks[0] ?? i;
    const decos = marks.map((m) => (id(m + 1) ? chainAt(m + 1) : { names: ["?"], end: m + 1 }));
    marks = [];
    const holder = scopes.findLast((s) => s.kind !== "block");
    const inside = scopes.some((s) => s.kind === "def");
    const k = is(i, "async") ? i + 1 : i;
    if (is(k, "from") || is(k, "import")) {
      imports.push([k, past]);
      continue;
    }
    if (is(k, "def") || is(k, "class")) {
      const name = id(k + 1);
      // What stands inside a function belongs to it.
      if (!name || inside) {
        scopes.push({ deep, kind: "def" });
        continue;
      }
      const cls = holder?.s;
      const full = cls ? `${cls.name}.${name}` : name;
      const end = endOf(h);
      const colon = colonOf(k + 2);
      signatures.push([from, colon]);
      if (is(k, "class")) {
        const bases = is(k + 2, "(") ? argsOf(k + 2) : [];
        const s = add("class", full, from, end, k + 1, { lineAt: from });
        s.py = { decos, meta: bases.some(([a]) => is(a, "metaclass") && is(a + 1, "=")) };
        for (const [a] of bases) {
          if (!id(a) || is(a + 1, "=")) continue;
          const { names, end: last } = chainAt(a);
          r.refs.push({ at: a, name: names.at(-1), chain: names, kind: "extends", outer: true, line: t[a].line, made: is(last, "(") });
        }
        s.doc = docOf(colon, from);
        s.exported = !name.startsWith("_");
        scopes.push({ deep, kind: "class", s });
        continue;
      }
      const isTest = testing && (/^test(_|$)/.test(name) || (/^test/.test(name) && (cls || isTestPath(path))) || (cls && name === "runTest"));
      const fixture = fixtureOf(decos);
      const s = add(isTest && !fixture ? "test" : cls ? "method" : "function", full, from, end, k + 1, { lineAt: from, ...(cls ? { owner: cls.name } : {}) });
      s.doc = docOf(colon, from);
      s.exported = !name.startsWith("_");
      s.py = { decos, ...(fixture ? { fixture } : {}), ...paramsOf(k + 2), self: null };
      s.py.locals = new Set(s.py.params);
      if (cls && !decos.some((d) => d.names[0] === "staticmethod")) s.py.self = s.py.params[0] ?? null;
      localsOf(s, h, colon, cls);
      scopes.push({ deep, kind: "def" });
      continue;
    }
    if (!holder && is(k, "if") && is(k + 1, "__name__") && t[colonOf(k) - 1]?.v === "__main__") {
      // It runs only when the file is started as a program.
      add("function", "__main__", i, endOf(h), -1).py = { decos: [], params: [], types: new Map(), locals: new Set(), self: null };
      scopes.push({ deep, kind: "def" });
      continue;
    }
    if (BLOCK.test(v(k))) scopes.push({ deep, kind: "block" });
    if (inside) continue;
    if (holder) {
      inClass(holder.s, i);
      continue;
    }
    if (scopes.length || !id(i) || KEY.has(id(i))) {
      for (const n of bound(i, past)) file.types.set(n, null);
      continue;
    }
    if ((!is(i + 1, "=") && !is(i + 1, ":")) || is(i + 2, "=")) continue;
    const name = id(i);
    file.types.set(name, file.types.has(name) ? null : made(i, past));
    if (values.has(name)) continue;
    values.add(name);
    const s = add(/^[A-Z][A-Z0-9_]*$/.test(name) ? "constant" : "variable", name, i, past - 1, i);
    s.doc = docAbove(comments, t[i].line, () => true);
    s.exported = !name.startsWith("_");
  }

  // ---- what it takes in
  for (const [i, past] of imports) {
    const line = t[i].line;
    let p = i + 1;
    const dotted = () => {
      let s = "";
      for (; p < past && (is(p, ".") || (id(p) && !is(p, "import") && !is(p, "as"))); p++) {
        s += v(p);
        decl.add(p);
      }
      return s;
    };
    /** Behind a name: the one it goes by here. */
    const local = (name) => {
      if (!is(p, "as")) return name;
      decl.add(p + 1);
      p += 2;
      return id(p - 1) ?? name;
    };
    const put = (m) => {
      r.refs.push({ at: i, name: "", kind: "load", line, imp: r.imports.length });
      r.imports.push({ ...m, line });
    };
    if (is(i, "import")) {
      for (; p < past; p++) {
        const spec = dotted();
        const as = local(null);
        // `import a.b` gives the name `a`.
        if (spec) put({ spec, names: [], module: as ?? spec.split(".")[0], whole: Boolean(as) });
        if (!is(p, ",")) break;
      }
      continue;
    }
    const spec = dotted();
    const names = [];
    let star = false;
    p += 1;
    while (p < past) {
      const imported = id(p);
      if (is(p, "*")) star = true;
      if (imported) decl.add(p);
      p += 1;
      if (imported) names.push({ imported, local: local(imported) });
    }
    put({ spec, names, ...(star ? { star } : {}) });
  }

  // ---- every name, text and call
  const ref = (at, kind, name, more) => r.refs.push({ at, name, kind, line: t[at].line, ...more });
  const cut = (at) => ref(at, "cut", "");
  /** Behind `python` in a list of words, `[sys.executable, "-m", "shop"]`: what it runs. `k` is the first word. */
  const started = (first) => {
    let k = first;
    while (isText(k) && /^-/.test(t[k].v) && !/^-[mc]$/.test(t[k].v) && is(k + 1, ",")) k += 2;
    if (k >= t.length) return;
    if (isText(k)) {
      if (!/^-[mc]$/.test(t[k].v)) return void (/^-/.test(t[k].v) || ref(k, "file", t[k].v, { runs: true }));
      const next = k + 2;
      if (!is(k + 1, ",") || !isText(next)) cut(k);
      else if (t[k].v === "-m") ref(next, "text", t[next].v, { alone: true, runs: true });
      else for (const m of t[next].v.matchAll(/(?:^|[;\n])\s*(?:from|import)\s+([\w.]+)/g)) ref(next, "text", m[1], { alone: true, runs: true });
      return;
    }
    // A path put together or kept under a name: told where the name of a file is written in it, or where that name gets its value.
    let end = k;
    while (end < t.length && !is(end, ",") && !is(end, "]") && !is(end, ")")) end = skip(end);
    const used = new Set();
    for (let x = k; x < end; x++) if (id(x)) used.add(id(x));
    const spots = r.symbols.filter((s) => (s.from <= k && k <= s.to && s.kind !== "class") || (/^(constant|variable)$/.test(s.kind) && used.has(s.name)));
    if (!texts(k, end).length && !spots.some((s) => texts(s.from, s.to + 1).some((n) => /\.pyw?$/.test(t[n].v)))) cut(k);
  };
  // What a name here starts programs with: a module that does, or one of its calls.
  const starters = new Map(); // a name -> [the module, its call or null]
  const lazy = new Set(); // names a fixture is asked for by, from pytest's helpers
  for (const m of r.imports) {
    const top = m.spec.split(".")[0];
    for (const n of m.names) if (ASKS_FIXTURE.test(n.imported)) lazy.add(n.local);
    if (!Object.hasOwn(STARTERS, top)) continue;
    if (m.module) starters.set(m.module, [top, null]);
    for (const n of m.names) starters.set(n.local, n.imported === "subprocess" ? ["asyncio", null] : [top, n.imported]);
    if (m.star) for (const n of has) if (STARTERS[top].test(n) && !starters.has(n)) starters.set(n, [top, n]);
  }
  /** What a chain of names starts programs with, as [module, call], or null. */
  const starter = (names) => {
    if (names.some((n) => /^script_runner$/.test(n)) && RUNS_SCRIPT.test(names.at(-1))) return ["script_runner", "run"];
    if (names.some((n) => /^(pytester|testdir)$/.test(n)) && RUNS_TESTS.test(names.at(-1))) return ["pytester", "run"];
    const [top, one] = starters.get(names[0]) ?? [];
    if (!top) return null;
    const name = one ?? (names.length > 1 ? names.at(-1) : null);
    return name && (one === null || names.length === 1 || ANY_PROGRAM.test(top)) && STARTERS[top].test(name) ? [top, name] : null;
  };
  /** Between two tokens, what only says a text or a program again: `str(…)`, `shutil.which(…)`, `shlex.split(…)`. */
  const bared = ([a, b]) => {
    if (!id(a) || mark(a)) return [a, b];
    const { names, end } = chainAt(a);
    if (!/^(str|which|split|fspath)$/.test(names.at(-1)) || !is(end, "(") || skip(end) !== b) return [a, b];
    return argsOf(end)[0] ?? [a, b];
  };
  const isPython = ([a, b]) => id(a) && !mark(a) && chainAt(a).names.join(".") === "sys.executable" && chainAt(a).end === b;
  /** One program by its name: which of the project's own it is, or whether it is harmless, is told where all are known. */
  const program = (at, name, words) => {
    const runs = name.split("/").at(-1) === "git" && gitRuns(words.map((w) => (w === null || w.includes("{") ? {} : { v: w })));
    if (runs === true) cut(at);
    else ref(at, "start", name, runs ? { git: true } : {});
  };
  /** What `python` runs, given as words: `null` for one that is worked out. */
  const python = (at, words) => {
    let k = 0;
    while (k < words.length && words[k] !== null && /^-./.test(words[k]) && !/^-\w*[mc]$/.test(words[k])) k += /^-[WX]$/.test(words[k]) ? 2 : 1;
    // No file: it reads its code from its input, unless it is only asked about itself.
    if (k >= words.length) return void ((words.length === 1 && /^(-VV?|--version|-h|--help)$/.test(words[0])) || cut(at));
    const said = words[k + 1];
    if (words[k] === null) return "worked out";
    if (/^(-$|<)/.test(words[k])) return void cut(at); // its code comes from its input, whatever words follow
    if (/^-\w*m$/.test(words[k])) said && !said.includes("{") ? ref(at, "start", said, { module: true }) : cut(at);
    // Code: what it takes in is read by its plain lines only.
    else if (/^-\w*c$/.test(words[k]) && (!said || said.includes("{") || /__import__|import_module|\bexec\b|\beval\b|subprocess|os\.|\bimport\s+[\w.]+(\s+as\s+\w+)?\s*,|runpy/.test(said))) cut(at);
    else if (words[k].includes("{")) cut(at);
  };
  /** A command line that is written: every program in it. */
  const lined = (at, text) => {
    for (const list of shellWords(text)) {
      let k = 0;
      while (k < list.length && (/^\w+=/.test(list[k]) || /^(env|sudo|time|nice|exec|command)$/.test(list[k]))) {
        if (GIT_ENV.test(list[k])) cut(at);
        k += 1;
      }
      if (k >= list.length) continue;
      const name = list[k].split("/").at(-1);
      if (list[k].includes("{")) cut(at);
      else if (/^python[\d.]*$/.test(name)) python(at, list.slice(k + 1));
      else program(at, list[k], list.slice(k + 1));
    }
  };
  /** A call that starts a program. Whatever does not say which one is a cut. */
  const starts = (at, [top, name], open) => {
    if (ANY_PROGRAM.test(top) || top === "pytester" || (top === "os" && !/^(system|popen)$/.test(name)) || top === "pty") return cut(at);
    const args = argsOf(open);
    const keyed = args.find(([a]) => /^(args|cmd|command|program)$/.test(id(a) ?? "") && is(a + 1, "="));
    const named = ([a]) => id(a) && is(a + 1, "=") && !is(a + 2, "=");
    const first = bared(keyed ? [keyed[0] + 2, keyed[1]] : (args[0] ?? [open, open]));
    let items = null;
    if ((is(first[0], "[") || is(first[0], "(")) && skip(first[0]) === first[1]) items = argsOf(first[0]);
    else if (name === "create_subprocess_exec") items = args.filter((a) => !named(a));
    else if (top === "pexpect" && args[1] && is(args[1][0], "[") && skip(args[1][0]) === args[1][1]) items = [first, ...argsOf(args[1][0])];
    if (!items) {
      const text = plain(first);
      if (text !== null) return lined(at, text);
      // `f"{sys.executable} -m shop"`
      const said = mark(first[0]) && first[1] - first[0] === 2 ? t[first[0] + 1].v.replace(/\{\s*(shlex\.quote\()?(str\()?sys\.executable\)*(![rsa])?\s*\}/g, "python") : null;
      if (said === null || said.length > LONGEST) return cut(at);
      ref(at, "command", said);
      return lined(at, said);
    }
    const said = items.map((x) => plain(bared(x)));
    if (!items.length) return cut(at);
    if (said[0] !== null && !/^python[\d.]*$/.test(said[0].split("/").at(-1))) return program(at, said[0], said.slice(1));
    if (said[0] === null && !isPython(bared(items[0]))) return cut(at);
    if (python(at, said.slice(1)) !== "worked out") return void (items[1] && started(items[1][0]));
    // A path put together is looked at by `started`; a list or a name says nothing.
    const next = items[1 + said.slice(1).findIndex((x) => x === null)];
    if (is(next[0], "*") || (id(next[0]) && !mark(next[0]) && next[1] - next[0] === 1)) cut(at);
    else started(next[0]);
  };
  /** Calls that name a module, run a text, or find what they run. */
  const called = (at, names, open) => {
    const name = lazy.has(names.at(-1)) ? "lazy_fixture" : names.at(-1);
    const bare = names.length === 1;
    const args = argsOf(open);
    const said = args.length ? plain(args[0]) : null;
    if (BY_PATH.test(name)) {
      if (!args[1] || !texts(...args[1]).some((n) => /\.pyw?$/.test(t[n].v))) cut(at);
    } else if (TAKES_NAME.test(name)) {
      if (said === null) cut(at);
      else if (name === "run_path") ref(at, "file", said, { runs: true });
      else ref(at, "text", said, { alone: true, runs: name === "run_module", beside: args[1] ? plain(args[1]) : null });
    } else if ((bare && RUNS_TEXT.test(name)) || FINDS.test(name)) cut(at);
    else if (ENTRIES.test(name)) ref(at, "entries", "");
    else if (name === "call_command") said === null ? cut(at) : ref(at, "admin", said);
    else if (TAKES_ALL.test(name)) for (const [a, b] of args) for (const n of texts(a, b)) ref(at, "apps", t[n].v);
    else if (ASKS_FIXTURE.test(name)) for (const a of args) plain(a) === null ? cut(at) : ref(at, "fixture", plain(a).split(".")[0]);
    // `getattr(cart, "add")`, `attrgetter("add")`.
    else if (/^(getattr|hasattr|attrgetter|methodcaller)$/.test(name)) for (const a of args.slice(/^(get|has)attr$/.test(name) ? 1 : 0, 2)) for (const n of plain(a)?.split(".") ?? []) ref(at, "member", n);
    // The language's own table of the file's names.
    else if (bare && /^(globals|vars|locals)$/.test(name)) ref(at, "self", "");
  };
  const around = new Array(t.length); // For each token, the bracket right around it.
  const open = [];
  t.forEach((x, i) => {
    if (x.t === "p" && open.length && to.get(open.at(-1)) === i) open.pop();
    around[i] = open.at(-1);
    if (to.has(i)) open.push(i);
  });
  let signature = 0;
  chains(t, (names, i, end, literal) => {
    if (literal || mark(i) || decl.has(i) || (names.length === 1 && KEY.has(names[0]))) return;
    // `f(rate=2)`: a name of what is called.
    if (names.length === 1 && is(i + 1, "=") && !is(i + 2, "=") && is(around[i], "(") && (is(i - 1, "(") || is(i - 1, ","))) return;
    while (signature < signatures.length && signatures[signature][1] < i) signature += 1;
    const outer = signature < signatures.length && signatures[signature][0] <= i;
    const call = is(end, "(");
    if (names.length === 1 && names[0] === "super" && call) {
      const past = skip(end);
      if (is(past, ".") && id(past + 1)) ref(i, "call", id(past + 1), { chain: ["super()", id(past + 1)] });
      return;
    }
    ref(i, call ? "call" : "use", names.at(-1), { chain: names, ...(outer ? { outer } : {}) });
    if (call) called(i, names, end);
    const begins = starter(names);
    // `run = subprocess.run`: called where this does not see it. A type is only named.
    if (begins) call ? starts(i, begins, end) : /^(Popen|script_runner|pytester)$/.test(begins[1]) || cut(i);
    const full = names.join(".");
    if (full === "sys.executable" && is(end, ",")) started(end + 1);
    if (full === "sys.modules" && is(end, "[")) is(end + 1, "__name__") ? ref(i, "self", "") : isText(end + 1) || cut(i);
    if (names.at(-1) === "__subclasses__") ref(i, "heirs", "");
  });
  const doctests = []; // Texts a definition or the file begins with that show how to call something.
  for (let i = 0; i < t.length; i++) {
    if (!isText(i)) continue;
    const said = t[i].v;
    const lead = mark(i - 1) ? id(i - 1) : "";
    const first = lead ? i - 1 : i;
    const alone = (headSet.has(first) || (is(first - 1, ":") && around[first] === undefined)) && (i + 1 >= t.length || headSet.has(i + 1));
    if (alone) {
      if (/^\s*>>> /m.test(said)) doctests.push(i);
      continue;
    }
    let name = said;
    if (WITH_CODE.test(lead) && said.includes("{")) {
      for (const T of holes(said)) chains(T, (names, _, end, literal) => literal || KEY.has(names[0]) || ref(i, T[end]?.v === "(" ? "call" : "use", names.at(-1), { chain: names }));
      // `f"{root}/cli.py"` still says how the file is called; `f"{name}.py"` does not.
      name = said.replace(/^.*\}(?=\/)/s, "");
      if (name.includes("{")) {
        if (/\.pyw?$/.test(name) || (starting && COMMAND.test(said))) cut(i);
        continue;
      }
    }
    if (/^python[\d.]*$/.test(said) && is(i + 1, ",")) started(i + 2);
    if (name.length > LONGEST) continue;
    if (/[.:]/.test(name) && DOTTED.test(name)) ref(i, "text", name);
    if (starting && /^[\w-]+$/.test(name)) ref(i, "program", name, { first: is(i - 1, "(") || is(i - 1, "[") });
    if (FILE.test(name) || (/^[^\s:]*\/[^\s:]*$/.test(name) && name.length > 1)) ref(i, "file", name, { open: name !== said, starting });
    else if (/\s/.test(name) && (starting || COMMAND.test(name))) ref(i, "command", name);
  }
  // Names given to a list of the file's own: `pytest_plugins = ["shop.testing"]`, `INSTALLED_APPS = ["shop"]`.
  heads.forEach((i, h) => {
    const past = heads[h + 1] ?? t.length;
    if (is(i, "pytest_plugins")) for (const n of texts(i, past)) {
      file.plugins.push(t[n].v);
      ref(n, "text", t[n].v, { alone: true });
    }
    if (/APPS/.test(id(i) ?? "")) for (const n of texts(i, past)) ref(n, "apps", t[n].v);
  });
  t.forEach((x, i) => {
    if (x.t === "str" && x.v === "DJANGO_SETTINGS_MODULE") for (const n of texts(i + 1, Math.min(t.length, i + 5))) file.entry.push(t[n].v);
  });

  // ---- tests no text names
  const makesTests = (i, past) => {
    const name = id(i);
    if (!name) return false;
    const { names, end } = chainAt(i);
    if (is(end, "(") && /^(scenarios|setattr)$/.test(names.at(-1))) return true;
    if (is(end, "(") && /^(globals|locals|vars)$/.test(name) && is(skip(end), "[")) return true;
    // `test_cart = make_test(cart)`, `TestCart = CartMachine.TestCase`.
    if (!/^test/i.test(name) || !is(i + 1, "=") || !id(i + 2) || KEY.has(id(i + 2)) || mark(i + 2)) return false;
    return is(chainAt(i + 2).end, "(") || (is(i + 3, ".") && past > i + 3);
  };
  // Whether pytest reads the file is told by the project's settings where its name does not say it.
  file.makes = heads.some((i, h) => makesTests(i, heads[h + 1] ?? t.length)) || r.symbols.some((s) => s.name === "load_tests");
  if (isTestPath(path) && file.makes) add("test", ANY_TEST, t.length - 1, t.length - 1, -1).py = TEST_MADE;
  for (const i of doctests) {
    const s = r.symbols.findLast((x) => x.from <= i && i <= x.to);
    if (s) s.shows = true;
    else file.shows = true;
  }
  return r;
}
