/** Turn a folder of repositories into a map delta: parts, items (with links and findings), and what was deleted since last time. */
import { basename, posix } from "node:path";
import { classify, discoverRepos, isTestPath, listFiles, PACKAGE, readFact, sha256 } from "./files.mjs";
import { goModule, importsOf } from "./extract.mjs";
import { findingsFor } from "./health.mjs";
import { isManifest } from "./languages.mjs";
import { NAMES_MODULES } from "./modules.mjs";
import { nestSettings } from "./nest.mjs";
import { pipelineOf } from "./pipeline.mjs";
import { resolveRepo } from "./resolve.mjs";
import { langOf, read as readSymbols } from "./symbols.mjs";
import { callsOf, endpointsOf, matchedCall, screenOf, screensInCode } from "./routes.mjs";

/** The folder a path stands in, "" at the top. */
const folder = (p) => p.slice(0, Math.max(0, p.lastIndexOf("/")));

export const CHUNK = 5000;
/** ODIN's gateway takes 1 MiB a request (ODIN_GATEWAY_MAX_BODY); this stays under it. */
export const MAX_BYTES = 900 * 1024;

/**
 * Every link says how sure it is (ODIN-1036). certain: an import that names one file, and what a file holds. inferred: a Go import, which
 * names a folder, and a call whose method and path match one endpoint. guessed: a call that fits by its path's end, or several endpoints.
 */
/** Scan one repository: { parts, items }. `name` is the repo's id segment. */
export function scanRepo(repo, name = basename(repo), { list = listFiles, read = readFact, stats } = {}) {
  const listed = list(repo);
  const paths = listed.filter((p) => classify(p));
  const fileSet = new Set(paths);
  const facts = new Map();
  for (const p of paths) {
    const f = read(repo, p);
    if (f) facts.set(p, f);
  }
  const goMod = facts.has("go.mod") ? goModule(facts.get("go.mod").text) : goModule(read(repo, "go.mod")?.text);
  const tops = new Set([...facts.keys()].filter((p) => p.includes("/")).map((p) => p.split("/")[0]));
  const split = facts.size > 30 && tops.size > 1;
  const parts = [{ id: name, label: name, summary: `${facts.size} files scanned` }];
  const partOf = (p) => (split && p.includes("/") ? `${name}/${p.split("/")[0]}` : name);
  if (split) for (const t of [...tops].sort()) parts.push({ id: `${name}/${t}`, label: t, parent: name, summary: `${[...facts.keys()].filter((p) => p.startsWith(`${t}/`)).length} files` });

  // The app a file belongs to: the nearest folder above it that is a package.
  const packages = new Set([...facts.keys()].filter((p) => PACKAGE.test(p)).map(folder));
  const appOf = (p) => {
    for (let d = folder(p); d; d = folder(d)) if (packages.has(d)) return d;
    return "";
  };
  const programs = new Map();
  const adds = (said) => Boolean(said?.prefix || said?.version || said?.guarded);
  for (const [p, f] of facts) {
    const said = classify(p) === "code" && !isTestPath(p) && /\.[cm]?[jt]s$/.test(p) ? nestSettings(f.text) : null;
    // A worker's program beside the server's adds nothing to a path: it never takes the place of one that does.
    if (said && (!programs.has(folder(p)) || (adds(said) && !adds(programs.get(folder(p)))))) programs.set(folder(p), said);
  }
  /**
   * The program that serves a file: the nearest one above it in its own package, then the package's only one. A library has none of its
   * own: it is served by the only one there is, and by an unknown one where there are more.
   */
  const nestOf = (p) => {
    const app = appOf(p);
    for (let d = folder(p); ; d = folder(d)) {
      if (programs.has(d)) return programs.get(d);
      if (!d || d === app) break;
    }
    const near = [...programs].filter(([d]) => appOf(`${d}/x`) === app);
    return (near.length ? near : [...programs]).length === 1 ? (near[0] ?? [...programs][0])[1] : undefined;
  };
  const serves = new Map();
  const found = new Map();
  for (const [p, f] of facts) {
    if (classify(p) !== "code" || isTestPath(p)) continue;
    const own = { screens: [...new Set([screenOf(p), ...screensInCode(p, f.text)].filter(Boolean))], endpoints: endpointsOf(p, f.text, nestOf(p)) };
    found.set(p, own);
    for (const at of [...own.screens.map((s) => `screen:${s}`), ...own.endpoints.map((e) => `route:${e.method} ${e.path}`)]) serves.set(at, (serves.get(at) ?? new Set()).add(appOf(p)));
  }
  // Two apps of one repository can each have a "/" or a "GET /health": then the app is part of the name (ODIN-1169).
  const named = (at, p) => (serves.get(at).size > 1 ? { id: `code:${name}/${at} @${appOf(p) || "."}`, more: ` (${appOf(p) || name})` } : { id: `code:${name}/${at}`, more: "" });

  const items = new Map();
  const idOf = (p) => `code:${name}/${p}`;
  const endpoints = [];
  for (const [p, f] of facts) {
    const kind = classify(p);
    const test = isTestPath(p);
    const links = [];
    if (kind === "code") for (const t of importsOf(p, f.text, fileSet, goMod)) if (facts.has(t)) links.push({ to: idOf(t), kind: "imports", sure: p.endsWith(".go") ? "inferred" : "certain" });
    items.set(idOf(p), { id: idOf(p), kind, title: p, path: p, size: f.size, hash: f.hash, modified_at: f.mtime, part: partOf(p), links, findings: findingsFor(p, f.text, { kind, test }) });
    if (kind !== "code" || test) continue;
    for (const screen of found.get(p).screens) {
      const { id: sid, more } = named(`screen:${screen}`, p);
      if (!items.has(sid)) items.set(sid, { id: sid, kind: "screen", title: `${screen}${more}`, path: p, size: 0, hash: sha256(`screen ${screen} ${p}`), part: partOf(p), links: [], findings: [] });
      if (!links.some((l) => l.to === sid)) links.push({ to: sid, kind: "contains", sure: "certain" });
    }
    for (const e of found.get(p).endpoints) {
      const { id: eid, more } = named(`route:${e.method} ${e.path}`, p);
      if (!items.has(eid)) {
        items.set(eid, { id: eid, kind: "endpoint", title: `${e.method} ${e.path}${more}`, path: p, size: 0, hash: sha256(`route ${e.method} ${e.path} ${p}`), part: partOf(p), links: [], findings: [] });
        endpoints.push({ ...e, id: eid });
      }
      if (!links.some((l) => l.to === eid)) links.push({ to: eid, kind: "contains", sure: "certain" });
    }
  }
  addSymbols(listed, facts, items, idOf, stats, (p) => read(repo, p));
  for (const [p, f] of facts) {
    if (classify(p) !== "code" || isTestPath(p)) continue;
    const item = items.get(idOf(p));
    for (const c of callsOf(p, f.text)) {
      const { sure, found } = matchedCall(c, endpoints);
      for (const e of found) {
        const known = item.links.find((l) => l.to === e.id && l.kind === "calls");
        if (!known) item.links.push({ to: e.id, kind: "calls", sure });
        else if (sure === "inferred") known.sure = sure;
      }
    }
  }
  return { parts, items: [...items.values()] };
}

