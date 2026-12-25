/**
 * Who each call and use in a repository stands for (ODIN-1039). Every link says how sure it is: certain, the name leads to one
 * definition through the file, its imports or its module path; inferred, the receiver's type is written in the code; guessed, only one
 * method in the repository has that name. A call that cannot be told is counted as unknown; a call into a package or the language's own
 * library is external and is no link. Pure functions over what symbols.mjs read. Standard library only.
 */
import { posix } from "node:path";
import { resolveJs, resolvePy } from "./extract.mjs";

/** Names the languages' own libraries give to so much that a repository's one method of that name proves nothing. */
const COMMON = new Set(
  "new len is_empty get set insert push pop iter map filter clone to_string from into default fmt eq hash next send json as_str unwrap expect ok err collect contains remove extend join split parse build bind fetch_one fetch_all execute start run add delete update create list find read write close open then catch finally forEach reduce some every includes slice splice indexOf sort reverse keys values entries has toString trim replace match test exec resolve reject apply call on emit log error warn info debug text status body name id items append extend format count first last lock take any all flatten chain zip enumerate min max sum".split(
    " ",
  ),
);

const TYPES = new Set(["class", "interface", "type", "enum", "struct", "trait"]);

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
  const methods = { js: new Map(), rust: new Map(), python: new Map() };
  for (const [path, f] of files) {
    const names = new Map();
    f.symbols.forEach((s, i) => {
      if (s.kind === "test" || s.kind === "suite") return;
      if (!names.has(s.name)) names.set(s.name, i);
      if (s.kind === "method") push(methods[f.lang], bare(s.name), { path, i });
    });
    byName.set(path, names);
  }
  return { byName, methods };
}

// ---------------------------------------------------------------- TypeScript and JavaScript

function jsResolver(files, set, ix) {
  const file = (spec, from) => {
    const direct = resolveJs(spec, from, set);
    if (direct || !/^[@~]\//.test(spec)) return direct;
    // An alias in a package that is not at the repository's root: the nearest folder above the file that holds it.
    for (let dir = posix.dirname(from); dir && dir !== "."; dir = posix.dirname(dir)) {
      for (const base of [`${dir}/src/${spec.slice(2)}`, `${dir}/${spec.slice(2)}`]) {
        const hit = resolveJs(`./${posix.relative(posix.dirname(from), base)}`, from, set);
        if (hit) return hit;
      }
    }
    return null;
  };
  const exported = (path, name, seen = new Set()) => {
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
      const hit = target && exported(target, name, seen);
      if (hit) return hit;
    }
    return null;
  };
  /** What a name at a file's top level stands for: its own definition or what it imported. `external` for a package. */
  const local = (path, name, seen = new Set()) => {
    const own = ix.byName.get(path)?.get(name);
    if (own !== undefined) return { path, i: own };
    for (const imp of files.get(path)?.imports ?? []) {
      const named = imp.names.find((n) => n.local === name);
      if (!named && imp.default !== name && imp.star !== name) continue;
      const target = file(imp.spec, path);
      if (!target) return { external: true };
      if (imp.star === name) return { path: target, namespace: true };
      return exported(target, named ? named.imported : "default", seen) ?? { external: true };
    }
    return null;
  };
  return { local, exported };
}

// ---------------------------------------------------------------- Rust

/** The repository's crates: { dir, name }, from its Cargo.toml files. */
export function cratesOf(manifests) {
  const out = [];
  for (const [path, text] of Object.entries(manifests)) {
    if (!path.endsWith("Cargo.toml")) continue;
    const section = (head) => text.split(/^\s*\[/m).find((s) => s.startsWith(`${head}]`)) ?? "";
    const name = section("lib").match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1] ?? section("package").match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1];
    if (name) out.push({ dir: posix.dirname(path) === "." ? "" : posix.dirname(path), name: name.replace(/-/g, "_") });
  }
  return out;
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

