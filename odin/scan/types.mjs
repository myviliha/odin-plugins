/**
 * Which files a change can give an error of their types (ODIN-1150): those that changed, and every file that takes one of them in, however
 * far. Not beyond a file where only the inside of functions changed whose return type is written: nobody who calls them can notice (the
 * two prints of a definition, ODIN-1138), as long as only the check of its own folder reads that file: another one can be stricter. Where that cannot be told, the answer is null: every check runs. Pure functions; standard library only.
 */
import { SAME_IMPORTS, WAS } from "./change.mjs";
import { posix } from "node:path";
import { finder, NAMES_MODULES, relaxed } from "./modules.mjs";

const TS = /\.[cm]?tsx?$/;
const CODE = /\.[cm]?[jt]sx?$/;
/** What can take code in and is checked with it: `vue-tsc`, `svelte-check`, `astro check`. */
const COMPONENT = /\.(vue|svelte|astro|mdx)$/;
/** Files no check of types reads. Any other that is no code of these languages can be one: a manifest, a lock, JSON, a component. */
const APART = /\.(md|rs|py|go|css|scss|sass|less|svg|png|jpe?g|gif|webp|ico|txt|sh|sql)$/i;
/** What a file can say to all the others without being taken in. */
const FOR_ALL = /\bdeclare\s{1,50}(global|module|namespace)\b|^[ \t]*\/\/\/[ \t]*<reference\b/m;
/** Also behind a remark: `import(/* webpackChunkName: "a" *\/ "@x/a")`. */
const TAKES_IN = /\b(?:from|import|require)\s{0,50}\(?\s{0,50}(?:(?:\/\*[^*]{0,300}(?:\*(?!\/)[^*]{0,300}){0,20}\*\/|\/\/[^\n]{0,300}\n)\s{0,50}){0,5}(["'`])([^"'`$\n]{1,300})\1/g;
/** `<script src="./cart.ts">` */
const NAMES_FILE = /\bsrc\s*=\s*(["'])(\.[^"'\n]{1,300})\1/g;
const isModule = (text) => /^[ \t]*(import\b(?!\s{0,50}\()|export\b)/m.test(text);

/**
 * `change` as change.mjs has it, `paths` every file git sees, `text(path)` one's content now. Returns the files as a set, or null.
 */
export function typesReach(change, { paths, text }) {
  const reached = new Set();
  const next = [];
  const still = []; // Only the inside of functions changed there.
  const all = new Set(paths);
  const now = new Map(change.now.items.filter((i) => i.symbols).map((i) => [i.path, i]));
  const old = new Map(change.scan.items.filter((i) => i.symbols).map((i) => [i.path, i]));
  for (const f of change.files) {
    if (APART.test(f.path)) continue;
    if (!CODE.test(f.path) || /\.d\.[cm]?ts$/.test(f.path)) return null;
    // One that came or went can take another's place, or say something to every file. One that was not read is not compared.
    if (!now.has(f.path) || !old.has(f.path) || !f.read) return null;
    // What it said to every file and says no more is missed there.
    if ([text(f.path), f[WAS] ?? ""].some((said) => FOR_ALL.test(said) || !isModule(said))) return null;
    reached.add(f.path);
    const same = new Map(old.get(f.path).symbols.map((s) => [s.name, s.sig]));
    const sigs = new Map(now.get(f.path).symbols.map((s) => [s.name, s.sig]));
    // What a constructor gives a field without a written type is the field's type.
    const quiet = TS.test(f.path) && !f.symbols.some((s) => /(^|\.)constructor(~\d+)?$/.test(s.name)) && !f.rest && f[SAME_IMPORTS] && f.symbols.every((s) => s.was === "inside" && sigs.get(s.name) && sigs.get(s.name) === same.get(s.name));
    (quiet ? still : next).push(f.path);
  }

  const code = paths.filter((p) => CODE.test(p) || COMPONENT.test(p));
  const manifests = Object.fromEntries(paths.filter((p) => NAMES_MODULES.test(p)).map((p) => [p, text(p)]));
  const where = finder({ manifests, set: new Set(code), all });
  const users = new Map(); // a file -> those that take it in
  for (const p of code) {
    const said = text(p);
    for (const spec of new Set([...said.matchAll(TAKES_IN), ...(COMPONENT.test(p) ? said.matchAll(NAMES_FILE) : [])].map((m) => m[2]))) {
      const to = where(spec, p);
      // One of our own that leads nowhere can lead to what changed: code that is made while building is in no repository.
      if (to?.lost || (to?.gone && !APART.test(spec))) next.push(p);
      for (const q of to?.path ? [to.path, ...(to.also ?? [])] : []) (users.get(q) ?? users.set(q, []).get(q)).push(p);
    }
  }
  const units = new Set(paths.filter((p) => /(^|\/)tsconfig[\w.-]*\.json$/.test(p)).map((p) => posix.dirname(p)));
  const unitOf = (p) => {
    let dir = posix.dirname(p);
    while (dir !== "." && !units.has(dir)) dir = posix.dirname(dir);
    return dir;
  };
  for (const p of still) {
    const round = new Set([p]);
    for (const q of round) for (const u of users.get(q) ?? []) round.add(u);
    if ([...round].some((q) => unitOf(q) !== unitOf(p))) next.push(p);
  }
  const seen = new Set();
  for (const p of next) {
    if (seen.has(p)) continue;
    seen.add(p);
    reached.add(p);
    next.push(...(users.get(p) ?? []));
  }
  return reached;
}

/** The folders whose files the settings in `dir` name, that one with them: `"include": ["src", "../a/src"]`, also by `extends`. "" is all. */
export function foldersOf(dir, { paths, text }) {
  const out = new Set([dir]);
  const all = new Set(paths);
  const next = paths.filter((p) => /^tsconfig[\w.-]*\.json$/.test(posix.basename(p)) && (posix.dirname(p) === "." ? "" : posix.dirname(p)) === dir);
  const seen = new Set(next);
  for (const p of next) {
    const said = relaxed(text(p));
    if (!said || typeof said !== "object") return [""];
    const at = (x) => posix.normalize(posix.join(posix.dirname(p), x));
    for (const x of [said.include, said.files, (Array.isArray(said.references) ? said.references : []).map((r) => r?.path)].flat()) {
      if (typeof x !== "string") continue;
      const lead = at(x.replace(/[*?{].*$/s, "")).replace(/\/$/, "");
      if (x.startsWith("/") || x.includes("${") || lead.startsWith("..") || lead === ".") {
        if (dir) out.add("");
      } else if (lead !== dir && !lead.startsWith(`${dir}/`)) out.add(lead);
    }
    for (const x of [said.extends].flat()) {
      if (typeof x !== "string" || !x.startsWith(".")) continue;
      const base = [at(x), `${at(x)}.json`].find((q) => all.has(q));
      if (base && !seen.has(base)) {
        seen.add(base);
        next.push(base);
      }
    }
  }
  return [...out];
}

/**
 * Of the check commands, those for types that no reached file belongs to. `foldersOf(line)` gives the folders whose files a command looks at,
 * undefined where ODIN did not write it. Nothing is left out unless every reached file belongs to one that stays.
 */
export function untouched(lines, reached, folders) {
  if (!reached) return [];
  const within = (dirs, p) => dirs.some((dir) => !dir || p === dir || p.startsWith(`${dir}/`));
  const own = lines.map((line) => ({ line, dirs: folders(line) })).filter((x) => x.dirs !== undefined);
  const out = own.filter((x) => ![...reached].some((p) => within(x.dirs, p)));
  const stay = own.filter((x) => !out.includes(x));
  return [...reached].every((p) => stay.some((x) => within(x.dirs, p))) ? out.map((x) => x.line) : [];
}
