/**
 * Where the name of a JavaScript or TypeScript module leads in a repository (ODIN-1137): a file beside this one, an alias of tsconfig.json,
 * a name of package.json's `imports`, or one of the repository's own packages. A name that is the repository's own and leads to no file is
 * told as lost, never as a package from elsewhere. Pure functions over the manifests' text. Standard library only.
 */
import { isBuiltin } from "node:module";
import { posix } from "node:path";
import { resolveJs } from "./extract.mjs";
import { tokens } from "./lex.mjs";

/** The manifests that say what a module's name means. */
export const NAMES_MODULES = /(^|\/)(package\.json|[jt]sconfig[\w.-]*\.json|jest[\w.-]*\.json|\.mocharc\.jsonc?|bunfig\.toml)$/;
/** Those of them in which a test tool names files of its own. */
export const SETS_TESTS = /(^|\/)(package\.json|jest[\w.-]*\.json|\.mocharc\.jsonc?|bunfig\.toml)$/;

const folder = (p) => (posix.dirname(p) === "." ? "" : posix.dirname(p));
const under = (dir, p) => posix.normalize(dir ? `${dir}/${p}` : p);
/** The folder of a file and every one above it. */
const above = (path) => {
  const out = [];
  for (let dir = folder(path); ; dir = folder(dir)) {
    out.push(dir);
    if (!dir) return out;
  }
};

/** JSON as tsconfig.json is written: with comments, and commas before a closing bracket. Undefined when it is none. */
export function relaxed(said) {
  const text = String(said ?? "").replace(/^\uFEFF/, "");
  try {
    return JSON.parse(text);
  } catch {
    // Not plain JSON.
  }
  try {
    const all = tokens(text, "js").tokens;
    return JSON.parse(all.filter((t, i) => !(t.t === "p" && t.v === "," && /^[}\]]$/.test(all[i + 1]?.v ?? "") && all[i + 1].t === "p")).map((t) => text.slice(t.at, t.end)).join(""));
  } catch {
    return undefined;
  }
}

/** Every path a value of `exports` or `imports` can stand for, whatever the condition. */
const targets = (value) => (typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(targets) : []);
/** What a table with `*` in its names gives for `name`: exact names first, then the longest beginning. */
function matched(table, name) {
  if (!table || typeof table !== "object") return [];
  if (table[name] !== undefined) return targets(table[name]);
  const found = Object.keys(table)
    .filter((k) => k.includes("*"))
    .map((k) => ({ k, from: k.slice(0, k.indexOf("*")), to: k.slice(k.indexOf("*") + 1) }))
    .filter(({ from, to }) => name.length >= from.length + to.length && name.startsWith(from) && name.endsWith(to))
    .sort((a, b) => b.from.length - a.from.length)[0];
  if (!found) return [];
  const rest = name.slice(found.from.length, name.length - found.to.length);
  return targets(table[found.k]).map((t) => t.replaceAll("*", rest));
}

/**
 * `where(spec, from)`: { path } a file that was read; { other } one of the repository that was not (a style, a component of another
 * language); { gone } a path no file of the repository has; { lost } a name of its own that leads nowhere, with `folder` where it is a
 * folder that stands for no file; null for a package from elsewhere. `set` holds the files that were read, `all` every file. A { path } with `also` has other files for other conditions.
 */
