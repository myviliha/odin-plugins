#!/usr/bin/env node
/**
 * /odin:map: scan the code under a folder and send its structure (never source text) to ODIN's Company Map.
 *   node map.mjs --project <id> [--session <S-XXXXXX>] [--root <dir>] [--request <text>] [--depth n] [--dry-run] [--json]
 *   --session names the conversation's ODIN session (the `Odin-Session` header): a device or personal sign-in reaches a project only
 *   through one (REQ-DEVICE-GRANTS FR-15, ODIN-686).
 *   VILIHA_API / VILIHA_TOKEN as the hooks. VILIHA_RECORD=off or VILIHA_MAP=off: nothing is sent.
 * The last sent ids and hashes are kept outside the repository, in ~/.config/viliha/map (VILIHA_MAP_DIR), one file per scanned folder,
 * so removed files are reported and only what changed is sent again. Nothing of ODIN's is written into the scanned folder.
 * Standard library only.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sessionHeader } from "../hooks/session.mjs";
import { token } from "../hooks/stream.mjs";
import { hashes, scanRoot, summary, toDeltas } from "./build.mjs";
import { discoverRepos } from "./files.mjs";
import { manifestsOf, repositoryOf } from "./parts.mjs";

export function parseArgs(argv) {
  const o = { json: false, dry: false, depth: 3 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (a === "--dry-run") o.dry = true;
    else if (["--project", "--session", "--root", "--request", "--depth"].includes(a)) o[a.slice(2)] = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  o.depth = Number(o.depth) || 3;
  return o;
}

export const paused = (env = process.env) => env.VILIHA_RECORD === "off" || env.VILIHA_MAP === "off";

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

/** Run one scan: returns { summary, sent, reports, error }. Never sends when dry, paused, or without a token. */
export async function run(opts, { env = process.env, fetchImpl = fetch, auth = token(env) } = {}) {
  const root = resolve(opts.root ?? process.cwd());
  const project = opts.project ?? env.VILIHA_PROJECT;
  if (!project) return { error: "no project: pass --project <id>" };
  const scan = scanRoot(root, { depth: opts.depth });
  const deltas = toDeltas(scan, readCache(root, project, env), { request: opts.request });
  const out = { summary: summary(scan, deltas), sent: false, reports: [] };
  if (opts.dry) return out;
  if (paused(env)) return { ...out, error: "ODIN recording is off for you: nothing was sent" };
  if (!auth) return { ...out, error: "not signed in: no ODIN token" };
  const api = (env.VILIHA_API ?? "https://api.viliha.com").replace(/\/+$/, "");
  for (const d of deltas) {
    let res;
    try {
      res = await fetchImpl(`${api}/v1/projects/${encodeURIComponent(project)}/map/delta`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${auth}`, ...sessionHeader(opts.session) }, body: JSON.stringify(d), signal: AbortSignal.timeout(60000) });
    } catch {
      return { ...out, error: "the ODIN server could not be reached" };
    }
    const body = await res.json().catch(() => ({}));
    if (res.status < 200 || res.status >= 300) return { ...out, error: `the server answered ${res.status}`, reports: [...out.reports, body] };
    out.reports.push(body);
  }
  writeCache(root, project, hashes(scan), env);
  // ODIN-206: each repository's parts and workflow, from its manifests reduced on this machine (no source text).
  out.parts = [];
  for (const repo of (opts.repos ?? discoverRepos)(root, opts.depth)) {
    const repository = (opts.repositoryOf ?? repositoryOf)(repo);
    const manifests = repository ? (opts.manifestsOf ?? manifestsOf)(repo) : [];
    if (!repository || !manifests.length) continue;
    try {
      const res = await fetchImpl(`${api}/v1/projects/${encodeURIComponent(project)}/parts`, { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${auth}`, ...sessionHeader(opts.session) }, body: JSON.stringify({ repository, manifests }), signal: AbortSignal.timeout(60000) });
      out.parts.push(await res.json().catch(() => ({ status: res.status })));
    } catch {
      out.parts.push({ repository, error: "the ODIN server could not be reached" });
    }
  }
  return { ...out, sent: true };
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
    for (const rep of r.reports ?? []) console.log(JSON.stringify(rep));
    if (r.error) console.error(r.error);
  }
  process.exit(r.error ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
