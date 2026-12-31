/**
 * Who a name in Python stands for (ODIN-1151): through imports, packages and what they hand on, `*`, inheritance, the fixtures pytest gives
 * a test by the names of its parameters, texts that name a module, and what a library is handed when a file is taken in. A name that can be
 * several things is linked to all of them; one that cannot be told says so, and its test always runs. Pure functions over what
 * python-read.mjs read. Standard library only.
 */
import { posix } from "node:path";
import { isTestPath } from "./files.mjs";
import { ANY_TEST } from "./python-read.mjs";
import { pythonSettings } from "./python-settings.mjs";
import { gitCanRun, harmless } from "./starts.mjs";

const words = (s) => new Set(s.split(" "));
/** Modules of the language's own: a file elsewhere in the repository that has such a name is not what is meant. */
const STANDARD = words(
  "__future__ _thread abc argparse array ast asyncio atexit base64 bdb binascii bisect builtins bz2 calendar cmath cmd code codecs collections colorsys compileall concurrent configparser contextlib contextvars copy copyreg cProfile csv ctypes curses dataclasses datetime dbm decimal difflib dis doctest email ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http imaplib importlib inspect io ipaddress itertools json keyword linecache locale logging lzma mailbox marshal math mimetypes mmap multiprocessing netrc numbers operator optparse os pathlib pdb pickle pickletools pkgutil platform plistlib poplib posix pprint profile pstats pty pwd py_compile queue quopri random re readline reprlib resource rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtplib socket socketserver sqlite3 ssl stat statistics string stringprep struct subprocess symtable sys sysconfig syslog tarfile tempfile termios textwrap threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle types typing unicodedata unittest urllib uuid venv warnings wave weakref webbrowser wsgiref xml xmlrpc zipapp zipfile zipimport zlib zoneinfo",
);
/** Of those, the ones that keep what they are handed. */
const KEEPS = /^(atexit|signal|sched|threading|asyncio|copyreg|codecs|gc|weakref)$/;
/** Names of the language that no `*` brings in. */
const BUILT_IN = words("abs all any ascii bin bool breakpoint bytearray bytes callable chr classmethod complex delattr dict dir divmod enumerate filter float format frozenset getattr hasattr hash help hex id input int isinstance issubclass iter len list map max memoryview min next object oct open ord pow print property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip self cls Exception ValueError TypeError KeyError RuntimeError NotImplementedError");
/** Decorators that hand what they stand on to nobody. */
const QUIET = /^(staticmethod|classmethod|property|cached_property|abstractmethod|abstractproperty|lru_cache|cache|wraps|contextmanager|asynccontextmanager|dataclass|dataclass_transform|define|frozen|mutable|attrs|total_ordering|overload|override|final|singledispatch|singledispatchmethod|fixture|yield_fixture|no_type_check|runtime_checkable|unique|skip|skipIf|skipUnless|skipif|expectedFailure|parametrize|usefixtures|deprecated|coroutine)$/;
const QUIET_METHOD = /^(setter|getter|deleter|validates|computed_field)$|valid|serializer/;
/** Classes of libraries that keep no list of those made from them. */
const QUIET_BASE = /(Exception|Error|Warning|TestCase|Enum|Flag)$|^(object|type|ABC|Protocol|Generic|NamedTuple|TypedDict|BaseModel|Thread|Process|Handler|Formatter|Filter|JSONEncoder|JSONDecoder|HTMLParser|SimpleNamespace|dict|list|set|tuple|str|int|float|bytes|frozenset|defaultdict|OrderedDict|Counter|UserDict|UserList|Mapping|MutableMapping|Sequence|MutableSequence|Iterable|Iterator|Callable|Hashable|Sized|Container|Collection|NodeVisitor|NodeTransformer|ContextDecorator|local)$/;
/** What a call at the top of a file does by its name: something is handed to somebody. */
const HANDS_OVER = /^(connect|register\w*|subscribe|add_\w+|on|listen\w*|install|patch\w*|include\w*|setattr)$/;
/** Names so common that one method of the repository proves nothing. */
const COMMON = words("add get set update delete create list find read write close open run start stop send next items keys values append extend format count first last all text status body name id join split strip load dump save execute commit clear copy pop remove insert index sort");
/** A file that some step of a release writes: it is no work of anyone's. */
const WRITTEN = /(^|\.)_*version(info)?_*$/i;
const COMPILED = ["pyx", "pyi", "so", "pyd", "c", "cpp"];
/** Programs that start others by what their own files say. */
const RUNS_OTHERS = /^(make|gmake|tox|nox|just|invoke|rake|docker|docker-compose|podman|npm|npx|pnpm|yarn|cargo|gradle|mvn)$/;
/** Modules that run nothing of the project when they are started. */
const QUIET_MODULE = /^(venv|virtualenv|json\.tool|http\.server|site|zipfile|tarfile|platform|sysconfig|this)$/;
/** Files that are started and not read as Python: one without an ending, a script, code of another language. */
const STARTED = /(^|\/)[^/.]+$|\.(sh|bash|zsh|ps1|bat|cmd|[cm]?[jt]sx?|rb|php|pl|lua|r|go|rs)$/i;
const STARTER = /^(node|bun|deno|sh|bash|zsh|dash|ruby|perl|php|python[\d.]*)$/;
/** More places than this for one name: which is meant cannot be told. */
const MOST_PLACES = 20;