function rustResolver(files, crates) {
  const items = new Map(); // crate|a::b::name -> { path, i }
  const mods = new Map(); // crate|a::b -> [{ path, mod }]
  const places = new Map();
  const typeMethods = new Map(); // crate|Type|method -> [{ path, i }]
  const byCrateName = new Map(crates.map((c) => [c.name, c.dir]));
  const at = (crate, parts) => `${crate}|${parts.join("::")}`;
  for (const [path, f] of files) {
    if (f.lang !== "rust") continue;
    const place = rustPlace(path, crates);
    places.set(path, place);
    push(mods, at(place.crate, place.mod), { path, mod: [] });
    for (const m of f.mods) if (m.inline) push(mods, at(place.crate, [...place.mod, ...m.mod, m.name]), { path, mod: [...m.mod, m.name] });
    f.symbols.forEach((s, i) => {
      if (s.kind === "test") return;
      if (s.owner) push(typeMethods, `${place.crate}|${s.owner}|${bare(s.name)}`, { path, i });
      else if (!items.has(at(place.crate, [...place.mod, ...s.mod, s.name]))) items.set(at(place.crate, [...place.mod, ...s.mod, s.name]), { path, i });
    });
  }
  const symbol = (hit) => files.get(hit.path).symbols[hit.i];
  /** The types of one name in a crate: two of them make a method found by name alone anybody's. */
  const namesakes = new Map();
  for (const [path, f] of files) {
    if (f.lang === "rust") for (const s of f.symbols) if (TYPES.has(s.kind) && !s.owner) push(namesakes, `${places.get(path).crate}|${s.name}`, path);
  }
  /** A type's method: the one written in the type's own file, else the only one there is for a type whose name is the only one. */
  const method = (type, name) => {
    const crate = places.get(type.path).crate;
    const all = typeMethods.get(`${crate}|${symbol(type).name}|${name}`) ?? [];
    const near = all.filter((m) => m.path === type.path);
    if (near.length) return near.length === 1 ? near[0] : undefined;
    return all.length === 1 && (namesakes.get(`${crate}|${symbol(type).name}`)?.length ?? 0) <= 1 ? all[0] : undefined;
  };
  /** `Enum::Variant`: the definition that holds it is the enum. */
  const variant = (type, name) => (symbol(type).kind === "enum" && /^[A-Z]/.test(name) ? { ...type, variant: true } : null);
  const sameMod = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  /** `segs` looked up from the module `parts` of `crate`, through its items and what it re-exports. */
  const lookup = (crate, parts, segs, depth) => {
    if (depth > 8) return null;
    const full = [...parts, ...segs];
    const direct = items.get(at(crate, full));
    if (direct) return direct;
    if (full.length >= 2 && /^[A-Z]/.test(full.at(-2))) {
      const type = lookup(crate, full.slice(0, -2), [full.at(-2)], depth + 1);
      if (type && !type.external && TYPES.has(symbol(type).kind)) return method(type, full.at(-1)) ?? variant(type, full.at(-1)) ?? { external: true };
    }
    // The longest module on the way, and what that module takes from elsewhere.
    for (let n = full.length - 1; n >= 0; n--) {
      const here = mods.get(at(crate, full.slice(0, n)));
      if (!here) continue;
      const [head, ...rest] = full.slice(n);
      for (const { path, mod } of here) {
        for (const u of files.get(path).uses) {
          if (!sameMod(u.mod, mod)) continue;
          const ctx = { path, crate, mod: full.slice(0, n), inner: mod };
          if (u.alias === head) {
            const hit = resolve([...u.path, ...rest], ctx, depth + 1);
            if (hit) return hit;
          } else if (u.glob && u.pub) {
            const hit = resolve([...u.path, head, ...rest], ctx, depth + 1);
            if (hit) return hit;
          }
        }
      }
      break;
    }
    return null;
  };

  /** A path written in the module `ctx.mod` of `ctx.crate`, in the file `ctx.path`. */
  const resolve = (segs, ctx, depth = 0) => {
    if (depth > 8 || !segs.length) return null;
    const [head, ...rest] = segs;
    if (head === "crate") return lookup(ctx.crate, [], rest, depth);
    if (head === "self" || head === "super") {
      let parts = ctx.mod;
      let left = segs;
      while (left[0] === "self" || left[0] === "super") {
        if (left[0] === "super") parts = parts.slice(0, -1);
        left = left.slice(1);
      }
      return lookup(ctx.crate, parts, left, depth);
    }
    if (head === "Self") {
      if (!ctx.owner || rest.length !== 1) return null;
      const own = items.get(at(ctx.crate, [...ctx.mod, ctx.owner])) ?? resolve([ctx.owner], { ...ctx, owner: undefined }, depth + 1);
      return own && !own.external ? (method(own, rest[0]) ?? variant(own, rest[0])) : null;
    }
    const own = items.get(at(ctx.crate, [...ctx.mod, ...segs]));
    if (own) return own;
    if (mods.has(at(ctx.crate, [...ctx.mod, head])) || (items.has(at(ctx.crate, [...ctx.mod, head])) && rest.length)) return lookup(ctx.crate, ctx.mod, segs, depth);
    const uses = files.get(ctx.path).uses.filter((u) => sameMod(u.mod, ctx.inner));
    for (const u of uses) {
      if (u.alias !== head || (u.path.length === 1 && u.path[0] === head)) continue;
      return resolve([...u.path, ...rest], ctx, depth + 1) ?? { external: true };
    }
    if (byCrateName.has(head)) return lookup(byCrateName.get(head), [], rest, depth);
    for (const u of uses) {
      if (!u.glob) continue;
      const hit = resolve([...u.path, ...segs], ctx, depth + 1);
      if (hit && !hit.external) return hit;
    }
    return null;
  };
  const context = (path, symbolOrNull, ref) => {
    const place = places.get(path);
    const inner = ref?.mod ?? symbolOrNull?.mod ?? [];
    return { path, crate: place.crate, mod: [...place.mod, ...inner], inner, owner: symbolOrNull?.owner ?? ref?.owner };
  };
  return { resolve, context, method, symbol };
}