/** How many definitions and how many links of one definition a file sends: a generated file is cut, and says so. */
export const MAX_SYMBOLS = 1500;
export const MAX_LINKS = 1000;

/** A file's structure is cut to this many bytes, so one item still fits the gateway's request. */
const MAX_ITEM = 600 * 1024;

/**
 * The structure inside each file of a language the reader knows (ODIN-1039): `symbols` on its item, each with its links to other
 * definitions; `refs` for what the file's own top level calls; `unknown` calls counted, and `maybe` the names they call; `sig` a hash of
 * what its callers can notice; `cut` where not everything was sent; `mark` which version of all this it is. A file in another language keeps no `symbols`,
 * and the server says so. No text of the code goes with them: names, lines, a hash and the definition's own doc comment.
 */
function addSymbols(listed, facts, items, idOf, stats, textOf) {
  const files = new Map();
  for (const [p, f] of facts) {
    if (!langOf(p) || classify(p) !== "code") continue;
    try {
      files.set(p, readSymbols(p, f.text));
    } catch {
      // A file the reader cannot follow keeps its file-level map.
    }
  }
  const manifests = {};
  for (const p of facts.keys()) if (p.endsWith("Cargo.toml") || NAMES_MODULES.test(p)) manifests[p] = facts.get(p).text;
  // Settings the map itself does not hold count, too: `go.mod`.
  for (const p of listed) if (isManifest(p)) manifests[p] = (facts.get(p) ?? textOf(p))?.text ?? "";
  const { files: resolved, counts } = resolveRepo(files, { manifests, all: new Set(listed) });
  if (stats) Object.assign(stats, { links: counts });
  const link = (l) => ({ to: idOf(l.path), name: l.name, kind: l.kind, sure: l.sure, line: l.line });
  /**
   * What is sent of the calls of one definition or file: at most `most` links. The others go by their names alone, which reaches more and
   * misses nothing; `cut` only where a link has no name or there are too many of those, too: what it reaches is then not known in full.
   */
  const sent = (links, of, most) => {
    const [first, more] = links.length > most ? [[...links.filter((l) => !l.name), ...links.filter((l) => l.name)].slice(0, most), true] : [links, false];
    const left = more ? links.filter((l) => !first.includes(l)) : [];
    const said = [...new Set([...of.maybe, ...left.map((l) => l.name)])];
    // A name longer than the map keeps: a folder deep down, mostly.
    const maybe = said.filter((n) => n.length <= 300);
    const cut = of.cut || maybe.length > MAX_LINKS || maybe.length < said.length || left.some((l) => !l.name);
    return { links: first.map(link), ...(maybe.length ? { maybe: maybe.slice(0, MAX_LINKS) } : {}), ...(cut ? { cut: true } : {}) };
  };
  for (const [p, r] of resolved) {
    const item = items.get(idOf(p));
    const symbols = (most) => r.symbols.slice(0, MAX_SYMBOLS).map((s) => ({
      name: s.name.slice(0, 300),
      kind: s.kind,
      line: s.line,
      end: s.end,
      hash: s.hash,
      ...(s.sig ? { sig: s.sig } : {}),
      ...(s.doc ? { doc: s.doc } : {}),
      ...(s.exported ? { exported: true } : {}),
      ...(s.unknown ? { unknown: s.unknown } : {}),
      ...sent(s.links, s, most),
    }));
    let most = MAX_LINKS;
    item.symbols = symbols(most);
    while (most > 1 && Buffer.byteLength(JSON.stringify(item.symbols)) > MAX_ITEM) item.symbols = symbols((most = Math.floor(most / 2)));
    const { links, ...top } = sent(r.refs, r, MAX_LINKS);
    Object.assign(item, { refs: links, unknown: r.unknown, ...top });
    if (r.symbols.length > MAX_SYMBOLS) item.cut = true;
    item.mark = markOf(item);
  }
}

