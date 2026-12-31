#!/usr/bin/env node
/**
 * /odin:speed: slow build and test settings of a repository, and what a faster one brings here (ODIN-1144, FL-10).
 *   node doctor.mjs [--root <dir>] [--json]                       what was found: nothing is run
 *   node doctor.mjs --measure <id> [--rounds <n>] [--package <p>]  time it before and after, on this machine
 * No file of the repository is changed, here or while measuring: the faster setting is given as a flag, and caches go to a folder that is
 * deleted. The change itself is told in words, for the person to say yes to. No number is shown that was not measured. Nothing is sent.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { topOf } from "./change.mjs";
import { argv, cleanEnv, startable, tops } from "./check.mjs";
import { plainText } from "./files.mjs";
import { inDir as at, quote } from "./runner.mjs";

/** A lint script that only reads: eslint, folders, and flags that write nothing. Any other flag, or a second command, is left alone. */
const LINT = /^eslint(?:\s+(?:--quiet|--max-warnings(?:=|\s+)\d+|--ext(?:=|\s+)[\w.,]+|(?!-)[\w./-]+))*\s*$/;
const under = (dir, name) => (dir ? `${dir}/${name}` : name);
/** JSON with comments and trailing commas, as tsconfig allows; {} when it cannot be read. */
const loose = (text) => {
  try {
    const read = JSON.parse(text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, s) => s ?? "").replace(/,(\s*[}\]])/g, "$1"));
    return read && typeof read === "object" ? read : {};
  } catch {
    return {};
  }
};

/**
 * What could be faster: [{ id, file, found, change, risk, before, after, cached }]. `before` and `after` are command lines; `{tmp}` in them
 * is a folder of the measurement's own. `cached`: the setting helps from the second run on, so the first one is not timed.
 */
