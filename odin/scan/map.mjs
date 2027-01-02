#!/usr/bin/env node
/**
 * /odin:map: scan the code under a folder and send its structure (never source text) to ODIN's Company Map.
 *   node map.mjs --project <id> [--session <S-XXXXXX>] [--root <dir>] [--request <text>] [--depth n] [--no-docs] [--dry-run] [--json]
 *   --session names the conversation's ODIN session (the `Odin-Session` header): a device or personal sign-in reaches a project only
 *   through one (REQ-DEVICE-GRANTS FR-15, ODIN-686).
 *   --dry-run sends nothing and shows what would be sent: counts, examples, and a file of this machine that lists every item.
 *   --no-docs leaves out the definitions' own doc comments.
 *   VILIHA_API / VILIHA_TOKEN as the hooks. VILIHA_RECORD=off or VILIHA_MAP=off: nothing is sent.
 * The last sent ids and hashes are kept outside the repository, in ~/.config/viliha/map (VILIHA_MAP_DIR), one file per scanned folder,
 * so removed files are reported and only what changed is sent again. Nothing of ODIN's is written into the scanned folder.
 * Standard library only.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { token } from "../hooks/stream.mjs";
import { hashes, scanRoot, summary, toDeltas } from "./build.mjs";
import { discoverRepos } from "./files.mjs";
import { manifestsOf, repositoryOf } from "./parts.mjs";
import { AWAY, paused, sender } from "./send.mjs";

export function parseArgs(argv) {
  const o = { json: false, dry: false, depth: 3 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (a === "--dry-run") o.dry = true;
    else if (a === "--no-docs") o.docs = false;
    else if (["--project", "--session", "--root", "--request", "--depth"].includes(a)) o[a.slice(2)] = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  o.depth = Number(o.depth) || 3;
  return o;
}

export const cacheDir = (env = process.env) => env.VILIHA_MAP_DIR || join(homedir(), ".config", "viliha", "map");
const cachePath = (root, env = process.env) => join(cacheDir(env), `${createHash("sha256").update(resolve(root)).digest("hex").slice(0, 32)}.json`);
const readAll = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** Older versions kept the cache inside the repository (<root>/.odin): take it over once and remove what we left there. */
function takeOver(root, env) {
  const old = join(root, ".odin");
  const file = join(old, "map-cache.json");
  if (!existsSync(file)) return;
  const was = readAll(file);
  if (was && !existsSync(cachePath(root, env))) {
    mkdirSync(cacheDir(env), { recursive: true, mode: 0o700 });
    writeFileSync(cachePath(root, env), JSON.stringify(was), { mode: 0o600 });
  }
  rmSync(file, { force: true });
  try {
    if (readdirSync(old).every((n) => n === ".gitignore")) rmSync(old, { recursive: true, force: true });
  } catch {
    // leave it
  }
}

export function readCache(root, project, env = process.env) {
  takeOver(root, env);
  return (readAll(cachePath(root, env)) ?? {})[project] ?? {};
}
export function writeCache(root, project, ids, env = process.env) {
  const all = readAll(cachePath(root, env)) ?? {};
  mkdirSync(cacheDir(env), { recursive: true, mode: 0o700 });
  writeFileSync(cachePath(root, env), JSON.stringify({ ...all, [project]: ids }), { mode: 0o600 });
}

/** What a scan would send, for a person to look at before it leaves: by language and kind, some of each, and all of it in a file here. */
export function preview(scan, file, parts = []) {
  const count = (list) => Object.fromEntries([...list.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]));
  const symbols = scan.items.flatMap((i) => i.symbols ?? []);
  const kinds = [...new Set(scan.items.map((i) => i.kind))];
  const lines = scan.items.flatMap((i) => [`${i.kind}\t${i.title}`, ...(i.symbols ?? []).map((s) => `  ${s.kind}\t${s.name}${s.doc ? `\tdoc comment: ${s.doc.replace(/\s+/g, " ")}` : ""}`), ...(i.findings ?? []).map((f) => `  finding\t${JSON.stringify(f)}`), ...(i.links ?? []).map((l) => `  ${l.kind}\t${l.to}`)]);
  for (const p of scan.pipelines ?? []) lines.push(`pipeline\t${JSON.stringify(p)}`);
  for (const { repository, manifests } of parts) for (const m of manifests) lines.push(`manifest\t${repository}\t${JSON.stringify(m)}`);
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 });
  return {
    files: count(scan.items.filter((i) => i.kind === "code").map((i) => extname(i.path) || "other")),
    examples: Object.fromEntries(kinds.map((k) => [k, scan.items.filter((i) => i.kind === k).slice(0, 5).map((i) => i.title)])),
    definitions: symbols.length,
    doc_comments: symbols.filter((s) => s.doc).length,
    findings: scan.items.reduce((n, i) => n + (i.findings?.length ?? 0), 0),
    pipelines: (scan.pipelines ?? []).length,
    manifests: count(parts.flatMap((p) => p.manifests.map((m) => m.path.split("/").at(-1)))),
    never_sent: "the text of a source file, and values that look secret; of a manifest only what the list shows",
    list: file,
  };
}