const push = (map, key, value) => (map.get(key) ?? map.set(key, []).get(key)).push(value);
const dirOf = (p) => (posix.dirname(p) === "." ? "" : posix.dirname(p));
const under = (dir, p) => (dir ? `${dir}/${p}` : p);
/** A folder and every one above it, to the top. */
const upwards = (dir) => {
  const out = [];
  for (let d = dir; d; d = dirOf(d)) out.push(d);
  return [...out, ""];
};

/** Where modules stand: `modules(spec, from)` gives { nodes, lost }, a node being { file, dir }. */
function modulesOf(files, roots, all) {
  const dirs = new Set([...files.keys()].flatMap((p) => upwards(dirOf(p))));
  const ends = new Map(); // the last part of a module's name -> its files
  for (const p of files.keys()) push(ends, p.endsWith("/__init__.py") ? posix.basename(dirOf(p)) : posix.basename(p, ".py"), p);
  const at = (base, parts) => {
    const path = under(base, parts.join("/")).replace(/\/$/, "");
    const dir = dirs.has(path) && path ? path : null;
    const own = parts.length || path ? [under(path, "__init__.py"), `${path}.py`].filter((p) => files.has(p)) : [];
    return own.length ? own.map((file) => ({ file, dir })) : dir ? [{ file: null, dir }] : [];
  };
  const compiled = (base, parts) => parts.length > 0 && COMPILED.some((x) => all.has(`${under(base, parts.join("/"))}.${x}`));
  const bases = (dir) => [...new Set([...upwards(dir).flatMap((d) => [d, under(d, "src")]), ...roots])];
  const known = new Map();
  const tell = (spec, dir) => {
    const dots = spec.match(/^\.*/)[0].length;
    const parts = spec.slice(dots).split(".").filter(Boolean);
    if (dots) {
      let base = dir;
      for (let n = 1; n < dots; n++) base = dirOf(base);
      const nodes = parts.length ? at(base, parts) : [{ file: files.has(under(base, "__init__.py")) ? under(base, "__init__.py") : null, dir: base }];
      return { nodes, lost: !nodes.length };
    }
    const spots = bases(dir);
    const found = spots.flatMap((b) => at(b, parts));
    const real = found.filter((n) => n.file);
    if (real.length) return { nodes: real };
    if (spots.some((b) => compiled(b, parts))) return { nodes: [], lost: true };
    if (found.length) return { nodes: found };
    if (STANDARD.has(parts[0])) return { nodes: [] };
    // From a folder nothing names: every file that can be called so.
    const tail = parts.join("/");
    const some = (ends.get(parts.at(-1)) ?? []).filter((p) => [`${tail}.py`, `${tail}/__init__.py`].some((x) => p === x || p.endsWith(`/${x}`)));
    if (some.length > MOST_PLACES) return { nodes: [], lost: true, far: true };
    if (some.length) return { nodes: some.map((file) => ({ file, dir: file.endsWith("/__init__.py") ? dirOf(file) : null })), far: true };
    // The repository's own package, and nothing of that name in it.
    return { nodes: [], lost: parts.length > 1 && spots.some((b) => at(b, parts.slice(0, 1)).length) };
  };
  const modules = (spec, from) => {
    const key = `${dirOf(from)}\0${spec}`;
    if (!known.has(key)) known.set(key, tell(spec, dirOf(from)));
    return known.get(key);
  };
  return { modules, at, compiled };
}

/**
 * What the names of the repository's files stand for. A hit is { path, i } a definition, { node } a module, { path, top } a file whose own
 * code makes the name, { external } a library's, or { lost }.
 */