// ---------------------------------------------------------------- Python

function pyResolver(files, set, ix) {
  const local = (path, name) => {
    const own = ix.byName.get(path)?.get(name);
    if (own !== undefined) return { path, i: own };
    for (const imp of files.get(path)?.imports ?? []) {
      const dots = imp.spec.match(/^\.*/)[0].length;
      const mod = imp.spec.slice(dots);
      const named = imp.names.find((n) => n.local === name);
      if (named) {
        const sub = resolvePy({ dots, mod: mod ? `${mod}.${named.imported}` : named.imported, names: [] }, path, set)[0];
        const home = resolvePy({ dots, mod, names: [] }, path, set)[0] ?? (dots && !mod ? posix.join(posix.dirname(path), "__init__.py") : undefined);
        const i = home ? ix.byName.get(home)?.get(named.imported) : undefined;
        if (i !== undefined) return { path: home, i };
        return sub ? { path: sub, namespace: true } : { external: true };
      }
      if (imp.module === name) {
        const target = resolvePy({ dots, mod, names: [] }, path, set)[0];
        return target ? { path: target, namespace: true } : { external: true };
      }
    }
    return null;
  };
  return { local };
}

// ----------------------------------------------------------------

/**
 * Every file's symbols with their links: `files` maps a path to what symbols.mjs read; `manifests` maps a Cargo.toml's path to its
 * text. Returns { files: path -> { symbols, refs }, counts }. A link is { path, name, kind, sure, line }.
 */