/** Each repository's manifests as they are sent, reduced on this machine (ODIN-206). */
function* partsOf(root, opts) {
  for (const repo of (opts.repos ?? discoverRepos)(root, opts.depth)) {
    const repository = (opts.repositoryOf ?? repositoryOf)(repo);
    const manifests = repository ? (opts.manifestsOf ?? manifestsOf)(repo) : [];
    if (repository && manifests.length) yield { repository, manifests };
  }
}

/** Run one scan: returns { summary, sent, reports, error }. Never sends when dry, paused, or without a token. */
export async function run(opts, { env = process.env, fetchImpl = fetch, auth = token(env) } = {}) {
  const root = resolve(opts.root ?? process.cwd());
  const project = opts.project ?? env.VILIHA_PROJECT;
  if (!project) return { error: "no project: pass --project <id>" };
  const scan = scanRoot(root, { depth: opts.depth });
  if (opts.docs === false) for (const i of scan.items) for (const s of i.symbols ?? []) delete s.doc;
  const deltas = toDeltas(scan, readCache(root, project, env), { request: opts.request });
  const out = { summary: summary(scan, deltas), sent: false, reports: [] };
  if (opts.dry) return { ...out, would_send: preview(scan, cachePath(root, env).replace(/\.json$/, ".preview.txt"), [...partsOf(root, opts)]) };
  if (paused(env)) return { ...out, error: "ODIN recording is off for you: nothing was sent" };
  if (!auth) return { ...out, error: "not signed in: no ODIN token" };
  const send = sender(project, opts.session, { env, fetchImpl, auth });
  for (const d of deltas) {
    const { status, ok, body } = await send("POST", "/map/delta", d);
    if (!status) return { ...out, error: AWAY };
    if (!ok) return { ...out, error: `the server answered ${status}`, reports: [...out.reports, body] };
    out.reports.push(body);
  }
  writeCache(root, project, hashes(scan), env);
  // ODIN-206: each repository's parts and workflow, from its manifests reduced on this machine (no source text).
  out.parts = [];
  for (const { repository, manifests } of partsOf(root, opts)) {
    const { status, ok, body } = await send("PUT", "/parts", { repository, manifests });
    out.parts.push(ok ? body : { repository, error: status ? (body?.error?.message ?? body?.error ?? body?.message ?? `the server answered ${status}`) : AWAY });
  }
  // The code is there; that its parts are not must not read as all being well (ODIN-1169).
  const failed = out.parts.filter((p) => p?.error);
  return { ...out, sent: true, ...(failed.length ? { error: `the code was sent, but not the parts of ${failed.length === 1 ? "1 repository" : `${failed.length} repositories`}: ${failed[0].repository}: ${typeof failed[0].error === "string" ? failed[0].error : "refused"}` } : {}) };
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  const r = await run(opts);
  if (opts.json) console.log(JSON.stringify(r, null, 2));
  else {
    const s = r.summary;
    if (s) console.log(`${opts.dry ? "Would send" : r.sent ? "Sent" : "Scanned"}: ${s.items} items in ${s.parts} parts from ${s.repos.length} repos (${s.links} links, ${s.findings} findings, ${s.deleted} removed, ${s.deltas} requests).`);
    const w = r.would_send;
    if (w) {
      console.log(`Files: ${Object.entries(w.files).map(([k, n]) => `${n} ${k}`).join(", ")}. Definitions: ${w.definitions}, ${w.doc_comments} with their doc comment (--no-docs leaves those out).`);
      for (const [kind, some] of Object.entries(w.examples)) console.log(`  ${kind}: ${some.join(", ")}`);
      console.log(`Findings: ${w.findings}. Pipelines: ${w.pipelines}. Manifests, reduced: ${Object.entries(w.manifests).map(([k, n]) => `${n} ${k}`).join(", ") || "none"}.`);
      console.log(`Never sent: ${w.never_sent}. Listed in ${w.list}: every item, finding, link of a file, pipeline and manifest, without sizes, hashes and what single definitions call`);
    }
    for (const rep of r.reports ?? []) console.log(JSON.stringify(rep));
    if (r.error) console.error(r.error);
  }
  // Never process.exit here: into a pipe it cuts what is not written yet, at 64 KB (ODIN-1168).
  process.exitCode = r.error ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