function namesOf(files, where) {
  const { modules, at, compiled } = where;
  const tables = new Map();
  for (const [path, f] of files) {
    const own = new Map();
    f.symbols.forEach((s, i) => push(own, s.name, i));
    const local = new Map();
    const stars = [];
    for (const m of f.imports) {
      if (m.module) push(local, m.module, m);
      for (const n of m.names) push(local, n.local, { ...m, imported: n.imported });
      if (m.star) stars.push(m);
    }
    const bases = new Map();
    for (const x of f.refs) if (x.kind === "extends") push(bases, x.from, x);
    tables.set(path, { own, local, stars, bases });
  }
  const sym = (hit) => files.get(hit.path).symbols[hit.i];
  const told = new Map();
  const nowhere = (m) => [m.lost ? { lost: true } : { external: true }];
  const lookup = (path, name, seen = new Set()) => {
    const key = `${path}\0${name}`;
    if (told.has(key)) return told.get(key);
    if (seen.has(key)) return [];
    const outermost = !seen.size;
    seen.add(key);
    const { own, local, stars } = tables.get(path);
    const out = (own.get(name) ?? []).map((i) => ({ path, i }));
    for (const m of local.get(name) ?? []) {
      const found = modules(m.imported || m.whole ? m.spec : m.spec.split(".")[0], path);
      if (!found.nodes.length) out.push(...nowhere(found));
      else out.push(...found.nodes.flatMap((node) => (m.imported ? attribute(node, m.imported, seen) : [{ node }])));
    }
    if (!out.length && !BUILT_IN.has(name)) {
      for (const m of stars) for (const node of modules(m.spec, path).nodes) if (node.file && node.file !== path) out.push(...lookup(node.file, name, seen));
    }
    if (outermost) told.set(key, out);
    return out;
  };
  /** `name` of a module: what it defines or hands on, else a module inside it, else what its own code or its `__getattr__` makes. */
  function attribute(node, name, seen = new Set()) {
    const own = node.file ? lookup(node.file, name, seen) : [];
    if (own.length) return own;
    const inner = node.dir !== null ? at(node.dir, [name]) : [];
    if (inner.length) return inner.map((n) => ({ node: n }));
    if (node.dir !== null && compiled(node.dir, [name])) return [{ lost: true }];
    if (!node.file) return [{ lost: true }];
    return [...(tables.get(node.file).own.get("__getattr__") ?? []).map((i) => ({ path: node.file, i })), { path: node.file, top: true }];
  }

  const families = new Map();
  /** A class with all it takes over: { own: the classes here, itself first, outside: the names of those that are not }. */
  const family = (hit) => {
    const key = `${hit.path}\0${hit.i}`;
    if (families.has(key)) return families.get(key);
    const out = { own: [], outside: [], made: false };
    const seen = new Set();
    const next = [hit];
    for (const h of next) {
      const at = `${h.path}\0${h.i}`;
      if (seen.has(at)) continue;
      seen.add(at);
      out.own.push(h);
      for (const x of tables.get(h.path).bases.get(h.i) ?? []) {
        if (x.made) out.made = true;
        const { links, external, lost } = follow(lookup(h.path, x.chain[0]), x.chain.slice(1));
        const classes = links.filter((l) => !l.top && sym(l).kind === "class");
        next.push(...classes);
        if (!classes.length || external || lost) out.outside.push(x.chain.at(-1));
      }
    }
    families.set(key, out);
    return out;
  };
  /** A method or a class inside a class, its own or one it takes over; `past`: only from those it takes over. */
  const member = (hit, name, past = false) => {
    for (const c of family(hit).own.slice(past ? 1 : 0)) {
      const i = tables.get(c.path).own.get(`${sym(c).name}.${name}`)?.[0];
      if (i !== undefined) return { path: c.path, i };
    }
    return null;
  };
  /** Along `a.b.c` from what `a` stands for: { links, nodes: modules that are meant themselves, vague: names behind what is not told }. */
  function follow(hits, rest) {
    const out = { links: [], nodes: [], vague: [], lost: false, external: false };
    const walk = (hit, k, deep) => {
      if (hit.external || hit.lost) {
        out[hit.lost ? "lost" : "external"] = true;
        return;
      }
      if (hit.node) {
        if (k === rest.length) out.nodes.push(hit.node);
        else for (const h of attribute(hit.node, rest[k])) walk(h, k + 1, deep);
        return;
      }
      if (k < rest.length && !hit.top) {
        const s = sym(hit);
        const inner = s.kind === "class" ? member(hit, rest[k]) : null;
        if (inner) return void walk({ ...inner, sure: hit.sure }, k + 1, deep);
        // `cart = Cart()` at the top of a file, and `cart.add()`.
        const type = /^(constant|variable)$/.test(s.kind) && deep < 5 ? files.get(hit.path).py.types.get(s.name) : null;
        if (type) for (const h of follow(lookup(hit.path, type[0]), type.slice(1)).links) if (!h.top && sym(h).kind === "class") walk({ ...h, sure: "inferred" }, k, deep + 1);
      }
      out.links.push(hit);
      out.vague.push(...rest.slice(k));
    };
    for (const h of hits) walk(h, 0, 0);
    return out;
  }
  return { tables, sym, lookup, attribute, family, member, follow };
}

