#!/usr/bin/env node
/**
 * /odin:speed: slow build and test settings of a repository, and what a faster one brings here (ODIN-1144, FL-10), and what a native
 * checker of types that is on this machine already says beside the project's own (ODIN-1150). None is ever installed.
 *   node doctor.mjs [--root <dir>] [--json]                       what was found: nothing is run
 *   node doctor.mjs --measure <id> [--rounds <n>] [--package <p>]  time it before and after, on this machine
 * No file of the repository is changed, here or while measuring: the faster setting is given as a flag, and caches go to a folder that is
 * deleted. The change itself is told in words, for the person to say yes to. No number is shown that was not measured. Nothing is sent.
 */
import { execFileSync, spawn } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, posix, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { topOf } from "./change.mjs";
import { argv, cargoTops, cleanEnv, startable, typesBy } from "./check.mjs";
import { plainText } from "./files.mjs";
import { asked, LINT, problemsOf } from "./problems.mjs";
import { inDir as at, quote } from "./runner.mjs";

/** How long one run of a checker may take, in seconds: VILIHA_SPEED_LIMIT sets another. */
const LIMIT = 600;
/** Of the errors only one of two checkers has, as many are shown to a person; --json has all of them. */
const SHOWN = 20;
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

const major = (version) => Number(String(version ?? "").match(/(\d+)\./)?.[1] ?? Number.NaN);
/** The version a package.json text gives, when it is TypeScript's own or the native one's. */
const versionOf = (said, names = /^(typescript|@typescript\/native-preview)$/) => {
  const p = loose(said ?? "");
  return names.test(p.name ?? "") ? p.version : undefined;
};
const above = (dir) => (dir ? [dir, ...above(dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "")] : [""]);

/**
 * The native checkers of TypeScript that this machine has outside the repository: { tsc, ftl }. `tsc` is the script of a TypeScript 7 a
 * person installed for themselves, `ftl` whether ftl-ts is there. They are found by their files; none is started here.
 */
export function onMachine(env = process.env) {
  const found = { tsc: null, ftl: null };
  for (const dir of String(env.PATH ?? "").split(delimiter).filter((d) => d && isAbsolute(d))) {
    for (const name of ["tsc", "tsgo", "ftl-ts", "ftl-ts.exe"]) {
      const at = join(dir, name);
      try {
        accessSync(at, constants.X_OK);
        const real = realpathSync(at);
        if (!statSync(real).isFile()) continue;
        if (name.startsWith("ftl-ts")) found.ftl ??= at;
        else if (/\.[cm]?js$/.test(real) || basename(dirname(real)) === "bin") {
          // `lib/node_modules/typescript/bin/tsc`: whose it is stands two folders up.
          const version = versionOf(readFileSync(join(dirname(dirname(real)), "package.json"), "utf8"));
          if (major(version) >= 7) found.tsc ??= { script: real, version };
        }
      } catch {
        // Not there, or not one of these.
      }
    }
  }
  return found;
}

/**
 * The native checkers that can look at the package in `dir`, where its own TypeScript is of before 7 (ODIN-1150): one for each kind,
 * TypeScript 7 first. The project's own goes on deciding, so there is nothing to change in the repository.
 */
