/**
 * How tests are run and how their output is read (ODIN-1139). Each test tool is one entry of RUNNERS: `dir` says where a test file that is
 * its own is run (`named` when the file itself names the tool), `commands` the shortest commands for a choice of tests, `failed` which tests an output says failed. Another tool is another
 * entry. Nothing is run here. Standard library only.
 */
import { posix } from "node:path";

/** Above this many names a command runs the whole file or package instead: a longer line helps nobody. */
const MAX_NAMES = 60;

export const quote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
/** A path as an argument: one that begins with a dash would be read as an option. */
export const pathArg = (p) => quote(p.startsWith("-") ? `./${p}` : p);
const last = (name) => name.replace(/~\d+$/, "").split(/::|\./).at(-1);
const under = (dir, path) => (dir ? path.slice(dir.length + 1) : path);
const inside = (dir, path) => !dir || path.startsWith(`${dir}/`);
/** The nearest folder above a file that holds `name`; undefined when none does. */
export function packageOf(path, name, has) {
  for (let dir = posix.dirname(path); ; dir = posix.dirname(dir)) {
    const at = dir === "." ? "" : dir;
    if (has(at ? `${at}/${name}` : name)) return at;
    if (!at) return undefined;
  }
}
const by = (list, key) => {
  const out = new Map();
  for (const x of list) out.set(key(x), [...(out.get(key(x)) ?? []), x]);
  return out;
};
export const inDir = (dir, line) => (dir ? `(cd ${pathArg(dir)} && ${line})` : line);
const plain = (text) => text.replace(/\u001b\[[0-9;]*m/g, "");

/** What a repository's files say: `has(path)` and `text(path)` ("" when it is not there). */
const depends = (repo, dir, names) => {
  try {
    const p = JSON.parse(repo.text(dir ? `${dir}/package.json` : "package.json"));
    return names.some((n) => p.dependencies?.[n] || p.devDependencies?.[n]);
  } catch {
    return false;
  }
};
/** Whether a package holds settings of its own for a tool: `jest.config.ts`, or `"jest"` in its package.json. `loose`: also those vitest takes from vite. */
const settles = (repo, dir, tool, loose = false) => {
  const kinds = ["js", "ts", "mjs", "mts", "cjs", "cts", "json"];
  if (kinds.some((x) => repo.has(fileIn(dir, `${tool}.config.${x}`)))) return true;
  // vitest reads those of vite, where its own can stand under `test`.
  if (tool === "vitest" && kinds.some((x) => repo.has(fileIn(dir, `vite.config.${x}`)) && (loose || /\btest\b["']?\s*[:,}]/.test(repo.text(fileIn(dir, `vite.config.${x}`)))))) return true;
  try {
    return typeof JSON.parse(repo.text(fileIn(dir, "package.json")))[tool] === "object";
  } catch {
    return false;
  }
};
const fileIn = (dir, name) => (dir ? `${dir}/${name}` : name);
/**
 * A JavaScript tool that is a package: used by the nearest package.json that names it, up to the repository's root. Between the file and
 * that one, the first package with settings of its own is where it runs: from above, the tool would not read them.
 */
const uses = (repo, path, names) => {
  let own;
  let near; // the first with settings of vite alone: its plugins count, unless the tool has settings of its own above
  for (let dir = packageOf(path, "package.json", repo.has); dir !== undefined; dir = dir ? packageOf(dir, "package.json", repo.has) : undefined) {
    const tool = names[0].replace(/^@|\/.*$/g, "");
    if (settles(repo, dir, tool)) own ??= dir;
    if (settles(repo, dir, tool, true)) near ??= dir;
    if (depends(repo, dir, names)) return own ?? near ?? dir;
  }
  return undefined;
};
const JS = /\.[cm]?[jt]sx?$/;

/** What a failed test says of itself, in one line: what was expected and what came, without where in the code. */
const reason = (said) => plain(String(said ?? "")).split("\n").map((l) => l.trim()).filter((l) => l && !/^at\s/.test(l)).slice(0, 4).join(" ").slice(0, 300);

/** vitest and jest write the same JSON to `out`: a file's results, each with the titles of its suites. `why` stays on this machine. */
function jsonFailed(text, repo, _tests, out = text) {
  let r;
  // Where the two outputs are in one file, a message with a bracket can stand before the results.
  for (const from of [out.indexOf('{"num'), out.indexOf("{")]) {
    if (from < 0) continue;
    try {
      r ??= JSON.parse(out.slice(from, out.lastIndexOf("}") + 1));
    } catch {
      // Not from here.
    }
  }
  if (!Array.isArray(r?.testResults)) return null;
  const failed = [];
  const passed = [];
  const why = [];
  let ran = 0;
  for (const f of r.testResults) {
    const file = repo.own(f.name ?? "");
    const all = f.assertionResults ?? [];
    // One that was skipped did not run.
    ran += all.filter((a) => a.status === "passed" || a.status === "failed").length;
    for (const a of all) (a.status === "failed" ? failed : a.status === "passed" ? passed : []).push({ file, name: [...(a.ancestorTitles ?? []), a.title].join(" > ") });
    // The file itself did not load: no test of it ran.
    const none = f.status === "failed" && !all.some((a) => a.status === "failed");
    if (none) failed.push({ file, name: "" });
    const said = none ? [[file, f.message]] : all.filter((a) => a.status === "failed").map((a) => [a.title, a.failureMessages?.[0]]);
    why.push(...said.map(([name, m]) => [name, reason(m)]).filter(([, m]) => m).map((x) => x.join(": ")));
  }
  // It failed by something no test says: an error nobody caught.
  return { ran, failed, passed, files: r.testResults.map((f) => repo.own(f.name ?? "")), ...(why.length ? { why } : {}), ...(r.success === false && !failed.length ? { broken: true } : {}) };
}

/** `asked` is a path as this tool wants it: some take a pattern, and a folder called `[id]` is one. */
const byFile = (line, asked = (p) => p) => (dir, tests) => [inDir(dir, `${line} ${[...new Set(tests.map((t) => pathArg(asked(under(dir, t.file)))))].join(" ")}`)];
/** Node reads braces before anything else, so no way of writing them as themselves holds: any one character stands for each. */
const asGlob = (p) => p.replace(/[[\]*?()@+|]/g, "[$&]").replace(/[{}!]/g, "?");
const asRegExp = (p) => (/^[\w./ -]+$/.test(p) ? p : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
const wholeOf = (line) => (dir) => [inDir(dir, line)];

/** A list of paths in a manifest's `[workspace]`: `members = ["crates/*"]`. */
const listed = (text, name) => [...(text.match(new RegExp(`^\\s*${name}\\s*=\\s*\\[([^\\]]*)\\]`, "m"))?.[1] ?? "").replace(/#[^\n]*/g, "").matchAll(/["']([^"']+)["']/g)].map((m) => posix.normalize(m[1]).replace(/\/$/, ""));
const matches = (glob, path) => new RegExp(`^${glob.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*\*?/g, (s) => (s === "*" ? "[^/]*" : ".*")).replace(/\?/g, "[^/]")}$`).test(path);
/**
 * The folder a crate's cargo runs in: that of its workspace, or its own. One that no member's name covers can still be a member, as what
 * another one is built with: cargo tells that by itself when it is started in the crate's folder.
 */
function workspaceOf(repo, dir) {
  for (let at = dir; at !== undefined; at = at ? packageOf(at, "Cargo.toml", repo.has) : undefined) {
    const text = repo.text(at ? `${at}/Cargo.toml` : "Cargo.toml");
    if (!/^\[workspace\b/m.test(text)) continue;
    const own = under(at, dir);
    if (at === dir) return at;
    const members = listed(text, "members");
    const covers = (!members.length || members.some((m) => matches(m, own))) && !listed(text, "exclude").some((e) => own === e || own.startsWith(`${e}/`));
    return covers ? at : dir;
  }
  return dir;
}

/** What of a crate is built to run a file's tests. A module can belong to the program and not to the library: then both are. */
function targetOf(repo, dir, p) {
  const own = (f) => (dir ? `${dir}/${f}` : f);
  // `[[test]] name = "all" path = "tests/entry.rs"`: called as the manifest says.
  const named = repo.text(own("Cargo.toml")).split(/^\s*(?=\[)/m).filter((s) => s.startsWith("[[test]]")).map((s) => ({ name: s.match(/^\s*name\s*=\s*["'](\w[\w.-]*)["']/m)?.[1], path: s.match(/^\s*path\s*=\s*["']([^"']+)["']/m)?.[1] }));
  const said = named.find((n) => n.path && posix.normalize(n.path) === p);
  if (said?.name) return `--test ${said.name}`;
  // A helper of one that stands elsewhere: nothing here says whose, so every test program is built.
  if (named.some((n) => n.path && p.startsWith(`${posix.dirname(posix.normalize(n.path))}/`)) && !/^src\//.test(p)) return "--tests";
  // A file of its own is one test program; one in a folder belongs to `tests/<folder>/main.rs`, or to whichever takes it in, which no name says.
  const test = p.match(/^tests\/([^/]+?)(?:\.rs$|\/)/);
  if (test) return /^\w[\w.-]*$/.test(test[1]) && (p === `tests/${test[1]}.rs` || repo.has(own(`tests/${test[1]}/main.rs`))) ? `--test ${test[1]}` : "--tests";
  const kind = p.match(/^(examples|benches)\//)?.[1];
  if (kind) return `--${kind}`;
  // A library or a program that begins elsewhere than cargo looks by itself.
  if (!p.startsWith("src/") || /^\s*\[lib\][^[]*?^\s*path\s*=/ms.test(repo.text(own("Cargo.toml")))) return "--tests";
  if (p === "src/main.rs" || p.startsWith("src/bin/") || !repo.has(own("src/lib.rs"))) return "--bins";
  return p !== "src/lib.rs" && (/^\s*(pub(\([^)]*\))? )?mod \w+;/m.test(repo.text(own("src/main.rs"))) || /^\[\[bin\]\]/m.test(repo.text(own("Cargo.toml")))) ? "--bins --lib" : "--lib";
}

/** Packages that give Python's tests other names than the code has. */
const MAKES_NAMES = /^\s*(from|import)\s+(parameterized|ddt|testscenarios|absl\.testing)\b/m;

export const RUNNERS = [
  {
    id: "cargo",
    dir: (repo, path) => (path.endsWith(".rs") ? packageOf(path, "Cargo.toml", repo.has) : undefined),
    commands(dir, tests, repo) {
      const name = crate(repo, dir);
      const targets = new Set(tests.flatMap((t) => targetOf(repo, dir, under(dir, t.file)).split(/ (?=--)/)));
      const names = [...new Set(tests.map((t) => last(t.name)))];
      return [inDir(name ? workspaceOf(repo, dir) : dir, `cargo test${name ? ` -p ${name}` : ""} ${[...targets].sort().join(" ")}${names.length <= MAX_NAMES && !names.some((n) => !n || n.startsWith("(")) ? ` -- ${names.map(quote).join(" ")}` : ""}`)];
    },
    whole: (dir, tests, repo) => [crate(repo, dir) ? inDir(workspaceOf(repo, dir), `cargo test -p ${crate(repo, dir)}`) : inDir(dir, "cargo test")],
    every: (dir, tests, repo) => [inDir(workspaceOf(repo, dir), "cargo test --workspace")],
    failed: cargoFailed,
  },
  { id: "playwright", named: true, apart: true, dir: (repo, path) => (JS.test(path) && /['"]@playwright\/test['"]/.test(repo.text(path)) ? uses(repo, path, ["@playwright/test"]) : undefined), commands: byFile("npx playwright test", asRegExp), whole: () => [] },
  { id: "vitest", dir: (repo, path) => (JS.test(path) ? uses(repo, path, ["vitest"]) : undefined), commands: byFile("npx vitest run"), whole: wholeOf("npx vitest run"), failed: jsonFailed },
  { id: "jest", dir: (repo, path) => (JS.test(path) ? uses(repo, path, ["jest"]) : undefined), commands: byFile("npx jest --runTestsByPath"), whole: wholeOf("npx jest"), failed: jsonFailed },
  // Without names it runs only files called as it expects, so a whole run names them all.
  { id: "node", named: true, dir: (repo, path) => (JS.test(path) && /['"]node:test['"]/.test(repo.text(path)) ? "" : undefined), commands: byFile("node --test", asGlob), whole: byFile("node --test", asGlob), failed: tapFailed },
  {
    // Without a name the whole file is meant; so it is for a test that is made while running, and so has another name there.
    id: "pytest",
    dir: (repo, path) => (path.endsWith(".py") ? (packageOf(path, "pyproject.toml", repo.has) ?? "") : undefined),
    commands: (dir, tests, repo) => [inDir(dir, `pytest ${(tests.length <= MAX_NAMES ? tests.map((t) => under(dir, t.file) + (t.name && !t.name.startsWith("(") && !MAKES_NAMES.test(repo.text(t.file)) ? `::${t.name.replace(/~\d+$/, "").replaceAll(".", "::")}` : "")) : [...new Set(tests.map((t) => under(dir, t.file)))]).map(pathArg).join(" ")}`)],
    whole: wholeOf("pytest"),
    failed: pytestFailed,
  },
  {
    // One run for each package: a name of one would ask for a test of another, too.
    id: "go",
    dir: (repo, path) => (path.endsWith("_test.go") ? packageOf(path, "go.mod", repo.has) : undefined),
    commands: (dir, tests, repo) =>
      [...by(tests, (t) => `${goTags(repo.text(t.file))} ${posix.dirname(under(dir, t.file))}`)].map(([, of]) => {
        const [names, at] = [[...new Set(of.map((t) => t.name))], posix.dirname(under(dir, of[0].file))];
        const run = names.length <= MAX_NAMES && names.every((n) => /^[\p{L}\p{N}_]+$/u.test(n)) ? ` -run ${quote(names.length > 1 ? `^(${names.join("|")})$` : `^${names[0]}$`)}` : "";
        return inDir(dir, `go test${goTags(repo.text(of[0].file))} ${quote(at === "." ? "." : `./${at}`)}${run}`);
      }),
    // Tests that ask for a tag are left out of a plain run.
    whole: (dir, tests, repo) => [...new Set(["", ...tests.map((t) => goTags(repo.text(t.file)))])].map((tags) => inDir(dir, `go test${tags} ./...`)),
    failed: goFailed,
  },
];
const GO_KNOWS = /^(aix|android|darwin|dragonfly|freebsd|illumos|ios|js|linux|netbsd|openbsd|plan9|solaris|wasip1|windows|unix|386|amd64|arm|arm64|loong64|mips\w*|ppc64\w*|riscv64|s390x|wasm|cgo|gc|gccgo|race|msan|asan|ignore|go1\.\d+)$/;
/** What holds on this machine without being asked for. */
const GO_HERE = new Set(["cgo", "gc", { win32: "windows" }[process.platform] ?? process.platform, { x64: "amd64", ia32: "386" }[process.arch] ?? process.arch, ...(process.platform === "win32" ? [] : ["unix"])]);
const goHolds = (w) => GO_HERE.has(w) || w.startsWith("go1.");
/** More words of its own than this are not tried in every combination. */
const MOST_TAGS = 8;

/** Whether `a && (b || !c)` holds where `is(word)` says which words do. */
function goBuilt(words, is) {
  let i = 0;
  const one = () => {
    const w = words[i++];
    if (w === "!") return !one();
    if (w !== "(") return w !== undefined && is(w);
    const inner = any();
    if (words[i] === ")") i += 1;
    return inner;
  };
  const both = () => {
    let holds = one();
    while (words[i] === "&&" && ++i) holds = one() && holds;
    return holds;
  };
  const any = () => {
    let holds = both();
    while (words[i] === "||" && ++i) holds = both() || holds;
    return holds;
  };
  return any();
}

/**
 * The fewest words a Go file has to be asked with to be built here (`//go:build integration || e2e`), as an argument. Where none will do, as
 * on another system, all of them: its tests are then told as not built, and never as passed.
 */
function goTags(text) {
  const head = text.slice(0, 4000);
  // The older form: a line with a word for each way, and `,` for both.
  const older = () => [...head.matchAll(/^\/\/[ \t]*\+build[ \t]+([^\n]+)$/gm)].map(([, l]) => `(${l.trim().split(/\s+/).map((w) => `(${w.replaceAll(",", " && ")})`).join(" || ")})`).join(" && ");
  const says = head.match(/^\/\/go:build[ \t]+([^\n]+)$/m)?.[1] ?? older();
  const words = says.match(/\|\||&&|[!()]|[^\s!()&|]+/g) ?? [];
  const own = [...new Set(words.filter((w) => /^[\w.]+$/.test(w) && !GO_KNOWS.test(w)))].slice(0, MOST_TAGS);
  const sets = Array.from({ length: 2 ** own.length }, (_, n) => own.filter((_, k) => n & (1 << k))).sort((a, b) => a.length - b.length);
  const tags = !words.length ? [] : (sets.find((set) => goBuilt(words, (w) => set.includes(w) || goHolds(w))) ?? own);
  return tags.length ? ` -tags ${tags.join(",")}` : "";
}

/**
 * What is added to a command so that `endedOf` can read its output, and every test runs though one failed; third: what sends the results to
 * a file. Vitest 5 writes them into the repository when no file is named, and says only where on its standard output. `--outputFile.json` would
 * not go before a file its settings name for every reporter; this does.
 */
const READABLE = [
  ["cargo test", "--no-fail-fast"],
  ["npx vitest run", "--reporter=json", "--outputFile="],
  ["npx jest", "--json", "--outputFile="],
  ["node --test", "--test-reporter=tap"],
  ["pytest", "-rA"],
  ["go test", "-json"],
];
/** One of our command lines with that added, right behind the tool it begins with and nowhere else. `results`: the file for those that write one. */
export function readable(line, results) {
  const at = line.match(/^\(cd (?:'[^']*'|\\'|[^\s'\\])+ && /)?.[0].length ?? 0;
  const found = READABLE.find(([tool]) => `${line.slice(at)} `.startsWith(`${tool} `) || line.slice(at) === `${tool})`);
  const end = found && at + found[0].length;
  const file = results && found?.[2] ? ` ${quote(found[2] + results)}` : "";
  return found ? `${line.slice(0, end)} ${found[1]}${file}${line.slice(end)}` : line;
}

const crate = (repo, dir) => repo.text(dir ? `${dir}/Cargo.toml` : "Cargo.toml").split(/^\s*(?=\[)/m).find((s) => s.startsWith("[package]"))?.match(/^\s*name\s*=\s*["'](\w[\w-]*)["']/m)?.[1];

/** The tool a test file is run with, and the folder it is run in: the one the file itself names, else the nearest. */
function runnerOf(repo, path) {
  const found = RUNNERS.map((r) => ({ r, dir: r.dir(repo, path) })).filter((x) => x.dir !== undefined);
  return found.find((x) => x.r.named) ?? found.sort((a, b) => b.dir.length - a.dir.length)[0] ?? null;
}

/**
 * The commands for an answer of ODIN's: `tests` [{file, name}], `packages` [folder], and `all` the tests of the repository, which tell the
 * tools of a whole package. { commands, apart (tests in a browser: slow, and run where the project runs them), unknown (files no tool is known for) }.
 */
export function commandsFor(repo, { tests, packages = [], whole = false }, all = tests) {
  const out = { commands: [], apart: [], unknown: [] };
  const groups = (list) => {
    const found = new Map();
    for (const [file, of] of by(list, (t) => t.file)) {
      const at = runnerOf(repo, file);
      if (!at) {
        out.unknown.push(file);
        continue;
      }
      const key = `${at.r.id} ${at.dir}`;
      found.set(key, { ...at, tests: [...(found.get(key)?.tests ?? []), ...of] });
    }
    return [...found.values()];
  };
  const put = (g, lines) => out[g.r.apart ? "apart" : "commands"].push(...lines);
  if (whole) {
    for (const g of groups(all)) put(g, (g.r.apart ? g.r.commands : (g.r.every ?? g.r.whole))(g.dir, g.tests, repo));
  } else {
    const wide = (path) => packages.some((p) => inside(p, path));
    for (const g of groups(all.filter((t) => wide(t.file)))) put(g, (g.r.apart ? g.r.commands : g.r.whole)(g.dir, g.tests, repo));
    for (const g of groups(tests.filter((t) => !wide(t.file)))) put(g, g.r.commands(g.dir, g.tests, repo));
  }
  for (const k of ["commands", "apart", "unknown"]) out[k] = [...new Set(out[k])];
  return out;
}

/** What `cargo test` printed: the target of each run, then its tests. */
function cargoFailed(raw, repo, tests) {
  const text = plain(raw);
  if (!/^test result: /m.test(text)) return null;
  const failed = [];
  const passed = [];
  let ran = 0;
  let target = "";
  let binary = "";
  let seen = false;
  // A run that was cut off says fewer results than it began.
  let open = 0;
  // Failures its counts say, less those read by name: an example in a comment has no name on the map, and is a failure all the same.
  let unnamed = 0;
  // Every name it said, those it passed over too: one that was asked for and is not among them is not built here.
  const said = new Set();
  // What failed tests printed stands between `failures:` and the result, and can look like anything.
  let told = false;
  for (const line of text.split("\n")) {
    if (line === "failures:") told = true;
    if (/^test result: /.test(line)) told = false;
    if (told) continue;
    for (const part of line.match(/^test (\S+)(?: - should panic)? \.\.\. /)?.[1].split("::") ?? []) said.add(part);
    const at = line.match(/^\s+Running (?:unittests )?(\S+) \((.+)\)/) ?? line.match(/^\s+(Doc-tests) (\S+)/);
    if (at) {
      target = at[1].replaceAll("\\", "/");
      binary = at[2].split(/[\\/]/).at(-1).replace(/-[0-9a-f]{8,}(\.exe)?$/, "");
      continue;
    }
    if (/^running \d+ tests?$/.test(line)) open++;
    if (/^test result: /.test(line)) {
      seen = true;
      open--;
      const n = line.match(/(\d+) passed; (\d+) failed/);
      if (n) ran += Number(n[1]) + Number(n[2]);
      if (n) unnamed += Number(n[2]);
    }
    const f = target !== "Doc-tests" && line.match(/^test (\S+)(?: - should panic)? \.\.\. (FAILED|ok)$/);
    if (!f) continue;
    const found = cargoTest(f[1], target, binary, repo, tests);
    // A pass counts only for the one test it can mean.
    if (f[2] === "FAILED") {
      failed.push(...found);
      unnamed--;
    } else if (found.length === 1 && found[0].near) passed.push(...found);
  }
  for (const t of [...failed, ...passed]) delete t.near;
  // Something did not compile, or the run stopped: what did not run cannot be told.
  const whole = seen && open <= 0 && unnamed <= 0 && !/^error(\[E\d+\])?: (?!test failed|\d+ targets? failed|doctest failed)/m.test(text);
  return { ran, failed, passed, said, ...(whole ? {} : { broken: true }) };
}

/** The tests of a run by their last name, made once: a run has a line for each of them. */
const byLast = new WeakMap();

/**
 * The map's tests a line can mean: same name, in the file or the crate it ran from. All of them when several fit, and `near` where its
 * modules are those of the file, too.
 */
function cargoTest(name, target, binary, repo, tests) {
  const parts = name.split("::");
  // `adds::case_1` is one case of the test `adds`.
  if (!byLast.has(tests)) {
    const by = new Map();
    for (const t of tests) if (t.file.endsWith(".rs")) by.set(last(t.name), [...(by.get(last(t.name)) ?? []), t]);
    byLast.set(tests, by);
  }
  const called = (n) => byLast.get(tests).get(n) ?? [];
  const own = called(parts.at(-1));
  const same = own.length || parts.length < 2 ? own : called(parts.at(-2));
  const modules = parts.slice(0, own.length || !same.length ? -1 : -2).filter((m) => m !== "tests" && m !== "test");
  const crateOf = (t) => (crate(repo, packageOf(t.file, "Cargo.toml", repo.has) ?? "") ?? "").replaceAll("-", "_");
  const ran = target.startsWith("tests/") ? same.filter((t) => t.file === target || t.file.endsWith(`/${target}`) || t.file.includes(`${target.replace(/(\/main)?\.rs$/, "")}/`)) : same.filter((t) => !/(^|\/)tests\//.test(t.file) && (!binary || crateOf(t) === binary));
  const near = ran.filter((t) => modules.every((m) => t.file.split(/[/.]/).includes(m)));
  const found = near.length ? near : ran;
  // One the map does not hold is told as it ran: ODIN did not pick it, whatever it is.
  return found.length ? found.map((t) => ({ file: t.file, name: t.name, near: near.length > 0 })) : [{ file: target, name }];
}

/**
 * `node --test --test-reporter=tap`: `# Subtest: title`, what is inside it four spaces further in, `ok` or `not ok`, then a block of
 * details that says whether it is a suite and where a failed one stands. The map names a test with the titles of its suites.
 */
function tapFailed(raw, repo, tests) {
  const text = plain(raw);
  if (!/^TAP version/m.test(text)) return null;
  const title = (s) => s.replace(/\\([\\#])/g, "$1");
  const failed = [];
  const passed = [];
  const above = [];
  let one = null;
  const ends = () => {
    if (!one) return;
    const { ok, names, more } = one;
    one = null;
    const suite = /^\s*type: 'suite'/m.test(more);
    // A suite fails with a test of its own, which is told already; or by itself, and then none of its tests can be named.
    if (!ok && /^\s*failureType: 'subtestsFailed'/m.test(more)) return;
    // Between double quotes where the path has a single one.
    const at = more.match(/^\s*location: (['"])(.+?):\d+:\d+\1/m);
    if (!ok && at) failed.push({ file: repo.own(at[2].replaceAll("\\\\", "\\")), name: suite ? "" : names.join(" > ") });
    // A pass is told by its titles only: it counts where one test has them.
    const same = ok && !suite ? tests.filter((t) => JS.test(t.file) && t.name === names.join(" > ")) : [];
    if (same.length === 1) passed.push({ file: same[0].file, name: same[0].name });
  };
  for (const line of text.split("\n")) {
    const depth = line.match(/^ */)[0].length / 4;
    const begins = line.match(/^ *# Subtest: (.*)$/);
    const end = line.match(/^ *(not )?ok \d+ - (.*?)(\s+# .*)?$/);
    if (begins || end) ends();
    if (begins && Number.isInteger(depth)) {
      above.length = depth;
      above.push(title(begins[1]));
    } else if (end && Number.isInteger(depth)) {
      // Skipped, or still to do: neither passed nor failed.
      if (!end[3]) one = { ok: !end[1], names: [...above.slice(0, depth), title(end[2])], more: "" };
    } else if (one) one.more += `${line}\n`;
  }
  ends();
  // `# tests` counts those skipped, too.
  const n = (word) => Number(text.match(new RegExp(`^# ${word} (\\d+)`, "m"))?.[1] ?? 0);
  // One it counts as failed or stopped, and no line of it can be named.
  const lost = !/^# tests \d+/m.test(text) || (n("fail") + n("cancelled") > 0 && !failed.length);
  return { ran: n("tests") - n("skipped") - n("todo"), failed, passed, ...(lost ? { broken: true } : {}) };
}

/** pytest's short summary, shown with `-rf` and by default for failures. */
function pytestFailed(raw, repo, tests, _out, dir) {
  const text = plain(raw);
  const end = text.match(/^=*[ \t]*(\d+ [a-z]+(?:, \d+ [a-z]+)*) in [\d.]+s/m);
  if (!end) return null;
  // Its paths start at the folder it was run in. An output from elsewhere does not say which that was: the folder it names as its root,
  // the repository's own, or else the one place where the repository has such a file.
  const root = text.match(/^rootdir: (.+?)(?:, (?:configfile|inifile|testpaths): .*)?$/m)?.[1].trim();
  const own = (p) => {
    const at = [...(dir === undefined ? [] : [dir ? `${dir}/${p}` : p]), ...(root ? [`${root}/${p}`] : []), p].map((x) => repo.own(x)).filter(Boolean);
    const ends = new Set(tests.filter((t) => t.file.endsWith(`/${p.replace(/^(\.\.?\/)+/, "")}`)).map((t) => t.file));
    return at.find((x) => repo.has(x)) ?? (ends.size === 1 ? [...ends][0] : "");
  };
  const failed = [...text.matchAll(/^(FAILED|ERROR) ([^\s:]+\.py)(?:::([^\s[]+))?/gm)].map((m) => ({ file: own(m[2]), name: (m[3] ?? "").replaceAll("::", ".") }));
  // Told with `-rA`, or by `-v` as they run.
  const passed = [...text.matchAll(/^(?:PASSED ([^\s:]+\.py)::([^\s[]+)|([^\s:]+\.py)::([^\s[]+)\S* PASSED)/gm)].map((m) => ({ file: own(m[1] ?? m[3]), name: (m[2] ?? m[4]).replaceAll("::", ".") }));
  const n = (word) => Number(end[1].match(new RegExp(`(\\d+) ${word}`))?.[1] ?? 0);
  // One that failed and is in no file here cannot be told to anyone: the run proves nothing.
  const lost = failed.some((t) => !t.file) || (n("failed") + n("errors?") > 0 && !failed.length);
  return { ran: n("passed") + n("failed"), failed, passed: passed.filter((t) => t.file), ...(lost ? { broken: true } : {}) };
}

/** The name of the package a Go file is in: its module's, and the folder there. */
function goPackage(repo, path) {
  const dir = packageOf(path, "go.mod", repo.has) ?? "";
  const name = repo.text(fileIn(dir, "go.mod")).match(/^\s*module\s+"?([^\s"]+)/m)?.[1] ?? "";
  return posix.join(name, posix.dirname(under(dir, path)));
}

/**
 * `go test -json`: one event a line. A package that failed without a failed test did not build, and a test or a package that began and has no
 * end was stopped. A case that failed (`TestA/large`) fails its test; one that passed says nothing of the others.
 */
function goFailed(raw, repo, tests = []) {
  const events = raw.split("\n").flatMap((l) => {
    if (!l.startsWith("{")) return [];
    try {
      const e = JSON.parse(l);
      return e.Action && e.Package ? [e] : [];
    } catch {
      return [];
    }
  });
  if (!events.length) return null;
  // A package and its outside tests can each have a test by one name: what is said of it is said of both.
  const files = by(tests.filter((t) => t.file.endsWith("_test.go")), (t) => `${goPackage(repo, t.file)} ${t.name}`);
  const of = (action, which) =>
    events.filter((e) => e.Action === action && e.Test && which(e.Test)).flatMap((e) => {
      const name = e.Test.split("/")[0];
      return [...new Set((files.get(`${e.Package} ${name}`) ?? [{ file: e.Package }]).map((t) => t.file))].map((file) => ({ file, name }));
    });
  const [failed, passed] = [of("fail", () => true), of("pass", (name) => !name.includes("/"))];
  const ended = new Map(); // a package, or a test in it -> whether its end was told
  for (const e of events) {
    const key = `${e.Package} ${e.Test ?? ""}`;
    if (/^(pass|fail|skip)$/.test(e.Action)) ended.set(key, true);
    else if (/^(start|run)$/.test(e.Action)) ended.set(key, false);
  }
  const told = new Set(events.filter((e) => e.Action === "fail" && e.Test).map((e) => e.Package));
  const broken =
    [...ended.values()].includes(false) ||
    events.some((e) => e.Action === "build-fail" || (e.Action === "fail" && !e.Test && !told.has(e.Package))) ||
    // Some versions say this beside the events.
    /^FAIL\s.*\[(build|setup) failed\]/m.test(raw);
  const said = new Set(events.filter((e) => e.Test && e.Action !== "output").map((e) => e.Test.split("/")[0]));
  return { ran: failed.length + passed.length, failed, passed, said, ...(broken ? { broken: true } : {}) };
}

/** Whether a test's name on the map can be this title when it runs: `has ${x}` and `adds %i` stand for many, and a long one was cut. */
function fits(name, title) {
  const parts = name.split(/\$\{[^}]*\}|%[sdifjoOp#%]|\$\w+(?:\.\w+)*/);
  if (name.length >= 160) parts.push("");
  const [first, end] = [parts[0], parts.at(-1)];
  if (parts.length === 1) return title === name;
  if (!title.startsWith(first) || !title.endsWith(end)) return false;
  let at = first.length;
  for (const p of parts.slice(1, -1)) {
    const found = title.indexOf(p, at);
    if (found < 0) return false;
    at = found + p.length;
  }
  return at <= title.length - end.length;
}
const STANDS_FOR_MANY = /\$\{|%[sdifjoOp#%]|\$\w/;

/**
 * Tests of an output in the map's own names, which are all that is sent: a title made while running can hold a value. One the map does not
 * hold is its file with no name, and one of no file here is left out. A title that fits several is each of them where it failed, and none
 * (`one`) where it passed.
 */
export function onMap(list, repo, tests, { one = false } = {}) {
  const files = by(tests, (t) => t.file);
  const out = list.flatMap(({ file, name }) => {
    const here = files.get(file) ?? [];
    if (!here.length && !(file && repo.has(file))) return [];
    const same = here.filter((t) => t.name === name);
    const found = same.length || !name ? same : here.filter((t) => (STANDS_FOR_MANY.test(t.name) || t.name.length >= 160) && fits(t.name, name));
    return found.length && !(one && found.length > 1) ? found.map((t) => ({ file, name: t.name })) : [{ file, name: "" }];
  });
  return [...new Map(out.map((t) => [`${t.file}\0${t.name}`, t])).values()];
}

/**
 * How the tests of an output ended: { ran, failed, passed, broken }, or null when no known tool wrote it. `out`: its standard output alone;
 * `dir`: the folder of the repository it was run in, where that is known.
 */
export function endedOf(text, repo, tests, { out, dir } = {}) {
  for (const r of RUNNERS) {
    const found = r.failed?.(text, repo, tests, out, dir);
    if (!found) continue;
    // One name can stand for several cases: a case that failed takes the others with it.
    const key = (t) => `${t.file}\0${t.name}`;
    const bad = new Set(found.failed.map(key));
    return { ...found, passed: [...new Map(found.passed.filter((t) => !bad.has(key(t))).map((t) => [key(t), t])).values()] };
  }
  return null;
}
