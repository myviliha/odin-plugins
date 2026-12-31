#!/usr/bin/env node
/**
 * /odin:tests: which tests the work in this repository can reach, each with its reason, and the shortest commands that run them
 * (ODIN-1139, REQ-FAST-LOOP). No test is run and none is skipped: ODIN watches how well it picks. Git is asked about the files, and
 * `rustc` and `python3` for their versions.
 *   node tests.mjs --project <id> [--session <S-XXXXXX>] [--root <dir>] [--base <branch or commit>] [--repo <name on the map>] [--json]
 *   node tests.mjs --project <id> --ran <pick> --log <file> [--all]     how a run ended; --all when every test of the repository ran
 * Sent: the names of the definitions that changed and what they call, a short mark of each file's structure and a hash of its content, and
 * which definitions use the clock, the network and the like. Never source text, and of an output only the names of the tests that ended. VILIHA_API / VILIHA_TOKEN as the hooks; VILIHA_RECORD=off or VILIHA_MAP=off:
 * nothing is sent. In a pipeline ODIN_ID_TOKEN, ODIN_COMPANY and ODIN_REPOSITORY take the token's place (ODIN-1141). Standard library only.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { token } from "../hooks/stream.mjs";
import { MAX_BYTES, scanRepo } from "./build.mjs";
import { changeOf, fileOf, nameOf, topOf } from "./change.mjs";
import { plainText } from "./files.mjs";
import { commandsFor, endedOf, onMap } from "./runner.mjs";
import { receipts } from "./reads.mjs";
import { AWAY, jobOf, paused, sender } from "./send.mjs";
import { stateOf, testSettings } from "./state.mjs";

export function parseArgs(argv) {
  const o = { json: false, all: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (a === "--all") o.all = true;
    else if (["--project", "--session", "--root", "--base", "--repo", "--ran", "--log"].includes(a) && argv[i + 1]) o[a.slice(2)] = argv[++i];
    else throw new Error(`unknown or unfinished argument ${a}`);
  }
  if (Boolean(o.ran) !== Boolean(o.log)) throw new Error("--ran <pick> goes with --log <file>: the output of the run");
  return o;
}

/** The repository's files as the runners read them. `own` turns a path of an output into one of the repository's, "" when it is none. */
export function files(repo) {
  const real = realpathSync(repo);
  const slashes = (p) => (sep === "\\" ? p.replaceAll("\\", "/") : p);
  return {
    has: (p) => existsSync(join(repo, p)),
    text: (p) => plainText(repo, p),
    own: (p) => {
      // The same file by another way: a folder may be a link.
      const ways = isAbsolute(p) ? [p, ...(existsSync(p) ? [realpathSync(p)] : [])] : [join(repo, p)];
      return slashes(ways.flatMap((w) => [repo, real].map((r) => relative(r, w))).find((r) => r && !/^\.\.([\\/]|$)/.test(r) && !isAbsolute(r)) ?? "");
    },
  };
}

/** The files that make a folder a package, as the server knows them. */
const MANIFEST = /(^|\/)(Cargo\.toml|package\.json|pyproject\.toml|setup\.py|go\.mod|pom\.xml|build\.gradle(\.kts)?|composer\.json|Gemfile)$/;
const testsOf = (scan) => scan.items.flatMap((i) => (i.symbols ?? []).filter((s) => s.kind === "test").map((s) => ({ file: i.path, name: s.name })));
const size = (v) => Buffer.byteLength(JSON.stringify(v));
/** The repository's tests as the map names them. */
export const scanned = (repo, name) => {
  const scan = scanRepo(repo, name);
  return { scan, tests: testsOf(scan) };
};
const refused = (r) => ({ error: r.status ? (r.body?.error?.message ?? r.body?.error ?? r.body?.message ?? `the server answered ${r.status}`) : AWAY });

/**
 * Tell ODIN how a run of `pick` ended: names of tests as the map has them, never a title made while running. `sampled`: those it had left
 * out that ran all the same (ODIN-1150).
 */