export function findings({ paths: all, text }) {
  // An example or a fixture is built by nobody every day.
  const paths = all.filter((p) => !/(^|\/)(fixtures?|examples?|templates?)\//.test(p));
  const out = [];
  for (const dir of tops(paths, "Cargo.toml")) {
    const file = under(dir, "Cargo.toml");
    const table = (name) => text(file).split(/^(?=\[)/m).filter((s) => s.startsWith(`[${name}]`)).join("");
    if (!/^\s*debug\s*=/m.test(table("profile.dev")) && !/^\s*dev\.debug\s*=/m.test(table("profile")))
      out.push({ id: `cargo-debug${dir ? `:${dir}` : ""}`, file, rust: true, dir, found: "Every build writes full debug information.", change: 'under [profile.dev]: debug = "line-tables-only"', risk: "A backtrace still names file and line; a debugger no longer shows the values of variables.", before: at(dir, "cargo test --no-run --locked"), after: at(dir, "cargo test --no-run --locked --config profile.dev.debug='\"line-tables-only\"'") });
  }
  for (const dir of paths.filter((p) => /(^|\/)package\.json$/.test(p)).map((p) => p.replace(/\/?package\.json$/, ""))) {
    const config = under(dir, "tsconfig.json");
    const o = paths.includes(config) ? loose(text(config)) : null;
    const flags = o?.compilerOptions ?? {};
    // One that builds on another file is not judged: the setting may stand there.
    if (o && !o.extends && Object.keys(flags).length) {
      if (flags.incremental !== true && !flags.composite)
        out.push({ id: `ts-incremental${dir ? `:${dir}` : ""}`, file: config, found: "Each type check starts from nothing.", change: 'in compilerOptions: "incremental": true', risk: "It writes a tsconfig.tsbuildinfo beside the output: git should ignore it.", before: at(dir, "npx tsc --noEmit"), after: at(dir, "npx tsc --noEmit --incremental --tsBuildInfoFile {tmp}/ts.tsbuildinfo"), cached: true });
      // One that keeps what it knows would write that beside the output, and its second run would be fast whatever the setting: off for both.
      const fresh = `npx tsc --noEmit${flags.incremental === true ? " --incremental false" : ""}`;
      if (flags.skipLibCheck !== true && !flags.composite)
        out.push({ id: `ts-skip-lib${dir ? `:${dir}` : ""}`, file: config, found: "The type files of every package are checked each time.", change: 'in compilerOptions: "skipLibCheck": true', risk: "Two packages whose types contradict each other are no longer told.", before: at(dir, fresh), after: at(dir, `${fresh} --skipLibCheck`) });
    }
    const pack = loose(text(under(dir, "package.json")));
    const lint = pack.scripts?.lint;
    if (typeof lint === "string" && LINT.test(lint))
      out.push({ id: `eslint-cache${dir ? `:${dir}` : ""}`, file: under(dir, "package.json"), found: "Lint reads every file each time.", change: `the script lint: ${lint} --cache`, risk: "A rule that needs types from another file may miss a change in that file. It writes .eslintcache: git should ignore it.", before: at(dir, `npx ${lint}`), after: at(dir, `npx ${lint} --cache --cache-location {tmp}/eslint`), cached: true });
    const vite = ["vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs", "vite.config.ts", "vite.config.js"].map((n) => under(dir, n)).find((p) => paths.includes(p));
    if (vite && (pack.devDependencies?.vitest || pack.dependencies?.vitest) && !/\bpool\b/.test(text(vite)))
      out.push({ id: `vitest-threads${dir ? `:${dir}` : ""}`, file: vite, found: "Each test file starts a process of its own.", change: 'in test: pool: "threads"', risk: "A package with native code, or a test that changes the folder it runs in, may fail in a thread.", before: at(dir, "npx vitest run"), after: at(dir, "npx vitest run --pool=threads") });
  }
  return out;
}

/** The tool that runs now, so that it ends with this program. */
let running = null;

/** Run one command line without a shell: the milliseconds it took, or null when it failed. */
function timed(line, repo, env) {
  const { dir, args: named } = argv(line);
  const args = startable(named);
  return new Promise((done) => {
    const from = performance.now();
    const child = spawn(args[0], args.slice(1), { cwd: join(repo, dir), env: cleanEnv(env), stdio: "ignore" });
    running = child;
    child.on("error", () => done(null));
    child.on("close", (code) => done(code === 0 ? performance.now() - from : null));
  }).finally(() => (running = null));
}

const middle = (list) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * Before and after, in turns, so that a machine that warms up or slows down favours neither: the middle of `rounds` each. A Rust build is
 * timed as a developer meets it: built once, then again after one source file was touched (its content stays).
 */
export async function measure(repo, finding, { rounds = 3, pack, env = process.env, time = timed } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "odin-speed-"));
  const clean = () => rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  // Stopped halfway, its folder (a build can be gigabytes) and the tool it started go too.
  const stop = () => {
    const child = running;
    const end = () => (clean(), process.exit(130));
    if (!child) return end();
    child.once("close", end);
    child.kill();
  };
  const SIGNALS = ["SIGINT", "SIGTERM"];
  for (const s of SIGNALS) process.once(s, stop);
  try {
    const sides = ["before", "after"].map((side) => ({ side, line: finding[side].replace(/\{tmp\}([\w./-]*)/g, (_, rest) => quote(tmp + rest)), ms: [] }));
    let touch = () => {};
    if (finding.rust) {
      const crate = pack ? execFileSync("git", ["-C", repo, "ls-files", "*Cargo.toml"], { encoding: "utf8" }).split("\n").find((p) => p && new RegExp(`^name\\s*=\\s*"${pack.replace(/[^\w-]/g, "")}"`, "m").test(plainText(repo, p))) : under(finding.dir, "Cargo.toml");
      const source = crate && ["src/lib.rs", "src/main.rs"].map((s) => join(repo, crate.replace(/Cargo\.toml$/, ""), s)).find((p) => lstatSync(p, { throwIfNoEntry: false })?.isFile() && realpathSync(p).startsWith(`${realpathSync(repo)}${sep}`));
      if (!source) return { error: pack ? `no package ${pack} with a source file was found` : "name one package to build: --package <name>" };
      touch = () => utimesSync(source, new Date(), new Date());
      for (const s of sides) s.line = s.line.replace("cargo test --no-run", `cargo test --no-run --target-dir ${quote(join(tmp, s.side))}${pack ? ` -p ${quote(pack)}` : ""}`);
    }
    for (const s of sides) if ((finding.rust || finding.cached || s.side === "before") && (await time(s.line, repo, env)) === null) return { error: `${s.line} failed, so nothing was measured` };
    for (let i = 0; i < rounds; i++)
      for (const s of i % 2 ? [...sides].reverse() : sides) {
        touch();
        const ms = await time(s.line, repo, env);
        if (ms === null) return { error: `${s.line} failed, so nothing was measured` };
        s.ms.push(ms);
      }
    const [before, after] = sides.map((s) => middle(s.ms));
    // Runs that overlap prove nothing.
    const clear = Math.max(...sides[1].ms) < Math.min(...sides[0].ms);
    return { rounds, before_ms: Math.round(before), after_ms: Math.round(after), faster: clear, all_ms: sides.map((s) => s.ms.map(Math.round)) };
  } finally {
    for (const s of SIGNALS) process.removeListener(s, stop);
    clean();
  }
}

