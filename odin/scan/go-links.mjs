/**
 * Who a name in Go stands for (ODIN-1151): through packages, which are folders, and the modules they are in. A value can only be made where
 * the code names its type, so whoever uses a type uses all of its methods: that covers interfaces, `fmt`, `sort` and `json`, which run
 * methods no call names. Pure functions over what go-read.mjs read. Standard library only.
 */
import { posix } from "node:path";
import { PACKAGE } from "./files.mjs";
import { isGoTest } from "./go-read.mjs";
import { gitCanRun, harmless } from "./starts.mjs";

const dirOf = (path) => (posix.dirname(path) === "." ? "" : posix.dirname(path));
const push = (map, key, x) => (map.has(key) ? map.get(key).push(x) : map.set(key, [x]));
const under = (dir, rest) => posix.normalize(dir ? `${dir}/${rest}` : rest).replace(/\/$/, "").replace(/^\.$/, "");

/**
 * The modules of the repository: [{ name, dir, by }], the longest name first, those a `replace` puts in another's place, too. `by`: the
 * folder of the go.mod that says so.
 */
export function goModules(manifests) {
  const out = [];
  for (const [path, text] of Object.entries(manifests)) {
    if (posix.basename(path) !== "go.mod") continue;
    const dir = dirOf(path);
    const lines = text.split("\n").map((l) => l.replace(/\/\/.*$/, "").trim());
    const name = lines.map((l) => l.match(/^module\s+"?([^\s"]+)"?$/)?.[1]).find(Boolean);
    if (name) out.push({ name, dir, by: dir });
    for (const l of lines) {
      const [, from, at] = l.match(/^(?:replace\s+)?(\S+)(?:\s+v\S+)?\s+=>\s+(\.{1,2}(?:\/\S*)?)$/) ?? [];
      if (from) out.push({ name: from, dir: under(dir, at), by: dir });
    }
  }
  return out.sort((a, b) => b.name.length - a.name.length);
}