export function resolveRepo(files, { manifests = {}, sites } = {}) {
  const set = new Set(files.keys());
  const ix = index(files);
  const js = jsResolver(files, set, ix);
  const py = pyResolver(files, set, ix);
  const rust = rustResolver(files, cratesOf(manifests));
  const named = new Map([...files].map(([p, f]) => [p, keys(f)]));
  const counts = { certain: 0, inferred: 0, guessed: 0, unknown: 0, value: 0, external: 0, undefined_here: 0, local: 0 };
  const out = new Map();

  for (const [path, f] of files) {
    const links = f.symbols.map(() => new Map());
    const unknown = f.symbols.map(() => 0);
    const top = new Map();
    let topUnknown = 0;
    const locals = new Map();
    for (const l of f.locals) push(locals, `${l.from} ${l.name}`, l);
    const bindings = new Map(f.bindings.filter((b) => b.type).map((b) => [`${b.from} ${b.name}`, b.type]));
    const exprs = new Map(f.bindings.filter((b) => b.expr).map((b) => [`${b.from} ${b.name}`, b.expr]));
    const symbolOf = (i) => (i >= 0 ? f.symbols[i] : null);

    const sym = (hit) => files.get(hit.path).symbols[hit.i];
    const typeNamed = (name, from) => {
      if (f.lang === "rust") {
        const hit = rust.resolve([name], rust.context(path, symbolOf(from)));
        return hit && !hit.external ? hit : null;
      }
      const hit = (f.lang === "js" ? js : py).local(path, name);
      return hit && hit.i !== undefined ? hit : null;
    };
    /** The language's own types: what is called on them is library code. */
    const STD = /^(str|String|Vec|slice|bool|char|[iu](8|16|32|64|128|size)|f32|f64|HashMap|HashSet|BTreeMap|BTreeSet|VecDeque|Option|Result|Value|Uuid|DateTime|Duration|Instant|PathBuf|Path|Regex|Bytes)$/;
    /** A type written in the file `where`, as { hit } in the repository, { std }, or null when it cannot be told. */
    const typeAt = (where, name, owner) => {
      if (name === "Self") name = owner;
      if (!name) return null;
      const hit = rust.resolve([name], rust.context(where, { owner }));
      if (hit && !hit.external && TYPES.has(sym(hit).kind)) return { hit };
      // A type taken from a library (`use reqwest::Client`) is not one of ours.
      return hit?.external || STD.test(name) ? { std: true, keeps: ADAPTERS } : null;
    };
    const PRODUCERS = /^(iter|into_iter|iter_mut|chars|bytes|lines|split|split_whitespace|char_indices|keys|values|to_lowercase|to_uppercase|trim|trim_start|trim_end)$/;
    const ADAPTERS = /^(iter|into_iter|filter|take|skip|rev|cloned|copied|enumerate|peekable|chain|zip|step_by|map|filter_map|flat_map|take_while|skip_while|trim\w*|to_\w+|as_\w+|chars|bytes|lines|split\w*)$/;
    const JSON_KEEPS = /^(as_\w+|get|get_mut|pointer|unwrap|unwrap_or|unwrap_or_default|expect|iter|into_iter|cloned|copied|clone|filter|take|skip|rev|first|last|next|values|keys|chars|split\w*|lines|trim\w*|to_\w+|map)$/;
    const CHAIN = /^(?!unwrap|expect)\w+$/;
    /** The type an expression's steps give, told from what is written: bindings, fields and what functions return. */
    const typeOf = (steps, ref, depth = 0) => {
      const holder = symbolOf(ref.from);
      const owner = holder?.owner;
      const [first, ...rest] = steps;
      let type = null;
      let wrapped = false;
      const out = (hit) => {
        const ret = sym(hit).ret;
        if (!ret) return false;
        type = typeAt(hit.path, ret.type, sym(hit).owner);
        wrapped = Boolean(ret.wrapped);
        return Boolean(type);
      };
      // What a string is the key of is a map of text, as JSON is: what it gives is the library's.
      const keyed = steps.findLastIndex((s) => s.index && s.key);
      if (keyed >= 0) return then({ std: true, keeps: JSON_KEEPS }, steps.slice(keyed + 1));
      if (first.text) type = { std: true, keeps: ADAPTERS };
      else if (first.literal) type = typeAt(path, first.path.at(-1), owner);
      else if (first.call) {
        const hit = rust.resolve(first.path, rust.context(path, holder));
        // A call into a library and what is chained on it, up to where it is awaited or unwrapped.
        if (hit?.external && first.path.length > 1) return then({ std: true, keeps: CHAIN }, rest);
        if (!hit || hit.external || !out(hit)) return null;
      } else if (first.path.length === 1) {
        const name = first.path[0];
        if (name === "self") type = typeAt(path, owner, owner);
        else {
          const written = bindings.get(`${ref.from} ${name}`);
          if (written) type = typeAt(path, written, owner);
          else {
            const expr = exprs.get(`${ref.from} ${name}`);
            const told = expr && depth < 4 ? then(typeOf(expr, ref, depth + 1), rest) : null;
            if (told) return told;
          }
        }
      }
      if (!type) {
        // An iterator or a piece of text made by a method no definition here has: the adapters on it are the library's.
        const at = rest.findIndex((s) => s.call && PRODUCERS.test(s.name) && !ix.methods.rust.has(s.name));
        return at >= 0 ? then({ std: true, keeps: ADAPTERS }, rest.slice(at + 1)) : null;
      }
      return then({ ...type, wrapped: type.wrapped ?? wrapped }, rest);
    };
    /** The fields, method calls and `?` that follow a value of a known type. */
    const then = (start, rest) => {
      let type = start;
      for (const step of rest) {
        if (!type) return null;
        if (step.awaited) {
          if (type.keeps === CHAIN) return null;
          continue;
        }
        if (step.index) {
          if (!type.keeps) return null;
          continue;
        }
        if (step.try && type.keeps === CHAIN) return null;
        if (step.try || ((step.name === "unwrap" || step.name === "expect") && type.wrapped)) {
          type = { ...type, wrapped: false };
          continue;
        }
        // Still wrapped: what is called now is the Result's or the Option's own.
        if (type.wrapped) return { std: true };
        if (type.std) {
          if (step.call && type.keeps?.test(step.name)) continue;
          return step.name === "clone" || step.name === "to_string" || step.name === "as_str" ? type : null;
        }
        if (step.name === "clone") continue;
        const s = sym(type.hit);
        if (step.call) {
          const m = methodOf(type.hit, step.name);
          const ret = m && sym(m).ret;
          type = ret ? typeAt(m.path, ret.type, sym(m).owner) : null;
          if (type) type = { ...type, wrapped: Boolean(ret.wrapped) };
        } else {
          const named = files.get(type.hit.path).fields[`${s.name}.${step.name}`];
          type = named ? typeAt(type.hit.path, named, s.name) : null;
        }
      }
      return type;
    };
    const methodOf = (type, name, seen = new Set()) => {
      if (f.lang === "rust") return rust.method(type, name) ?? null;
      const s = sym(type);
      const key = `${type.path} ${type.i}`;
      if (seen.has(key)) return null;
      seen.add(key);
      const i = ix.byName.get(type.path).get(`${s.name}.${name}`);
      if (i !== undefined) return { path: type.path, i };
      // Then in what it extends.
      for (const x of files.get(type.path).refs) {
        if (x.from !== type.i || x.kind !== "extends") continue;
        const parent = (f.lang === "js" ? js : py).local(type.path, x.name);
        const hit = parent && parent.i !== undefined ? methodOf(parent, name, seen) : null;
        if (hit) return hit;
      }
      return null;
    };
    /** A method call whose receiver's type is not known: one method of that name in the repository is a guess. */
    const byNameOnly = (name) => {
      const all = ix.methods[f.lang].get(name) ?? [];
      // No definition of this name anywhere in the repository: a library's, counted as its own class.
      if (!all.length) return { external: true, none: true };
      // Only a name of more than one word is distinctive enough: graded on two repositories, a single word led elsewhere (`header`, `post`).
      if (all.length === 1 && !COMMON.has(name) && /_|[a-z][A-Z]/.test(name)) return { ...all[0], sure: "guessed" };
      return null;
    };

    const find = (ref) => {
      const from = ref.from;
      const holder = symbolOf(from);
      const mine = (name) => locals.get(`${from} ${name}`) ?? locals.get(`-1 ${name}`);
      if (f.lang === "rust") {
        const ctx = rust.context(path, holder, ref);
        if (ref.member) {
          if (ref.receiver === "self" && holder?.owner) {
            const type = typeNamed(holder.owner, from);
            const hit = type && methodOf(type, ref.name);
            if (hit) return { ...hit, sure: "certain" };
          }
          const type = ref.on && typeOf(ref.on, ref);
          if (type?.std || type?.wrapped) return { external: true };
          if (type?.hit) {
            const hit = methodOf(type.hit, ref.name);
            return hit ? { ...hit, sure: "inferred" } : { external: true };
          }
          return byNameOnly(ref.name);
        }
        const segs = ref.path ?? [ref.name];
        if (segs[0] === "?") return null;
        const local = segs.length === 1 ? mine(segs[0]) : null;
        if (local?.some((l) => l.fn)) return { local: true };
        // A call of a parameter or a variable runs whatever was put there.
        if (local && ref.kind !== "call") return { local: true };
        if (local?.some((l) => l.param)) return { value: true };
        const hit = rust.resolve(segs, ctx);
        if (!hit) return local ? { value: true } : { external: true };
        return hit.external ? hit : { ...hit, sure: "certain" };
      }
      const names = f.lang === "js" ? js : py;
      if (ref.member) {
        const parts = ref.receiver.split(".");
        const self = f.lang === "js" ? "this" : "self";
        const owner = holder?.owner ?? (holder?.kind === "class" ? holder.name : null);
        if (parts[0] === self && owner) {
          const cls = ix.byName.get(path).get(owner);
          if (parts.length === 1 && cls !== undefined) {
            const hit = methodOf({ path, i: cls }, ref.name);
            return hit ? { ...hit, sure: "certain" } : byNameOnly(ref.name);
          }
          if (parts.length === 2) {
            const type = f.fields[`${owner}.${parts[1]}`];
            const t = type && typeNamed(type, from);
            if (type) {
              const hit = t && methodOf(t, ref.name);
              return hit ? { ...hit, sure: "inferred" } : { external: true };
            }
          }
          return byNameOnly(ref.name);
        }
        const head = parts[0];
        const type = parts.length === 1 ? (bindings.get(`${from} ${head}`) ?? (mine(head) ? null : bindings.get(`-1 ${head}`))) : null;
        if (type) {
          const t = typeNamed(type, from);
          const hit = t && methodOf(t, ref.name);
          return hit ? { ...hit, sure: "inferred" } : { external: true };
        }
        if (head !== "?" && !mine(head)) {
          const base = names.local(path, head);
          if (base?.external) return base;
          if (base?.namespace && parts.length === 1) {
            const hit = f.lang === "js" ? js.exported(base.path, ref.name) : py.local(base.path, ref.name);
            return hit && hit.i !== undefined ? { ...hit, sure: "certain" } : { external: true };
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
      if (own && !(holder && holder.name === ref.name)) return own.some((l) => l.fn) ? { local: true } : ref.kind === "call" || ref.kind === "new" ? { value: true } : { local: true };
      const hit = names.local(path, ref.name);
      if (!hit) return { external: true };
      if (hit.external) return hit;
      return hit.i === undefined ? { local: true } : { ...hit, sure: "certain" };
    };

    for (const ref of f.refs) {
      let hit;
      if (f.lang === "rust" && (ref.kind === "implements" || ref.kind === "extends")) {
        const found = rust.resolve(ref.path ?? [ref.name], rust.context(path, symbolOf(ref.from), ref));
        hit = !found || found.external ? { external: true } : { ...found, sure: "certain" };
      } else hit = find(ref);
      // `impl Trait for Type` hangs on the type's own definition when it is in this file.
      let from = ref.from;
      if (from < 0 && ref.kind === "implements" && ref.owner) from = ix.byName.get(path).get(ref.owner) ?? -1;
      // A variant of an enum is a use of the enum.
      const kind = hit?.variant ? "uses" : ref.kind === "call" || ref.kind === "new" ? "calls" : ref.kind === "use" ? "uses" : ref.kind;
      // Each place in the code and what was made of it, for grading against a compiler (tools/grade-links.mjs).
      if (sites) {
        const s = hit && !hit.external && !hit.local && hit.i !== undefined ? files.get(hit.path).symbols[hit.i] : null;
        sites.push({ path, line: ref.line, off: ref.off, name: ref.name, kind, class: !hit ? "unknown" : hit.value ? "value" : s ? (hit.sure ?? "certain") : hit.local ? "local" : "external", ...(s ? { to: { path: hit.path, line: s.line, end: s.end } } : {}) });
      }
      if (!hit || hit.value) {
        // A call that cannot be told is counted, never dropped; one of a value (a callback) is counted apart.
        if (kind !== "calls") continue;
        counts[hit ? "value" : "unknown"] += 1;
        if (from >= 0) unknown[from] += 1;
        else topUnknown += 1;
        continue;
      }
      if (hit.external || hit.local || hit.i === undefined) {
        if (kind === "calls") counts[hit.local ? "local" : hit.none ? "undefined_here" : "external"] += 1;
        continue;
      }
      if (hit.path === path && hit.i === from) continue;
      const to = { path: hit.path, name: named.get(hit.path)[hit.i], kind, sure: hit.sure ?? "certain", line: ref.line };
      const held = from >= 0 ? links[from] : top;
      const key = `${to.path} ${to.name}`;
      const known = held.get(key);
      const rank = { certain: 3, inferred: 2, guessed: 1 };
      if (!known) held.set(key, to);
      else if (rank[to.sure] > rank[known.sure] || (known.kind === "uses" && kind !== "uses")) held.set(key, to);
    }
    for (const m of [...links, top]) for (const l of m.values()) counts[l.sure] += 1;
    out.set(path, {
      symbols: f.symbols.map((s, i) => ({ ...s, name: named.get(path)[i], links: [...links[i].values()], unknown: unknown[i] })),
      refs: [...top.values()],
      unknown: topUnknown,
    });
  }
  return { files: out, counts };
}