export function parseArgs(argv) {
  const o = { json: false, rounds: 3 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (["--root", "--measure", "--rounds", "--package"].includes(a) && argv[i + 1]) o[a.slice(2)] = argv[++i];
    else throw new Error(`unknown or unfinished argument ${a}`);
  }
  o.rounds = Number(o.rounds);
  if (!Number.isInteger(o.rounds) || o.rounds < 1 || o.rounds > 20) throw new Error("--rounds is a number from 1 to 20");
  return o;
}

export async function run(opts, deps = {}) {
  const repo = topOf(resolve(opts.root ?? process.cwd()));
  if (!repo) return { error: "this folder is not in a git repository" };
  const paths = execFileSync("git", ["-C", repo, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).split("\0").filter((p) => p && existsSync(join(repo, p)));
  const found = findings({ paths, text: (p) => plainText(repo, p) });
  if (!opts.measure) return { findings: found };
  const one = found.find((f) => f.id === opts.measure);
  if (!one) return { error: `${opts.measure} was not found here${found.length ? `: ${found.map((f) => f.id).join(", ")}` : ""}` };
  const r = await measure(repo, one, { rounds: opts.rounds, pack: opts.package, ...deps });
  return r.error ? r : { finding: one, ...r };
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
export function told(r) {
  if (r.error) return r.error;
  if (r.findings) {
    if (!r.findings.length) return "No slow setting that ODIN knows was found.";
    // The same setting in several packages is told once, with where.
    const kinds = new Map();
    for (const f of r.findings) kinds.set(f.id.split(":")[0], [...(kinds.get(f.id.split(":")[0]) ?? []), f]);
    const lines = [...kinds.values()].map((all) => {
      const more = all.length > 5 ? ` and ${all.length - 5} more (--json names them)` : "";
      return `${all.slice(0, 5).map((f) => `${f.id} (${f.file})`).join(", ")}${more}: ${all[0].found}\n  change: ${all[0].change}\n  mind: ${all[0].risk}`;
    });
    return [...lines, "Nothing was measured or changed. Measure one with --measure <id>."].join("\n");
  }
  const line = `${r.finding.id}: ${seconds(r.before_ms)} before, ${seconds(r.after_ms)} after (the middle of ${r.rounds} runs each, on this machine).`;
  return r.faster ? `${line}\nChange, once you say yes: ${r.finding.change} (${r.finding.file}). Mind: ${r.finding.risk}` : `${line}\nThe runs overlap or it is slower: it is not worth changing here.`;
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
  (r.error ? console.error : console.log)(opts.json ? JSON.stringify(r, null, 2) : told(r));
  process.exitCode = r.error ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
