/**
 * What stands in one Go file (ODIN-1151): its functions, methods, types, tests and values, what it takes in, and every name and text that
 * can lead somewhere else. Who a name stands for is told in go-links.mjs. Pure functions over tokens; nothing is run. Standard library only.
 */
import { gitRuns } from "./starts.mjs";

const words = (s) => new Set(s.split(" "));
const KEY = words("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var");
/** What `go test` runs by its name. A benchmark runs only when it is asked for. */
const TEST = /^(Test|Example|Fuzz)(?!\p{Ll})/u;
const OUTPUT = /^\/[/*]\s*(unordered )?output:/i;
/** Calls a value of a package can be given while nothing happens: whoever takes the package in notices nothing of them. */
const QUIET = /^(make|new|len|cap|append|min|max|string|bool|byte|rune|u?int(8|16|32|64)?|float(32|64))$/;
/** And those of other packages, by what is taken in: one of the repository can have such a name, too. */
const QUIET_OF = new Map([
  ["errors", /^New$/],
  ["fmt", /^(Errorf|Sprintf|Sprint)$/],
  ["strings", /./],
  ["strconv", /./],
  ["time", /^Duration$/],
  ["path/filepath", /^Join$/],
  ["path", /^Join$/],
]);
/** What the language itself gives by a bare name. */
const GIVEN = words("any append bool byte cap clear close comparable complex complex64 complex128 copy delete error false float32 float64 imag iota int int8 int16 int32 int64 len make max min new nil panic print println real recover rune string true uint uint8 uint16 uint32 uint64 uintptr");
/** How many places of one name are kept, and how many parts of one statement are looked at. */
const MOST_PLACES = 50;
const FAR = 300;
/** Packages that start programs, or load code, by what they are handed; and of those, the names that do. */
const STARTERS = {
  "os/exec": /^(Command|CommandContext|Cmd)$/,
  "golang.org/x/sys/execabs": /^(Command|CommandContext|Cmd)$/,
  os: /^StartProcess$/,
  syscall: /^(Exec|ForkExec|StartProcess)$/,
  "golang.org/x/sys/unix": /^Exec$/,
  plugin: /^Open$/,
};
/** Packages that read, build or start code that no import names: whoever uses one reaches what cannot be told. */
const LOADS = /^(golang\.org\/x\/tools\/(go\/(packages|loader|buildutil|analysis\/analysistest)|txtar)|go\/(build|importer)|github\.com\/(rogpeppe\/go-internal|traefik\/yaegi|hashicorp\/go-plugin|bitfield\/script|magefile\/mage)(\/.*)?)$/;
/** What does so there, where it is handed on and not called; the other names are types. */
const DOES = /^(New|Load|Run|Main|Eval|Import|Serve|Exec|Default$)/;
export const DIRECTIVE = /^\/\/(go:|export |extern |line |\s*\+build)/;
/** The longest text that can be a path. */
const LONGEST = 300;

/** Files the go command leaves out, and tests only read: they count like any file that is no code. */
export const onlyData = (path) => /(^|\/)(testdata\/|[_.][^/]*(\/|$))/.test(path);
export const isGoTest = (path) => path.endsWith("_test.go");

/** `kit` is what the readers of all languages share. */
export function readGo(text, path, { reading, docAbove }) {
  const C = reading(text, "go");
  const { t, to, r, v, is, id, skip, add, decl, comments } = C;
  const file = { package: "" };
  r.go = file;

  /** Whether a statement can end before token i: there the language puts a semicolon where a line ends. */
  const ends = (i) => {
    if (i === 0 || is(i - 1, ";") || t[i - 1].h === "directive") return true;
    const p = t[i - 1];
    if (t[i].line === p.line) return false;
    if (p.t === "id") return !KEY.has(p.v) || /^(break|continue|fallthrough|return)$/.test(p.v);
    return p.t !== "p" || /^[)\]}]$/.test(p.v) || (/^[+-]$/.test(p.v) && is(i - 2, p.v));
  };
  const chainAt = (i) => {
    const names = [id(i)];
    let end = i + 1;
    for (; is(end, ".") && id(end + 1); end += 2) names.push(id(end + 1));
    return { names, end };
  };
  /** The parts of the bracket at `open`, split at `,`, as [first token, one past the last]. */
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

  // ---- where each declaration begins
  const heads = [];
  for (let i = 0; i < t.length; i = skip(i)) if (/^(package|import|func|type|var|const)$/.test(id(i) ?? "") && ends(i)) heads.push(i);
  const lastOf = (from, past) => {
    let k = past - 1;
    while (k > from && (is(k, ";") || t[k].h === "directive")) k -= 1;
    return k;
  };

  /** The type a name is given: `*shop.Cart`, `Cart[T]`; null for one that is no plain name. */
  const typeAt = (i, end) => {
    let k = i;
    while (k < end && (is(k, "*") || is(k, "&"))) k += 1;
    return k < end && id(k) && !KEY.has(id(k)) ? chainAt(k).names : null;
  };
  /** `(a, b *Cart, c int)`: what each name is. */
  const paramsOf = (open, types) => {
    let same = [];
    for (const [a, b] of argsOf(open)) {
      if (!id(a)) continue;
      same.push(id(a));
      if (b === a + 1) continue;
      const type = typeAt(a + 1, b);
      if (type) for (const n of same) types.set(n, type);
      same = [];
    }
  };

  // ---- the names a function gives to values of its own, and from which token to which each holds
  const own = new Map(); // a name -> [[first token, last token]]
  const holds = (name, from, end) => {
    if (!name || name === "_" || KEY.has(name)) return null;
    if (!own.has(name)) own.set(name, []);
    const place = [from, end];
    own.get(name).push(place);
    return place;
  };
  /** Where each part of `var (…)` or `type (…)` at k begins, or its only one. */
  const listed = (k) => {
    if (!is(k + 1, "(")) return [k + 1];
    const out = [];
    for (let x = k + 2; x < (to.get(k + 1) ?? 0); x = skip(x)) if (x === k + 2 || ends(x)) out.push(x);
    return out;
  };
  const isOwn = (name, at) => {
    const places = own.get(name) ?? [];
    let [low, high] = [0, places.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (places[mid][0] <= at) low = mid + 1;
      else high = mid;
    }
    // The nearest ones that began before. One missed only means that the name may be a package there, too: more is reached, never less.
    for (let n = low - 1; n >= 0 && n >= low - MOST_PLACES; n--) if (places[n][1] >= at) return true;
    return false;
  };
  /** The names that end (`step` -1) or begin (1) at k: `a, b`. Returns them and the last token looked at. */
  const listAt = (k, step) => {
    const names = [];
    for (; id(k) && !KEY.has(id(k)); k += 2 * step) {
      names.push(id(k));
      if (!is(k + step, ",")) break;
    }
    return { names, at: k };
  };
  /** Where a statement ends whose first token after the names is k; -1 where that is far away. */
  const endOf = (k) => {
    for (let n = 0; k < t.length && n < FAR; n++, k = skip(k)) if ((n && ends(k)) || is(k, ";") || /^[)\]}:]$/.test(v(k))) return k;
    return k >= t.length ? k : -1;
  };
  /**
   * Of `if x := f(); x > 1 {…} else {…}`, from behind the names: the first token that knows them, and the last. A `{` of the head itself
   * (`range []int{1, 2} {…}`) has more behind it on its line. Null where no block is found.
   */
  const headed = (k) => {
    let [past, last] = [-1, -1];
    for (let n = 0; k < t.length && n < FAR; n++) {
      if (is(k, ";") && past < 0) past = k;
      if (/^[)\]}]$/.test(v(k))) break;
      const next = skip(k);
      if (is(k, "{") && (next >= t.length || ends(next) || /^(else|[)\]}])$/.test(v(next)))) {
        if (past < 0) past = k;
        last = next - 1;
        if (!is(next, "else")) break;
      }
      k = next;
    }
    return last < 0 ? null : [past, last];
  };
  /** The body of the function at `func`, and the brackets in front of it: who it is for, its types, what it takes and what it gives. */
  const bodies = new Set();
  const signature = (i) => {
    const groups = [];
    let inner = false;
    // `[]func(n int){…}`, `chan func()`: a type, and the bracket behind it is not its own.
    if (!ends(i) && (/^[\]*]$/.test(v(i - 1)) || is(i - 1, "chan"))) return { groups, body: -1 };
    for (let k = i + 1, n = 0; k < t.length && n < FAR; n++) {
      if ((k > i + 1 && ends(k)) || /^[,;:=)\]}]$/.test(v(k))) break;
      if (is(k, "{") && !is(k - 1, "struct") && !is(k - 1, "interface")) {
        // `func Wrap() func(n int) string {…}`: the body is that of the first.
        if (bodies.has(k)) break;
        bodies.add(k);
        return { groups, body: k };
      }
      // What the type it gives back names is nobody's.
      inner ||= is(k, "func");
      if (!inner && (is(k, "(") || is(k, "["))) groups.push(k);
      k = skip(k);
    }
    return { groups, body: -1 };
  };
  /** What `(a, b int, f func())` names; nothing for `(int, error)`, which only says types. */
  const namesIn = (open) => {
    const list = argsOf(open);
    const named = ([a, b]) => id(a) && !KEY.has(id(a)) && b - a > 1 && (!is(a + 1, ".") || is(a + 2, ".")) && !(is(a + 1, "[") && skip(a + 1) >= b);
    return list.some(named) ? list.map(([a]) => id(a)) : [];
  };
  /** What `type Fee[T any] map[string]T` at x calls T holds in it. */
  const generic = (x) => {
    const last = id(x) && is(x + 1, "[") ? endOf(skip(x + 1)) : -1;
    if (last >= 0) for (const n of namesIn(x + 1)) holds(n, x, last - 1);
  };
  const blocks = []; // those that are open: the last token of each, and the names that hold to its end
  for (let k = 0; k < t.length; k++) {
    while (blocks.length && blocks.at(-1).end < k) blocks.pop();
    const block = blocks.at(-1);
    // Each `case` is a block of its own: what one before it named is gone.
    if (block && (is(k, "case") || is(k, "default"))) {
      for (const place of block.names) place[1] = Math.min(place[1], k - 1);
      block.names = [];
    }
    const hold = (names, from) => {
      for (const n of names) {
        const place = holds(n, from, block.end);
        if (place) block.names.push(place);
      }
    };
    if (is(k, "{")) blocks.push({ end: to.get(k) ?? t.length, names: [] });
    if (is(k, "type")) for (const x of listed(k)) generic(x);
    if (is(k, "func")) {
      const { groups, body } = signature(k);
      if (body < 0) continue;
      const end = to.get(body) ?? t.length;
      for (const g of groups) {
        // `[T any]` holds from the start; what it is handed holds in the body only: `func F(cart cart.Cart) cart.Fee`.
        for (const n of namesIn(g)) holds(n, is(g, "[") ? k : body, end);
        // `(s *Set[T])`: T is a type of the function's own.
        if (g === k + 1 && is(g, "(")) for (let x = g; x < to.get(g); x++) if (is(x, "[")) for (const [a] of argsOf(x)) holds(id(a), k, end);
      }
      continue;
    }
    if (!block) continue;
    if (is(k, ":") && is(k + 1, "=")) {
      const { names, at } = listAt(k - 1, -1);
      if (/^(if|for|switch)$/.test(v(at - 1))) {
        const [past, last] = headed(k + 2) ?? [-1];
        if (past >= 0) for (const n of names) holds(n, past, last);
      } else {
        const past = endOf(k + 2);
        if (past >= 0) hold(names, past);
      }
    } else if (is(k, "var") || is(k, "const")) {
      for (const x of listed(k)) {
        const { names, at } = listAt(x, 1);
        const past = endOf(at + 1);
        if (past >= 0) hold(names, past);
      }
    } else if (is(k, "type") && !is(k - 1, "(")) hold(listed(k).map(id), k);
  }
  for (const places of own.values()) places.sort((a, b) => a[0] - b[0]);

  // ---- the definitions
  const say = (kind, name, from, end, at, more) => {
    const s = add(kind, name, from, end, at, more);
    s.doc = docAbove(comments, t[from].line, (c) => !DIRECTIVE.test(c));
    s.exported = /^\p{Lu}/u.test(name.split(".").at(-1));
    s.go = { types: new Map() };
    return s;
  };
  const func = (i, last) => {
    let k = i + 1;
    let owner = null;
    let self = null;
    if (is(k, "(")) {
      const [a, b] = argsOf(k)[0] ?? [k, k];
      const named = id(a) && b - a > 1 && !is(a + 1, ".") && !is(a + 1, "[");
      owner = typeAt(named ? a + 1 : a, b)?.[0] ?? null;
      self = named ? id(a) : null;
      k = skip(k);
    }
    const name = id(k);
    if (!name || (name === "_" && !owner)) return;
    const main = name === "TestMain" && !owner && isGoTest(path);
    // An example that says no output is built and never run.
    const runs = TEST.test(name) && (!name.startsWith("Example") || some(i, last, (x) => t[x].h === "directive" && OUTPUT.test(t[x].v)));
    const kind = isGoTest(path) && !owner && !main && runs ? "test" : owner ? "method" : "function";
    const s = say(kind, owner ? `${owner}.${name}` : name, i, last, k, owner ? { owner } : {});
    if (is(k + 1, "[")) k = skip(k + 1) - 1;
    if (is(k + 1, "(")) paramsOf(k + 1, s.go.types);
    if (self && owner) s.go.types.set(self, [owner]);
    // Run before any test of the package, whoever asks for it.
    if (!owner && (name === "init" || main)) s.go.first = true;
  };
  /** The parts of `var (…)`, or its only one, each [first token, last token]. */
  const specsOf = (i, last) => {
    if (!is(i + 1, "(")) return i < last ? [[i + 1, last]] : [];
    const end = to.get(i + 1) ?? last;
    const starts = [];
    for (let k = i + 2; k < end; k = skip(k)) if ((k === i + 2 || ends(k)) && !is(k, ";") && t[k].h !== "directive") starts.push(k);
    return starts.map((k, n) => [k, lastOf(k, starts[n + 1] ?? end)]);
  };
  const some = (a, b, test) => {
    for (let k = a; k <= b; k++) if (test(k)) return true;
    return false;
  };
  /** Whether something happens when the package is taken in: a call in what a value is given, not one inside a function it is. */
  const acts = (a, b) => {
    for (let k = a; k <= b; k++) {
      if (is(k, "func")) {
        while (k <= b && !is(k, "{")) k = skip(k);
        k = to.get(k) ?? k;
        // `func() int { … }()` is called at once.
        if (is(k + 1, "(")) return true;
      } else if (is(k, "<") && is(k + 1, "-")) return true;
      else if (id(k) && !KEY.has(id(k)) && !is(k - 1, ".")) {
        const { names, end } = chainAt(k);
        const quiet = names.length === 1 ? QUIET : names.length === 2 ? QUIET_OF.get(called.get(names[0])) : null;
        if (is(end, "(") && !quiet?.test(names.at(-1))) return true;
        k = end - 1;
      } else if (/^[)\]}]$/.test(v(k)) && k < b && is(k + 1, "(")) return true;
    }
    return false;
  };
  const values = (i, last) => {
    const specs = specsOf(i, last);
    // A constant that says no value, or counts, means what those before it make of it: such a group is one definition with many names.
    const one = is(i, "const") && specs.length > 1 && specs.some(([a, b]) => some(a, b, (k) => is(k, "iota")) || !some(a, b, (k) => is(k, "=")));
    let group = [];
    /** Names of one text: what it uses is held by the last of them, and the others lead there. */
    const tie = () => {
      for (const s of group.slice(0, -1)) s.go.with = group.at(-1).name;
      group = [];
    };
    for (const [a, b] of specs) {
      const names = [];
      for (let k = a; id(k) && !KEY.has(id(k)); k += 2) {
        names.push(k);
        if (!is(k + 1, ",")) break;
      }
      const first = is(i, "var") && names.length > 0 && acts(names.at(-1) + 1, b);
      for (const at of names) {
        decl.add(at);
        if (id(at) === "_") continue;
        const [from, end] = one || !is(i + 1, "(") ? [i, last] : [a, b];
        const s = say(is(i, "const") ? "constant" : "variable", id(at), from, end, at);
        if (first) s.go.first = true;
        group.push(s);
      }
      if (!one) tie();
    }
    tie();
  };
  const typesIn = (i, last) => {
    for (const [a, b] of specsOf(i, last)) {
      if (!id(a)) continue;
      let k = a + 1;
      // `[T any]`, and not `[3]int` or `[]int`.
      if (is(k, "[") && id(k + 1) && !is(k + 2, "]")) k = skip(k);
      const alias = is(k, "=");
      if (alias) k += 1;
      const s = say(is(k, "struct") ? "class" : is(k, "interface") ? "interface" : "type", id(a), is(i + 1, "(") ? a : i, b, a);
      // A method written for the other name is one of this type.
      const stands = alias ? typeAt(k, b + 1) : null;
      if (stands?.length === 1) s.go.alias = stands[0];
    }
  };
  const parts = heads.map((i, h) => [i, lastOf(i, heads[h + 1] ?? t.length)]);

  // ---- what it takes in
  const ref = (at, kind, name, more) => r.refs.push({ at, name, kind, line: t[at].line, ...more });
  const cut = (at) => ref(at, "cut", "");
  const called = new Map(); // a name here -> the package it stands for
  const taken = new Set(); // the tokens of the imports
  for (const [i, last] of parts) {
    if (!is(i, "import")) continue;
    for (let k = i; k <= last; k++) {
      taken.add(k);
      if (k === i || t[k].t !== "str" || t[k].h) continue;
      const spec = t[k].v;
      const as = id(k - 1) && k - 1 > i ? id(k - 1) : is(k - 1, ".") ? "." : null;
      // `github.com/hashicorp/go-plugin` calls itself `plugin`, and `…/yaml.v3` `yaml`.
      const end = spec.replace(/\/v\d+$/, "").split("/").at(-1);
      for (const n of as ? [as] : [end, end.replace(/^go-|[.-]go$|\.v\d+$/g, "")]) called.set(n, spec);
      ref(k, "load", spec, { imp: r.imports.length });
      r.imports.push({ spec, as, names: [], line: t[k].line });
      // By their bare names they are not told from others.
      if (as === "." && (LOADS.test(spec) || (spec !== "os" && Object.hasOwn(STARTERS, spec)))) cut(k);
    }
  }

  // What each package is called is known now: whether a value does something is told by it.
  for (const [i, last] of parts) {
    if (is(i, "package")) {
      file.package ||= id(i + 1) ?? "";
      decl.add(i + 1);
    } else if (is(i, "func")) func(i, last);
    else if (is(i, "type")) typesIn(i, last);
    else if (!is(i, "import")) values(i, last);
  }

  // ---- every name, text and program
  const plain = ([a, b]) => (b - a === 1 && t[a].t === "str" ? t[a].v : null);
  /** A program that is started, by its name: a harmless one, or one that can run anything. */
  const starts = (at, name, open) => {
    if (!/^Command/.test(name)) return cut(at);
    const args = argsOf(open).slice(name === "CommandContext" ? 1 : 0).map(plain);
    if (!args.length || args[0] === null) return cut(at);
    const runs = args[0] === "git" && gitRuns(args.slice(1).map((v) => (v === null ? {} : { v })));
    return runs === true ? cut(at) : ref(at, "start", args[0], runs ? { git: true } : {});
  };
  /** Whether a type is said at i: `m T`, `*T`, `[]T`, `chan T`, `func() T`, `new(T)`, `case T`. */
  const isType = (i) => {
    const p = t[i - 1];
    if (!p || p.line !== t[i].line) return false;
    if (p.t === "id") return !KEY.has(p.v) || p.v === "chan" || (p.v === "case" && is(i + 1, ":") && !is(i + 2, "="));
    return p.t === "p" && (/^[*\])]$/.test(p.v) || (p.v === "(" && is(i - 2, "new")));
  };
  let face = -1; // the last token of the interface we are in: `Total() int` there is no call
  for (let i = 0; i < t.length; i++) {
    if (is(i, "interface") && is(i + 1, "{")) face = Math.max(face, to.get(i + 1) ?? i);
    if (t[i].h === "directive") {
      // It gives a name to something elsewhere, or puts files into the program.
      if (/^\/\/go:linkname\s/.test(t[i].v)) cut(i);
      if (/^\/\/go:embed\s/.test(t[i].v)) for (const p of t[i].v.split(/\s+/).slice(1)) ref(i, "embed", p.replace(/^["`]?(all:)?|["`]$/g, ""));
      continue;
    }
    if (taken.has(i)) continue;
    if (t[i].t === "str") {
      if (t[i].v.length <= LONGEST && /\w/.test(t[i].v) && /[./]/.test(t[i].v) && !/[^\w@.+/-]/.test(t[i].v)) ref(i, "file", t[i].v);
      continue;
    }
    if (t[i].t !== "id") continue;
    const at = i;
    const loose = is(i - 1, ".") && !is(i - 2, ".");
    const { names, end } = chainAt(i);
    i = end - 1;
    if (KEY.has(names[0]) || (decl.has(at) && names.length === 1)) continue;
    // `F[int](x)`: what stands in the brackets is read by itself.
    const open = is(end, "[") && is(skip(end), "(") ? skip(end) : end;
    const call = is(open, "(");
    const mine = !loose && isOwn(names[0], at);
    // One that has to be a definition of the package, or of one whose names are taken in bare.
    const bare = !loose && !mine && names.length === 1 && !GIVEN.has(names[0]) && ((at > face && (call || (is(end, "{") && /^\p{Lu}/u.test(names[0])))) || isType(at));
    ref(at, call ? "call" : "use", names.at(-1), { chain: loose ? ["?", ...names] : names, ...(mine ? { own: true } : {}), ...(bare ? { bare } : {}) });
    const spec = !loose && !mine && names.length > 1 ? called.get(names[0]) : undefined;
    if (spec && LOADS.test(spec) && (call || DOES.test(names[1]))) cut(at);
    if (!spec || !Object.hasOwn(STARTERS, spec) || !STARTERS[spec].test(names[1])) continue;
    if (call && names.length === 2) starts(at, names[1], open);
    // Handed on without being called: what it starts is not seen here. `*exec.Cmd` only says what something is;
    // `new(exec.Cmd)` is one to be filled in and run.
    else if (names[1] !== "Cmd" || !is(at - 1, "*")) cut(at);
  }
  return r;
}
