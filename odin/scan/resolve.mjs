/**
 * Who each call and use in a repository stands for (ODIN-1039). Every link says how sure it is: certain, the name leads to one
 * definition through the file, its imports or its module path; inferred, the receiver's type is written in the code; guessed, only one
 * method in the repository has that name. A call that cannot be told is counted as unknown; a call into a package or the language's own
 * library is external and is no link. Pure functions over what symbols.mjs read. Standard library only.
 */
import { posix } from "node:path";
import { isTestPath } from "./files.mjs";
import { LANGUAGES } from "./languages.mjs";
import { finder, relaxed, SETS_TESTS } from "./modules.mjs";
import { gitCanRun, harmless, startedBy } from "./starts.mjs";
import { TEST_SETTING } from "./symbols.mjs";

/** Names the languages' own libraries give to so much that a repository's one method of that name proves nothing. */
const COMMON = new Set(
  "new len is_empty get set insert push pop iter map filter clone to_string from into default fmt eq hash next send json as_str unwrap expect ok err collect contains remove extend join split parse build bind fetch_one fetch_all execute start run add delete update create list find read write close open then catch finally forEach reduce some every includes slice splice indexOf sort reverse keys values entries has toString trim replace match test exec resolve reject apply call on emit log error warn info debug text status body name id items append extend format count first last lock take any all flatten chain zip enumerate min max sum".split(
    " ",
  ),
);

const TYPES = new Set(["class", "interface", "type", "enum", "struct", "trait"]);
/** Classes of JavaScript and the browser: no class of a repository stands in for one, unless it extends it. */
const BUILT_IN = /^(Array|ReadonlyArray|Map|Set|WeakMap|WeakSet|Date|URL|URLSearchParams|Request|Response|Headers|FormData|Promise|RegExp|String|Number|Boolean|Blob|File|AbortController|AbortSignal|TextDecoder|TextEncoder|Buffer|\w+Array|HTML\w*Element|SVG\w*Element|Element|Event|\w+Event|Document|Window)$/;
/** Files that hold code the reader does not read, and can take in code it does. */
const UNREAD = /(?<!\.d)\.(vue|svelte|astro|mdx|[cm]?[jt]sx?)$/;

/** A file's symbols with names that tell them apart: a second `foo` is `foo~2`. */
function keys(f) {
  const seen = new Map();
  return f.symbols.map((s) => {
    const n = (seen.get(s.name) ?? 0) + 1;
    seen.set(s.name, n);
    return n > 1 ? `${s.name}~${n}` : s.name;
  });
}

const push = (map, key, value) => (map.get(key) ?? map.set(key, []).get(key)).push(value);

/** The last part of a symbol's name: `Foo.bar` and `Foo::bar` are the method bar. */
const bare = (name) => name.split(/\.|::/).at(-1);

function index(files) {
  const byName = new Map(); // path -> name -> symbol index
  const methods = { js: new Map(), rust: new Map() };
  for (const [path, f] of files) {
    const names = new Map();
    f.symbols.forEach((s, i) => {
      if (s.kind === "test" || s.kind === "suite") return;
      if (!names.has(s.name)) names.set(s.name, i);
      if (s.kind === "method" && methods[f.lang]) push(methods[f.lang], bare(s.name), { path, i });
    });
    byName.set(path, names);
  }
  return { byName, methods };
}

// ---------------------------------------------------------------- TypeScript and JavaScript

function jsResolver(files, where, ix) {
  const file = (spec, from) => where(spec, from)?.path ?? null;
  /**
   * What a file gives under a name. `top` is the file's own top level: what it gives there has no definition of its own (`export default
   * memo(Page)`, `module.exports = …`), or cannot be told.
   */
  const exported = (path, name, seen) => named(path, name, seen) ?? { path, top: true };
  const named = (path, name, seen = new Set()) => {
    const f = files.get(path);
    if (!f || seen.has(`${path} ${name}`)) return null;
    seen.add(`${path} ${name}`);
    const own = f.symbols.findIndex((s) => !s.owner && (name === "default" ? s.default : s.name === name && s.exported));
    if (own >= 0) return { path, i: own };
    for (const e of f.exports) {
      if (e.as === name && e.from) {
        const target = file(e.from, path);
        return target ? { path: target, namespace: true } : null;
      }
      if (e.name !== name) continue;
      if (e.from) {
        const target = file(e.from, path);
        return target ? exported(target, e.local, seen) : null;
      }
      return local(path, e.local, seen);
    }
    for (const e of f.exports) {
      if (!e.star || e.as) continue;
      const target = file(e.from, path);
      const hit = target && named(target, name, seen);
      if (hit) return hit;
    }
    return null;
  };
  /** What a name at a file's top level stands for: its own definition or what it imported. `external` for a package. */
  const local = (path, name, seen = new Set()) => {
    const own = ix.byName.get(path)?.get(name);
    if (own !== undefined) return { path, i: own };
    const from = imported(path).get(name);
    if (!from) return null;
    const target = file(from.spec, path);
    if (!target) return { external: true };
    return from.as === "*" ? { path: target, namespace: true } : exported(target, from.as, seen);
  };
  /** What each name a file imports stands for: { spec, as }, `as` the name it has there, "default", or "*" for the whole module. */
  const imports = new Map();
  const imported = (path) => {
    let own = imports.get(path);
    if (own) return own;
    imports.set(path, (own = new Map()));
    const add = (name, spec, as) => name && !own.has(name) && own.set(name, { spec, as });
    for (const imp of files.get(path)?.imports ?? []) {
      add(imp.star, imp.spec, "*");
      for (const n of imp.names) add(n.local, imp.spec, n.imported);
      add(imp.default, imp.spec, "default");
    }
    return own;
  };
  /** Follow `api.cart.fee` from a whole module: where the names lead, and those left over once a definition is reached. */
  const through = (base, names) => {
    let [hit, k] = [base, 0];
    while (hit?.namespace && k < names.length) hit = exported(hit.path, names[k++]);
    return { hit, left: names.slice(k) };
  };
  /** What a class extends: `Base`, or `errors.Base` of a whole module. */
  const parent = (path, { receiver, name }) => {
    if (!receiver) return local(path, name);
    const [head, ...next] = receiver.split(".");
    const base = local(path, head);
    return base?.external ? base : through(base, [...next, name]).hit;
  };
  return { local, exported, file, through, parent };
}

// ---------------------------------------------------------------- Rust