export function goLinks(files, { manifests = {}, all = new Set() }) {
  const modules = goModules(manifests);
  const roots = new Set(Object.keys(manifests).filter((p) => posix.basename(p) === "go.mod").map(dirOf));
  /** The module a file is in: its other files count for it as a whole. */
  const home = (path) => {
    for (let dir = dirOf(path); ; dir = dirOf(dir)) if (roots.has(dir) || !dir) return dir;
  };
  const sym = (hit) => files.get(hit.path).symbols[hit.i];

  // ---- the packages: a folder's own files, its tests, and what each of its names stands for
  const packs = new Map(); // a folder -> { own, tests, names, methods }
  for (const path of [...files.keys()].sort()) {
    const dir = dirOf(path);
    if (!packs.has(dir)) packs.set(dir, { own: [], tests: [], names: new Map(), methods: new Map() });
    const pack = packs.get(dir);
    pack[isGoTest(path) ? "tests" : "own"].push(path);
    // Of those with one name in one file the first stands for all: whoever leads to it leads to each (resolve.mjs).
    const known = new Set();
    files.get(path).symbols.forEach((s, i) => {
      if (known.has(s.name)) return undefined;
      known.add(s.name);
      if (s.kind !== "method") return push(pack.names, s.name, { path, i });
      return push(pack.methods, s.owner, { path, i });
    });
  }
  // `type Cart = impl; func (c Cart) String()`: a method of `impl`.
  for (const pack of packs.values()) {
    for (const [owner, list] of [...pack.methods]) {
      for (const h of pack.names.get(owner) ?? []) for (const m of sym(h).go.alias ? list : []) push(pack.methods, sym(h).go.alias, m);
    }
  }
  const outside = (path) => isGoTest(path) && files.get(path).go.package.endsWith("_test");
  /** Whether what stands in the file `at` can be named without its package from the file `path`, both of one folder. */
  const sees = (path, at) => !isGoTest(at) || (isGoTest(path) && outside(path) === outside(at));
  /** The folder of a package that is taken in; null for one of others, "lost" for one of ours that is not here. */
  const found = new Map();
  const folder = (spec, path) => {
    if (spec.startsWith(".")) return packs.has(under(dirOf(path), spec)) ? under(dirOf(path), spec) : "lost";
    const key = `${home(path)}\0${spec}`;
    if (!found.has(key)) {
      const near = under(home(path), `vendor/${spec}`);
      const all = modules.filter((x) => spec === x.name || spec.startsWith(`${x.name}/`));
      const same = all.filter((x) => x.name.length === all[0].name.length);
      // What the file's own module says comes first. Of two others by one name it is not told which is meant.
      const said = same.filter((x) => x.by === home(path));
      const dirs = new Set((said.length ? said : same).map((x) => under(x.dir, spec.slice(x.name.length + 1) || ".")));
      const [dir] = dirs;
      found.set(key, packs.has(near) ? near : !all.length ? null : dirs.size === 1 && packs.get(dir)?.own.length ? dir : "lost");
    }
    return found.get(key);
  };
  /** The packages a file names: a name there -> their folders; and those whose names it uses bare. */
  const taken = new Map();
  const takes = (path) => {
    if (taken.has(path)) return taken.get(path);
    // `dot`: names of a package of others can stand here bare.
    const out = { by: new Map(), bare: [], others: new Set(), dot: false };
    for (const m of files.get(path).imports) {
      const dir = folder(m.spec, path);
      const ours = dir !== null && dir !== "lost";
      if (m.as === "." && !ours) out.dot = true;
      if (m.as === "." && ours) out.bare.push(dir);
      else if (ours) for (const n of m.as ? [m.as] : new Set(packs.get(dir).own.map((p) => files.get(p).go.package))) push(out.by, n, dir);
      else for (const n of m.as ? [m.as] : m.spec.split(/[/.]|\bgo-|-go\b/).filter(Boolean)) out.others.add(n);
    }
    taken.set(path, out);
    return out;
  };
  const given = (dir, name) => (packs.get(dir)?.names.get(name) ?? []).filter((h) => !isGoTest(h.path));
  const lookup = (path, name) => {
    const here = (packs.get(dirOf(path)).names.get(name) ?? []).filter((h) => sees(path, h.path) && (!outside(path) || isGoTest(h.path)));
    return here.length ? here : takes(path).bare.flatMap((dir) => given(dir, name));
  };
  const methodsOf = (hit) => (packs.get(dirOf(hit.path)).methods.get(sym(hit).name) ?? []).filter((m) => outside(m.path) === outside(hit.path));
  const isType = (hit) => /^(class|interface|type)$/.test(sym(hit).kind);
  /** The definitions a type's name leads to: `Cart`, `shop.Cart`. */
  const typeOf = (path, [head, next]) => (next === undefined ? lookup(path, head) : (takes(path).by.get(head) ?? []).flatMap((dir) => given(dir, next))).filter(isType);

  /** The files in a folder or below it, of every kind. */
  const sorted = [...new Set([...all, ...files.keys()])].sort();
  const below = (dir) => {
    const begin = dir ? `${dir}/` : "";
    let [low, high] = [0, sorted.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (sorted[mid] < begin) low = mid + 1;
      else high = mid;
    }
    const out = [];
    for (; low < sorted.length && sorted[low].startsWith(begin); low++) out.push(sorted[low]);
    return out;
  };

  /** The folder of the package a file counts for, whatever the package's language, as ODIN's server sees it. */
  const counted = new Set([...sorted, ...Object.keys(manifests)].filter((p) => PACKAGE.test(p)).map(dirOf));
  const packageOf = (path) => {
    let dir = dirOf(path);
    while (dir && !counted.has(dir)) dir = dirOf(dir);
    return dir;
  };

  /** `read`: the files of every language that were read. */
  const link = (path, { put, cut, count, read }) => {
    const f = files.get(path);
    const top = (from, p, line) => p && p !== path && put(from, { path: p, top: true }, "uses", line);
    const used = new Set();
    /**
     * Everything in a file whose text is used, whatever its language, once for each that uses it. One that is no code counts for its package
     * as a whole: only from another package does it need a link.
     */
    const whole = (from, at, line) => {
      if (at === path || used.has(`${from} ${at}`)) return;
      used.add(`${from} ${at}`);
      if (!read.has(at) && packageOf(at) === packageOf(path)) return;
      top(from, at, line);
      const names = new Set();
      read.get(at)?.symbols.forEach((s, i) => !names.has(s.name) && names.add(s.name) && put(from, { path: at, i }, "uses", line));
    };
    const name = (from, ref) => {
      const [head, ...rest] = ref.chain;
      const called = ref.kind === "call";
      // A method of a value whose type is not told here is not guessed: whoever has such a value has come by its type, which leads there. So it
      // hides nothing, and is not "unknown", which makes a test run always.
      const open = (list) => called && list.length > 0 && count("undefined_here", from);
      if (head === "?") return open(rest);
      const kind = (left) => (called && !left.length ? "calls" : "uses");
      const type = ref.own && f.symbols[from]?.go.types.get(head);
      if (type && rest.length) {
        const hits = typeOf(path, type).flatMap(methodsOf).filter((m) => sym(m).name.endsWith(`.${rest[0]}`));
        for (const h of hits) put(from, { ...h, sure: "inferred" }, kind(rest.slice(1)), ref.line);
        return open(hits.length ? rest.slice(1) : rest);
      }
      const { by, others, dot } = takes(path);
      // A value of the function's own can have a package's name.
      const dirs = ref.own ? undefined : by.get(head);
      if (dirs && rest.length) {
        // A name of our package that is not there: made by a tool, and not in the repository. No package gives a name in small letters.
        const hits = dirs.flatMap((dir) => given(dir, rest[0]));
        if (!hits.length && /^\p{Lu}/u.test(rest[0])) cut(from);
        for (const h of hits) put(from, h, kind(rest.slice(1)), ref.line);
        return open(rest.slice(1));
      }
      const hits = lookup(path, head);
      for (const h of hits) put(from, h, kind(rest), ref.line);
      // The same for one of its own package.
      if (!hits.length && ref.bare && !dot) cut(from);
      if (!hits.length && others.has(head)) return called && count("external", from);
      if (!hits.length && !rest.length) return called && count("external", from);
      return open(rest);
    };
    const KINDS = {
      load(from, ref) {
        const dir = folder(ref.name, path);
        if (dir === "lost") cut(from);
        // Taking a package in runs what all of its files run by themselves.
        else if (dir !== null) top(from, packs.get(dir).own[0], ref.line);
      },
      cut: (from) => cut(from),
      start(from, ref) {
        const program = posix.basename(ref.name);
        if (!harmless(program) || (program === "git" && (ref.git ? gitCanRun(files) : f.gitEnv))) cut(from);
      },
      /** A text that names a file: one of code, a script, or one of another package. */
      file(from, ref) {
        const at = [under(dirOf(path), ref.name), under("", ref.name)].find((p) => all.has(p) || files.has(p));
        if (!at) return;
        if (/\.(sh|bash|zsh)$/.test(at)) cut(from);
        else whole(from, at, ref.line);
      },
      /** Files that are put into the program as texts: a page's script as well as Go's own. */
      embed(from, ref) {
        const open = ref.name.search(/[*?[]/);
        const fixed = open < 0 ? ref.name : ref.name.slice(0, ref.name.lastIndexOf("/", open) + 1);
        const at = under(dirOf(path), fixed || ".");
        for (const p of all.has(at) || files.has(at) ? [at] : below(at)) whole(from, p, ref.line);
      },
    };
    for (const ref of f.refs) (KINDS[ref.kind] ?? name)(ref.from, ref);

    // ---- what no reference says
    const run = new Set();
    const tied = new Set(); // one of those with one name leads there for all: whoever uses it uses each of them
    const ties = (s) => s.go.with && s.go.with !== s.name && !tied.has(`${s.name} ${s.go.with}`) && tied.add(`${s.name} ${s.go.with}`);
    f.symbols.forEach((s, i) => {
      if (isType({ path, i })) for (const m of methodsOf({ path, i })) put(i, m, "uses", sym(m).line);
      if (ties(s)) for (const h of lookup(path, s.go.with)) if (h.path === path) put(i, h, "uses", s.line);
      if (s.go.first && !run.has(s.name)) put(-1, { path, i }, "uses", s.line);
      if (s.go.first) run.add(s.name);
    });
    const pack = packs.get(dirOf(path));
    // One file of the package stands for all: whoever runs any of it has run what they all run by themselves.
    const all1 = (list) => (path === list[0] ? list.slice(1) : list.slice(0, 1)).forEach((p) => top(-1, p, 1));
    if (isGoTest(path)) {
      all1(pack.tests);
      top(-1, pack.own[0], 1);
    } else all1(pack.own);
  };
  return { files, link };
}