function nativeFor({ paths, text }, dir, native, fresh) {
  const own = above(dir).map((d) => versionOf(text(under(d, "node_modules/typescript/package.json")), /^typescript$/)).find(Boolean);
  const named = above(dir).map((d) => loose(text(under(d, "package.json")))).map((p) => p.devDependencies?.typescript ?? p.dependencies?.typescript).find(Boolean);
  const version = own ?? (/^[\^~]?\d+\./.test(named ?? "") ? named : undefined);
  if (!(major(version) <= 6) || typesBy({ paths, text }, dir).tool !== "tsc") return [];
  const up = (d) => "../".repeat(dir ? dir.split("/").length - (d ? d.split("/").length : 0) : 0);
  const args = fresh.replace(/^npx tsc/, "");
  let seven = null;
  for (const d of above(dir)) {
    const preview = versionOf(text(under(d, "node_modules/@typescript/native-preview/package.json")));
    if (preview) seven ??= { line: `npx tsgo${args}`, version: preview };
    // A second TypeScript under a name of its own: `"typescript7": "npm:typescript@7"`.
    const p = loose(text(under(d, "package.json")));
    for (const [name, said] of Object.entries({ ...p.dependencies, ...p.devDependencies })) {
      const its = /^npm:typescript@/.test(said) && /^(@[\w.-]+\/)?[\w.-]+$/.test(name) ? versionOf(text(under(d, `node_modules/${name}/package.json`))) : undefined;
      if (major(its) >= 7) seven ??= { line: `node ${quote(`${up(d)}node_modules/${name}/bin/tsc`)}${args}`, version: its };
    }
  }
  if (!seven && native.tsc) seven = { line: `node ${quote(native.tsc.script)}${args}`, version: native.tsc.version };
  const ftl = above(dir).some((d) => native.has?.(under(d, "node_modules/.bin/ftl-ts"))) || native.ftl;
  const one = (kind, name, line) => ({
    id: `${kind}${dir ? `:${dir}` : ""}`, file: under(dir, "tsconfig.json"), compare: true, dir,
    found: `The types are checked by TypeScript ${version}, and this machine has ${name}.`,
    change: `nothing in the repository: run ${line} for a quick look while you work`,
    risk: "The project's own checker still decides before a merge: the two can tell different errors.",
    before: at(dir, fresh), after: at(dir, line),
  });
  return [...(seven ? [one("ts-native", `the native TypeScript ${seven.version}`, seven.line)] : []), ...(ftl ? [{ ...one("ts-native-ftl", "ftl-ts", `npx ftl-ts${args}`), hint: "ODIN starts ftl-ts only where npx finds it, in the project or among npm's own programs; elsewhere run it yourself beside the project's checker" }] : [])];
}

/**
 * The compiler's options of a tsconfig, with those of the files it builds on, the one of them the others build on, and which of them has the
 * last word on each option: { options, base, by }. A package of this repository is read too; null where one of them is another's or is not there: a setting may stand in it, so nothing is said of it (ODIN-1168).
 */
function optionsOf({ paths, text, packages }, file, seen = []) {
  if (!paths.includes(file) || seen.includes(file)) return null;
  const own = loose(text(file));
  let [options, base, by] = [{}, file, {}];
  for (const said of [own.extends ?? []].flat()) {
    if (typeof said !== "string") return null;
    const [, name, rest] = said.match(/^((?:@[^/]+\/)?[^/]+)(?:\/(.*))?$/) ?? [];
    const near = /^\.{1,2}(\/|$)/.test(said);
    if (!near && !packages.has(name)) return null;
    const at = near ? posix.join(posix.dirname(file), said) : under(packages.get(name), rest || "tsconfig.json");
    const up = optionsOf({ paths, text, packages }, [at, `${at}.json`].find((p) => paths.includes(p)) ?? at, [...seen, file]);
    if (!up) return null;
    [options, base, by] = [{ ...options, ...up.options }, up.base, { ...by, ...up.by }];
  }
  for (const name of Object.keys(own.compilerOptions ?? {})) by[name] = file;
  return { options: { ...options, ...own.compilerOptions }, base, by };
}

/**
 * What could be faster: [{ id, file, found, change, risk, before, after, cached }]. `before` and `after` are command lines; `{tmp}` in them
 * is a folder of the measurement's own. `cached`: the setting helps from the second run on, so the first one is not timed.
 */