/** The fixtures of pytest: which of a name a test is given, from its own class outwards to the plugins (REQ-FAST-LOOP). */
function fixturesOf(files, settings, where, names) {
  const { sym, lookup, family, tables } = names;
  const known = new Map();
  /** What a module gives: name -> the fixtures called so, with those that need not be asked for under `autos`. */
  const given = (path, seen = new Set()) => {
    if (known.has(path)) return known.get(path);
    const out = { by: new Map(), autos: new Set() };
    if (seen.has(path)) return out;
    seen.add(path);
    const f = files.get(path);
    const put = (name, hit) => {
      push(out.by, name, hit);
      if (sym(hit).py.fixture.auto) out.autos.add(name);
    };
    f.symbols.forEach((s, i) => {
      if (!s.py?.fixture || s.owner) return;
      const name = s.py.fixture.name;
      for (const n of new Set(name && name !== "?" ? [name] : [s.name])) put(n, { path, i });
    });
    for (const m of f.imports) for (const n of m.names) for (const h of lookup(path, n.local)) if (h.i !== undefined && sym(h).py?.fixture && h.path !== path) put(sym(h).py.fixture.name ?? n.local, h);
    for (const { spec } of tables.get(path).stars) {
      for (const node of where.modules(spec, path).nodes) {
        if (!node.file) continue;
        const more = given(node.file, seen);
        for (const [n, hits] of more.by) for (const h of hits) put(n, h);
      }
    }
    if (seen.size === 1) known.set(path, out);
    return out;
  };
  const plugins = (path) => files.get(path).py.plugins.flatMap((spec) => where.modules(spec, path).nodes.map((n) => n.file).filter(Boolean));
  const conftests = (path) => upwards(dirOf(path)).map((d) => under(d, "conftest.py")).filter((p) => files.has(p) && p !== path);
  /** The files pytest takes in before the tests of this one: the conftest.py of its folder and of those above, and plugins. */
  const before = (path) => {
    const own = [path, ...conftests(path)];
    return { conf: own.slice(1), plug: [...new Set([...own.flatMap(plugins), ...settings.plugins(path).flatMap((spec) => where.modules(spec, path).nodes.map((n) => n.file).filter(Boolean))])].filter((p) => p !== path) };
  };
  const ladders = new Map();
  const ladder = (path) => {
    if (!ladders.has(path)) {
      const { conf, plug } = before(path);
      ladders.set(path, [path, ...conf, ...plug].map((p) => given(p)));
    }
    return ladders.get(path);
  };
  const everywhere = new Map();
  const inClass = new Map(); // a file, a class of it and a name -> the fixtures
  for (const [path, f] of files) {
    f.symbols.forEach((s, i) => {
      if (!s.py?.fixture) return;
      const name = s.py.fixture.name ?? s.name.split(".").at(-1);
      push(everywhere, name, { path, i });
      if (s.owner) push(inClass, `${path}\0${s.owner}\0${name}`, { path, i });
    });
  }
  /** The fixtures of this name for whoever stands in the file `path`, in the class `cls`; `from` counts the places passed over. */
  const find = (path, cls, name, from = 0) => {
    if (cls && !from) {
      const own = family(cls).own.flatMap((c) => inClass.get(`${c.path}\0${sym(c).name}\0${name}`) ?? []);
      if (own.length) return { hits: own, next: 0, out: true };
    }
    const steps = ladder(path);
    for (let n = from; n < steps.length; n++) if (steps[n].by.has(name)) return { hits: steps[n].by.get(name), next: n + 1 };
    // `cart = make_fixture("cart")`.
    const made = [path, ...before(path).conf].flatMap((p) => (tables.get(p).own.get(name) ?? []).map((i) => ({ path: p, i }))).filter((h) => sym(h).kind === "variable");
    return { hits: made.length ? made : from ? [] : (everywhere.get(name) ?? []), next: steps.length };
  };
  /** Everything a test is given for these names, however far: a fixture asks for others, and which those are depends on the test. */
  const need = (path, cls, asked) => {
    const out = [];
    const seen = new Set();
    const next = asked.map((name) => ({ name, from: 0, cls }));
    for (const { name, from, cls: c } of next) {
      const key = `${name}\0${from}\0${Boolean(c)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const { hits, next: further, out: ofClass } = find(path, c, name, from);
      for (const h of hits) {
        out.push(h);
        for (const p of sym(h).py?.params ?? []) if (p !== "self" && p !== "request") next.push(p === name ? { name: p, from: ofClass ? 0 : further, cls: null } : { name: p, from: 0, cls });
      }
    }
    return out;
  };
  const autos = (path) => ladder(path).flatMap((g) => [...g.autos]);
  return { before, need, autos };
}

/** A pattern of `python_functions`: the beginning of a name, or one with `*`. */
const patterned = (list, usual) => {
  const all = (list.length ? list : [usual]).map((p) => (/[*?[]/.test(p) ? globbed(p) : (name) => name.startsWith(p)));
  return (name) => all.some((fits) => fits(name));
};
/** Whether a name fits a pattern as a shell reads it. One with many `*`, or that cannot be read, fits every name: at worst a test runs that need not. */
function globbed(p) {
  if (p.length > 100 || p.split(/\*+/).length > 5) return () => true;
  try {
    const re = new RegExp(`^${p.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*+/g, ".*").replace(/\?/g, ".").replaceAll("[!", "[^")}$`);
    return (name) => re.test(name);
  } catch {
    return () => true;
  }
}
/** The files of `python_files`: a name, or a path where the pattern has a folder in it. */
const filed = (list) => {
  const all = list.map((p) => [globbed(p), p.includes("/")]);
  return (path) => all.some(([fits, whole]) => fits(whole ? path : posix.basename(path)) || (whole && path.split("/").some((_, n, parts) => fits(parts.slice(n).join("/")))));
};

/**
 * The tests as pytest finds them, which one file does not say: the project's own names for them, those a class takes over from another file,
 * those that are only taken in, and none in a class it does not look at. A definition keeps its place in the list; new ones stand behind.
 */
function withTests(files, settings, names) {
  const { sym, family, lookup, tables } = names;
  const method = (s) => s.name.split(".").at(-1);
  const wasTest = new Set();
  for (const [path, f] of files) f.symbols.forEach((s, i) => s.kind === "test" && wasTest.add(`${path}\0${i}`));
  const cased = new Set(); // The classes that hold something called like a test.
  for (const [path, f] of files) for (const s of f.symbols) if (s.owner && /^test/.test(method(s))) cased.add(`${path}\0${s.owner}`);
  const out = new Map();
  const looks = new Map(); // a file -> its classes that pytest looks for tests in
  const whole = new Set(); // Files with a class that may be one of tests: nothing here says it, so all of the file is one test.
  const known = new Map(); // a folder -> the files the project's settings name
  for (const [path, f] of files) {
    const own = settings.tests(path);
    const [isCase, isClass] = [patterned(own.functions, "test"), patterned(own.classes, "Test")];
    if (!known.has(dirOf(path))) known.set(dirOf(path), filed(own.files));
    const matched = known.get(dirOf(path))(path);
    const here = isTestPath(path) || matched;
    if (matched && f.py.makes) whole.add(path);
    const looked = new Set();
    f.symbols.forEach((s, i) => {
      if (s.kind !== "class") return;
      const { own: line, outside, made } = family({ path, i });
      if (!line.some((c) => sym(c).py.none) && (isClass(method(s)) || made || outside.some((n) => /Test|Case$/.test(n)))) looked.add(s.name);
      // `class CartChecks(Harness)`: whether a library's `Harness` is a TestCase is not told here.
      else if (here && !line.some((c) => sym(c).py.none) && outside.some((n) => !QUIET_BASE.test(n)) && line.some((c) => cased.has(`${c.path}\0${sym(c).name}`))) whole.add(path);
    });
    looks.set(path, looked);
    const symbols = f.symbols.map((s, i) => {
      const named = here && (matched || own.functions.length > 0) && ["function", "method"].includes(s.kind) && !s.py.fixture && isCase(method(s));
      if (s.kind !== "test" && !named) return s;
      if (named) wasTest.add(`${path}\0${i}`);
      if (s.owner && !looked.has(s.owner)) return { ...s, kind: "method" };
      return named ? { ...s, kind: "test" } : s;
    });
    out.set(path, { ...f, symbols });
  }
  for (const [path, f] of out) {
    const more = [];
    f.symbols.forEach((s, i) => {
      if (s.kind !== "class" || !looks.get(path).has(s.name)) return;
      const line = family({ path, i }).own;
      if (line.length < 2) return;
      const mine = new Set(f.symbols.filter((m) => m.owner === s.name).map(method));
      for (const c of line.slice(1)) {
        files.get(c.path).symbols.forEach((m, k) => {
          if (m.owner !== sym(c).name || !wasTest.has(`${c.path}\0${k}`) || mine.has(method(m))) return;
          mine.add(method(m));
          more.push({ name: `${s.name}.${method(m)}`, kind: "test", owner: s.name, line: s.line, end: s.end, hash: s.hash, py: { inherits: { path: c.path, i: k }, decos: [], params: m.py.params, locals: new Set(), types: new Map(), self: null } });
        });
      }
    });
    // Tests of another file that are taken in run here, too; and those a text shows, where the project runs them.
    const brought = (isTestPath(path) || known.get(dirOf(path))(path)) && [...f.imports.flatMap((m) => m.names.flatMap((n) => lookup(path, n.local))), ...tables.get(path).stars.flatMap((m) => names.starred(m.spec, path))].some((h) => h.i !== undefined && h.path !== path && (wasTest.has(`${h.path}\0${h.i}`) || (sym(h).kind === "class" && /^Test/.test(sym(h).name))));
    const shown = settings.tests(path).doctest && (f.py.shows || f.symbols.some((s) => s.shows));
    const last = f.symbols.at(-1)?.end ?? 1;
    if ((brought || shown || whole.has(path)) && !f.symbols.some((s) => s.name === ANY_TEST)) more.push({ name: ANY_TEST, kind: "test", line: last, end: last, hash: "", py: { any: true, decos: [], params: [], locals: new Set(), types: new Map(), self: null } });
    if (more.length) out.set(path, { ...f, symbols: [...f.symbols, ...more] });
  }
  return out;
}

/**
 * Python's side of resolve.mjs. `files` are those of Python; returns { files: with the tests as pytest finds them, link(path, sink) }, which
 * says of every reference where it leads: `sink` keeps the links.
 */
export function pythonLinks(read, { manifests = {}, all = new Set() }) {
  const settings = pythonSettings(manifests);
  const where = modulesOf(read, settings.roots, new Set([...all, ...read.keys()]));
  const names = namesOf(read, where);
  const { sym, lookup, family, member, follow, tables } = names;
  names.starred = (spec, path) => where.modules(spec, path).nodes.flatMap((n) => (n.file ? read.get(n.file).symbols.map((_, i) => ({ path: n.file, i })) : []));
  const files = withTests(read, settings, names);
  let byName; // the last part of a path -> the files that are no Python
  const others = (paths) => {
    if (byName) return byName;
    byName = new Map();
    for (const p of paths) if (!read.has(p)) push(byName, posix.basename(p), p);
    return byName;
  };
  const fixtures = fixturesOf(read, settings, where, names);

  const methods = new Map(); // the last part of a name -> what stands in a class and is called so
  const loose = new Map(); // a name -> the definitions of that name in no class
  for (const [path, f] of files) f.symbols.forEach((s, i) => (s.kind === "method" ? push(methods, s.name.split(".").at(-1), { path, i }) : !s.owner && s.kind !== "test" && push(loose, s.name, { path, i })));
  const inside = new Map(); // a folder -> its files, those further down, too
  const filesIn = (dir) => {
    if (!inside.has(dir)) inside.set(dir, [...files.keys()].filter((p) => p.startsWith(dir ? `${dir}/` : "") && !isTestPath(p) && !/(^|\/)migrations\//.test(p)));
    return inside.get(dir);
  };

  // ---- what a library or a table is handed while a file is taken in
  const pures = new Map();
  /** A function that hands what it is given to nobody: it names nothing but its own and the language's. */
  const pure = (hit) => {
    const key = `${hit.path}\0${hit.i}`;
    if (pures.has(key)) return pures.get(key);
    const s = sym(hit);
    const quiet = (r) => {
      if (r.kind === "load") return true;
      if (!r.chain) return false;
      const [head] = r.chain;
      if (head === "?") return !HANDS_OVER.test(r.name);
      if (s.py.locals?.has(head)) return r.kind !== "call" || r.chain.length === 1;
      const hits = lookup(hit.path, head);
      if (!hits.length) return !/^(setattr|globals|vars)$/.test(head);
      const from = tables.get(hit.path).local.get(head) ?? [];
      return hits.every((h) => h.external) && from.every((m) => STANDARD.has(m.spec.split(".")[0]) && !KEEPS.test(m.spec.split(".")[0]));
    };
    const told = ["function", "method"].includes(s.kind) && read.get(hit.path).refs.every((r) => r.from !== hit.i || quiet(r));
    pures.set(key, told);
    return told;
  };
  const quietMark = (path, d) => {
    if (QUIET.test(d.names.at(-1))) return true;
    const { links, nodes, vague, external, lost } = follow(lookup(path, d.names[0]), d.names.slice(1));
    return links.length > 0 && !nodes.length && !vague.length && !external && !lost && links.every((h) => !h.top && pure(h));
  };
  /** Whether taking in the file does something with this definition, so that whoever takes in the file reaches it. */
  const handedOver = (path, s, i) => {
    if (s.kind === "test" || s.kind === "suite") return false;
    if (/^(constant|variable)$/.test(s.kind)) {
      // Pytest reads these by their names.
      if (/^(pytestmark|collect_ignore\w*)$/.test(s.name)) return true;
      return read.get(path).refs.some((r) => {
        if (r.from !== i || r.kind !== "call" || !r.chain) return false;
        if (HANDS_OVER.test(r.name)) return true;
        return follow(lookup(path, r.chain[0]), r.chain.slice(1)).links.some((h) => !h.top && sym(h).kind === "function" && !pure(h));
      });
    }
    if (s.name.startsWith("pytest_") || (!s.owner && /^(setup|teardown)(_module|_function)?$|^(setUp|tearDown)Module$|^load_tests$/.test(s.name))) return true;
    if (s.py.decos.some((d) => !quietMark(path, d) && !(s.owner && QUIET_METHOD.test(d.names.at(-1))))) return true;
    if (s.kind !== "class") return false;
    const { own, outside, made } = family({ path, i });
    return made || outside.some((n) => !QUIET_BASE.test(n)) || own.some((c, n) => sym(c).py.meta || sym(c).py.calls || (n > 0 && tables.get(c.path).own.has(`${sym(c).name}.__init_subclass__`)));
  };

  /** What a text can name: a module, or something in one. `near`: only where the file that says it would find it. */
  const spoken = (said, path, { alone = false, beside } = {}) => {
    const [spec, behind = ""] = said.split(":");
    const dots = spec.match(/^\.*/)[0];
    const parts = spec.slice(dots.length).split(".").filter(Boolean);
    const rest = behind.split(".").filter(Boolean);
    const lead = dots && beside && /^[\w.]+$/.test(beside) ? `${beside}${dots.slice(1) ? "" : "."}` : dots;
    for (let n = parts.length; n > 0; n--) {
      const { nodes, lost, far } = where.modules(lead + parts.slice(0, n).join("."), path);
      if (far && n < 2 && !alone) return null;
      if (nodes.length && (n === parts.length || nodes.some((x) => x.file || x.dir))) return { nodes, rest: [...parts.slice(n), ...rest] };
      if (lost && alone && n === parts.length && parts.length === 1) return { nodes: [], rest: [], lost: true };
    }
    return null;
  };

  const link = (path, sink) => {
    const f = files.get(path);
    const { put, maybe, cut, count } = sink;
    const clsOf = (s) => {
      const i = s?.owner ? tables.get(path).own.get(s.owner)?.[0] : undefined;
      return i === undefined ? null : { path, i };
    };
    const top = (from, p, line) => p && p !== path && put(from, { path: p, top: true }, "uses", line);
    /** Everything a module gives: its definitions, what its own top does, and what it hands on. */
    const whole = (from, file, line) => {
      if (!file) return;
      top(from, file, line);
      const m = files.get(file);
      m.symbols.forEach((s, i) => !s.owner && s.kind !== "test" && put(from, { path: file, i }, "uses", line));
      for (const imp of m.imports) for (const n of imp.names) for (const h of lookup(file, n.local)) if (h.i !== undefined && h.path !== file) put(from, h, "uses", line);
    };
    const vague = (from, name, line, called) => {
      const some = methods.get(name) ?? [];
      if (!some.length) return called && count("undefined_here", from);
      if (some.length === 1 && !COMMON.has(name) && /_|[a-z][A-Z]/.test(name)) return put(from, { ...some[0], sure: "guessed" }, called ? "calls" : "uses", line);
      maybe(from, `.${name}`);
      return called && count("unknown", from);
    };
    /** Links along a chain of names, from what its first one stands for. */
    const along = (from, hits, rest, ref) => {
      const { links, nodes, vague: open, lost, external } = follow(hits, rest);
      const called = ref.kind === "call";
      for (const h of links) h.top ? top(from, h.path, ref.line) : put(from, h, called && !open.length ? "calls" : "uses", ref.line);
      for (const n of nodes) whole(from, n.file, ref.line);
      open.forEach((name, n) => vague(from, name, ref.line, called && n === open.length - 1));
      if (lost) cut(from);
      if (external && called) count("external", from);
      return { links, lost, external };
    };
    const askFor = (from, cls, asked, line) => {
      for (const h of fixtures.need(path, cls, asked)) put(from, h, "uses", line);
    };
    const saidText = (from, ref) => {
      const to = spoken(ref.name, path, ref);
      if (!to) return;
      if (to.lost) return void cut(from);
      for (const node of to.nodes) {
        top(from, node.file, ref.line);
        if (!to.rest.length) {
          whole(from, node.file, ref.line);
          if (ref.runs && node.dir) for (const n of where.at(node.dir, ["__main__"])) whole(from, n.file, ref.line);
          continue;
        }
        const { links } = along(from, [{ node }], to.rest, { ...ref, kind: "use" });
        // `shop.Cart` for a model in a module of the package `shop`.
        if (node.dir && links.every((h) => h.top)) for (const h of loose.get(to.rest[0]) ?? []) if (h.path.startsWith(`${node.dir}/`)) put(from, h, "uses", ref.line);
      }
    };
    const saidFile = (from, name, ref) => {
      const at = name.replace(/^(\.\/)+/, "");
      if (/\.pyw?$/.test(at)) {
        const found = sink.spelled(at, path, ref);
        if (!found) cut(from);
        for (const p of found ?? []) if (files.has(p)) whole(from, p, ref.line);
        return;
      }
      // A file of another kind counts for its package. A script can start anything.
      const runs = (ref.runs || ref.starting) && STARTED.test(at);
      const p = [posix.join(dirOf(path), at), posix.normalize(at)].find((x) => sink.all.has(x) && !files.has(x));
      if (!p) {
        // Started in a folder of its own: any file that ends so.
        const tail = at.replace(/^(\.{0,2}\/)+/, "");
        if (runs && (others(sink.all).get(posix.basename(tail)) ?? []).some((x) => x === tail || x.endsWith(`/${tail}`))) cut(from);
        return;
      }
      if (/\.(sh|bash|zsh)$/.test(p) || runs) cut(from);
      else if (settings.home(p) !== settings.home(path)) top(from, p, ref.line);
    };
    const entry = (from, name, line) => {
      for (const e of settings.scripts.get(name) ?? []) saidText(from, { name: e.target, line, alone: true });
    };
    const saidCommand = (from, ref) => {
      for (const one of ref.name.split(/[;&|()\n]+/)) {
        const list = one.split(/[\s"']+/).filter(Boolean);
        if (!list.length) continue;
        list.forEach((w, n) => {
          if (list[n - 1] === "-m" && /^[\w.]+$/.test(w)) saidText(from, { ...ref, name: w, alone: true, runs: true });
          else if (/\.(py|sh)$/.test(w) || ((n === 0 || STARTER.test(posix.basename(list[n - 1]))) && /[./]/.test(w) && STARTED.test(w))) saidFile(from, w, { ...ref, runs: true });
        });
        if (settings.scripts.has(list[0])) entry(from, list[0], ref.line);
        if (RUNS_OTHERS.test(posix.basename(list[0]))) cut(from);
      }
    };

    const KINDS = {
      load(from, ref) {
        const m = f.imports[ref.imp];
        const { nodes, lost } = where.modules(m.spec, path);
        if (lost && !WRITTEN.test(m.spec) && !m.names.every((n) => WRITTEN.test(n.imported) && m.names.length)) cut(from);
        for (const node of nodes) {
          top(from, node.file, ref.line);
          // Which names `*` brings.
          for (const i of (m.star && node.file && tables.get(node.file).own.get("__all__")) || []) put(from, { path: node.file, i }, "uses", ref.line);
          // `import a.b.c` takes in all three; `from a import b` can take in a module `b`.
          for (const n of m.names) {
            for (const h of names.attribute(node, n.imported)) {
              if (h.node) top(from, h.node.file, ref.line);
              else if (h.lost && !WRITTEN.test(n.imported)) cut(from);
            }
          }
        }
      },
      extends(from, ref) {
        const { links } = follow(lookup(path, ref.chain[0]), ref.chain.slice(1));
        for (const h of links) h.top ? top(from, h.path, ref.line) : put(from, h, "extends", ref.line);
      },
      member: (from, ref) => vague(from, ref.name, ref.line, false),
      cut: (from) => cut(from),
      text: saidText,
      file: (from, ref) => saidFile(from, ref.name, ref),
      command: saidCommand,
      program(from, ref) {
        entry(from, ref.name, ref.line);
        if (ref.first && RUNS_OTHERS.test(ref.name)) cut(from);
      },
      /** A program or a module that is started by its name: one of the project's, a harmless one, or one that can run anything. */
      start(from, ref) {
        if (ref.module) {
          const to = spoken(ref.name, path, { ...ref, alone: true, runs: true });
          if (to && (to.lost || to.nodes.length)) return saidText(from, { ...ref, alone: true, runs: true });
          return void (QUIET_MODULE.test(ref.name) || cut(from));
        }
        const name = posix.basename(ref.name.replaceAll("\\", "/"));
        if (settings.scripts.has(name)) entry(from, name, ref.line);
        else if (!harmless(name) || (name === "git" && (ref.git ? gitCanRun(files) : f.gitEnv))) cut(from);
      },
      entries(from, ref) {
        for (const name of settings.scripts.keys()) entry(from, name, ref.line);
      },
      admin(from, ref) {
        for (const p of files.keys()) if (p.endsWith(`/management/commands/${ref.name}.py`)) whole(from, p, ref.line);
      },
      apps(from, ref) {
        const to = spoken(ref.name, path, { alone: true });
        for (const node of to?.nodes ?? []) {
          const dir = node.dir ?? (node.file && to.rest.length ? dirOf(node.file) : null);
          top(from, node.file, ref.line);
          if (dir) for (const p of filesIn(dir)) top(from, p, ref.line);
        }
      },
      fixture: (from, ref) => askFor(from, clsOf(f.symbols[from]) ?? (f.symbols[from]?.kind === "class" ? { path, i: from } : null), [ref.name], ref.line),
      self: (from, ref) => f.symbols.forEach((s, i) => !s.owner && s.kind !== "test" && i !== from && put(from, { path, i }, "uses", ref.line)),
      heirs(from, ref) {
        for (const [p, g] of files) g.symbols.forEach((s, i) => s.kind === "class" && tables.get(p).bases.has(i) && put(from, { path: p, i }, "uses", ref.line));
      },
    };
    const name = (from, ref) => {
      const s = f.symbols[from];
      const [head, ...rest] = ref.chain;
      const called = ref.kind === "call";
      const open = (list) => list.forEach((n, k) => vague(from, n, ref.line, called && k === list.length - 1));
      const cls = clsOf(s);
      if (head === "?") return open(rest);
      if (head === "super()") {
        const hit = cls && member(cls, rest[0], true);
        return hit ? put(from, hit, "calls", ref.line) : open(rest);
      }
      if (!ref.outer && s?.py?.self === head && cls) {
        if (!rest.length) return undefined;
        const hit = member(cls, rest[0]);
        if (hit) {
          put(from, hit, called && rest.length === 1 ? "calls" : "uses", ref.line);
          return open(rest.slice(1));
        }
        const type = family(cls).own.map((c) => read.get(c.path).fields[`${sym(c).name}.${rest[0]}`]).find(Boolean);
        if (type && rest.length > 1) return along(from, follow(lookup(path, type[0]), type.slice(1)).links.map((h) => ({ ...h, sure: "inferred" })), rest.slice(1), ref);
        return open(rest);
      }
      if (!ref.outer && s?.py?.locals?.has(head)) {
        const type = s.py.types.get(head);
        const of = type && rest.length ? follow(lookup(path, type[0]), type.slice(1)).links.filter((h) => !h.top && sym(h).kind === "class") : [];
        const hits = of.map((h) => member(h, rest[0])).filter(Boolean);
        for (const h of hits) put(from, { ...h, sure: "inferred" }, called && rest.length === 1 ? "calls" : "uses", ref.line);
        if (!rest.length && called) count("value", from);
        return open(hits.length ? rest.slice(1) : rest);
      }
      const hits = lookup(path, head);
      if (hits.length) return along(from, hits, rest, ref);
      // One the file makes as it runs: `for cart in CARTS:` at its top.
      if (f.py.types.has(head) || s?.py?.any) return open(rest);
      return called && count("external", from);
    };
    for (const ref of f.refs) KINDS[ref.kind] ? KINDS[ref.kind](ref.from, ref) : name(ref.from, ref);

    // ---- what no reference says
    const standing = new Map(); // a class -> what stands right inside it
    f.symbols.forEach((s, i) => s.kind !== "test" && s.name.includes(".") && push(standing, s.name.slice(0, s.name.lastIndexOf(".")), i));
    f.symbols.forEach((s, i) => {
      if (handedOver(path, s, i)) put(-1, { path, i }, "uses", s.line);
      // Whoever makes one, or is handed one, can run all of its methods.
      if (s.kind === "class") for (const k of standing.get(s.name) ?? []) put(i, { path, i: k }, "uses", f.symbols[k].line);
      if (s.py?.inherits) put(i, s.py.inherits, "calls", s.line);
      if (s.py?.any) whole(i, path, s.line);
      if (s.kind === "test" || s.py?.fixture) askFor(i, clsOf(s), s.py.params.filter((p) => p !== s.py.self && p !== "request" && !(s.py.fixture && p === s.name)), s.line);
      // `def cart(cart)`: a fixture that takes the one it stands in for.
      if (s.py?.fixture && s.py.params.includes(s.name)) for (const h of fixtures.need(path, null, [s.name])) put(i, h, "uses", s.line);
    });
    const home = path.endsWith("/__init__.py") ? dirOf(dirOf(path)) : dirOf(path);
    const pack = path === "__init__.py" ? null : upwards(home).map((d) => under(d, "__init__.py")).find((p) => files.has(p));
    top(-1, pack, 1);
    if (!f.symbols.some((s) => s.kind === "test")) return;
    const { conf, plug } = fixtures.before(path);
    for (const p of [...conf, ...plug]) top(-1, p, 1);
    askFor(-1, null, [...fixtures.autos(path), ...settings.tests(path).fixtures], 1);
    for (const e of [...settings.tests(path).django, ...entered]) if (e.dir === "" || path.startsWith(`${e.dir}/`)) for (const n of spoken(e.name, e.at, { alone: true })?.nodes ?? []) whole(-1, n.file, 1);
  };
  // `os.environ.setdefault("DJANGO_SETTINGS_MODULE", "web.settings")` in a manage.py: the settings of the tests below it.
  const entered = [...read].flatMap(([p, f]) => f.py.entry.map((name) => ({ name, at: p, dir: dirOf(p) })));
  return { files, link };
}