/** What a file defines and calls, in one short mark (ODIN-1139): lines, comments and what stands inside a definition do not change it. */
function markOf(item) {
  const calls = (links) => links.map((l) => [l.to, l.name, l.kind]);
  const defs = item.symbols.map((s) => [s.name, s.kind, calls(s.links), s.maybe ?? [], Boolean(s.cut), Boolean(s.unknown)]);
  return sha256(JSON.stringify([defs, calls(item.refs), item.maybe ?? [], Boolean(item.cut), Boolean(item.unknown)])).slice(0, 16);
}

/** Scan every repository under root: { parts, items, repos }. A repository's name is its folder name (suffixed if two share one). */
export function scanRoot(root, { depth = 3, ...deps } = {}) {
  const repos = discoverRepos(root, depth);
  const used = new Map();
  const all = { parts: [], items: [], repos: [], pipelines: [] };
  for (const repo of repos) {
    let name = basename(repo);
    const n = used.get(name) ?? 0;
    used.set(name, n + 1);
    if (n) name = `${name}-${n + 1}`;
    const r = scanRepo(repo, name, deps);
    all.parts.push(...r.parts);
    all.items.push(...r.items);
    all.repos.push(name);
    all.pipelines.push({ repo: name, ...pipelineOf(repo, deps) });
  }
  return all;
}

/**
 * Split a scan into deltas the server takes: at most `size` items and removed ids, and at most `bytes` of JSON each (ODIN-655). A
 * removed file whose content a new item carries travels with that item, so the server sees a move. One item over `bytes` goes alone.
 */
export function toDeltas(scan, previous = {}, { request, size = CHUNK, bytes = MAX_BYTES } = {}) {
  const current = new Set(scan.items.map((i) => i.id));
  const gone = new Set(Object.keys(previous).filter((id) => !current.has(id)));
  const goneByHash = new Map([...gone].map((id) => [previous[id], id]));
  const deltas = [];
  let d;
  let used;
  const open = () => {
    d = { source: "code", ...(request ? { request } : {}), parts: [], items: [], deleted: [] };
    used = Buffer.byteLength(JSON.stringify(d));
    deltas.push(d);
  };
  const put = ({ parts = [], items = [], deleted = [] }) => {
    const weight = [...parts, ...items, ...deleted].reduce((n, v) => n + Buffer.byteLength(JSON.stringify(v)) + 1, 0);
    const held = d.items.length + d.deleted.length;
    if (held + d.parts.length > 0 && (used + weight > bytes || held + items.length + deleted.length > size)) open();
    d.parts.push(...parts);
    d.items.push(...items);
    d.deleted.push(...deleted);
    used += weight;
  };
  const moves = scan.items.map((i) => {
    const from = goneByHash.get(i.hash);
    if (from === undefined) return { items: [i] };
    goneByHash.delete(i.hash);
    gone.delete(from);
    return { items: [i], deleted: [from] };
  });
  open();
  // ODIN-1042: each repository's pipeline jobs, with the first request.
  if (scan.pipelines?.length) {
    d.pipelines = scan.pipelines;
    used += Buffer.byteLength(JSON.stringify(d.pipelines));
  }
  for (const p of scan.parts) put({ parts: [p] });
  for (const id of gone) put({ deleted: [id] });
  for (const m of moves) put(m);
  return deltas;
}

export const hashes = (scan) => Object.fromEntries(scan.items.map((i) => [i.id, i.hash]));
export const summary = (scan, deltas) => ({
  repos: scan.repos,
  parts: scan.parts.length,
  items: scan.items.length,
  byKind: scan.items.reduce((m, i) => ({ ...m, [i.kind]: (m[i.kind] ?? 0) + 1 }), {}),
  links: scan.items.reduce((n, i) => n + i.links.length, 0),
  findings: scan.items.reduce((n, i) => n + i.findings.length, 0),
  deleted: deltas.reduce((n, d) => n + d.deleted.length, 0),
  deltas: deltas.length,
});