export function findings({ paths: all, text, native = {} }) {
  // An example or a fixture is built by nobody every day.
  const paths = all.filter((p) => !/(^|\/)(fixtures?|examples?|templates?)\//.test(p));
  const out = [];
  // Settings many packages build on are told once, where they stand.
  const told = new Set();
  const once = (id) => !told.has(id) && Boolean(told.add(id));
  const packages = new Map(paths.filter((p) => /(^|\/)package\.json$/.test(p)).map((p) => [loose(text(p)).name, p.replace(/\/?package\.json$/, "")]).filter(([n]) => typeof n === "string"));
  for (const dir of cargoTops({ paths, text })) {
    const file = under(dir, "Cargo.toml");
    const table = (name) => text(file).split(/^(?=\[)/m).filter((s) => s.startsWith(`[${name}]`)).join("");
    if (!/^\s*debug\s*=/m.test(table("profile.dev")) && !/^\s*dev\.debug\s*=/m.test(table("profile")))
      out.push({ id: `cargo-debug${dir ? `:${dir}` : ""}`, file, rust: true, dir, found: "Every build writes full debug information.", change: 'under [profile.dev]: debug = "line-tables-only"', risk: "A backtrace still names file and line; a debugger no longer shows the values of variables.", before: at(dir, "cargo test --no-run --locked"), after: at(dir, "cargo test --no-run --locked --config profile.dev.debug='\"line-tables-only\"'") });
  }
  for (const dir of paths.filter((p) => /(^|\/)package\.json$/.test(p)).map((p) => p.replace(/\/?package\.json$/, ""))) {
    const config = under(dir, "tsconfig.json");
    const o = paths.includes(config) ? loose(text(config)) : null;
    const all = o && optionsOf({ paths, text, packages }, config);
    const flags = all?.options ?? o?.compilerOptions ?? {};
    // Where the setting has to change: the file that has the last word on it, else the one the others build on.
    const where = (name) => all.by[name] ?? all.base;
    if (all && Object.keys(flags).length) {
      if (flags.incremental !== true && !flags.composite && once(`incremental ${where("incremental")}`))
        out.push({ id: `ts-incremental${dir ? `:${dir}` : ""}`, file: where("incremental"), found: "Each type check starts from nothing.", change: 'in compilerOptions: "incremental": true', risk: "It writes a tsconfig.tsbuildinfo beside the output: git should ignore it.", before: at(dir, "npx tsc --noEmit"), after: at(dir, "npx tsc --noEmit --incremental --tsBuildInfoFile {tmp}/ts.tsbuildinfo"), cached: true });
      // One that keeps what it knows would write that beside the output, and its second run would be fast whatever the setting: off for both.
      const fresh = `npx tsc --noEmit${flags.incremental === true ? " --incremental false" : ""}`;
      if (flags.skipLibCheck !== true && !flags.composite && once(`skipLibCheck ${where("skipLibCheck")}`))
        out.push({ id: `ts-skip-lib${dir ? `:${dir}` : ""}`, file: where("skipLibCheck"), found: "The type files of every package are checked each time.", change: 'in compilerOptions: "skipLibCheck": true', risk: "Two packages whose types contradict each other are no longer told.", before: at(dir, fresh), after: at(dir, `${fresh} --skipLibCheck`) });
    }
    // One that holds no file of its own, only parts, looks at nothing when it is asked alone.
    if (o && !(Array.isArray(o.files) && !o.files.length)) out.push(...nativeFor({ paths, text }, dir, native, `npx tsc --noEmit${flags.incremental === true ? " --incremental false" : ""}`));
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

/**
 * Run one command line without a shell: the milliseconds it took, or null when it failed. With `heard`, a checker that finds errors has not
 * failed: its code and what it said are put there, and it is stopped after `heard.limit` milliseconds.
 */
function timed(line, repo, env, heard) {
  const { dir, args: named } = argv(line);
  const args = startable(named);
  return new Promise((done) => {
    const from = performance.now();
    const child = spawn(args[0], args.slice(1), { cwd: join(repo, dir), env: { ...cleanEnv(env), ...(heard ? { NO_COLOR: "1", FORCE_COLOR: "0" } : {}) }, stdio: heard ? ["ignore", "pipe", "pipe"] : "ignore" });
    running = child;
    const parts = [];
    for (const s of heard ? [child.stdout, child.stderr] : []) s.on("data", (d) => parts.push(d));
    const late = heard && setTimeout(() => ((heard.late = true), child.kill()), heard.limit);
    child.on("error", () => (clearTimeout(late), done(null)));
    child.on("close", (code) => {
      const ms = performance.now() - from;
      clearTimeout(late);
      if (heard) Object.assign(heard, { code, text: Buffer.concat(parts).toString("utf8") });
      done(code === 0 || (heard && code !== null) ? ms : null);
    });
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

/** An error by where it stands and its number: two checkers can word one differently. */
const placeOf = (p) => `${p.file}\0${p.line}\0${p.rule ?? p.message}`;
/** An error of the settings themselves stands in no file: `error TS5102: Option 'baseUrl' has been removed.` */
const nowhere = (text) => [...text.matchAll(/^error (TS\d+): (.*)$/gm)].map(([, rule, message]) => ({ file: "", line: 0, rule, message: message.trim().slice(0, 300) }));

/**
 * The project's own checker and a native one over the same files, in turns: both times (the middle of `rounds`), and every error only one of
 * them has. Finding errors is no failure here; a checker that ends without saying which is one.
 */
export async function compare(repo, finding, { rounds = 3, env = process.env, time = timed } = {}) {
  const seconds = Number(env.VILIHA_SPEED_LIMIT);
  const limit = (Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 86400) : LIMIT) * 1000;
  const sides = ["before", "after"].map((side) => ({ side, line: finding[side], ms: [], errors: null }));
  const once = async (s) => {
    const heard = { limit };
    const ms = await time(s.line, repo, env, heard);
    if (heard.late) return `${s.line} did not end within ${limit / 1000} seconds, so nothing was compared`;
    const { read } = asked(s.line);
    const errors = [...problemsOf(read, { out: heard.text ?? "", text: heard.text ?? "" }, { dir: finding.dir }).problems, ...nowhere(heard.text ?? "")];
    if (ms === null || (heard.code !== 0 && !errors.length)) return `${s.line} could not finish${heard.code ? ` (it ended with ${heard.code})` : ""}, so nothing was compared${s.side === "after" && finding.hint ? `. ${finding.hint}` : ""}`;
    s.errors = errors;
    s.ms.push(ms);
    return null;
  };
  // The first run of each warms the machine up and is not counted.
  for (const s of sides) {
    const error = await once(s);
    if (error) return { error };
    s.ms = [];
  }
  for (let i = 0; i < rounds; i++)
    for (const s of i % 2 ? [...sides].reverse() : sides) {
      const error = await once(s);
      if (error) return { error };
    }
  const [own, native] = sides.map((s) => new Map(s.errors.map((p) => [placeOf(p), p])));
  const only = (a, b) => [...a].filter(([k]) => !b.has(k)).map(([, p]) => ({ file: p.file, line: p.line, message: p.message, ...(p.rule ? { rule: p.rule } : {}) }));
  return {
    rounds, before_ms: Math.round(middle(sides[0].ms)), after_ms: Math.round(middle(sides[1].ms)), faster: Math.max(...sides[1].ms) < Math.min(...sides[0].ms),
    all_ms: sides.map((s) => s.ms.map(Math.round)), errors: { shared: [...own.keys()].filter((k) => native.has(k)).length, only_own: only(own, native), only_native: only(native, own) },
  };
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
  const { native = { ...onMachine(deps.env), has: (p) => existsSync(join(repo, p)) }, ...more } = deps;
  const found = findings({ paths, text: (p) => plainText(repo, p), native });
  if (!opts.measure) return { findings: found };
  const one = found.find((f) => f.id === opts.measure);
  if (!one) return { error: `${opts.measure} was not found here${found.length ? `: ${found.map((f) => f.id).join(", ")}` : ""}` };
  const r = await (one.compare ? compare : measure)(repo, one, { rounds: opts.rounds, pack: opts.package, ...more });
  return r.error ? r : { finding: one, ...r };
}

/** Two checkers side by side: both times, and each error that only one of them has. */
function compared({ finding, before_ms, after_ms, rounds, faster, errors }) {
  const list = (title, all) => (all.length ? [title, ...all.slice(0, SHOWN).map((p) => `  ${p.file ? `${p.file}:${p.line}: ` : ""}${p.message}${p.rule ? ` (${p.rule})` : ""}`), ...(all.length > SHOWN ? [`  and ${all.length - SHOWN} more (--json names them)`] : [])] : []);
  const apart = errors.only_own.length + errors.only_native.length;
  return [
    `${finding.id}: ${seconds(before_ms)} with the project's own checker, ${seconds(after_ms)} with the native one (the middle of ${rounds} runs each, on this machine).`,
    apart ? `They share ${errors.shared} errors and differ in ${apart}.` : errors.shared ? `Both tell the same ${errors.shared} errors.` : "Neither finds an error.",
    ...list("Only the project's own tells:", errors.only_own),
    ...list("Only the native one tells:", errors.only_native),
    faster ? `For a quick look while you work: ${finding.after}` : "The runs overlap or it is slower: it brings nothing here.",
    "The project's own checker still decides before a merge. Nothing was installed or changed.",
  ].join("\n");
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
  if (r.finding.compare) return compared(r);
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