export async function report(opts, ended, { env = process.env, fetchImpl = fetch, auth = token(env) } = {}) {
  const repo = topOf(resolve(opts.root ?? process.cwd()));
  const send = sender(opts.project ?? env.VILIHA_PROJECT, opts.session, { env, fetchImpl, auth });
  const { scan, tests } = scanned(repo, opts.repo ?? nameOf(repo));
  const here = files(repo);
  const failed = onMap(ended.failed, here, tests);
  // One name can stand for many cases, and a file can fail whole: what failed with it did not pass.
  const bad = (t) => failed.some((f) => f.file === t.file && (!f.name || f.name === t.name));
  const passed = onMap(ended.passed, here, tests, { one: true }).filter((t) => t.name && !bad(t));
  const ran = { pick: opts.pick, all: opts.all, failed, passed, state: stateOf(repo, scan)?.mark, ...(ended.sampled?.length ? { sampled: ended.sampled } : {}) };
  // What failed is what is learned from: a list of passed tests too long for one request is left out, and with it their receipts.
  const r = await send("POST", "/map/tests/run", size(ran) > MAX_BYTES ? { ...ran, passed: [] } : ran);
  return r.ok ? r.body : refused(r);
}

/** ODIN's answer for this change. A map of another day is made good with the files it asks for, as many as one request takes. */
async function ask(send, change) {
  const items = change.scan.items.filter((i) => i.mark);
  // Where the packages are now: the map may be of a day before one of them.
  const manifests = change.now.items.map((i) => i.path).filter((p) => p && MANIFEST.test(p));
  let question = { repo: change.name, files: change.files, marks: Object.fromEntries(items.map((i) => [i.path, i.mark])), ...(manifests.length <= 5000 ? { manifests } : {}) };
  // The state of the code goes along where it fits: without it no receipt is read or made.
  if (change.state && size(question) + size(change.state) < MAX_BYTES * 0.75) question = { ...question, now: change.state };
  if (size(question) > MAX_BYTES) return { ok: true, status: 200, body: { whole: true, why_whole: "the change is larger than one question", tests: [], packages: [] } };
  const first = await send("POST", "/map/tests", question);
  if (!first.ok || !Array.isArray(first.body?.give)) return first;
  const wanted = new Set(first.body.give);
  const known = [];
  let left = MAX_BYTES - size(question) - 64;
  for (const item of items.filter((i) => wanted.has(i.path))) {
    const file = fileOf(item, change.own);
    if ((left -= size(file) + 1) < 0) break;
    known.push(file);
  }
  return send("POST", "/map/tests", { ...question, known });
}

export async function run(opts, { env = process.env, fetchImpl = fetch, auth = token(env) } = {}) {
  const project = opts.project ?? env.VILIHA_PROJECT;
  if (!project) return { error: "no project: pass --project <id>" };
  const repo = topOf(resolve(opts.root ?? process.cwd()));
  if (!repo) return { error: "this folder is not in a git repository" };
  if (paused(env)) return { error: "ODIN recording is off for you: nothing was sent, so run every test" };
  if (!auth && !jobOf(env)) return { error: "not signed in: no ODIN token" };
  const send = sender(project, opts.session, { env, fetchImpl, auth });
  const name = opts.repo ?? nameOf(repo);

  if (opts.ran) {
    let text;
    try {
      text = readFileSync(resolve(opts.log), "utf8");
    } catch {
      return { error: `the output ${opts.log} could not be read` };
    }
    const here = files(repo);
    const found = endedOf(text, here, scanned(repo, name).tests);
    if (!found) return { error: "no test results were found in this output, so nothing was reported. ODIN reads cargo test, pytest, node --test --test-reporter=tap, and the JSON of vitest and jest" };
    if (found.broken) return { error: "this run did not finish (something did not compile, or it was stopped), so nothing was reported" };
    const r = await report({ ...opts, project, pick: opts.ran }, found, { env, fetchImpl, auth });
    return r.error ? r : { ran: found.ran, failed: found.failed, ...r };
  }

  const change = changeOf(repo, { base: opts.base, name });
  if (!change) return { error: opts.base ? `${opts.base} is not a branch or commit here` : "no main branch was found to compare with: pass --base <branch or commit>" };
  if (!change.files.length) return { base: change.base, changed: 0, tests: [], commands: [], say: "Nothing changed since the work started, so no test is reached." };
  const r = await ask(send, { ...change, state: stateOf(repo, change.now) });
  if (!r.ok) return refused(r);
  // An answer that says neither which tests nor every test, as a page of a proxy in between, says nothing: never "no test is reached".
  if (!Array.isArray(r.body?.tests) && r.body?.whole !== true) return { error: "the server's answer could not be read, so run every test" };
  const all = testsOf(change.now);
  const { whole = false } = r.body;
  const [picked, packages, skip] = [r.body.tests, r.body.packages, r.body.skip].map((l) => (Array.isArray(l) ? l : []));
  // What passed already on this same code is left out, where the project's administrator allows it (`skip`). Only of tests picked one by
  // one: where ODIN is not sure and takes a package or everything, that runs whole.
  const key = (t) => `${t.file}\0${t.name}`;
  const out = new Set(skip.map(key));
  // `by_reads`: tests that use files and nothing else, each with a print of the code it reaches and whether it passed on that. Which files
  // they read, this machine knows, where the project keeps that.
  const { reads, reads_days: days } = testSettings(repo);
  const read = reads && !jobOf(env) && Array.isArray(r.body.by_reads) ? receipts(repo, { env, days }) : null;
  const same = read ? r.body.by_reads.filter((t) => t?.passed === true && typeof t.file === "string" && typeof t.name === "string" && !out.has(key(t)) && read.has(t)) : [];
  for (const t of same) out.add(key(t));
  const kept = picked.filter((t) => !out.has(key(t)));
  // A map of another day can name a test of a file that is no more. Only a file and a name the scan found here are ever run, whatever an
  // answer names: of a file whose test is not known, all of it.
  const here = files(repo);
  const own = new Set(change.now.items.map((i) => i.path));
  const names = new Set(all.map(key));
  const tests = kept.filter((t) => own.has(t.file) && here.has(t.file)).map((t) => (names.has(key(t)) ? t : { ...t, name: "" }));
  const say = [r.body.say, ...(change.last ? ["Compared with the last commit only: after a push of several, name the commit before them with --base."] : [])].filter(Boolean).join(" ");
  // `files` also holds those whose links moved with the change; the person is told how many they changed.
  return { base: change.base, changed: change.changed, ...r.body, ...(say ? { say } : {}), left_out: whole ? 0 : picked.length - kept.length, ...(!whole && same.length ? { read_the_same: same.length } : {}), ...commandsFor(here, { tests, packages: packages.map((p) => p.path), whole }, all) };
}