/** The repository's crates: { dir, name }, from its Cargo.toml files. */
export function cratesOf(manifests) {
  const out = [];
  for (const [path, text] of Object.entries(manifests)) {
    if (!path.endsWith("Cargo.toml")) continue;
    const section = (head) => text.split(/^\s*\[/m).find((s) => s.startsWith(`${head}]`)) ?? "";
    const name = section("lib").match(/^\s*name\s*=\s*["']([^"']+)["']/m)?.[1] ?? section("package").match(/^\s*name\s*=\s*["']([^"']+)["']/m)?.[1];
    if (name) out.push({ dir: posix.dirname(path) === "." ? "" : posix.dirname(path), name: name.replace(/-/g, "_") });
  }
  return out;
}

/**
 * What the manifests say a crate is built with. `sight(path, test)` -> `(path) -> folder or null`: which folders of the repository a Rust
 * file can call a method of. A crate sees itself and what it is built with, all the way down; its tests see what only tests are built with,
 * too; what stands in `tests/` is seen from there alone. A method given to a trait further up is reached through the trait, which is seen.
 * `crateOf(path, name)`: the folder of the crate a file calls by that name, which its manifest may have given it.
 */
function rustSight(manifests, crates) {
  const names = new Map(); // a package's name, and its library's -> folder
  const wants = new Map(); // folder -> { always: [name], tests: [name] }
  const called = new Map(); // a name the workspace gives a package -> the package
  const plain = (s) => s.replace(/-/g, "_");
  for (const c of crates) names.set(c.name, c.dir);
  for (const [path, text] of Object.entries(manifests)) {
    if (!path.endsWith("Cargo.toml")) continue;
    const dir = posix.dirname(path) === "." ? "" : posix.dirname(path);
    const want = { always: [], tests: [], given: new Map() };
    for (const part of text.split(/^\s*\[/m)) {
      const head = part.slice(0, part.indexOf("]"));
      if (head === "package") {
        const name = part.match(/^\s*name\s*=\s*["']([^"']+)["']/m)?.[1];
        if (name) names.set(plain(name), dir);
      }
      const at = head.match(/(?:^|\.)((?:dev-|build-)?dependencies)(?:\.["']?([\w-]+)["']?)?$/);
      if (!at) continue;
      const list = at[2] ? [[at[2], part]] : [...part.matchAll(/^\s*["']?([\w-]+)["']?\s*(?:\.[\w.-]+\s*)?=(.*(?:\n(?!\s*["']?[\w-]+["']?\s*[.=]|\s*$).*)*)/gm)].map((m) => [m[1], m[2]]);
      for (const [name, said] of list) {
        const real = said.match(/\bpackage\s*=\s*["']([^"']+)["']/)?.[1];
        if (head.startsWith("workspace")) called.set(plain(name), plain(real ?? name));
        else {
          want[at[1].startsWith("dev") ? "tests" : "always"].push(plain(real ?? name));
          want.given.set(plain(name), plain(real ?? name));
        }
      }
    }
    wants.set(dir, want);
  }
  const homes = [...wants.keys()].filter((d) => crates.some((c) => c.dir === d)).sort((a, b) => b.length - a.length);
  const homeOf = (path) => homes.find((d) => !d || path.startsWith(`${d}/`));
  const known = new Map();
  const seen = (dir, test) => {
    const key = `${dir} ${test}`;
    if (known.has(key)) return known.get(key);
    const out = new Set([dir]);
    for (const d of out) for (const name of [...(wants.get(d)?.always ?? []), ...(test && d === dir ? (wants.get(d)?.tests ?? []) : [])]) {
      const to = names.get(name) ?? names.get(called.get(name));
      if (to !== undefined) out.add(to);
    }
    known.set(key, out);
    return out;
  };
  /** A folder of a crate: `crates/pay/src`, `crates/pay/tests`. */
  const folder = (path, dir) => {
    const rest = dir ? path.slice(dir.length + 1) : path;
    return `${dir ? `${dir}/` : ""}${rest.split("/")[0]}`;
  };
  const crateOf = (path, name) => {
    const real = wants.get(homeOf(path))?.given.get(name);
    return real === undefined ? undefined : (names.get(called.get(real)) ?? names.get(real));
  };
  const sight = (from, test) => {
    const mine = homeOf(from);
    // A file of no crate: nothing says what it sees.
    if (mine === undefined) return (path) => posix.dirname(path);
    const here = folder(from, mine);
    const all = seen(mine, test || !here.endsWith("src"));
    return (path) => {
      const dir = homeOf(path);
      if (dir === undefined || !all.has(dir)) return null;
      const at = folder(path, dir);
      return /(^|\/)(tests|examples|benches)$/.test(at) && at !== here ? null : at;
    };
  };
  return { sight, crateOf };
}

/** The crate a Rust file is in and its module path there. */
export function rustPlace(path, crates) {
  const home = crates.filter((c) => !c.dir || path.startsWith(`${c.dir}/`)).sort((a, b) => b.dir.length - a.dir.length)[0];
  const dir = home ? home.dir : path.includes("src/") ? path.slice(0, path.indexOf("src/")).replace(/\/$/, "") : "";
  const rel = dir ? path.slice(dir.length + 1) : path;
  // A test, an example and a binary under src/bin are each their own crate.
  if (/^(tests|examples|benches)\/[^/]+\.rs$|^src\/bin\//.test(rel)) return { crate: path, mod: [] };
  const parts = rel.replace(/^src\//, "").replace(/\.rs$/, "").split("/");
  if (parts.at(-1) === "mod") parts.pop();
  if (parts.length === 1 && (parts[0] === "lib" || parts[0] === "main")) parts.pop();
  return { crate: dir, mod: parts };
}

/** Files that begin a crate of their own though no manifest says so: tests, examples, benches, programs and the build script. */
const OWN_CRATE = /^(?:(?:tests|examples|benches|src\/bin)\/(?:[^/]+|[^/]+\/main)|build)\.rs$/;
/** More crates than this taking in one file, or modules this deep: a ring made by `#[path]`. */
const MOST_CRATES = 200;
const DEEPEST = 32;

/**
 * Where each Rust file stands: path -> [{ crate, mod }]. A file is where the `mod x;` lines lead from the start of a crate, as the compiler
 * reads them, so `tests/common/mod.rs` belongs to every test that takes it in. One that no line leads to is placed by its path. `lost`:
 * files with a module that leads to none that was read.
 */
export function rustPlaces(files, manifests, crates) {
  const places = new Map();
  const lost = new Set();
  const rust = [...files].filter(([, f]) => f.lang === "rust").map(([p]) => p);
  const starts = new Map();
  for (const { dir } of crates) for (const p of ["src/lib.rs", "src/main.rs"].map((n) => posix.join(dir, n))) if (files.has(p)) starts.set(p, dir);
  for (const path of rust) {
    const place = rustPlace(path, crates);
    const rel = crates.some((c) => c.dir && path.startsWith(`${c.dir}/`)) ? path.slice(Math.max(...crates.filter((c) => c.dir && path.startsWith(`${c.dir}/`)).map((c) => c.dir.length)) + 1) : path;
    if (OWN_CRATE.test(rel)) starts.set(path, path);
    else if (!place.mod.length && !starts.has(path) && !crates.length) starts.set(path, place.crate);
  }
  // `[lib]`, `[[bin]]`, `[[test]]` and the others can name their file.
  for (const [path, text] of Object.entries(manifests)) {
    if (!path.endsWith("Cargo.toml")) continue;
    const dir = posix.dirname(path) === "." ? "" : posix.dirname(path);
    for (const part of text.split(/^\s*(?=\[)/m)) {
      const kind = part.match(/^\[\[?(lib|bin|test|example|bench)\]/)?.[1];
      const named = kind && part.match(/^\s*path\s*=\s*["']([^"']+)["']/m)?.[1];
      const file = named && posix.join(dir, named);
      if (file && files.has(file) && !starts.has(file)) starts.set(file, kind === "lib" ? dir : file);
    }
    for (const x of inlineTargets(text)) {
      const file = x.path && posix.join(dir, x.path);
      if (file && files.has(file) && !starts.has(file)) starts.set(file, file);
    }
  }
  const seen = new Set();
  const queue = [...starts].map(([path, crate]) => ({ path, crate, mod: [], flat: true }));
  for (const { path, crate, mod, flat } of queue) {
    const key = `${crate}|${path}|${mod.join("::")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if ((places.get(path)?.length ?? 0) >= MOST_CRATES || mod.length > DEEPEST) {
      lost.add(path);
      continue;
    }
    push(places, path, { crate, mod });
    const beside = posix.dirname(path);
    const below = flat || posix.basename(path) === "mod.rs" ? beside : posix.join(beside, posix.basename(path, ".rs"));
    for (const m of files.get(path).mods) {
      if (m.inline) continue;
      const name = m.name.replace(/^r#/, "");
      const folder = posix.join(below, ...m.mod.map((x) => x.replace(/^r#/, "")));
      const to = m.include ? [posix.join(beside, m.include)] : m.path ? [posix.join(m.mod.length ? folder : beside, m.path)] : [`${folder}/${name}.rs`, `${folder}/${name}/mod.rs`].map(posix.normalize);
      const file = to.find((p) => files.has(p));
      if (!file) lost.add(path);
      else queue.push({ path: file, crate, mod: m.include ? [...mod, ...m.mod] : [...mod, ...m.mod, m.name], flat: Boolean(m.path || m.include) });
    }
  }
  for (const path of rust) {
    if (places.has(path)) continue;
    places.set(path, [rustPlace(path, crates)]);
  }
  return { places, lost };
}

function rustResolver(files, manifests, crates, crateOf) {
  const items = new Map(); // crate|a::b::name -> { path, i }
  const mods = new Map(); // crate|a::b -> [{ path, mod }]
  const { places, lost } = rustPlaces(files, manifests, crates);
  /** Definitions of other files at the very same place, one for each system: whoever uses the first uses them all. */
  const alike = new Map();
  const typeMethods = new Map(); // crate|Type|method -> [{ path, i }]
  const byCrateName = new Map(crates.map((c) => [c.name, c.dir]));
  const at = (crate, parts) => `${crate}|${parts.join("::")}`;
  for (const [path, all] of places) {
    const f = files.get(path);
    for (const place of all) {
      push(mods, at(place.crate, place.mod), { path, mod: [] });
      for (const m of f.mods) if (m.inline) push(mods, at(place.crate, [...place.mod, ...m.mod, m.name]), { path, mod: [...m.mod, m.name] });
      f.symbols.forEach((s, i) => {
        if (s.kind === "test") return;
        if (s.owner) push(typeMethods, `${place.crate}|${s.owner}|${bare(s.name)}`, { path, i });
        else {
          const key = at(place.crate, [...place.mod, ...s.mod, s.name]);
          const first = items.get(key);
          if (!first) items.set(key, { path, i });
          else if (first.path !== path) push(alike, `${first.path} ${first.i}`, { path, i });
        }
      });
    }
  }
  // `CardBuilder` is what a derive makes of `Card`: where no type of that name is written anywhere, it stands for `Card`.
  const written = new Set();
  for (const f of files.values()) if (f.lang === "rust") for (const s of f.symbols) if (TYPES.has(s.kind)) written.add(s.name);
  const builders = new Set();
  for (const [key, hit] of [...items]) {
    const { kind, name, built } = files.get(hit.path).symbols[hit.i];
    if (!/^(struct|enum)$/.test(kind)) continue;
    for (const made of [`${name}Builder`, ...(typeof built === "string" ? [built] : [])]) {
      const place = key.slice(0, -name.length) + made;
      if (written.has(made) || items.has(place)) continue;
      items.set(place, hit);
      builders.add(made);
    }
  }
  /** The place a file is read from now, where it has several: see `turns`. */
  let turn = { path: "", n: 0 };
  const placeOf = (path) => places.get(path)[turn.path === path ? turn.n : 0];
  /** How many times a file is read: once for each crate it is in, where what it names depends on the crate. */
  const turns = (path) => {
    const f = files.get(path);
    const outer = [...[...f.uses, ...f.within].map((u) => u.path[0]), ...f.refs.map((r) => r.path?.[0])].some((x) => x === "crate" || x === "super");
    return outer ? places.get(path).length : 1;
  };
  const reads = (path, n) => {
    if (n || turn.n) answers.clear();
    turn = { path, n };
  };
  /**
   * What a path led to, by the question and its depth: modules that take in each other ask the same again and again. Good for as long as every
   * file is read from the same place.
   */
  const answers = new Map();
  /**
   * The work one question may take, in steps. An ordinary one takes 1, the longest seen in ordinary code 286; crates whose hundreds of modules
   * each take in all the others take millions. A question that takes more is given up: it cannot be told, and `short` says so, so that whoever
   * asked counts as reaching anything. Once many are given up, those after them get less.
   */
  const STEPS = { most: 10_000, least: 50, over: 500_000 };
  let left = STEPS.most;
  let over = 0;
  let spent = false;
  let short = false;
  const tooLong = new Set();
  const limited = (key, ask) => {
    if (tooLong.has(key)) return (short = true), { unknown: true };
    const given = over > STEPS.over ? STEPS.least : STEPS.most;
    left = given;
    spent = false;
    const answer = ask();
    over += Math.max(0, given - left - STEPS.least);
    const whole = !spent;
    // What is asked next, also without a limit of its own, starts anew.
    left = STEPS.most;
    spent = false;
    if (whole) return answer;
    tooLong.add(key);
    short = true;
    return { unknown: true };
  };
  /** Whether a question was given up since this was last asked. */
  const gaveUp = () => {
    const was = short;
    short = false;
    return was;
  };
  const once = (key, find) => {
    if (left-- <= 0) {
      spent = short = true;
      return { unknown: true };
    }
    if (answers.has(key)) return answers.get(key);
    const answer = find();
    if (spent) return answer; // what was found so far, not the whole
    if (answers.size >= 300_000) answers.clear();
    answers.set(key, answer);
    return answer;
  };
  const symbol = (hit) => files.get(hit.path).symbols[hit.i];
  /** The types of one name in a crate: two of them make a method found by name alone anybody's. */
  const namesakes = new Map();
  for (const [path, f] of files) {
    if (f.lang === "rust") for (const s of f.symbols) if (TYPES.has(s.kind) && !s.owner) for (const crate of new Set(places.get(path).map((p) => p.crate))) push(namesakes, `${crate}|${s.name}`, path);
  }
  /** One definition of a hit on its own, and all of them: one name can stand for several, one for each system. */
  const alone = ({ also: _, ...hit }) => hit;
  const each = (hit) => [alone(hit), ...(hit.also ?? [])];
  /** Several answers for one name as one: a hit with the others in `also`. One that cannot be told makes all of them so. */
  const joined = (hits) => {
    const told = hits.filter(Boolean);
    if (told.length < 2) return told[0] ?? null;
    const unknown = told.find((h) => h.unknown);
    if (unknown) return unknown;
    const ours = [...new Map(told.filter((h) => !h.external).flatMap(each).map((h) => [`${h.path} ${h.i}`, h])).values()];
    if (!ours.length) return told[0];
    return { ...ours[0], ...(ours.length > 1 ? { also: ours.slice(1) } : {}), ...(told.some((h) => h.unsure) ? { unsure: true } : {}) };
  };
  /**
   * A type's methods of one name: those written in the type's own file, else those of the crate, less what stands beside another type of that
   * name. `unsure` where such another type is: they can be its. One written in an `impl card::Card` is that type's, wherever it stands.
   */
  const whose = (m) => {
    const s = symbol(m);
    if (!s.self) return null;
    const hit = follow(resolve(s.self, context(m.path, { mod: s.mod })));
    if (!hit || hit.unknown) return null;
    return hit.external ? [] : each(hit).flatMap((h) => [h, ...(alike.get(`${h.path} ${h.i}`) ?? [])]);
  };
  const method = (type, name) => {
    const types = each(type).flatMap((x) => [x, ...(alike.get(`${x.path} ${x.i}`) ?? [])]);
    const found = types.map((one) => {
      const word = symbol(one).name;
      const homes = [...new Set(places.get(one.path).map((p) => p.crate))];
      const every = [...new Map(homes.flatMap((crate) => typeMethods.get(`${crate}|${word}|${name}`) ?? []).map((m) => [`${m.path} ${m.i}`, m])).values()];
      const told = new Map(every.map((m) => [m, whose(m)]));
      const own = every.filter((m) => told.get(m)?.some((h) => h.path === one.path && h.i === one.i));
      if (own.length) {
        const beside = every.filter((m) => !told.get(m));
        const hit = joined([...own, ...beside]);
        return beside.some((m) => m.path !== one.path) ? { ...hit, unsure: true } : hit;
      }
      const all = every.filter((m) => !told.get(m));
      const near = all.filter((m) => m.path === one.path);
      if (near.length) return joined(near);
      const others = new Set(homes.flatMap((crate) => namesakes.get(`${crate}|${word}`) ?? []).filter((p) => p !== one.path));
      const far = joined(all.filter((m) => !others.has(m.path)));
      return far && others.size ? { ...far, unsure: true } : far;
    });
    const hit = joined(found);
    // One of the types has none of its own: it can come to it another way, as through what it derefs to.
    return hit && found.some((f) => !f) ? { ...hit, unsure: true } : (hit ?? undefined);
  };
  /** `Enum::Variant`: the definition that holds it is the enum. */
  const variant = (type, name) => (/^[A-Z]/.test(name) && each(type).some((x) => symbol(x).kind === "enum") ? { ...type, variant: true } : null);
  /** Every name a path of these crates can begin with; a `use tokio::*` begins with none of them. */
  const begins = new Set(["crate", "$crate", "self", "super", "Self", ...byCrateName.keys()]);
  for (const [path, all] of places) {
    const f = files.get(path);
    for (const name of [...all.flatMap((p) => p.mod), ...f.mods.map((m) => m.name), ...[...f.uses, ...f.within].map((u) => u.alias), ...f.symbols.map((s) => s.name)]) begins.add(name);
  }
  const foreign = (u, path) => !begins.has(u.path[0]) && crateOf(path, u.path[0]) === undefined;
  /** The `use` lines in the body of a definition, by the definition. */
  const bodies = new Map();
  for (const [path, f] of files) {
    if (f.lang !== "rust") continue;
    for (const u of f.within) {
      const s = f.symbols[u.from];
      if (!s || (u.glob && foreign(u, path))) continue;
      if (!bodies.has(s)) bodies.set(s, { id: bodies.size + 1, named: new Map(), globs: [] });
      if (u.glob) bodies.get(s).globs.push(u);
      else if (u.alias) push(bodies.get(s).named, u.alias, u);
    }
  }
  /** The `use` lines of a file by the module they stand in: `named` by the name each gives, and `globs`. */
  const usesIn = new Map();
  const usesOf = (path, mod) => {
    if (!usesIn.has(path)) {
      const by = new Map();
      for (const u of files.get(path).uses) {
        const key = u.mod.join("::");
        if (!by.has(key)) by.set(key, { named: new Map(), globs: [] });
        if (u.glob) by.get(key).globs.push({ ...u, foreign: foreign(u, path) });
        else if (u.alias) push(by.get(key).named, u.alias, u);
      }
      usesIn.set(path, by);
    }
    return usesIn.get(path).get(mod.join("::")) ?? { named: new Map(), globs: [] };
  };

  /** `type Card = Paid<u8>;` is the type it names, `unknown` where that cannot be told. */
  const follow = (hit, depth = 0) => {
    if (hit?.also) return joined(each(hit).map((x) => follow(x, depth)));
    if (!hit || hit.external || hit.unknown || symbol(hit).kind !== "type") return hit;
    const { alias, mod } = symbol(hit);
    const inner = mod ?? [];
    const place = placeOf(hit.path);
    const to = alias && depth < 8 ? follow(resolve(alias.split("::"), { path: hit.path, crate: place.crate, mod: [...place.mod, ...inner], inner }, depth + 1), depth + 1) : null;
    return to && !to.external ? to : { unknown: true };
  };

  /**
   * `segs` looked up from the module `parts` of `crate`, through its items and what it takes from elsewhere. A `*` without a `pub` is seen
   * by the modules inside, as by `mod tests { use super::*; }`; `inside` counts every `*` from the first of those on, as modules that take
   * in each other lead through them without end.
   */
  const within = (inside) => (inside ? { stars: inside, inside: true } : {});
  const insideOf = (ctx) => (ctx.inside ? ctx.stars : 0);
  /**
   * A `*` whose own module is not found, as one that is generated or that a macro declares: only another `*` can bring it. One of these is
   * looked for through the others, not each through all of them again and again.
   */
  const blind = (u, crate, mod) => {
    let parts = mod;
    let left = u.path;
    if (!/^(self|super|crate|\$crate)$/.test(left[0] ?? "")) return false;
    if (/crate$/.test(left[0])) [parts, left] = [[], left.slice(1)];
    for (; left[0] === "self" || left[0] === "super"; left = left.slice(1)) if (left[0] === "super") parts = parts.slice(0, -1);
    if (!left.length) return false;
    const first = at(crate, [...parts, left[0]]);
    return !mods.has(first) && !items.has(first) && !(mods.get(at(crate, parts)) ?? []).some(({ path, mod: m }) => usesOf(path, m).named.has(left[0]));
  };
  const lookup = (crate, parts, segs, depth, inside = 0, lost = 0) => {
    if (depth > 8) return null;
    const full = [...parts, ...segs];
    return once(`${depth}|${inside}|${lost}|${at(crate, full)}`, () => lookedUp(crate, full, depth, inside, lost));
  };
  const lookedUp = (crate, full, depth, inside, lost) => {
    const direct = items.get(at(crate, full));
    if (direct) return withUses(direct, crate, full, depth);
    if (full.length >= 2 && /^[A-Z]/.test(full.at(-2))) {
      const type = follow(lookup(crate, full.slice(0, -2), [full.at(-2)], depth + 1), depth);
      if (type?.unknown) return type;
      if (type && !type.external && TYPES.has(symbol(type).kind)) return method(type, full.at(-1)) ?? variant(type, full.at(-1)) ?? { external: true, lacks: true };
    }
    // The longest module on the way, and what that module takes from elsewhere.
    for (let n = full.length - 1; n >= 0; n--) {
      const here = mods.get(at(crate, full.slice(0, n)));
      if (!here) continue;
      const [head, ...rest] = full.slice(n);
      const taken = (pick) => joined(here.flatMap(({ path, mod }) => pick(usesOf(path, mod)).map((u) => (spent ? { unknown: true } : resolve([...u.path, ...(u.glob ? [head] : []), ...rest], { path, crate, mod: full.slice(0, n), inner: mod, ...within(inside + (u.glob && (inside || !u.pub) ? 1 : 0)), lost: lost + (u.glob && blind(u, crate, full.slice(0, n)) ? 1 : 0) }, depth + 1)))));
      // A name of its own goes before what a `*` brings, and each of several is meant by one system or another.
      return taken((u) => u.named.get(head) ?? []) ?? taken((u) => u.globs.filter((g) => inside < 4 && (g.pub || !g.foreign) && !(lost && blind(g, crate, full.slice(0, n)))));
    }
    return null;
  };
  /**
   * A definition with what a `use` gives the same name to, or to a module on the way: `#[cfg(unix)] fn open` and `#[cfg(windows)] pub use
   * w::open`, `mod sys;` and `use win as sys;`.
   */
  const withUses = (direct, crate, full, depth) => {
    const more = [];
    for (let n = 0; n < full.length; n++) {
      for (const { path, mod } of mods.get(at(crate, full.slice(0, n))) ?? []) {
        for (const u of usesOf(path, mod).named.get(full[n]) ?? []) {
          if (u.path.length > 1 || u.path[0] !== full[n]) more.push(resolve([...u.path, ...full.slice(n + 1)], { path, crate, mod: full.slice(0, n), inner: mod }, depth + 1));
        }
      }
    }
    return more.length ? joined([direct, ...more.filter((h) => h && !h.unknown)]) : direct;
  };

  /** A path written in the module `ctx.mod` of `ctx.crate`, in the file `ctx.path`. */
  const resolve = (segs, ctx, depth = 0) => {
    if (depth > 8 || !segs.length) return null;
    return once(keyOf(segs, ctx, depth), () => resolved(segs, ctx, depth));
  };
  const keyOf = (segs, ctx, depth) => [depth, segs.join("::"), ctx.path, ctx.crate, ctx.mod.join("::"), ctx.inner.join("::"), ctx.owner ?? "", ctx.self?.join("::") ?? "", ctx.stars ?? 0, ctx.inside ? 1 : 0, ctx.lost ?? 0, ctx.body?.id ?? 0, ctx.not ?? ""].join("\0");
  const resolved = (segs, ctx, depth) => {
    const [head, ...rest] = segs;
    if (head === "crate" || head === "$crate") return lookup(ctx.crate, [], rest, depth, insideOf(ctx), ctx.lost);
    if (head === "self" || head === "super") {
      let parts = ctx.mod;
      let left = segs;
      while (left[0] === "self" || left[0] === "super") {
        if (left[0] === "super") parts = parts.slice(0, -1);
        left = left.slice(1);
      }
      return lookup(ctx.crate, parts, left, depth, insideOf(ctx), ctx.lost);
    }
    if (head === "Self") {
      if (!ctx.owner || rest.length !== 1) return null;
      const own = (ctx.self ? null : items.get(at(ctx.crate, [...ctx.mod, ctx.owner]))) ?? resolve(ctx.self ?? [ctx.owner], { ...ctx, owner: undefined, self: undefined }, depth + 1);
      if (own?.unknown) return own;
      return own && !own.external ? (method(own, rest[0]) ?? variant(own, rest[0])) : null;
    }
    // What the body itself takes in goes first.
    const stars = ctx.stars ?? 0;
    const not = ctx.not === head;
    // `use pay::pay;`: its own first name is not the one it brings.
    const open = (u) => (u.path[0] === head ? { ...ctx, not: head } : ctx.not ? { ...ctx, not: undefined } : ctx);
    const through = (globs) => joined(globs.filter((u) => !u.foreign && !(ctx.lost && blind(u, ctx.crate, ctx.mod))).map((u) => resolve([...u.path, ...segs], { ...ctx, stars: stars + 1, lost: (ctx.lost ?? 0) + (blind(u, ctx.crate, ctx.mod) ? 1 : 0) }, depth + 1)).filter((h) => h && !h.external));
    if (ctx.body) {
      const named = (not ? [] : ctx.body.named.get(head) ?? []).filter((u) => !(u.path.length === 1 && u.path[0] === head));
      if (named.length) return joined([...named.map((u) => resolve([...u.path, ...rest], open(u), depth + 1)), resolve(segs, { ...ctx, body: undefined }, depth)].filter((h, i) => i < named.length || (h && !h.external && !h.unknown))) ?? { external: true, ours: named.some((u) => !foreign(u, ctx.path)) };
      // A `*` can bring the name, or leave it to the module.
      const brought = stars > 2 ? null : through(ctx.body.globs);
      if (brought) return joined([brought, resolve(segs, { ...ctx, body: undefined }, depth)].filter((h) => h && !h.external && !h.unknown)) ?? brought;
    }
    const own = items.get(at(ctx.crate, [...ctx.mod, ...segs]));
    if (own) return withUses(own, ctx.crate, [...ctx.mod, ...segs], depth);
    const uses = usesOf(ctx.path, ctx.inner);
    const taken = (not ? [] : uses.named.get(head) ?? []).filter((u) => !(u.path.length === 1 && u.path[0] === head)).map((u) => resolve([...u.path, ...rest], open(u), depth + 1));
    if (mods.has(at(ctx.crate, [...ctx.mod, head])) || (items.has(at(ctx.crate, [...ctx.mod, head])) && rest.length)) return joined([lookup(ctx.crate, ctx.mod, segs, depth, insideOf(ctx), ctx.lost), ...taken]);
    const other = crateOf(ctx.path, head) ?? byCrateName.get(head);
    // `use pay::{pay, rate}`: what the function's name does not lead to is the crate's.
    const got = joined(taken);
    if (taken.length && !(rest.length && other !== undefined && (!got || got.external))) return got ?? { external: true, ours: uses.named.get(head).some((u) => !foreign(u, ctx.path)) };
    const brought = stars > 2 ? null : through(uses.globs);
    // A function or a module can be called as a crate is.
    if (other !== undefined) return joined([brought, rest.length ? lookup(other, [], rest, depth) : null]) ?? null;
    // What one `*` begins with can come from another; more in a row are only the same ones over again.
    return brought;
  };
  /** What a path written in the code leads to, for whoever asks from outside; its type is followed the same way. */
  const told = (segs, ctx) => limited(keyOf(segs, ctx, 0), () => resolve(segs, ctx));
  const followed = (hit) => (hit && !hit.external && !hit.unknown ? limited(`type ${each(hit).map((h) => `${h.path} ${h.i}`).join()}`, () => follow(hit)) : hit);
  /** The same for whoever needs a definition: what cannot be told is none. */
  const known = (segs, ctx) => {
    const hit = told(segs, ctx);
    return hit?.unknown ? null : hit;
  };
  const context = (path, symbolOrNull, ref) => {
    const place = placeOf(path);
    const inner = ref?.mod ?? symbolOrNull?.mod ?? [];
    return { path, crate: place.crate, mod: [...place.mod, ...inner], inner, owner: symbolOrNull?.owner ?? ref?.owner, self: symbolOrNull?.owner ? symbolOrNull.self : ref?.self, body: bodies.get(symbolOrNull) };
  };
  return { resolve: known, told, foreign, begins, follow: followed, gaveUp, context, method, each, joined, symbol, turns, reads, lost, alike, builders };
}

// ----------------------------------------------------------------

/**
 * The files a test tool's settings name: those of `jest` in a package.json, a file of the tool's own, and what bun loads first. `roots`:
 * where `<rootDir>` is, when they move it.
 */
function settingsOf(path, text) {
  const out = [];
  const roots = [];
  if (path.endsWith(".toml")) {
    for (const [, said] of String(text ?? "").matchAll(/^[ \t]*preload[ \t]*=[ \t]*(\[[^\]]{0,4000}\]|"[^"\n]*"|'[^'\n]*')/gm)) out.push(...[...said.replace(/#.*$/gm, "").matchAll(/["']([^"'\n]+)["']/g)].map((m) => m[1]));
    return { out, roots };
  }
  const all = relaxed(text);
  const walk = (value) => {
    for (const [key, v] of Object.entries(value && typeof value === "object" ? value : {})) {
      if (key === "rootDir" && typeof v === "string") roots.push(v);
      else if (TEST_SETTING.test(key)) out.push(...[v].flat(2).filter((s) => typeof s === "string"));
      else walk(v);
    }
  };
  for (const part of path.endsWith("package.json") ? [all?.jest, all?.mocha, all?.ava, all?.vitest] : [all]) walk(part);
  return { out, roots };
}

/** Whether a package tells mocha that its test files give their tests: `module.exports = { "adds": function () { … } }`. */
const exportsUi = (path, text) => (/(^|\/)package\.json$/.test(path) ? relaxed(text)?.mocha?.ui === "exports" || /(--ui|-u)[ =]+exports\b/.test(text) : /(^|\/)\.mocharc\.jsonc?$/.test(path) && relaxed(text)?.ui === "exports");

/** Files of settings that take in one another are followed through this many. */
const MOST_SETTINGS = 50;
/** A script that starts others is followed this far. */
const DEEPEST_SCRIPT = 5;
/** Files that hold settings of a test tool, by their name: another one can take them in. */
const CONFIG = /(^|[._-])(config|workspace|preset|mocharc|vitest|jest|vite)([._-]|$)/i;

/** Tools that bring the repository's own names into a file with no import that says so. */
const BRINGS_NAMES = /"(nuxt|@nuxt\/kit|nitropack|nitro|unimport|unplugin-auto-import|wxt)"\s*:/;
/** `bin = [{ name = "cart", path = "tools/cart.rs" }]`, which stands before the first section of a Cargo.toml: [{ kind, name, path }]. */
function inlineTargets(text) {
  const head = text.slice(0, text.search(/^[ \t]*\[/m) >>> 0);
  const said = (one, key) => one.match(new RegExp(`\\b${key}\\s*=\\s*["']([^"']+)["']`))?.[1];
  return [...head.matchAll(/^[ \t]*(bin|example|test|bench)[ \t]*=[ \t]*\[((?:[^[\]]|\[[^[\]]{0,2000}\]){0,20000})\]/gm)].flatMap(([, kind, list]) => [...list.matchAll(/\{([^{}]{0,2000})\}/g)].map(([, one]) => ({ kind, name: said(one, "name"), path: said(one, "path") })));
}
/** The programs of the repository's crates: name -> the files those of that name begin in. An example is one, under `example <name>`. */
function programsOf(manifests, files) {
  const all = new Map();
  const out = { set: (name, p) => !all.get(name)?.includes(p) && push(all, name, p) };
  for (const [path, text] of Object.entries(manifests)) {
    if (!path.endsWith("Cargo.toml")) continue;
    const own = (p) => posix.join(posix.dirname(path), p);
    const parts = text.split(/^\s*(?=\[)/m);
    const said = (part, key) => part?.match(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`, "m"))?.[1];
    const name = said(parts.find((s) => s.startsWith("[package]")), "name");
    if (name && files.has(own("src/main.rs"))) out.set(name, own("src/main.rs"));
    for (const p of files.keys()) {
      const bin = p.startsWith(own("src/bin/")) && p.slice(own("src/bin/").length).match(/^([^/]+?)(?:\.rs|\/main\.rs)$/)?.[1];
      if (bin) out.set(bin, p);
      const shown = p.startsWith(own("examples/")) && p.slice(own("examples/").length).match(/^([^/]+?)(?:\.rs|\/main\.rs)$/)?.[1];
      if (shown) out.set(`example ${shown}`, p);
    }
    for (const x of inlineTargets(text)) if (x.name && x.path && /^(bin|example)$/.test(x.kind)) out.set(x.kind === "bin" ? x.name : `example ${x.name}`, own(x.path));
    for (const s of parts.filter((x) => x.startsWith("[[bin]]"))) if (said(s, "name") && said(s, "path")) out.set(said(s, "name"), own(said(s, "path")));
    for (const s of parts.filter((x) => x.startsWith("[[example]]"))) if (said(s, "name") && said(s, "path")) out.set(`example ${said(s, "name")}`, own(said(s, "path")));
  }
  return all;
}

/** The files among the tests that give their tests to mocha, with a test for each, where the package's settings say so (ODIN-1154). */
function withExported(files, manifests, all) {
  const some = [...files].filter(([, f]) => f.exported);
  if (!some.length) return files;
  // A setting in YAML is not read: it can say so.
  const dirs = [...Object.entries(manifests).filter(([p, text]) => exportsUi(p, text)).map(([p]) => p), ...[...files].filter(([, f]) => f.exportsUi).map(([p]) => p), ...[...all].filter((p) => /(^|\/)(\.mocharc\.ya?ml|test\/mocha\.opts)$/.test(p)).map((p) => p.replace(/test\/mocha\.opts$/, "x"))].map((p) => posix.dirname(p));
  if (!dirs.length) return files;
  const out = new Map(files);
  for (const [p, f] of some) if (dirs.some((dir) => dir === "." || p.startsWith(`${dir}/`))) out.set(p, { ...f, symbols: [...f.symbols, f.exported] });
  return out;
}

/**
 * Every file's symbols with their links: `files` maps a path to what symbols.mjs read; `manifests` maps the path of a Cargo.toml, a
 * package.json and a tsconfig.json to its text; `all` every file of the repository, the reader's and others. Returns
 * { files: path -> { symbols, refs }, counts }. A link is { path, name, kind, sure, line }: its name is "" where it leads to a file's own
 * top level. `cut`: what is reached cannot be told.
 */
export function resolveRepo(files, { manifests = {}, sites, all = new Set() } = {}) {
  files = withExported(files, manifests, all);
  // The languages with a module of their own tell where their references lead themselves (ODIN-1151).
  const linkers = new Map(); // a language -> link(path, sink)
  for (const [lang, own] of Object.entries(LANGUAGES)) {
    const some = new Map([...files].filter(([, f]) => f.lang === lang));
    if (!some.size) continue;
    const told = own.repository(some, { manifests, all });
    linkers.set(lang, told.link);
    files = new Map([...files, ...told.files]);
  }
  const set = new Set(files.keys());
  const where = finder({ manifests, set, all: new Set([...all, ...set]) });
  /** The package a file is in: a file that is no code (`prices.json`) counts for its own as a whole, and is a link from any other. */
  const home = (p) => {
    for (let dir = posix.dirname(p); dir !== "."; dir = posix.dirname(dir)) if (all.has(`${dir}/package.json`)) return dir;
    return "";
  };
  const ix = index(files);
  const js = jsResolver(files, where, ix);
  const crates = cratesOf(manifests);
  const { sight, crateOf } = rustSight(manifests, crates);
  const rust = rustResolver(files, manifests, crates, crateOf);
  const named = new Map([...files].map(([p, f]) => [p, keys(f)]));
  /** Definitions of one name in one place: a type and a value, one for each system, `get` and `set`. Whoever uses the name uses them all. */
  const twins = new Map();
  for (const [p, f] of files) {
    const same = new Map();
    f.symbols.forEach((s, i) => s.kind !== "test" && s.kind !== "suite" && push(same, `${(s.mod ?? []).join("::")} ${s.name}`, i));
    for (const list of same.values()) if (list.length > 1) for (const i of list) twins.set(`${p} ${i}`, list);
  }
  /**
   * What runs before every test of a package: the files its tools' settings name, and those called so. What settings name counts for the
   * packages below, too: a workspace has them once, at its top (ODIN-1154).
   */
  const setups = new Map(); // a package's folder -> the files called so
  const firsts = new Map(); // a folder with settings -> the files they name
  const untold = new Set(); // a folder whose settings name one that cannot be told
  const setup = (s, p, roots = []) => {
    const from = /^<rootDir>/.test(s) || /^\./.test(s) ? ["", ...roots.filter(Boolean).map((r) => r.replace(/^<rootDir>\/?/, ""))] : [""];
    const rest = s.replace(/^<rootDir>\/?/, "./");
    // `environment: "build"` is a word, and no path that leads nowhere.
    return from.filter(() => /\//.test(s) || where(`./${s}`, p)?.path).map((r) => where(r ? `./${posix.join(r, rest)}` : rest.replace(/^(?![./@~#])/, "./"), p)).filter(Boolean);
  };
  const runsFirst = (dir, hits) => {
    if (!hits.some((h) => h.path) && hits.some((h) => h.lost)) untold.add(dir);
    for (const { path: q } of hits) if (q && !firsts.get(dir)?.includes(q)) push(firsts, dir, q);
  };
  for (const [p, text] of Object.entries(manifests)) {
    if (!SETS_TESTS.test(p)) continue;
    const { out: said, roots } = settingsOf(p, text);
    for (const s of said) runsFirst(home(p), setup(s, p, roots));
  }
  /** What the settings in a file, and in those it takes in, name for the folder `dir`. */
  const settled = (p, dir, seen) => {
    if (seen.has(p)) return;
    if (seen.size >= MOST_SETTINGS) return void untold.add(dir);
    seen.add(p);
    const f = files.get(p);
    if (f.untold || (f.roots?.includes(null) && f.setups?.some((s) => /^(<rootDir>|\.)/.test(s.said ?? "")))) untold.add(dir);
    for (const s of f.setups ?? []) {
      if (s.said !== undefined) {
        runsFirst(dir, setup(s.said, p, f.roots));
        continue;
      }
      // A constant of another file: what its own text names.
      const hit = js.local(p, s.from);
      const texts = hit?.i === undefined ? [] : files.get(hit.path).refs.filter((r) => r.from === hit.i && /^(file|script|module)$/.test(r.kind) && r.name);
      for (const r of texts) runsFirst(dir, setup(r.name, hit.path));
      if (s.sure && !texts.length && !hit?.external) untold.add(dir);
    }
    for (const spec of new Set([...f.imports.map((m) => m.spec), ...f.exports.map((e) => e.from).filter(Boolean)])) {
      const q = where(spec, p)?.path;
      if (q && files.get(q)?.lang === "js" && (files.get(q).setups || files.get(q).untold || CONFIG.test(posix.basename(q)))) settled(q, dir, seen);
    }
  };
  for (const [p, f] of files) {
    if (f.lang !== "js") continue;
    if (f.setups || f.untold || CONFIG.test(posix.basename(p))) settled(p, home(p), new Set());
    // `setup.test.ts` is a test of setup.ts, and runs before nothing (ODIN-1168).
    for (const q of [/^(setup[_-]?tests?|(vitest|jest|tests?)[._-]setup)\.[cm]?[jt]sx?$/i.test(posix.basename(p)) || (isTestPath(p) && /^setup\.[cm]?[jt]sx?$/.test(posix.basename(p))) ? p : null]) if (q && !setups.get(home(p))?.includes(q)) push(setups, home(p), q);
  }
  /** The packages a file is in, from its own folder up. */
  const above = (p) => {
    const dirs = [];
    for (let dir = posix.dirname(p); dir !== "."; dir = posix.dirname(dir)) dirs.push(dir);
    return [...dirs, ""];
  };
  const called = new Map(); // a file's last name -> the files called so
  for (const p of files.keys()) push(called, posix.basename(p), p);
  /** Where a path in a file can begin: beside it, in its package, at the top, and in the folder the program is started in. */
  const spots = (name, from, cwd) => [...new Set([...(cwd === undefined ? [] : [posix.join(posix.dirname(from), cwd, name)]), posix.join(posix.dirname(from), name), posix.join(home(from), name), posix.normalize(name)])];
  /** What stands at a path of the repository, as an import finds it: a file, or the source of one that is built. */
  const standing = (p) => (p.startsWith("..") ? null : where(`./${p}`, "x"));
  /**
   * The files a text in the code can name: beside it, from its package or from the top; else those that end so, while they are few. Null
   * where that cannot be told: one of many, and a program built from a source that is not called so (`dist/cli.js` of `src/main.ts`).
   */
  const spelled = (said, from, { runs, node, cwd, open } = {}) => {
    const name = said.replace(/^\/+/, ""); // `${root}/src/cli.js`: what stands before it is not read
    const near = spots(name, from, cwd).filter((p) => files.has(p));
    const tail = name.replace(/^(\.{0,2}\/)+/, "");
    const ends = () => (called.get(posix.basename(name)) ?? []).filter((p) => p === tail || p.endsWith(`/${tail}`));
    // What was built is not in the repository: what it is built from is.
    const made = near.length ? [] : [posix.join(posix.dirname(from), name), posix.join(home(from), name)].map((p) => !p.startsWith("..") && where(`./${p}`, "x")?.path).filter(Boolean);
    // Behind a variable it can stand in any folder, as the name alone of a program does: `join(bin, "cli.js")`.
    const any = said !== name || open || (runs && !name.includes("/"));
    const some = [...new Set(near.length && any && (runs || ends().length <= 3) ? [...near, ...ends()] : near.length ? near : made.length ? made : ends())];
    if (some.length > 3) return runs || (node && open) ? null : []; // One of many: which cannot be told.
    if (!some.length && (runs || node) && spots(name, from, cwd).some((p) => standing(p)?.lost && !standing(p).folder)) return null;
    return some.filter((p) => p !== from);
  };
  // ---- what a file starts by a name (ODIN-1154): a script of a package, a program of one, a folder
  const packs = new Map(); // a package's folder -> its package.json
  for (const [p, text] of Object.entries(manifests)) if (posix.basename(p) === "package.json") packs.set(posix.dirname(p) === "." ? "" : posix.dirname(p), relaxed(text) ?? {});
  const bins = new Map(); // a program's name -> the files the repository's packages give for it
  for (const [dir, json] of packs) {
    const bin = json.bin;
    const several = typeof bin === "string" ? [[posix.basename(String(json.name ?? "")), bin], [String(json.name ?? ""), bin]] : Object.entries(bin && typeof bin === "object" ? bin : {});
    for (const [name, file] of several) if (name && typeof file === "string") push(bins, name, posix.join(dir, file));
  }
  const LOST = { paths: [], cut: true };
  const joinedUp = (several) => ({ paths: [...new Set(several.flatMap((x) => x.paths))], cut: several.some((x) => x.cut) });
  /** A program, a module or a folder that is run, each spot it can stand at: { paths, cut }. */
  const runAt = (places) => {
    if (places.some((p) => plain.has(p))) return LOST;
    const hits = places.map(standing).filter(Boolean);
    const paths = hits.flatMap((h) => (h.path ? [h.path, ...(h.also ?? [])] : []));
    return { paths, cut: !paths.length && hits.some((h) => h.lost) };
  };
  /** What is really started stands somewhere: where nothing does, another word was meant, or it is made as the tests run. */
  const standsSomewhere = (to) => (to.paths.length ? to : LOST);
  const ownBin = (name) => (bins.has(name) ? joinedUp(bins.get(name).map((p) => (files.has(p) ? { paths: [p] } : ((x) => (x.paths.length ? x : LOST))(runAt([p]))))) : null);
  /** What a script of the package in `dir` runs. Null where it has none of that name. */
  const ownScript = (dir, name, depth = 0) => {
    const scripts = packs.get(dir)?.scripts;
    if (typeof scripts?.[name] !== "string") return null;
    if (depth > DEEPEST_SCRIPT) return LOST;
    const from = dir ? `${dir}/package.json` : "package.json";
    return joinedUp([`pre${name}`, name, `post${name}`].filter((n) => typeof scripts[n] === "string").map((n) => {
      const { found, cut, other } = startedBy(scripts[n]);
      if (cut || other || /(^|[\s;&|])cd\s/.test(scripts[n])) return LOST;
      return joinedUp(found.map((x) => {
        if (x.away) return LOST;
        if (x.kind === "npm") return ownScript(dir, x.name, depth + 1) ?? (x.program && ownBin(x.name)) ?? LOST;
        if (x.kind === "bin") return ownBin(x.name) ?? (harmless(x.name) ? { paths: [] } : LOST);
        if (x.kind === "git") return gitCanRun(files) ? LOST : { paths: [] };
        if (x.kind === "script") return standsSomewhere(runAt([posix.join(dir, x.name)]));
        const ran = spelled(x.name, from, { runs: true });
        return ran?.length ? { paths: ran } : LOST;
      }));
    }));
  };
  /** What a reference of the kind npm, bin or script leads to, from the file `path`. */
  const startedAt = (ref, path) => {
    const at = ref.cwd === undefined ? null : posix.join(posix.dirname(path), ref.cwd);
    if (ref.kind === "git" || (ref.kind === "bin" && ref.name === "git")) return !ref.text && (ref.kind === "git" ? gitCanRun(files) : files.get(path).gitEnv) ? LOST : { paths: [] };
    if (ref.kind === "bin") return ownBin(ref.name) ?? (ref.text || harmless(ref.name) ? { paths: [] } : LOST);
    if (ref.kind === "npm") {
      if (ref.away || ref.open || !/^[\w:.@/-]+$/.test(ref.name)) return LOST;
      const dirs = at === null ? [home(path), ""] : [home(posix.join(at, "x"))];
      const some = [...new Set(dirs)].map((dir) => ownScript(dir, ref.name)).filter(Boolean);
      if (some.length) return joinedUp(some);
      return ref.program ? startedAt({ ...ref, kind: "bin" }, path) : ref.text ? { paths: [] } : LOST;
    }
    // `node .` is the folder it is started in, never the one its text stands in.
    const here = /^(\.\/*)+$/.test(ref.name);
    if (ref.open && !ref.name.startsWith("/")) return LOST;
    const to = runAt((here ? (at === null ? [home(path) || ".", "."] : [at]) : spots(ref.name.replace(/^\/+/, ""), path, ref.cwd)).map((p) => posix.normalize(p)));
    return ref.text ? to : standsSomewhere(to);
  };
  /** The files that end so without their ending: `join(cli, "bin/cart")` in a folder the code works out. */
  const endings = (name) => {
    const tail = name.replace(/^(\.{0,2}\/)+/, "");
    if (!bareNames) for (const p of [...files.keys(), ...plain]) push((bareNames ??= new Map()), posix.basename(p).replace(/\.\w+$/, ""), p);
    return (bareNames?.get(posix.basename(tail)) ?? []).filter((p) => ((x) => x === tail || x.endsWith(`/${tail}`))(p.replace(/\.\w+$/, "")));
  };
  let bareNames;
  const programs = programsOf(manifests, files);
  /** The folder of the crate a file is in. */
  const crateDir = (p) => {
    for (let dir = posix.dirname(p); dir !== "."; dir = posix.dirname(dir)) if (manifests[`${dir}/Cargo.toml`] !== undefined) return `${dir}/`;
    return "";
  };
  /** The files whose name says no language: programs, mostly. What they hold is not read. */
  const plain = new Set([...all].filter((p) => !posix.basename(p).includes(".")));
  const brought = new Map(); // a name given to other files -> where, in a repository whose tools bring such names in by themselves
  if (Object.entries(manifests).some(([p, text]) => p.endsWith("package.json") && BRINGS_NAMES.test(text))) {
    const bring = (name, hit) => hit && !hit.external && push(brought, name, hit.namespace ? { all: hit.path } : { path: hit.path, ...(hit.i === undefined ? { top: true } : { i: hit.i }) });
    for (const [path, f] of files) {
      if (f.lang !== "js" || isTestPath(path)) continue;
      f.symbols.forEach((s, i) => !s.owner && s.exported && bring(s.name, { path, i }));
      for (const e of f.exports) if ((e.as ?? e.name) && e.name !== "default" && !e.type) bring(e.as ?? e.name, js.exported(path, e.as ?? e.name));
      for (const n of f.gives ?? []) if (n !== "default") bring(n, js.local(path, n));
      // What a file gives without a name goes by the file's: `composables/use-cart.ts`, `composables/useCart/index.ts`.
      const file = posix.basename(path).replace(/\..*$/, "");
      const name = (file === "index" ? posix.basename(posix.dirname(path)) : file).replace(/[-_](\w)/g, (_, c) => c.toUpperCase());
      if (/^[A-Za-z_$][\w$]*$/.test(name) && (f.gives?.includes("default") || f.symbols.some((s) => s.default) || f.exports.some((e) => e.name === "default"))) bring(name, js.exported(path, "default"));
    }
  }
  const made = new Map(); // a name a macro's call or its body gives -> [{ path, i }] of that macro, or { path, top } of the call
  for (const [path, f] of files) {
    for (const name of new Set(f.made ?? [])) push(made, name, { path, top: true });
    f.symbols.forEach((s, i) => { for (const name of s.makes ?? []) push(made, name, { path, i }); });
  }
  /** The definitions of Rust by their last name, less the methods: `ix.methods` has those. */
  const loose = new Map();
  for (const [path, f] of files) if (f.lang === "rust") f.symbols.forEach((s, i) => !["test", "suite", "macro", "method"].includes(s.kind) && push(loose, bare(s.name), { path, i }));
  const macros = new Map(); // name -> [{ path, i }]
  // Methods a type can have without a definition of its own: of a trait given to a type that is not ours or to every type, or whose
  // body stands in the trait itself.
  const lent = { any: new Set(), own: new Map() }; // own: name -> where the traits themselves hold it
  const given = []; // Methods written for a trait, or run by a builder a macro makes: { path, i, trait, type }.
  for (const [path, f] of files) {
    if (f.lang !== "rust") continue;
    f.symbols.forEach((s, i) => {
      for (const name of [...(s.kind === "macro" ? [s.name] : []), ...(s.macro ? [s.macro] : [])]) push(macros, name, { path, i });
      if (!s.owner) return;
      const word = bare(s.name);
      const ctx = rust.context(path, { mod: s.mod });
      const found = (segs) => {
        const hit = rust.resolve(segs, ctx);
        return hit && !hit.external && TYPES.has(rust.symbol(hit).kind) ? hit : null;
      };
      if (!s.trait) {
        // What the builder a macro makes runs, no call names: `#[builder] fn new`, and `impl CardBuilder` beside a derive on `Card`.
        const type = (s.built || rust.builders.has(s.owner)) && found(s.self ?? [s.owner]);
        if (type) given.push({ path, i, trait: null, type, word });
        return;
      }
      if (s.trait === s.owner) {
        push(lent.own, word, { path, i });
        return void lent.any.add(word);
      }
      const said = f.refs.find((r) => r.kind === "implements" && r.owner === s.owner && r.name === s.trait)?.path ?? [s.trait];
      let [trait, type] = [found(said), found(s.self ?? [s.owner])];
      const missed = rust.gaveUp();
      // Whose it is was not found out in the work a question may take: then it can be anybody's.
      if (missed) trait = type = null;
      if (missed || (trait && !type)) lent.any.add(word);
      given.push({ path, i, trait, type, word });
    });
  }
  const counts = { certain: 0, inferred: 0, guessed: 0, unknown: 0, value: 0, external: 0, undefined_here: 0, local: 0 };
  const out = new Map();

  for (const [path, f] of files) {
    const links = f.symbols.map(() => new Map());
    const unknown = f.symbols.map(() => 0);
    const top = new Map();
    let topUnknown = 0;
    // The names of the calls that cannot be told: each may be any method of that name (ODIN-1137).
    const maybe = f.symbols.map(() => new Set());
    const topMaybe = new Set();
    const locals = new Map();
    for (const l of f.locals) push(locals, `${l.from} ${l.name}`, l);
    const typed = new Map();
    for (const b of f.bindings) push(typed, `${b.from} ${b.name}`, b);
    /** What is written of a name's type: { type } or { expr }. Null where the name stands for several things and they are not all of one type. */
    const bound = (from, name) => {
      const key = `${from} ${name}`;
      if (!told.has(key)) told.set(key, tell(from, name));
      return told.get(key);
    };
    const told = new Map();
    const tell = (from, name) => {
      const all = typed.get(`${from} ${name}`);
      if (!all) return null;
      const places = locals.get(`${from} ${name}`) ?? [];
      const apart = new Set(places.map((l) => l.at).filter((x) => x !== undefined)).size + places.filter((l) => l.at === undefined).length;
      const same = JSON.stringify([all[0].type, all[0].expr]);
      return all.length >= apart && all.every((b) => JSON.stringify([b.type, b.expr]) === same) && !(all.length > 1 && all[0].expr) ? { ...all[0], fixed: all.every((b) => b.fixed) && !locals.has(`${from} ${all[0].type}`) } : null;
    };
    const symbolOf = (i) => (i >= 0 ? f.symbols[i] : null);

    const sym = (hit) => files.get(hit.path).symbols[hit.i];
    const typeNamed = (name, from) => {
      if (f.lang === "rust") {
        const hit = rust.resolve([name].flat(), rust.context(path, symbolOf(from)));
        return hit && !hit.external ? hit : null;
      }
      const hit = js.local(path, name);
      return hit && hit.i !== undefined ? hit : null;
    };
    /**
     * Whether a path that leads to no definition here is surely a library's: a `use` of one says so, or it begins with a name nothing here
     * has. What only was not found is not, as past a limit, in a macro, or made by a derive: then all of that name are possible.
     */
    const proven = (segs, hit) => {
      if (hit) return Boolean(hit.external && !hit.ours && !hit.lacks);
      return segs.length > 1 && rust.foreign({ path: segs }, path) && /^([a-z]|(str|String|Vec|Option|Some|Result|Box|Arc|Rc|HashMap|HashSet|BTreeMap|BTreeSet|Default|Iterator|From|Into|Clone|ToString)$)/.test(segs[0]);
    };
    const PLAIN = /^(str|String|bool|char|[iu](8|16|32|64|128|size)|f32|f64|Value|Uuid|Duration|Instant|PathBuf|Path|Regex|Bytes)$/;
    /** The language's own types: what is called on them is library code. */
    const STD = /^(str|String|Vec|slice|bool|char|[iu](8|16|32|64|128|size)|f32|f64|HashMap|HashSet|BTreeMap|BTreeSet|VecDeque|Option|Result|Value|Uuid|DateTime|Duration|Instant|PathBuf|Path|Regex|Bytes)$/;
    /**
     * A type written in the file `where`, as { hit } in the repository, { std }, or null when it cannot be told. `Guard<`, with a mark behind
     * it, is one that holds others: of a library it can hand on what it holds, so nothing called on it is surely the library's.
     */
    const typeAt = (where, said, owner, holder) => {
      const segs = said === "Self" ? (holder?.self ?? [owner]) : (said?.replace(/<$/, "").split("::") ?? []);
      const name = segs.at(-1);
      // The language's own of these holds no other type: `Path<Card>` is a library's that only has the name.
      if (!name || (said.endsWith("<") && PLAIN.test(name))) return null;
      const hit = rust.follow(rust.told(segs, rust.context(where, holder ?? { owner })));
      if (hit?.unknown || (!hit && rust.begins.has(segs[0])) || (segs.length > 1 && (!hit || hit.external) && !proven(segs, hit))) return null;
      if (hit && !hit.external) return TYPES.has(sym(hit).kind) ? { hit } : null;
      if (STD.test(name)) return { std: true, keeps: name === "Value" ? JSON_KEEPS : ADAPTERS, flat: /^(str|String|Value|Bytes)$/.test(name) };
      // Any other library's type can hold one of ours and hand it on (`Arc`, `Data`, `Zeroizing`): what is called on it is not told.
      return null;
    };
    /** The type several definitions of one name give; null where one of them gives another, or none that can be told. */
    const agreed = (all) => {
      const [a] = all;
      if (all.length < 2 || all.some((x) => !x || Boolean(x.wrapped) !== Boolean(a.wrapped))) return all.length === 1 ? a : null;
      if (all.every((x) => x.hit)) return { ...a, hit: rust.joined(all.map((x) => x.hit)) };
      return all.every((x) => x.std && x.keeps === a.keeps && x.flat === a.flat) ? a : null;
    };
    /**
     * What a return type written `…Result<Card>` is, by its path: true for the language's own and an alias that hands `Card` on as it is, a
     * type of the repository that is only called so, or null when it cannot be told.
     */
    const wraps = (said, from) => {
      const hit = rust.told(said, rust.context(from.path, sym(from)));
      if (hit?.unknown) return null;
      if (!hit || hit.external) return /^(Result|Option)$/.test(said.at(-1)) && (!hit || proven(said, hit)) ? true : null;
      const { kind, alias, same } = sym(hit);
      if (kind !== "type") return TYPES.has(kind) ? { hit } : null;
      return same && /^((std|core|anyhow)::(\w+::)*)?(Result|Option)$/.test(alias) && !hit.also ? true : null;
    };
    /** What a call of a definition gives, by every definition it stands for. */
    const returned = (hit) => {
      if (hit.unsure) return null;
      const all = rust.each(hit).flatMap((h) => [...(twins.get(`${h.path} ${h.i}`) ?? [h.i]).map((i) => ({ path: h.path, i })), ...(rust.alike.get(`${h.path} ${h.i}`) ?? [])]);
      const run = all.filter((h) => /^(function|method)$/.test(sym(h).kind));
      return agreed((run.length ? run : all).map((h) => {
        const { ret, owner } = sym(h);
        const wrap = ret?.wrapped && wraps(ret.wrapped, h);
        if (wrap === null || wrap?.hit) return wrap;
        const type = ret && typeAt(h.path, ret.type, owner, sym(h));
        return type ? { ...type, wrapped: Boolean(wrap) } : null;
      }));
    };
    const PRODUCERS = /^(iter|into_iter|iter_mut|chars|bytes|lines|split|split_whitespace|char_indices|keys|values|to_lowercase|to_uppercase|trim|trim_start|trim_end)$/;
    const ADAPTERS = /^(iter|into_iter|filter|take|skip|rev|cloned|copied|enumerate|peekable|chain|zip|step_by|map|filter_map|flat_map|take_while|skip_while|trim\w*|to_\w+|as_\w+|chars|bytes|lines|split\w*)$/;
    const JSON_KEEPS = /^(as_\w+|get|get_mut|pointer|unwrap|unwrap_or|unwrap_or_default|expect|iter|into_iter|cloned|copied|clone|filter|take|skip|rev|first|last|next|values|keys|chars|split\w*|lines|trim\w*|to_\w+)$/;
    /** What a type is made by, where no definition of ours says what it gives: `String::from(x)`, and `Card::default()` of a derive. */
    const MAKERS = /^(new|default|from|with_capacity|open|connect)$/;
    /** What a Result or an Option gives that is a plain value, and what gives another one that holds the same. */
    const ASKED = /^(is_ok|is_err|is_some|is_none|is_\w+_and)$/;
    const STAYS = /^(map_err|or_else|or|inspect\w*|with_context|context|ok|ok_or|ok_or_else|filter|take|cloned|copied|as_ref|as_mut|as_deref)$/;
    /** The type an expression's steps give, told from what is written: bindings, fields and what functions return. */
    const typeOf = (steps, ref, depth = 0) => {
      const holder = symbolOf(ref.from);
      const owner = holder?.owner;
      const [first, ...rest] = steps;
      let type = null;
      if (first.text) type = { std: true, keeps: ADAPTERS, flat: true };
      else if (first.literal) type = typeAt(path, first.path.join("::"), owner, holder);
      else if (first.call) {
        const hit = rust.resolve(first.path, rust.context(path, holder));
        // A call into a library can give back what it was given (`cmp::max(a, b)`, `runtime.block_on(load())`): only a type made is told.
        const makes = first.path.length === 2 && MAKERS.test(first.path[1]) && !lent.any.has(first.path[1]);
        if (!hit || hit.external || hit.lacks) return makes ? then(typeAt(path, first.path[0], owner, holder), rest) : null;
        type = returned(hit);
        if (!type) return null;
      } else if (first.path.length === 1) {
        const name = first.path[0];
        if (name === "self") type = typeAt(path, "Self", owner, holder);
        else {
          const written = bound(ref.from, name);
          if (written?.type) type = typeAt(path, written.type, owner, holder);
          else if (written?.expr && depth < 4) {
            const told = then(typeOf(written.expr, ref, depth + 1), rest);
            if (told) return told;
          }
        }
      }
      if (!type) {
        // An iterator or a piece of text made by a method no definition here has: the adapters on it are the library's.
        const at = rest.findIndex((s) => s.call && PRODUCERS.test(s.name) && !ix.methods.rust.has(s.name));
        return at >= 0 ? then({ std: true, keeps: ADAPTERS }, rest.slice(at + 1)) : null;
      }
      return then(type, rest);
    };
    /** The fields, method calls and `?` that follow a value of a known type. */
    const then = (start, rest) => {
      let type = start;
      for (const step of rest) {
        if (!type) return null;
        if (step.awaited) {
          if (type.std) return null;
          continue;
        }
        if (step.index) {
          // A part of a text is text, and of JSON is JSON; what a list or a map holds is not told by its own type.
          if (!type.flat) return null;
          continue;
        }
        // One of our traits can lend a method of this name to a type of the language: `"x".to_card()`.
        if (step.call && (type.std || type.wrapped) && lent.any.has(step.name)) return null;
        // What an Option holds comes out of it: only of JSON is that told.
        if (step.try && type.std && !type.wrapped && type.keeps !== JSON_KEEPS) return null;
        if (step.try || ((step.name === "unwrap" || step.name === "expect") && type.wrapped)) {
          type = { ...type, wrapped: false };
          continue;
        }
        // Still wrapped: what is called now is the Result's or the Option's own.
        if (type.wrapped) {
          if (STAYS.test(step.name)) continue;
          if (!ASKED.test(step.name)) return null;
          type = { std: true };
          continue;
        }
        if (type.std) {
          if (step.call && type.keeps?.test(step.name)) continue;
          return step.name === "clone" || step.name === "to_string" || step.name === "as_str" ? type : null;
        }
        if (step.name === "clone") continue;
        if (step.call) {
          const m = methodOf(type.hit, step.name);
          type = m && returned(m);
        } else {
          type = agreed(rust.each(type.hit).map((h) => {
            const named = files.get(h.path).fields[`${sym(h).name}.${step.name}`];
            return named ? typeAt(h.path, named, sym(h).name, sym(h)) : null;
          }));
        }
      }
      return type;
    };
    const methodOf = (type, name, seen = new Set()) => {
      if (f.lang === "rust") {
        const hit = rust.method(type, name);
        return hit && !hit.unsure ? hit : null;
      }
      const s = sym(type);
      const key = `${type.path} ${type.i}`;
      if (seen.has(key)) return null;
      seen.add(key);
      const i = ix.byName.get(type.path).get(`${s.name}.${name}`);
      if (i !== undefined) return { path: type.path, i };
      // Then in what it extends.
      for (const x of files.get(type.path).refs) {
        if (x.from !== type.i || x.kind !== "extends") continue;
        const parent = js.parent(type.path, x);
        const hit = parent && parent.i !== undefined ? methodOf(parent, name, seen) : null;
        if (hit) return hit;
      }
      return null;
    };
    /** A definition a local name hides, or does not: a local one counts for the whole function it is in, not for its block. */
    const ours = (hit) => (hit?.namespace && f.lang === "js" ? { local: true, all: hit.path } : hit && !hit.external && !hit.namespace && (hit.i !== undefined || hit.top) ? { ...hit, sure: "guessed" } : null);
    /** The folders a method of this name can stand in for whoever stands at `from`, where the language tells: Rust. */
    const canSee = (from) => {
      const s = symbolOf(from);
      return sight(path, s?.kind === "test" || Boolean(s?.mod?.some((m) => /test/i.test(m))));
    };
    /** A method call whose receiver's type is not known: one method of that name in the repository is a guess. */
    const byNameOnly = (name, from) => {
      const every = ix.methods[f.lang].get(name) ?? [];
      const see = f.lang === "rust" && every.length && canSee(from);
      const all = see ? every.filter((m) => see(m.path)) : every;
      // No definition of this name anywhere in the repository: a library's, counted as its own class.
      if (!all.length) return { external: true, none: true };
      // Only a name of more than one word is distinctive enough: graded on two repositories, a single word led elsewhere (`header`, `post`).
      if (all.length === 1 && !COMMON.has(name) && /_|[a-z][A-Z]/.test(name)) return { ...all[0], sure: "guessed" };
      return null;
    };

    /**
     * A method called on something whose type is written down. A class is what it says. An interface, a type of another name, one that holds
     * another (`Readonly<Cart>`) and one of a package are fitted by any class of the repository: only the language's own are surely none.
     */
    const onType = (type, name, from) => {
      const t = typeNamed(type, from);
      const hit = t && sym(t).kind === "class" && methodOf(t, name);
      if (hit) return { ...hit, sure: "inferred" };
      return !t && BUILT_IN.test(type) && !js.local(path, type) ? { external: true } : byNameOnly(name);
    };

    const orOthers = (hit, others) => hit && { ...hit, others };
    const find = (ref) => {
      const from = ref.from;
      const holder = symbolOf(from);
      const mine = (name) => locals.get(`${from} ${name}`) ?? locals.get(`-1 ${name}`);
      if (f.lang === "rust") {
        const ctx = rust.context(path, holder, ref);
        if (ref.member) {
          if (ref.receiver === "self" && holder?.owner) {
            const type = typeNamed(holder.self ?? holder.owner, from);
            const hit = type && methodOf(type, ref.name);
            if (hit) return { ...hit, sure: "certain" };
          }
          const type = ref.on && typeOf(ref.on, ref);
          if (type?.std || type?.wrapped) return lent.any.has(ref.name) ? null : { external: true };
          if (type?.hit) {
            // It has none of that name: what it stands for (`Deref`), a trait or a macro gave it one.
            const hit = methodOf(type.hit, ref.name);
            return hit ? { ...hit, sure: "inferred" } : lent.any.has(ref.name) ? null : byNameOnly(ref.name, from);
          }
          return byNameOnly(ref.name, from);
        }
        const segs = ref.path ?? [ref.name];
        // Behind a type written out (`Buf::<4>::SIZE`): what is called is counted with the calls; what is only used can be any of that name.
        if (segs[0] === "?") return ref.kind === "call" ? null : { open: true, external: true };
        // A name a macro is given: whoever gives it says which.
        if (/^\$(?!crate$)/.test(ref.name)) return { local: true };
        const local = segs.length === 1 ? mine(segs[0]) : null;
        const hit = rust.told(segs, ctx);
        if (hit?.unknown) return { open: true, external: true };
        // Two types of one name in the crate, and which one a method stands for is not told: it can be any of them, or a trait's own.
        if (hit?.unsure) return { made: [...rust.each(hit), ...(lent.own.get(ref.name) ?? [])] };
        // One a macro of the repository makes: no definition of it is written, so it stands for all the macro is given, or for the macro.
        if ((!hit || hit.external) && !(segs.length === 1 && mine(segs[0])) && made.has(ref.name)) return { open: !proven(segs, hit), made: made.get(ref.name) };
        // `Card::fee`, `Self::fee`, `T::fee` with no such method written for it: a trait's own body may be what runs.
        if ((!hit || hit.lacks) && segs.length > 1 && /^[A-Z]/.test(segs.at(-2)) && lent.own.has(ref.name)) return { open: true, made: lent.own.get(ref.name) };
        // A call of a parameter or a variable runs whatever was put there. The name may be a local one in another block only, so a
        // definition called the same is linked, too.
        if (local && !(ref.kind === "call" && !local.some((l) => l.fn || l.param))) return ours(hit) ?? (ref.kind === "call" && !local.some((l) => l.fn) ? { value: true } : { local: true });
        // `u32::make()` and `Client::make()` of a library's type can be of a trait of ours.
        if (!hit || hit.external) return { open: !proven(segs, hit) || (segs.length > 1 && lent.any.has(ref.name)), ...(local ? { value: true } : { external: true }) };
        return { ...hit, sure: "certain" };
      }
      if (ref.member) {
        const parts = ref.receiver.split(".");
        const owner = holder?.owner ?? (holder?.kind === "class" ? holder.name : null);
        if (parts[0] === "super" && parts.length === 1) {
          const cls = ix.byName.get(path).get(owner);
          const parents = f.refs.filter((x) => x.kind === "extends" && x.from === cls);
          const all = parents.map((x) => js.parent(path, x));
          for (const p of all) {
            const hit = p?.i !== undefined && !p.external && methodOf(p, ref.name);
            if (hit) return { ...hit, sure: "certain" };
          }
          // What it extends has none, or is a library's; one made while running (`extends mixed(Base)`) can be any.
          return all.length && all.every((p) => p && (p.external || p.i !== undefined)) ? { external: true } : byNameOnly(ref.name);
        }
        if (parts[0] === "this" && owner) {
          const cls = ix.byName.get(path).get(owner);
          if (parts.length === 1 && cls !== undefined) {
            const hit = methodOf({ path, i: cls }, ref.name);
            return hit ? { ...hit, sure: "certain" } : byNameOnly(ref.name);
          }
          if (parts.length === 2) {
            const type = f.fields[`${owner}.${parts[1]}`];
            if (type) return orOthers(onType(type, ref.name, from), true);
          }
          return byNameOnly(ref.name);
        }
        const head = parts[0];
        const said = parts.length === 1 ? (mine(head) ? bound(from, head) : bound(-1, head)) : null;
        // `let s = new A(); s = new B()`, or a stand-in given for an `A`: whichever has the method can be meant, too.
        if (said?.type) return orOthers(onType(said.type, ref.name, from), !said.fixed);
        if (head !== "?" && !mine(head)) {
          const base = js.local(path, head);
          if (base?.external) return base;
          if (base?.namespace) {
            const { hit, left } = js.through(base, [...parts.slice(1), ref.name]);
            if (hit?.namespace) return { local: true, all: hit.path };
            if (hit && !hit.external && !left.length) return { ...hit, sure: "certain" };
            const own = left.length === 1 && hit?.i !== undefined && sym(hit).kind === "class" && methodOf(hit, ref.name);
            return own ? { ...own, sure: "certain" } : hit?.external ? hit : byNameOnly(ref.name);
          }
          if (base && base.i !== undefined && parts.length === 1 && sym(base).kind === "class") {
            const hit = methodOf(base, ref.name);
            if (hit) return { ...hit, sure: "certain" };
          }
          if (!base && /^(console|Math|JSON|Object|Array|Promise|Number|String|Date|process|window|document|localStorage|navigator|Buffer|Reflect|Symbol|Intl)$/.test(head)) return { external: true };
        }
        return byNameOnly(ref.name);
      }
      const own = mine(ref.name);
      let hit = ref.receiver ? js.parent(path, ref) : js.local(path, ref.name);
      const given = !hit ? brought.get(ref.name) : undefined;
      if (given) hit = given[0].all ? { local: true, all: given[0].all } : { ...given[0], also: given.slice(1).filter((x) => !x.all), sure: "guessed" };
      if (given && (!own || given[0].all)) return hit;
      if (own && !(holder && holder.name === ref.name)) return ours(hit) ?? (!own.some((l) => l.fn) && (ref.kind === "call" || ref.kind === "new") ? { value: true } : { local: true });
      if (!hit) return { external: true };
      if (hit.external) return hit;
      // A module handed on as one value (`run(api)`): whoever gets it may use all of it.
      if (hit.namespace) return { local: true, all: hit.path };
      return hit.i === undefined && !hit.top ? { local: true } : { ...hit, sure: "certain" };
    };

    const put = (from, hit, kind, line) => {
      for (const other of hit.also ?? []) put(from, { ...other, sure: hit.sure }, kind, line);
      for (const i of (!hit.top && twins.get(`${hit.path} ${hit.i}`)) || [hit.i]) if (hit.path !== path || i !== from || hit.top) putOne(from, { ...hit, i }, kind, line);
      for (const other of (!hit.top && rust.alike.get(`${hit.path} ${hit.i}`)) || []) if (other.path !== path || other.i !== from) putOne(from, { ...hit, ...other }, kind, line);
    };
    const putOne = (from, hit, kind, line) => {
      const to = { path: hit.path, name: hit.top ? "" : named.get(hit.path)[hit.i], kind, sure: hit.sure ?? "certain", line };
      const held = from >= 0 ? links[from] : top;
      const key = `${to.path} ${to.name}`;
      const known = held.get(key);
      const rank = { certain: 3, inferred: 2, guessed: 1 };
      if (!known || rank[to.sure] > rank[known.sure] || (known.kind === "uses" && kind !== "uses")) held.set(key, to);
    };
    /** What `api.get()` and `config.port` begin with, where that is a definition of the repository: it is used, whatever comes of the rest. */
    const headOf = (ref) => {
      if (f.lang !== "js" || !ref.member) return null;
      const [head, ...next] = ref.receiver.split(".");
      if (head === "?" || head === "this") return null;
      const base = js.local(path, head);
      const [first, ...also] = (!base && !locals.has(`${ref.from} ${head}`) && brought.get(head)) || [];
      if (first && !first.all) return { ...first, also: also.filter((x) => !x.all), sure: "guessed" };
      const { hit } = js.through(first ? { path: first.all, namespace: true } : base, [...next, ref.name]);
      // A local name counts for the whole function it is in: beside it the definition may still be meant.
      return hit?.i === undefined && !hit?.top ? null : { ...hit, sure: locals.has(`${ref.from} ${head}`) ? "guessed" : "certain" };
    };
    /** Every definition of a name whoever stands at `from` can reach is possible: linked, or named in `maybe` where many types have it. */
    const anyOf = (from, name, line, inside = true) => {
      const see = canSee(from);
      let some = false;
      for (const m of loose.get(name) ?? []) {
        if (!see(m.path) || (m.path === path && m.i === from) || (!inside && sym(m).owner)) continue;
        some = true;
        put(from, { ...m, sure: "guessed" }, "uses", line);
      }
      for (const m of inside ? (ix.methods.rust.get(name) ?? []) : []) {
        const place = see(m.path);
        if (!place) continue;
        some = true;
        (from >= 0 ? maybe[from] : topMaybe).add(`.${name}@${place}`);
      }
      return some;
    };
    /** Everything a module gives: its definitions, what its own top level does, and what it hands on from other modules. */
    const whole = (from, target, line) => {
      const seen = new Set([path]);
      const next = [target];
      for (let at; (at = next.pop()) !== undefined; ) {
        if (seen.has(at)) continue;
        seen.add(at);
        put(from, { path: at, top: true }, "uses", line);
        const m = files.get(at);
        m?.symbols.forEach((s, i) => !s.owner && !["test", "suite"].includes(s.kind) && put(from, { path: at, i }, "uses", line));
        for (const e of m?.lang === "js" ? m.exports : []) {
          if (e.type) continue;
          const to = e.from && js.file(e.from, at);
          const hit = e.from ? to && (e.star || e.as ? { path: to, namespace: true } : js.exported(to, e.local)) : js.local(at, e.local);
          if (hit?.namespace) next.push(hit.path);
          else if (hit && !hit.external && hit.path !== path) put(from, hit, "uses", line);
        }
      }
    };
    const cut = new Set();
    /** A module taken in: what it does while loading is done, whatever is used of it. Returns its path when it was read. */
    const load = (from, spec, line, address = false) => {
      const to = where(spec, path);
      if (to?.path && to.path !== path) put(from, { path: to.path, top: true }, "uses", line);
      // Another file for another condition (`browser`, `node`): which one runs is the tool's choice.
      for (const p of to?.also ?? []) whole(from, p, line);
      // One of our own that leads nowhere, and a component whose inside is not read: what they reach is not known.
      if ((to?.lost && !(address && to.folder)) || (to?.other && UNREAD.test(to.other))) cut.add(from);
      if (to?.other && home(to.other) !== home(path)) put(from, { path: to.other, top: true }, "uses", line);
      return to?.path;
    };
    // A type is gone once built: taking one in loads nothing.
    if (f.lang === "js") for (const m of [...f.imports.map((i) => ({ ...i, from: i.spec })), ...f.exports]) if (m.from && !m.type) load(-1, m.from, m.line);
    const linker = linkers.get(f.lang);
    const held = linker ? [] : f.refs;
    if (linker) {
      const maybeOf = (from) => (from >= 0 ? maybe[from] : topMaybe);
      linker(path, {
        put,
        maybe: (from, name) => maybeOf(from).add(name),
        cut: (from) => cut.add(from),
        count(what, from) {
          counts[what] += 1;
          if (what !== "unknown") return;
          if (from >= 0) unknown[from] += 1;
          else topUnknown += 1;
        },
        spelled,
        all,
        read: files,
      });
    }
    if (f.lang === "js" && f.symbols.some((s) => s.kind === "test")) {
      const over = above(path);
      if (over.some((dir) => untold.has(dir))) cut.add(-1);
      for (const p of new Set([...(setups.get(home(path)) ?? []), ...over.flatMap((dir) => firsts.get(dir) ?? [])])) if (p !== path) put(-1, { path: p, top: true }, "uses", 1);
    }

    const rounds = f.lang === "rust" ? rust.turns(path) : 1;
    if (f.lang === "rust" && rust.lost.has(path)) cut.add(-1);
    /** Who asked something that was given up reaches what nobody knows. */
    let asker = -1;
    const settle = (next) => {
      if (rust.gaveUp()) cut.add(asker);
      asker = next;
    };
    for (const [round, ref] of Array.from({ length: rounds }, (_, n) => held.map((x) => [n, x])).flat()) {
      if (f.lang === "rust") settle(ref.from);
      if (f.lang === "rust") rust.reads(path, round);
      if (ref.loose && !ix.methods.js.has(ref.name) && !brought.has(ref.receiver.split(".")[0])) continue;
      if (ref.free && !brought.has(ref.name)) continue;
      if (ref.kind === "module") {
        const target = ref.name ? load(ref.from, ref.name, ref.line, ref.address) : cut.add(ref.from) && null;
        if (target) whole(ref.from, target, ref.line);
        continue;
      }
      if (ref.kind === "file") {
        const named = spelled(ref.name, path, ref);
        if (!named) cut.add(ref.from);
        for (const p of named ?? []) whole(ref.from, p, ref.line);
        continue;
      }
      if (ref.kind === "program") {
        const own = crateDir(path);
        const called = programs.get(ref.name) ?? [];
        const near = called.filter((p) => crateDir(p) === own);
        const run = ["", "*"].includes(ref.name) ? [...programs.values()].flat().filter((p) => ref.name || crateDir(p) === own) : near.length ? near : called;
        for (const p of run) whole(ref.from, p, ref.line);
        if (ref.name === "?" || (!ref.name && !run.length) || (ref.name === "git?" && gitCanRun(files))) cut.add(ref.from);
        continue;
      }
      if (ref.kind === "started") {
        // A constant of another file: what that names is linked through it, when it says a file.
        const to = js.local(path, ref.name);
        const said = to?.i === undefined ? [] : files.get(to.path).refs.filter((r) => r.from === to.i);
        const told = said.filter((r) => (r.kind === "file" && spelled(r.name, to.path, { ...r, runs: true })) || (r.kind === "script" && !standsSomewhere(runAt(spots(r.name, to.path))).cut) || (r.kind === "module" && r.name));
        if (!to?.external && (!told.length || said.some((r) => (r.kind === "file" && !spelled(r.name, to.path, { ...r, runs: true })) || (r.kind === "module" && !r.name)))) cut.add(ref.from);
        continue;
      }
      if (ref.kind === "npm" || ref.kind === "bin" || ref.kind === "git" || (ref.kind === "script" && ref.node)) {
        const to = startedAt(ref, path);
        if (to.cut) cut.add(ref.from);
        for (const p of to.paths) if (p !== path) whole(ref.from, p, ref.line);
        continue;
      }
      if (ref.kind === "script" && ref.open && ref.name.includes("/")) {
        const several = endings(ref.name).filter((p) => p !== path);
        if (several.some((p) => plain.has(p)) || (several.length > 3 && ref.module)) cut.add(ref.from);
        else if (several.length <= 3) for (const p of several) whole(ref.from, p, ref.line);
      }
      if (ref.kind === "script") {
        const near = [...new Set([posix.join(posix.dirname(path), ref.name), posix.join(home(path), ref.name), posix.join(ref.name)])];
        if (near.some((p) => plain.has(p))) cut.add(ref.from);
        else if (ref.module) for (const p of near) {
          const to = !p.startsWith("..") && where(`./${p.replace(/^\/+/, "")}`, "x");
          if (to?.path && to.path !== path) whole(ref.from, to.path, ref.line);
        }
        continue;
      }
      if (ref.kind === "computed") {
        // `this[name]()`: any method of the class, where that is known. What else is asked so hides behind what it stands on.
        const owner = symbolOf(ref.from)?.owner;
        const type = ref.receiver === "this" ? owner : (locals.has(`${ref.from} ${ref.receiver}`) ? bound(ref.from, ref.receiver) : bound(-1, ref.receiver))?.type;
        const t = type && typeNamed(type, ref.from);
        if (t && sym(t).kind === "class") files.get(t.path).symbols.forEach((s, i) => s.kind === "method" && s.owner === sym(t).name && put(ref.from, { path: t.path, i, sure: "inferred" }, "calls", ref.line));
        continue;
      }
      if (ref.kind === "macro") {
        // Which of several of one name is meant depends on the order of the text: all of them are.
        const all = macros.get(ref.name) ?? [];
        const near = all.filter((m) => m.path === path);
        const meant = near.length ? near : all;
        for (const m of meant) if (m.path !== path || m.i !== ref.from) put(ref.from, m, "uses", ref.line);
        // `m!(fee)` where the macro writes `crate::card::$f()`.
        if (meant.some((m) => files.get(m.path).symbols[m.i].hands)) for (const name of ref.given ?? []) anyOf(ref.from, name, ref.line);
        continue;
      }
      const head = headOf(ref);
      if (head && !(head.path === path && (head.top || head.i === ref.from))) put(ref.from, head, "uses", ref.line);
      let hit;
      if (f.lang === "rust" && (ref.kind === "implements" || ref.kind === "extends")) {
        const found = rust.resolve(ref.path ?? [ref.name], rust.context(path, symbolOf(ref.from), ref));
        hit = !found || found.external ? { external: true } : { ...found, sure: "certain" };
      } else hit = find(ref);
      if (hit?.others && f.lang === "js" && ix.methods.js.get(ref.name)?.length > (hit.external ? 0 : 1)) (ref.from >= 0 ? maybe[ref.from] : topMaybe).add(`.${ref.name}`);
      if (hit?.open) {
        const segs = ref.path ?? [ref.name];
        // Whoever asked something that was given up is picked for any change: links add nothing to it.
        if (rust.gaveUp()) cut.add(ref.from);
        const some = !cut.has(ref.from) && anyOf(ref.from, ref.name, ref.line, segs.length > 1);
        if (some && !hit.made) {
          if (ref.kind === "call" && !round) {
            counts.unknown += 1;
            if (ref.from >= 0) unknown[ref.from] += 1;
            else topUnknown += 1;
          }
          continue;
        }
      }
      if (hit?.made) {
        const see = canSee(ref.from);
        for (const m of hit.made) if (see(m.path) && !(m.path === path && (m.top || m.i === ref.from))) put(ref.from, { ...m, sure: "guessed" }, "uses", ref.line);
        continue;
      }
      // `impl Trait for Type` hangs on the type's own definition when it is in this file.
      let from = ref.from;
      if (from < 0 && ref.kind === "implements" && ref.owner && !ref.self) from = ix.byName.get(path).get(ref.owner) ?? -1;
      // A variant of an enum is a use of the enum.
      const kind = hit?.variant ? "uses" : ref.kind === "call" || ref.kind === "new" ? "calls" : ref.kind === "use" ? "uses" : ref.kind;
      // Each place in the code and what was made of it, for grading against a compiler (tools/grade-links.mjs).
      if (sites) {
        const s = hit && !hit.external && !hit.local && hit.i !== undefined ? files.get(hit.path).symbols[hit.i] : null;
        sites.push({ path, line: ref.line, off: ref.off, name: ref.name, kind, class: !hit ? "unknown" : hit.value ? "value" : s ? (hit.sure ?? "certain") : hit.local ? "local" : "external", ...(s ? { to: { path: hit.path, line: s.line, end: s.end } } : {}) });
      }
      if (!hit || hit.value) {
        // Read and not called: a getter runs, a method is handed on. Which one is not told, so each of that name may be meant.
        if (!hit && kind === "uses" && ref.member && f.lang === "js" && ix.methods.js.has(ref.name)) (from >= 0 ? maybe[from] : topMaybe).add(`.${ref.name}`);
        // A call that cannot be told is counted, never dropped; one of a value (a callback) is counted apart.
        if (kind !== "calls") continue;
        // What a value holds is a function somebody named, and whoever named it is linked to it: such a call hides nothing.
        if (hit) {
          counts.value += 1;
          continue;
        }
        // `.name`: a call on something can only run what stands inside something, never a function of its own.
        // In Rust with the folders such a thing can stand in, `.name@crates/pay/src`: a crate runs nothing it is not built with.
        const see = f.lang === "rust" && canSee(from);
        const places = see && [...new Set((ix.methods.rust.get(ref.name) ?? []).map((m) => see(m.path)).filter(Boolean))].sort();
        if (places && !places.length) {
          counts.external += 1;
          continue;
        }
        for (const name of places ? places.map((p) => `.${ref.name}@${p}`) : [`.${ref.name}`]) (from >= 0 ? maybe[from] : topMaybe).add(name);
        // In another crate the same call again, not one more.
        if (round) continue;
        counts.unknown += 1;
        if (from >= 0) unknown[from] += 1;
        else topUnknown += 1;
        continue;
      }
      if (hit.top && hit.path !== path) put(from, hit, "uses", ref.line);
      if (hit.all) whole(from, hit.all, ref.line);
      if (hit.external || hit.local || hit.i === undefined) {
        if (kind === "calls") counts[hit.local ? "local" : hit.none ? "undefined_here" : "external"] += 1;
        continue;
      }
      if (hit.path === path && hit.i === from) continue;
      put(from, hit, kind, ref.line);
      // Making one runs its constructor, its own or the one it takes over.
      const made = f.lang === "js" && kind === "calls" && sym(hit).kind === "class" && methodOf(hit, "constructor");
      if (made && !(made.path === path && made.i === from)) put(from, { ...made, sure: "certain" }, "calls", ref.line);
    }
    if (f.lang === "rust") settle(-1);
    // A class of JavaScript: the language, the browser and frameworks make one and run its methods with no call here that says so
    // (`<Cart />`, `controllers: [CartController]`, `new kinds[kind]()`). Whoever uses the class uses all of them.
    if (f.lang === "js") f.symbols.forEach((s, i) => {
      const cls = s.kind === "method" ? ix.byName.get(path).get(s.owner) : undefined;
      if (cls !== undefined) put(cls, { path, i }, "uses", s.line);
    });
    for (const m of [...links, top]) for (const l of m.values()) counts[l.sure] += 1;
    out.set(path, {
      symbols: f.symbols.map((s, i) => ({ ...s, name: named.get(path)[i], links: [...links[i].values()], unknown: unknown[i], maybe: [...maybe[i]], ...(cut.has(i) ? { cut: true } : {}) })),
      refs: [...top.values()],
      ...(cut.has(-1) ? { cut: true } : {}),
      unknown: topUnknown,
      maybe: [...topMaybe],
    });
  }
  // `{}`, `+`, `?`, `for` and `Default::default()` run a method no call names: whoever uses the type uses what it was given, and a call of
  // the trait's own method may run any of them. Given to a type that is not ours, a method belongs to its trait, else to its file.
  for (const { path, i, trait, type, word } of given) {
    const to = { path, name: named.get(path)[i], kind: "uses", sure: "certain", line: files.get(path).symbols[i].line };
    const users = [type ?? trait, trait && rust.method(trait, word)].filter(Boolean).flatMap(rust.each).map((d) => out.get(d.path).symbols[d.i].links);
    for (const held of users.length ? users : [out.get(path).refs]) {
      if (held.some((l) => l.path === to.path && l.name === to.name)) continue;
      held.push(to);
      counts.certain += 1;
    }
  }
  return { files: out, counts };
}