export function finder({ manifests = {}, set, all = set }) {
  const held = new Map();
  const json = (p) => {
    if (!held.has(p)) held.set(p, manifests[p] === undefined ? undefined : relaxed(manifests[p]));
    return held.get(p);
  };
  const configs = Object.keys(manifests).filter((p) => /(^|\/)[jt]sconfig\.json$/.test(p));
  const packages = Object.keys(manifests).filter((p) => posix.basename(p) === "package.json");
  const own = new Map();
  for (const p of packages) if (typeof json(p)?.name === "string") own.set(json(p).name, { dir: folder(p), json: json(p) });

  /** The file a folder stands for: what its own package.json names, or the source of that, else its index. */
  const asked = new Set(); // the folders asked for now: a `main` can name its own folder, or one that names it back
  const inFolder = (dir) => {
    const own1 = asked.has(dir) ? null : json(under(dir, "package.json"));
    const said = [own1?.source, own1?.module, own1?.main].filter((x) => typeof x === "string" && x);
    for (const p of [...said.flatMap((x) => built(dir, x)), under(dir, "index")]) {
      const path = resolveJs(`./${p}`, "x", set);
      if (!path) continue;
      if (said.length < 2) return { path };
      asked.add(dir);
      try {
        return every(dir, said, { path });
      } finally {
        asked.delete(dir);
      }
    }
    return null;
  };
  let folders; // every folder that holds a file, made once
  const isFolder = (given) => {
    folders ??= new Set([...all].flatMap(above));
    return folders.has(given.replace(/\/+$/, "").replace(/^\.$/, ""));
  };

  const at = (given) => {
    const p = given.replace(/\/+$/, "") || ".";
    if (p.startsWith("..")) return { gone: true };
    const path = resolveJs(`./${p}`, "x", set);
    // `./cart/` is the folder, also where a `cart.js` stands beside it; `./cart` is the file first.
    const file = path && p === given && !path.startsWith(`${p}/`) ? { path } : null;
    const hit = file ?? inFolder(p === "." ? "" : p) ?? (path ? { path } : null);
    if (hit) return hit;
    const other = resolveJs(`./${p}`, "x", all);
    // A folder that is a link stands in git as a file: what is behind it was not read.
    if (other && !posix.extname(other)) return { lost: true };
    for (let dir = folder(other ?? p); dir; dir = folder(dir)) if (all.has(dir)) return { lost: true };
    return other ? { other } : { gone: true };
  };
  const first = (paths) => {
    let other = null;
    for (const p of paths) {
      const hit = at(p);
      if (hit.path || hit.lost) return hit;
      if (hit.other) other ??= hit;
    }
    return other;
  };

  /** The aliases of a tsconfig.json: [{ table, base }], its own first, then those it extends or refers to. */
  const aliases = (p, seen = new Set()) => {
    const c = json(p);
    if (!c || seen.has(p)) return [];
    seen.add(p);
    const dir = folder(p);
    const o = c.compilerOptions ?? {};
    const base = under(dir, typeof o.baseUrl === "string" ? o.baseUrl : ".");
    const mine = o.paths || o.baseUrl ? [{ table: o.paths, base, bare: typeof o.baseUrl === "string" }] : [];
    const named = (n) => {
      if (typeof n !== "string") return [];
      const own1 = [...own].find(([name]) => n.startsWith(`${name}/`));
      const q = n.startsWith(".") ? under(dir, n) : own1 ? under(own1[1].dir, n.slice(own1[0].length + 1)) : null;
      return q === null ? [] : [q, `${q}.json`, `${q}/tsconfig.json`].filter((x) => manifests[x] !== undefined).slice(0, 1);
    };
    const next = [...[c.extends ?? []].flat().flatMap(named), ...(Array.isArray(c.references) ? c.references.flatMap((r) => named(r?.path)) : [])];
    return [...mine, ...next.flatMap((q) => aliases(q, seen))];
  };
  const aliasesAt = new Map();
  const aliased = (spec, from) => {
    let lost = false;
    for (const dir of above(from)) {
      for (const p of configs.filter((c) => folder(c) === dir)) {
        if (!aliasesAt.has(p)) aliasesAt.set(p, aliases(p));
        for (const { table, base, bare } of aliasesAt.get(p)) {
          const to = matched(table, spec);
          const hit = first([...to.map((t) => under(base, t)), ...(bare ? [under(base, spec)] : [])]);
          if (hit) return hit;
          // `"*": ["types/*"]` is asked for every package, and says nothing of this one.
          lost ||= to.length > 0 && table["*"] === undefined && !to.every((t) => t.includes("node_modules"));
        }
      }
    }
    return lost ? { lost: true } : null;
  };

  /** A path of a package: as it is, or the source of what is built from it. */
  const built = (dir, p) => {
    const clean = posix.normalize(p);
    const inner = clean.replace(/^[^/]+\//, "").replace(/(\.d)?\.[cm]?[jt]sx?$/, "");
    const bare = clean.replace(/(\.d)?\.[cm]?[jt]sx?$/, "");
    return [clean, bare, `src/${inner}`, inner, `src/${bare}`].map((x) => under(dir, x));
  };
  /** What one of several paths leads to, with where the others lead. */
  const every = (dir, said, hit) => {
    const also = [...new Set(said.map((p) => first(built(dir, p))?.path).filter((p) => p && p !== hit?.path))];
    return hit?.path && also.length ? { ...hit, also } : hit;
  };
  const owned = (spec) => {
    const name = spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
    const pkg = own.get(name);
    if (!pkg) return null;
    const rest = spec.slice(name.length + 1);
    const { exports, module, main, source, types } = pkg.json;
    const keyed = exports && typeof exports === "object" && Object.keys(exports).some((k) => k.startsWith("."));
    const text = (x) => typeof x === "string" && x;
    const listed = keyed ? matched(exports, rest ? `./${rest}` : ".") : rest ? [] : targets(exports);
    // `import` takes the `module` where a bundler reads it, `require` the `main`.
    const said = rest ? listed : [...listed, ...[source, module, main].filter(text)];
    const paths = rest ? [...said, rest] : [...said, ...[types].filter(text), "src/index", "index", "lib/index"];
    return every(pkg.dir, said, first(paths.flatMap((p) => built(pkg.dir, p)))) ?? further(pkg.dir, paths) ?? { lost: true };
  };
  /** `dist/define/index.mjs` built from `src/sdk/define/index.ts`: the one file of the package that ends so, when there is one only. */
  let named; // a file's name without its ending -> [{ f, bare }], made once
  const further = (dir, paths) => {
    if (!named) {
      named = new Map();
      for (const f of set) {
        const bare = f.replace(/\.[cm]?[jt]sx?$/, "");
        const name = posix.basename(bare);
        if (bare !== f) named.set(name, [...(named.get(name) ?? []), { f, bare }]);
      }
    }
    for (const p of paths) {
      const inner = posix.normalize(p).replace(/^[^/]+\//, "").replace(/(\.d)?\.[cm]?[jt]sx?$/, "");
      if (!inner.includes("/")) continue;
      const found = (named.get(posix.basename(inner)) ?? []).filter(({ f, bare }) => (!dir || f.startsWith(`${dir}/`)) && bare.endsWith(`/${inner}`));
      if (found.length === 1) return { path: found[0].f };
    }
    return null;
  };

  /**
   * Whether a manifest takes in a package of that name; true where none stands above the file to say so. One of another folder counts, too:
   * a workspace's packages are put where all of them find them.
   */
  const taken = new Set(packages.flatMap((p) => ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((k) => Object.keys(json(p)?.[k] ?? {}))));
  const declared = (name, from) => taken.has(name) || taken.has(`@types/${name.replace(/^@/, "").replace("/", "__")}`) || !above(from).some((dir) => json(under(dir, "package.json")));

  /** The source of `./dist/cli.js`, a file the package builds: which it is cannot be told where none is called so. */
  const source = (to) => {
    const dir = above(to).find((x) => json(under(x, "package.json")));
    const inner = dir === undefined ? "" : dir ? to.slice(dir.length + 1) : to;
    if (!/^(dist|build|out|lib|esm?|cjs)(\/|$)/.test(inner)) return null;
    const hit = first(built(dir, /\//.test(inner) ? inner : `${inner}/index`)) ?? further(dir, [inner]);
    return hit?.path ? hit : { lost: true };
  };

  const look = (given, from) => {
    const spec = given.replace(/\?.*$/, "");
    if (/^\.\.?(\/|$)/.test(spec)) {
      // `..` is a folder as `../` is. One that is there and stands for no file that was read is not known, and never nothing.
      const to = posix.join(folder(from), /(^|\/)\.\.?$/.test(spec) ? `${spec}/` : spec);
      const hit = at(to);
      return hit.gone && isFolder(to) ? { lost: true, folder: true } : hit.gone ? (source(to) ?? hit) : hit;
    }
    if (!spec || isBuiltin(spec) || /^[a-z][\w+.-]*:/i.test(spec)) return null;
    if (spec.startsWith("/")) return first(above(from).map((dir) => under(dir, spec.slice(1)))) ?? { gone: true };
    const alias = aliased(spec, from);
    if (alias && !alias.lost) return alias;
    if (spec.startsWith("#")) {
      for (const dir of above(from)) {
        const p = under(dir, "package.json");
        if (!json(p)) continue;
        const said = matched(json(p).imports, spec);
        return every(dir, said, first(said.flatMap((x) => built(dir, x)))) ?? { lost: true };
      }
      return { lost: true };
    }
    const mine = owned(spec);
    if (mine) return mine;
    // The aliases tools set up without saying so where this can read it.
    const usual = spec.match(/^(?:[@~]\/|(\$lib)(?:\/|$))(.*)$/);
    if (usual) return first(above(from).flatMap((dir) => (usual[1] ? [`src/lib/${usual[2]}`] : [`src/${usual[2]}`, usual[2]]).map((p) => under(dir, p)))) ?? { lost: true };
    if (/^\$(app|env|service-worker)\b/.test(spec)) return null;
    if (alias) return alias;
    const name = spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
    return declared(name, from) ? null : { lost: true };
  };
  const known = new Map();
  return (spec, from) => {
    const key = `${folder(from)}\0${spec}`;
    if (!known.has(key)) {
      const to = look(spec, from);
      // A style or a picture that is made while building takes in no code.
      known.set(key, to?.lost && /\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|woff2?)(\?.*)?$/.test(spec) ? { gone: true } : to);
    }
    return known.get(key);
  };
}