/** For a person: what to run first, and why; the whole list is in --json. */
export function told(r) {
  if (r.error) return r.error;
  if (r.runs !== undefined) return [`${r.ran} tests ran, ${r.failed.length} failed, ${r.missed.length} of them not picked by ODIN.`, ...r.missed.map((m) => `  not picked: ${m.name || "a test the map does not know"} (${m.file})`), ...(r.not_judged?.length ? [r.why_not_judged, ...r.not_judged.map((m) => `  not judged: ${m.name || "a test the map does not know"} (${m.file})`)] : []), r.say].join("\n");
  const lines = [r.whole ? `Every test: ${r.why_whole ?? "ODIN cannot tell what this change reaches"}.` : `${r.counts?.picked ?? 0} of ${r.counts?.all ?? 0} tests can reach this change (${r.changed} files).`];
  if (r.receipts?.passed_already) lines.push(`${r.receipts.passed_already} of them passed already on this same code${r.left_out ? `, ${r.left_out} left out` : ""}.`);
  if (r.read_the_same) lines.push(`${r.read_the_same} left out here: they passed on this same code, and every file they read is as it was.`);
  if (r.receipts?.unsteady?.length) lines.push(`Passed and failed on the same code, so they always run: ${r.receipts.unsteady.join(", ")}`);
  for (const p of r.packages ?? []) lines.push(`  whole package ${p.path || "."}: ${p.why}`);
  for (const t of (r.tests ?? []).slice(0, 20)) lines.push(`  ${t.name || "the whole file"} (${t.file}): ${t.why}`);
  if (r.tests?.length > 20) lines.push(`  and ${r.tests.length - 20} more`);
  if (r.not_shown) lines.push(`  ${r.not_shown} more are reached than one answer names, and are not in the commands: run every test.`);
  for (const c of r.commands ?? []) lines.push(c);
  for (const c of r.apart ?? []) lines.push(`In a browser, where this project runs them: ${c}`);
  if (r.unknown?.length) lines.push(`No test tool is known for: ${r.unknown.join(", ")}`);
  if (r.pick) lines.push(`Pick ${r.pick}`);
  if (r.say) lines.push(r.say);
  return lines.join("\n");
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
  else (r.error ? console.error : console.log)(told(r));
  process.exit(r.error ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
