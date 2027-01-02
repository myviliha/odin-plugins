#!/usr/bin/env node
/**
 * /odin:check: one check command and one test command for a repository, found from its own files (ODIN-1142, FL-09).
 *   node check.mjs check [--root <dir>] [--all]                              types and lint, as the project itself runs them; --all: also what the change cannot reach
 *   node check.mjs check --list                                              which commands that would be; nothing is run
 *   node check.mjs test --project <id> [--session <S-XXXXXX>] [--all]        what failed last time, then what the change reaches; --all: then every test
 * Told: a short result. The full output and the list of failed tests stay on this machine, readable by this person only. ODIN hears what
 * `tests.mjs` sends and nothing else; when it cannot be asked, every test runs. Standard library only.
 */
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { changeOf, nameOf, topOf } from "./change.mjs";
import { sha256 } from "./files.mjs";
import { relaxed } from "./modules.mjs";
import { asked as askedSo, problemsOf, said as saidOf } from "./problems.mjs";
import { follow, keptIn, receipts } from "./reads.mjs";
import { commandsFor, endedOf, inDir as at, onMap, pathArg, readable } from "./runner.mjs";
import { jobOf } from "./send.mjs";
import { testSettings } from "./state.mjs";
import { files, report, run as pick, scanned } from "./tests.mjs";
import { foldersOf, typesReach, untouched } from "./types.mjs";

const MAX_LINES = 30;
const MAX_LINE = 300;

export function parseArgs(argv) {
  const [what, ...rest] = argv;
  if (!["check", "test"].includes(what)) throw new Error("say check or test first");
  const o = { what, all: false, json: false };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--all") o.all = true;
    else if (a === "--json") o.json = true;
    else if (a === "--list" && what === "check") o.list = true;
    else if (a === "--offline") o.offline = true;
    else if (["--project", "--session", "--root", "--base", "--repo"].includes(a) && rest[i + 1]) o[a.slice(2)] = rest[++i];
    else throw new Error(`unknown or unfinished argument ${a}`);
  }
  return o;
}

const json = (text) => {
  try {
    const read = JSON.parse(text);
    return read && typeof read === "object" ? read : {};
  } catch {
    return {};
  }
};

/** The folders that hold `name` and stand in no other folder that does: a workspace is checked once, from its top. */
export function tops(paths, name) {
  const dirs = paths.filter((p) => p === name || p.endsWith(`/${name}`)).map((p) => (dirname(p) === "." ? "" : dirname(p)));
  return dirs.filter((d) => !dirs.some((o) => o !== d && (o === "" || d.startsWith(`${o}/`)))).sort();
}

/**
 * The Cargo workspaces and packages to ask, each once (ODIN-1168): one that a workspace elsewhere names as its member (`"../pay"`) is
 * checked with that workspace.
 */
export function cargoTops({ paths, text }) {
  const found = tops(paths, "Cargo.toml");
  const inside = (dir) => {
    const table = text(dir ? `${dir}/Cargo.toml` : "Cargo.toml").split(/^(?=\[)/m).find((t) => /^\[workspace\]/.test(t)) ?? "";
    const said = table.match(/^\s*members\s*=\s*\[([^\]]*)\]/m)?.[1] ?? "";
    return [...said.replace(/#[^\n]*/g, "").matchAll(/["']([^"']+)["']/g)].map((m) => posix.join(dir, m[1]).replace(/\/$/, "")).map((p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, "[^/]*")}$`));
  };
  const members = new Map(found.map((d) => [d, inside(d)]));
  return found.filter((d) => !found.some((o) => o !== d && members.get(o).some((m) => m.test(d))));
}

/** Go has no workspace of its own accord: a module inside another is not entered from there, so each is asked for. */
const goModules = (paths) => paths.filter((p) => /(^|\/)go\.mod$/.test(p) && !/(^|\/)(vendor|testdata|node_modules)\//.test(p)).map((p) => (dirname(p) === "." ? "" : dirname(p))).sort();

/**
 * Which scripts of a repository ODIN starts as a check: only one whose every command it knows to look and change nothing. A script can do
 * anything, so this is a short list of plain forms and not a search for harm; what it does not know is named to the reader and not started.
 * What a tool's own configuration makes it do (`turbo run lint` building first, a rule's cache) is the repository's, and not read here.
 */
/** The compiler, told to write nothing, never told the opposite after it, and with no file of more options. */
const TYPES = /^(?!.*--noEmit[\s=]+(false|null))(?!.*\s@).*--noEmit(\s|=|$)/i;
const LOOKS = {
  actionlint: 0, black: /--(check|diff)\b/, commitlint: 0, cspell: /^(?!\s*(init|link)\b)/, depcheck: 0, echo: 0, eslint: 0, exit: 0, flake8: 0, hadolint: 0, htmlhint: 0, isort: /--(check|diff)\b/,
  knip: 0, "ls-lint": 0, markdownlint: 0, "markdownlint-cli2": 0, mypy: 0, oxlint: 0, prettier: 0, publint: 0, pyright: 0, rustfmt: /--check\b/, shellcheck: 0,
  standard: 0, stylelint: 0, "svelte-check": 0, true: 0, "ts-standard": 0, tsc: TYPES, tsd: 0, tslint: 0, "vue-tsc": TYPES, xo: 0,
  astro: /^\s*check\b/, biome: /^\s*(check|ci|format|lint)\b/, cargo: /^\s*(check\b|clippy\b|fmt\b.*--check\b)/, deno: /^\s*(check\b|lint\b|fmt\b.*--check\b)/, dprint: /^\s*check\b/,
  git: /^\s*(diff|status|ls-files)\b/, go: /^\s*vet\b/, "golangci-lint": /^\s*run\b/, next: /^\s*lint\b/, ruff: /^\s*(check\b.*--no-fix\b|format\b.*--(check|diff)\b)/,
};
/**
 * The options known to change nothing and to start nothing, whatever the tool; one that is not here is not started. This is a list of what
 * is known and not a search for harm: three searches in a row each missed a form that writes or starts code.
 */
const LONG = new RegExp(`^--(${[
  "affected|aei|all|all-features|all-targets|allow-empty-input|benches|bins|cache|cache-strategy|check|check-only|color|concurrency|config|config-file|count|cached|deny-warnings|diagnostic-level|diff|dir|edit|edition",
  "error-on-warnings|errors-only|examples|exclude|exit-code|explicit-package-bases|ext|extend-exclude|extend-ignore|extend-select|fail-on-warnings|failure-threshold|features|file|fix-dry-run|frozen|from",
  "ignore|ignore-missing-imports|ignore-path|ignore-pattern|ignore-unknown|ignores|include|isolated|level|lib|line-length|list-different|locked|log-level|loglevel|max-diagnostics|max-line-length|max-warnings",
  "minimumFailingSeverity|minimumSeverity|name-only|name-status|namespace-packages|no-cache|no-color|no-default-features|no-deps|no-error-on-unmatched-pattern|no-errors-on-unmatched|no-fix|no-incremental",
  "no-gitignore|no-inline-config|no-must-find-files|no-progress|no-summary|noEmit|noErrorTruncation|offline|package|pass-on-no-patterns|preview|pretty|production|profile|project|python-version|quiet",
  "report-descriptionless-disables|report-invalid-scope-disables|report-needless-disables|report-unused-disable-directives|release|root|select|severity|shell|show-error-codes|show-source|silent|skipLibCheck|staged",
  "stat|statistics|strict|target-version|tests|threshold|timeout|to|tsconfig|unsafe|verbose|warn-unused-ignores|warnings|workspace",
].join("|")})(=.*)?$`);
/** The same of the options of one letter, which mean something else in each tool. */
const LETTERS = {
  black: "lqv", cargo: "ADFWpqv", commitlint: "egt", cspell: "c", deno: "cq", dprint: "c", eslint: "cf", flake8: "qv", "golangci-lint": "DEcv", hadolint: "cf", htmlhint: "cfi", isort: "clqv", knip: "c",
  markdownlint: "cip", mypy: "mpv", next: "cdf", oxlint: "ADWcf", prettier: "clu", pyright: "pv", ruff: "qv", rustfmt: "qv", shellcheck: "CPSaefsx", standard: "v", stylelint: "cfiq", tsc: "p", tslint: "cepq", "vue-tsc": "p",
};
/** What a report looks like, told by its name: a file of that name would be started. */
const FORMAT = /^(-f|--(format|formatter|message-format|output-format|reporter))(=(.*))?$/;
/** A place for a cache: a file or folder named so, or a list of its own in such a folder; never a file of code. */
const CACHE = /^[\w./-]*(cache|cache[\w-]*(\/[\w-]+)*\/?|cache\/[\w./-]*\.json)$/i;
/** A package manager's own commands: said without `run`, they are what runs, whatever script has the name. */
const OWN = new RegExp(`^(${[
  "a|access|add|approve-builds|audit|autoclean|bin|build|c|cache|cat-file|cat-index|check|ci|completion|config|constraints|create|dedupe|deploy|deprecate|dist-tag|dlx|doctor|env|exec|explain|fetch|find-hash|generate-lock-entry|global|help",
  "i|import|info|init|install|install-test|it|la|licenses|link|list|ll|ln|login|logout|ls|node|npm|outdated|owner|pack|patch|patch-commit|patch-remove|patches|pkg|plugin|pm|policies|prune|publish|rb|rebuild|recursive|remove|repl|rm|root",
  "search|self-update|server|set|setup|stage|store|t|tag|team|un|uninstall|unlink|unplug|unpublish|up|update|upgrade|upgrade-interactive|version|versions|why|workspace|workspaces|x",
  "cit|clean-install|clean-install-test|focus|ic|in|ins|inst|insta|instal|install-ci-test|install-clean|isnt|isnta|isntal|isntall|isntall-clean|sit|udpate|add-user|adduser|edit|shrinkwrap|trust|sbom",
].join("|")})$`);
const HARMLESS = new Set(["echo", "exit", "true"]);
/** Whether each option of `tool` is known, with the word behind it where that decides. */
const known = (tool, args) =>
  HARMLESS.has(tool) ||
  args.every((a, k) => {
    if (!flag(a) || a === "--") return true;
    if (a.length === 2) {
      if (!(Object.hasOwn(LETTERS, tool) && LETTERS[tool].includes(a[1]))) return false;
    } else if (tool === "cargo" && /^-[ADFW][\w:-]+$/.test(a)) return true;
    else if (tool === "go" && /^-tags(=|$)/.test(a)) return true;
    const format = a.match(FORMAT);
    if (format) return /^(@[\w-]+\/)?[\w-]+$/.test(format[4] ?? args[k + 1] ?? "") && !flag(format[4] ?? args[k + 1]);
    // A cache is kept where it is told: only at a place named for it.
    if (/^--cache-location(=|$)/.test(a)) return CACHE.test(a.split("=")[1] ?? args[k + 1] ?? "");
    // Cargo's `--config` sets any of its settings, a program to start among them; Next's `--strict` writes a configuration where there is none.
    return a.length === 2 || (LONG.test(a) && !(tool === "cargo" && /^--config/.test(a)) && !(tool === "next" && /^--strict/.test(a)));
  });
/** A setting before a command that can name nothing to start: a number, yes or no, and a few known ones. */
const SETS = /^((?!PATH=)\w+=(['"]?)(true|false|\d+)\2|NODE_ENV=\w+|NODE_OPTIONS=(['"]?)--max[-_]old[-_]space[-_]size=\d+\4|RUSTFLAGS=(['"]?)-D ?\w[\w:-]*( -D ?\w[\w:-]*)*\5)$/;
/** Of those that run a script in other packages: the options with a word of their own behind them, and what `nx` takes beside its targets. */
const TAKES = /^--(concurrency|filter|ignore|log-order|log-prefix|output-logs|scope|since|ui)$/;
const NX = /^--(all|parallel(=\d+)?|nxBail|skip-nx-cache|verbose|(base|exclude|head|projects)=\S+)$/;
/** The options of `concurrently`, and of what runs a script in other packages, that say only how. */
const TOGETHER = /^(-[cgkmnprs]|--(group|hide|kill-others|kill-others-on-fail|max-processes|names|no-color|pad-prefix|prefix|prefix-colors|prefix-length|raw|success|timings)(=.*)?)$/;
const TASKS = /^--(affected|concurrency|continue|filter|ignore|log-order|log-prefix|no-bail|no-daemon|no-private|only|output-logs|parallel|scope|since|stream|ui)(=.*)?$/;
/** After a `|`: what only shows what it is given. */
const SHOWS = /^(cat|head|tail|tee|wc)( -\w+)*$/;
/** A word as the shell hands it on: a quote inside it joins, so `''--fix` is `--fix`. */
const QUOTED = /'([^']*)'|"([^"]*)"/g;
const bare = (w) => w.replace(QUOTED, "$1$2");
/** One the shell opens into several, one of which may be an option: `{--fix,.}`. */
const opens = (w) => /^\{/.test(w.replace(QUOTED, "")) && /[{,][-,}]/.test(bare(w));
const flag = (w) => w.startsWith("-");

/**
 * Whether script `name` of a package only looks, with what npm runs before and after it and every script it starts. `scripts`: its
 * package's; `others`: those of every package of the repository, where one that is run in several of them is looked up.
 */
export function looksOnly(scripts, name, others = [], seen = new Map()) {
  const judged = seen.get(scripts) ?? new Set();
  seen.set(scripts, judged);
  if (judged.has(name)) return true; // being judged already
  judged.add(name);
  const has = (n) => Object.hasOwn(scripts, n) && typeof scripts[n] === "string";
  const own = (n) => has(n) && looksOnly(scripts, n, others, seen);
  /** A name, or one that ends with a star: each script it may mean. */
  const mine = (n) => {
    if (/^[\w:.-]+$/.test(n)) return own(n);
    const start = n.match(/^([\w:.-]*)\*{1,2}$/);
    const all = start ? Object.keys(scripts).filter((s) => s.startsWith(start[1])) : [];
    return all.length > 0 && all.every(own);
  };
  /** Run in other packages: every one of them that has it. */
  const theirs = (n) => {
    const all = others.filter((o) => typeof o[n] === "string");
    return /^[\w:.-]+$/.test(n) && all.length > 0 && all.every((o) => looksOnly(o, n, others, seen));
  };
  const line = (text) => {
    const plain = text.replace(/\s2>&1(?=\s|$)|\s[12]?>\s*\/dev\/null(?=\s|$)/g, " ");
    const words = plain.match(/&&|\|\||[;|]|(?:'[^'`$\\]*'|"[^"`$\\]*"|[^\s'"&|;<>()$`\\#])+/g) ?? [];
    // Whatever is no such word (a redirect, a command inside another, a variable, `&`, an escape) may be anything.
    if (words.join("") !== plain.replace(/(?:'[^']*'|"[^"]*"|\s)/g, (m) => (/^\s$/.test(m) ? "" : m)) || !words.length || /[\n\r]/.test(text)) return false;
    const commands = [{ by: "", words: [] }];
    for (const w of words) /^(&&|\|\||[;|])$/.test(w) ? commands.push({ by: w, words: [] }) : commands.at(-1).words.push(w);
    let away = false; // after `cd` a script's name means another package's
    return commands.every(({ by, words: c }) => {
      if (by === "|") return SHOWS.test(c.join(" "));
      if (c[0] === "cd") return (away = true) && c.length === 2 && !flag(c[1]);
      return command(c, away);
    });
  };
  const direct = ([first = "", ...args]) => {
    const tool = first.replace(/^(\.\/)?node_modules\/\.bin\//, "");
    const said = args.map(bare);
    // Behind `--` stand names of files, so what says "only look" stands before it; `cargo fmt` alone hands on what is there.
    const cut = tool === "cargo" ? -1 : said.indexOf("--");
    const looks = (words) => !LOOKS[tool] || LOOKS[tool].test(` ${words.join(" ")}`);
    // One word of the compiler's may turn off what an option turned on, and a brace may build it.
    if (LOOKS[tool] === TYPES && said.some((w) => w.includes("{"))) return false;
    return Object.hasOwn(LOOKS, tool) && !args.some(opens) && known(tool, said) && looks(said) && (cut < 0 || looks(said.slice(0, cut)));
  };
  let handing = false;
  /** What is handed on to the script stands behind its command, and is judged there. npm itself reads the options before `--`, another package or folder among them. */
  const handed = (program, n, words) => {
    const cut = words.indexOf("--");
    const before = words.slice(0, cut < 0 ? words.length : cut).filter((w) => w !== "--if-present");
    if (program === "npm" && before.some((w) => flag(bare(w)))) return false;
    const more = [...before, ...(cut < 0 ? [] : words.slice(cut + 1))];
    if (!more.length) return true;
    if (handing) return false; // handed on again: too far to follow
    handing = true;
    const looks = line(`${scripts[n]} ${more.join(" ")}`);
    handing = false;
    return looks;
  };
  const command = (words, away) => {
    let c = [...words];
    if (c[0] === "cross-env") c.shift();
    while (SETS.test(c[0] ?? "") && !/^npm_config_/i.test(c[0])) c.shift();
    // `npx` is told to fetch nothing (`cleanEnv`); `bunx` hears that only from its own option.
    if (c[0] === "bunx" && c[1] !== "--no-install") return false;
    if (/^(npx|bunx)$/.test(c[0]) && /^--no(-install)?$/.test(c[1])) c.splice(1, 1);
    const [first, ...rest] = c;
    if (first === "npx" || first === "bunx") return started(rest, away) || direct(rest);
    if (started(c, away) || direct(c)) return true;
    if (!/^(npm|pnpm|yarn|bun)$/.test(first ?? "")) return false;
    const said = rest.join(" ");
    const all =
      said.match(/^(?:run )?(?:-r|--recursive)(?: --(?:if-present|parallel|stream))*(?: run)? (\S+)$/) ?? said.match(/^(?:--filter[ =]|-F )\S+(?: run)? (\S+)$/) ?? said.match(/^run (\S+) (?:--workspaces|-ws|(?:-w|--workspace)[ =]\S+)(?: --if-present)?$/) ??
      said.match(/^workspaces run (\S+)$/) ?? said.match(/^workspaces foreach(?: -\w+| --(?:all|parallel|topological))* run (\S+)$/) ?? said.match(/^workspace \S+(?: run)? (\S+)$/);
    // `pnpm -F web install` is pnpm's own command, whatever scripts web has; only `run` says that a script is meant.
    const bareOf = said.replace(/^(?:--filter[ =]|-F |workspace )\S+ /, "");
    if (all) return !flag(all[1]) && (/(^|\s)run /.test(bareOf) || !OWN.test(all[1])) && theirs(all[1]);
    // npm takes its own `-s` anywhere before `--`; the others only before the name, and hand on what stands behind it.
    const till = first === "npm" ? rest.indexOf("--") : rest.findIndex((w) => !flag(w) && !/^(run(-script)?|exec)$/.test(w));
    let args = rest.filter((w, k) => !/^(-s|--silent)$/.test(w) || (till >= 0 && k > till));
    const runs = /^run(-script)?$/.test(args[0]);
    const exec = args[0] === "exec";
    // pnpm hands on all that stands behind the tool's name, npm only what stands behind `--`; how the others do it is not known here.
    if ((exec && !/^p?npm$/.test(first)) || (first === "bun" && args[0] === "x")) return false;
    if (runs || exec) args = args.slice(1);
    if (exec && first === "npm") {
      const cut = args.indexOf("--");
      if (args.slice(0, cut < 0 ? args.length : cut).some((w) => flag(bare(w)))) return false;
      if (cut >= 0) args.splice(cut, 1);
    }
    if (!runs && !exec && (OWN.test(args[0] ?? "") || (first === "bun" && args[0] === "test"))) return false;
    if (has(args[0]) && !exec && (runs || first !== "npm")) return !away && own(args[0]) && handed(first, args[0], args.slice(1));
    return !(runs && /^p?npm$/.test(first)) && !(first === "npm" && !exec) && direct(args);
  };
  /** The programs that start scripts by their names. */
  const started = ([first, ...args], away) => {
    if (/^(run-[ps]|npm-run-all2?)$/.test(first)) {
      const names = args.filter((a) => !flag(a)).map(bare);
      return !away && names.length > 0 && args.filter(flag).every((a) => /^(-[clnps]+|--(parallel|sequential|serial|silent|print-label|print-name|continue-on-error|aggregate-output))$/.test(a)) && names.every(mine);
    }
    if (first === "concurrently") {
      const what = args.filter((a, i) => !flag(a) && !/^(-[cmnps]|--(hide|max-processes|names|prefix|prefix-colors|prefix-length|success))$/.test(args[i - 1] ?? ""));
      return !away && what.length > 0 && args.filter(flag).every((a) => TOGETHER.test(bare(a))) && what.map(bare).every((w) => (/^(npm|pnpm|yarn|bun):/.test(w) ? mine(w.slice(w.indexOf(":") + 1)) : line(w)));
    }
    const tasks =
      first === "turbo" ? args.slice(args[0] === "run" ? 1 : 0) : first === "lerna" && args[0] === "run" ? args.slice(1)
      : first === "nx" && /^(run-many|affected)$/.test(args[0]) ? args.slice(1).filter((a) => !NX.test(a)).join(" ").match(/^(?:-t|--targets?)[ =]([^-\s]\S*(?: [^-\s]\S*)*)$/)?.[1].split(/[ ,]/) : null;
    const names = tasks?.filter((a, k) => !flag(a) && !TAKES.test(tasks[k - 1] ?? "")) ?? [];
    return names.length > 0 && tasks.filter(flag).every((a) => TASKS.test(bare(a))) && names.every(theirs);
  };
  return line(scripts[name]) && [`pre${name}`, `post${name}`].every((n) => !has(n) || own(n));
}
/** What runs a script of the same name in other packages: `turbo run lint`, `pnpm -r lint`, `npm run lint --workspaces`. */
const ELSEWHERE = /(^|[\s/])(turbo|nx|lerna)(\s|$)|\s(-r|--recursive|--workspaces?|--filter|-F|-ws?)\b|\bworkspaces?\s/;
const SCRIPTS = [["typecheck", "type-check", "check-types", "check:types", "tsc"], ["lint"]];
/** One script that stands for all of a project's checks (ODIN-1168); what it starts by itself is not asked for again. */
const WHOLE = ["check", "verify", "validate"];
/** The commands of one script line, in their order; what `concurrently` runs stands in quotes, each one a command of its own. */
const apart = (line) => (String(line ?? "").match(/(?:'[^']*'|"[^"]*"|[^'"&|;])+/g) ?? []).flatMap((c) => (/^\s*(npx\s+)?concurrently\s/.test(c) ? [c.replace(/(["']).*?\1/g, " "), ...[...c.matchAll(/(["'])(.*?)\1/g)].flatMap((m) => apart(m[2]))] : [c])).map((c) => c.trim()).filter(Boolean);
/**
 * Every script that `name` starts in the same package, however far down. Only a form that is known to: `turbo run lint` runs the other
 * packages' own, and a word that only looks like a name (`prettier --check lint`) starts nothing.
 */
function starts(scripts, name, seen = new Set()) {
  const add = (word) => {
    for (const n of Object.keys(scripts)) if (n !== name && !seen.has(n) && typeof scripts[n] === "string" && (word === n || (word.length > 1 && word.endsWith("*") && n.startsWith(word.replace(/\*+$/, ""))))) starts(scripts, n, seen.add(n));
  };
  for (const c of apart(scripts[name])) {
    const [first, ...args] = c.replace(/^(?:\w+=\S*\s+)*(?:npx\s+)?/, "").split(/\s+/).map((w) => w.replace(/^["']|["']$/g, ""));
    if (first === "cd") break; // what follows runs in another folder
    if (ELSEWHERE.test(c) || /\s(--prefix|--dir|--cwd|-C)\b/.test(c)) continue;
    if (/^(npm|pnpm|yarn|bun)$/.test(first)) {
      const said = args.filter((a) => !a.startsWith("-"));
      const word = /^run(-script)?$/.test(said[0]) ? said[1] : first === "npm" ? null : said[0];
      if (word) add(word);
    } else if (/^(npm|pnpm|yarn|bun):/.test(first)) add(first.slice(first.indexOf(":") + 1));
    else if (/^(run-[ps]|npm-run-all2?)$/.test(first)) args.filter((a) => !a.startsWith("-")).forEach(add);
    else if (first === "concurrently") for (const a of args) if (/^(npm|pnpm|yarn|bun):/.test(a)) add(a.slice(a.indexOf(":") + 1));
  }
  return seen;
}
/**
 * The commands for types or lint that a script leads to, by itself and by what it starts, each with the folder it runs in: two scripts ask
 * for the same only where the command is the same. One that writes (`eslint --fix`, a compiler that emits) asks for neither.
 */
function asksFor(scripts, name) {
  const out = new Set();
  // One that builds emits what it compiles, and that is its purpose.
  const typed = !/^(build|compile|dev|start|watch|prepare|prepack|release)/i.test(name);
  for (const n of [name, ...starts(scripts, name)]) {
    let where = "";
    for (const c of apart(scripts[n])) {
      const plain = c.replace(/^(?:\w+=\S*\s+)*(?:npx\s+)?/, "").replace(/\s+/g, " ");
      if (/^cd /.test(plain)) where = `${plain} && `;
      const words = plain.split(/[\s,'"=]+/);
      const asks = ELSEWHERE.test(c)
        ? words.some((w) => SCRIPTS.flat().includes(w.replace(/:?\*+$/, "")))
        : /(^|[\s/])(vue-)?tsc(\s|$)/.test(plain) ? (typed || /\s--noEmit\b/i.test(plain)) && !/\s(-w|--watch)\b/.test(plain)
        : FINDS_FILES.test(plain) ? /check|tsgo|tspc/.test(plain)
        : /(^|[\s/])(eslint|biome|oxlint|next lint)(\s|$)/.test(plain) && !/\s--(fix|write|apply)\b(?!-)/.test(plain);
      if (asks) out.add(where + plain.replace(/ --noEmit\b(?! false)/i, ""));
    }
  }
  return out;
}
/** A script's name that stands on a command line as it is: any other could be read as more words, an option or a pattern (pnpm reads one between slashes as a pattern). */
const NAME = /^\w[\w:.-]*$/;
/** `prelint` runs with `lint`, whoever starts that. */
const beside = (scripts, n) => /^(pre|post)./.test(n) && Object.hasOwn(scripts, n.replace(/^(pre|post)/, ""));
/**
 * The scripts of the package at `dir` that are its checks (ODIN-1168): the usual names, one that stands for all, and every other that asks
 * for types or lint which those do not, whatever it is called. Each only looks; one that another of them starts is not asked for again.
 * `asked` is every command they come to; `compiler` the tool to ask beside them for the folder's own types, where no script does.
 */
function chosen({ paths, text }, dir, others) {
  const under = (n) => (dir ? `${dir}/${n}` : n);
  const scripts = json(text(under("package.json"))).scripts ?? {};
  const looks = Object.keys(scripts).filter((n) => NAME.test(n) && typeof scripts[n] === "string" && looksOnly(scripts, n, others));
  const picked = [...SCRIPTS.map((names) => names.find((n) => looks.includes(n))), ...WHOLE.filter((n) => looks.includes(n))].filter(Boolean);
  const asked = new Set(picked.flatMap((n) => [...asksFor(scripts, n)]));
  const own = paths.includes(under("tsconfig.json")) && !picked.some((n) => SCRIPTS[0].includes(n)) ? typesBy({ paths, text }, dir).tool : null;
  if (own) asked.add(own);
  const more = looks.filter((n) => !picked.includes(n) && !beside(scripts, n)).map((n) => ({ n, asks: [...asksFor(scripts, n)] }));
  for (;;) {
    const best = more.map((m) => ({ ...m, brings: m.asks.filter((c) => !asked.has(c)).length })).sort((a, b) => b.brings - a.brings)[0];
    if (!best?.brings) break;
    picked.push(best.n);
    best.asks.forEach((c) => asked.add(c));
  }
  // Two that start each other are both kept.
  const by = new Map(picked.map((n) => [n, starts(scripts, n)]));
  const compiler = own && !picked.some((n) => asksFor(scripts, n).has(own)) ? own : null;
  return { scripts, asked, compiler, names: picked.filter((n) => !picked.some((o) => o !== n && by.get(o).has(n) && !by.get(n).has(o))) };
}

/**
 * What a tsconfig.json that holds no file of its own names instead (`"files": []` with `references`): asked for its types, it looks at
 * nothing and says all is well. `parts` are the settings that hold the files, or null where one of them needs another built first.
 * Undefined for any other.
 */
function partsOf({ paths, text }, dir) {
  const read = (p) => relaxed(text(p)) ?? {};
  const top = read(dir ? `${dir}/tsconfig.json` : "tsconfig.json");
  if (!(Array.isArray(top.files) || Array.isArray(top.include)) || top.files?.length || top.include?.length || !Array.isArray(top.references) || !top.references.length) return undefined;
  const parts = top.references.map((x) => posix.normalize(String(x?.path ?? "")).replace(/\/$/, "")).map((p) => (p.endsWith(".json") ? p : posix.join(p, "tsconfig.json")));
  const whole = parts.every((p) => {
    const file = posix.join(dir, p);
    return paths.includes(file) && !read(file).references?.length;
  });
  return { parts: whole ? parts : null };
}
/** Tools that find the files by themselves, or ask for the types in a way of their own. */
const FINDS_FILES = /(^|[\s/"'])(nuxi|nuxt|astro|svelte-check|tsgo|tspc|react-router)(\s|$)/;
/**
 * Whether a script for the types looks at the parts of a tsconfig.json that holds no file itself: it builds them, names one, or leaves it to
 * another tool. Asked for that file alone, however it is written, the compiler looks at nothing and says all is well.
 */
function asksParts(scripts, name, depth = 0) {
  const said = scripts[name] ?? "";
  if (ELSEWHERE.test(said) || FINDS_FILES.test(said) || /(^|[\s/"'])(vue-)?tsc\s(.*\s)?(-b|--build)\b/.test(said)) return true;
  const named = [...said.matchAll(/\s(?:-p|--project)(?:\s+|=)(['"]?)([^\s'"]+)\1/g)].map((m) => m[2]);
  if (named.some((p) => !/^(\.\/?|(\.\/)?tsconfig\.json)$/.test(p))) return true;
  const words = said.split(/[\s"',]+/).map((w) => w.replace(/^(npm|pnpm|yarn|bun):/, ""));
  const runs = (n) => words.some((w, k) => (w === n ? !/^(vue-)?tsc$/.test(n) || /^(run|npm|pnpm|yarn|bun)$/.test(words[k - 1] ?? "") : w.endsWith("*") && w.length > 1 && n.startsWith(w.replace(/\*+$/, ""))));
  return depth < 5 && Object.keys(scripts).some((n) => n !== name && typeof scripts[n] === "string" && runs(n) && asksParts(scripts, n, depth + 1));
}
/**
 * What asks for a package's types: `tsc`, or `vue-tsc` where the package has it. Files the compiler cannot read (`App.vue`) are errors to
 * it wherever one is taken in, so a package that holds some without a tool for them is asked nothing, and `lacks` names what would.
 */
export function typesBy({ paths, text }, dir) {
  const p = json(text(dir ? `${dir}/package.json` : "package.json"));
  if (p.dependencies?.["vue-tsc"] || p.devDependencies?.["vue-tsc"]) return { tool: "vue-tsc" };
  const start = dir ? `${dir}/` : "";
  const nearer = paths.filter((x) => x.startsWith(start) && x !== `${start}package.json` && x.endsWith("/package.json")).map((x) => x.slice(0, -"package.json".length));
  const odd = paths.find((x) => x.startsWith(start) && /\.(vue|svelte|astro)$/.test(x) && !nearer.some((n) => x.startsWith(n)));
  return odd ? { tool: null, lacks: { vue: "vue-tsc", svelte: "svelte-check", astro: "astro check" }[odd.split(".").at(-1)] } : { tool: "tsc" };
}

/** The check commands of a repository, by its own files: `paths` every file git sees, `text(path)` one's content. */
export function checksOf({ paths, text }) {
  const out = [];
  for (const dir of cargoTops({ paths, text })) out.push(at(dir, "cargo check --workspace --all-targets"));
  const others = paths.filter((p) => /(^|\/)package\.json$/.test(p)).map((p) => json(text(p)).scripts ?? {});
  for (const dir of tops(paths, "package.json")) {
    const under = (n) => (dir ? `${dir}/${n}` : n);
    const scripts = json(text(under("package.json"))).scripts ?? {};
    const has = (n) => paths.includes(under(n));
    const tool = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lock") || has("bun.lockb") ? "bun" : "npm";
    const found = SCRIPTS.map((names) => names.find((n) => typeof scripts[n] === "string" && looksOnly(scripts, n, others)));
    const { names, compiler } = chosen({ paths, text }, dir, others);
    const split = has("tsconfig.json") ? partsOf({ paths, text }, dir) : undefined;
    const { tool: types } = typesBy({ paths, text }, dir);
    if (split && types) {
      if (!found[0] || !asksParts(scripts, found[0])) out.push(...(split.parts ?? []).map((p) => at(dir, `npx ${types} --noEmit -p ${pathArg(p)}`)));
    } else if (compiler) out.push(at(dir, `npx ${compiler} --noEmit`));
    // `turbo run typecheck` runs each package's own script, which can be one that looks at nothing.
    if (found[0] && ELSEWHERE.test(scripts[found[0]])) {
      for (const file of paths.filter((p) => p.endsWith("/tsconfig.json") && p !== under("tsconfig.json") && p.startsWith(under("")))) {
        const inner = dirname(file);
        const its = paths.includes(`${inner}/package.json`) ? json(text(`${inner}/package.json`)).scripts ?? {} : {};
        const asks = SCRIPTS[0].find((n) => typeof its[n] === "string" && looksOnly(its, n, others));
        const by = asks && !asksParts(its, asks) ? typesBy({ paths, text }, inner).tool : null;
        if (by) out.push(...(partsOf({ paths, text }, inner)?.parts ?? []).map((p) => at(inner, `npx ${by} --noEmit -p ${pathArg(p)}`)));
      }
    }
    for (const n of names) out.push(at(dir, `${tool} run ${n}`));
  }
  for (const dir of goModules(paths)) out.push(at(dir, "go vet ./..."));
  for (const dir of tops(paths, "pyproject.toml")) {
    const t = text(dir ? `${dir}/pyproject.toml` : "pyproject.toml");
    if (/^\[tool\.ruff\b/m.test(t)) out.push(at(dir, "ruff check --no-fix ."));
    if (/^\[tool\.mypy\b/m.test(t)) out.push(at(dir, "mypy ."));
  }
  return out;
}

/** The packages a command runs in, when it names them: `--filter web`, `-w api`, `workspace @acme/web`. */
const NAMED = /(?:\s(?:--filter|-F|--workspace|-w|--scope|--projects?)[ =]|\bworkspace\s+)(['"]?)([^\s'"]+)\1/g;
/** Whether one command runs a script of one of these names in the package at `dir`, called `name`. */
function runsIn(command, names, { dir, name }) {
  if (!ELSEWHERE.test(command) || !names.some((n) => command.split(/[\s,'"=]+/).includes(n))) return false;
  const means = (said) => {
    const plain = said.replace(/^!/, "").replace(/^\.{3}\^?|\^?\.{3}$/g, "").replace(/^\{(.*)\}$/, "$1").replace(/^\.\//, "").replace(/\/$/, "");
    const like = new RegExp(`^${plain.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, ".*")}$`);
    return [dir, dir.split("/").at(-1), name].some((x) => typeof x === "string" && like.test(x));
  };
  const said = [...command.matchAll(NAMED)].map((m) => m[2]);
  const only = said.filter((s) => !s.startsWith("!"));
  return !said.some((s) => s.startsWith("!") && means(s)) && (!only.length || only.some(means));
}

/**
 * The packages inside another that have a check of their own which no script at the top runs, with the check's name when only some are
 * left out: whoever reads "checked" is told of them.
 */
export function leftOut({ paths, text }) {
  const file = (dir) => json(text(dir ? `${dir}/package.json` : "package.json"));
  const scripts = (dir) => file(dir).scripts ?? {};
  const others = paths.filter((p) => /(^|\/)package\.json$/.test(p)).map((p) => json(text(p)).scripts ?? {});
  /** The commands of a top's checks that are really started, and of its own scripts that they start. */
  const commands = (dir) => {
    const { scripts: own, names } = chosen({ paths, text }, dir, others);
    return [...new Set(names.flatMap((n) => [n, ...starts(own, n)]))].flatMap((n) => apart(own[n]));
  };
  const all = paths.filter((p) => p === "package.json" || p.endsWith("/package.json")).map((p) => (dirname(p) === "." ? "" : dirname(p)));
  const top = tops(paths, "package.json");
  const ran = new Map(top.map((t) => [t, commands(t)]));
  return all.filter((d) => !top.includes(d)).sort().flatMap((dir) => {
    const own = SCRIPTS.map((names) => names.filter((n) => typeof scripts(dir)[n] === "string")).filter((names) => names.length);
    const over = top.filter((t) => t === "" || dir.startsWith(`${t}/`)).flatMap((t) => ran.get(t));
    // `tsc -p apps/web` at the top looks at that folder's types, whatever its own script is called.
    const typed = top.some((t) => (t === "" || dir.startsWith(`${t}/`)) && ran.get(t).some((c) => /(^|[\s/])(vue-)?tsc\s/.test(c) && [...c.matchAll(/\s(?:-p|--project)(?:\s+|=)(['"]?)([^\s'"]+)\1/g)].some((m) => posix.join(t, m[2]).replace(/\/(tsconfig[\w.-]*\.json)?$/, "") === dir)));
    const left = own.filter((names) => !(typed && names.some((n) => SCRIPTS[0].includes(n))) && !over.some((c) => runsIn(c, names, { dir, name: file(dir).name })));
    if (left.length) return [left.length === own.length ? dir : `${dir} (${left.map((names) => names[0]).join(", ")})`];
    // A package with settings of its own for its types and no script for them (ODIN-1154): nothing runs that check, unless the top's own
    // settings hold its files.
    const alone = paths.includes(`${dir}/tsconfig.json`) && !SCRIPTS[0].some((n) => typeof scripts(dir)[n] === "string");
    return alone && !typed && !top.filter((t) => t === "" || dir.startsWith(`${t}/`)).some((t) => holds({ paths, text }, t, dir)) ? [`${dir} (types)`] : [];
  });
}

/** Whether the settings at `top` look at the files of the package in `dir`: they name its folder, or everything. */
function holds({ paths, text }, top, dir) {
  const file = top ? `${top}/tsconfig.json` : "tsconfig.json";
  if (!paths.includes(file)) return false;
  const c = relaxed(text(file)) ?? {};
  const inner = top ? dir.slice(top.length + 1) : dir;
  const like = (said) => {
    const plain = posix.normalize(String(said)).replace(/^\.\//, "").replace(/\/+$/, "");
    const parts = plain.split("/").filter((p) => p !== ".");
    const own = inner.split("/");
    // Each part of the pattern against one of the path: `packages/*/src`, `**/*`.
    for (const [k, part] of parts.entries()) {
      if (part === "**" || k >= own.length) return true;
      if (!new RegExp(`^${part.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, ".*")}$`).test(own[k])) return false;
    }
    return true;
  };
  if (Array.isArray(c.references) && c.references.some((x) => posix.normalize(String(x?.path ?? "")).replace(/\/(tsconfig[\w.-]*\.json)?$/, "") === inner)) return true;
  // An `exclude` that names one of the folders above it, or the package itself.
  if (Array.isArray(c.exclude) && c.exclude.some((x) => !/\*\*|\.\w+$/.test(String(x)) && posix.normalize(String(x)).split("/").filter(Boolean).length <= inner.split("/").length && like(x))) return false;
  return Array.isArray(c.include) ? c.include.some(like) : !Array.isArray(c.files);
}

/** The checks of a repository's top that are not started, since they may do more than look: whoever reads "checked" is told of them. */
export function notStarted({ paths, text }) {
  const others = paths.filter((p) => /(^|\/)package\.json$/.test(p)).map((p) => json(text(p)).scripts ?? {});
  return tops(paths, "package.json").flatMap((dir) => {
    const { scripts, asked, names: run } = chosen({ paths, text }, dir, others);
    const usual = [...SCRIPTS.flat(), ...WHOLE];
    const names = usual.filter((n) => typeof scripts[n] === "string" && !looksOnly(scripts, n, others));
    // Of any other name: one that asks for types or lint that nothing started asks for.
    const more = Object.keys(scripts).filter((n) => typeof scripts[n] === "string" && !usual.includes(n) && !beside(scripts, n) && (!NAME.test(n) || !looksOnly(scripts, n, others)) && [...asksFor(scripts, n)].some((c) => !asked.has(c)));
    const under = dir ? `${dir}/tsconfig.json` : "tsconfig.json";
    const split = paths.includes(under) ? partsOf({ paths, text }, dir) : undefined;
    const asks = SCRIPTS[0].find((n) => typeof scripts[n] === "string" && !names.includes(n));
    const blind = !run.some((n) => [...asksFor(scripts, n)].some((c) => FINDS_FILES.test(c))) && !SCRIPTS[0].some((n) => names.includes(n)) && (!asks || (split && !asksParts(scripts, asks)));
    const { tool, lacks } = typesBy({ paths, text }, dir);
    const left = !blind || !paths.includes(under) ? null : !tool ? lacks : split?.parts === null ? `${tool} --build` : null;
    return [...names, ...more.map((n) => (NAME.test(n) ? n : JSON.stringify(n.slice(0, 60)))), ...(left ? [left] : [])].map((n) => `${n}${dir ? ` (${dir})` : ""}`);
  });
}

/** What may be started, and nothing else: the build and test tools the commands above are made of. */
export const PROGRAMS = new Set(["bun", "cargo", "go", "mypy", "node", "npm", "npx", "pnpm", "pytest", "ruff", "yarn"]);

/** A command line of ours as its folder and its argument list: no shell reads it, so nothing in a file's name is ever run. */
export function argv(line) {
  const split = (s) => [...s.matchAll(/(?:'[^']*'|\\'|[^\s'\\])+/g)].map((m) => m[0].replace(/'([^']*)'|\\(')/g, (_, a, b) => a ?? b));
  const inDir = line.match(/^\(cd ((?:'[^']*'|\\'|[^\s'\\])+) && (.*)\)$/s);
  const args = split(inDir ? inDir[2] : line);
  if (!PROGRAMS.has(args[0])) throw new Error(`${args[0]} is not a build or test tool ODIN starts`);
  return { dir: inDir ? split(inDir[1])[0] : "", args };
}

/** Windows starts no `npm` without a shell: npm is a script of the node that runs this, so that node starts it. */
export function startable(args, { platform = process.platform, node = process.execPath } = {}) {
  if (platform !== "win32" || !["npm", "npx"].includes(args[0])) return args;
  return [node, join(dirname(node), "node_modules", "npm", "bin", `${args[0]}-cli.js`), ...args.slice(1)];
}

/** What a started tool sees: the person's own settings without ODIN's sign-ins. One that is not installed is told, never downloaded. */
export const cleanEnv = (env) => ({ ...env, ODIN_ID_TOKEN: undefined, VILIHA_TOKEN: undefined, npm_config_yes: "false", CI: env.CI ?? "1" });

/** Run one command line in the repository: { code, text, out (its standard output alone) }. Its output goes to `log`, and on, nowhere else. */
function runs(line, { repo, log, env }) {
  const { dir, args: named } = argv(line);
  const args = startable(named);
  return new Promise((done) => {
    const kept = createWriteStream(log, { flags: "a", mode: 0o600 });
    const [parts, own] = [[], []];
    kept.write(`\n$ ${line}\n`);
    const child = spawn(args[0], args.slice(1), { cwd: join(repo, dir), env: { ...cleanEnv(env), NO_COLOR: "1", FORCE_COLOR: "0" }, stdio: ["ignore", "pipe", "pipe"] });
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (parts.push(d), kept.write(d)));
    child.stdout.on("data", (d) => own.push(d));
    child.on("error", () => kept.end(() => done({ code: 127, text: `${named[0]} could not be started here: not found. Run it yourself: ${line}`, out: "" })));
    child.on("close", (code) => kept.end(() => done({ code: code ?? 1, text: Buffer.concat(parts).toString("utf8"), out: Buffer.concat(own).toString("utf8") })));
  });
}

const SAYS = /\berror\b|\bERR!|panicked at|assert|\bFAIL|✗|×|not found|cannot find|undefined:/i;
/** The lines of an output that say what is wrong; its end when none does. */
export function wrong(text) {
  const lines = text.replace(/\u001b\[[0-9;]*m/g, "").split("\n").map((l) => l.trimEnd()).filter(Boolean);
  const say = lines.filter((l) => SAYS.test(l) && l.length < 5000);
  return (say.length ? say.slice(0, MAX_LINES) : lines.slice(-MAX_LINES)).map((l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}...` : l));
}

const key = (t) => `${t.file}\0${t.name}`;
/** The tests `go test -run '^(TestA|TestB)$'` asks for; none for a pattern of a person's own. */
const goNames = (pattern = "") => pattern.match(/^\^\(?([\p{L}\p{N}_|]+)\)?\$$/u)?.[1].split("|") ?? [];

/** Run command lines and read how their tests ended. One that failed and names no failed test, or that ran none, did not finish. */
async function tried(lines, ctx) {
  const sum = { ran: 0, failed: [], passed: [], broken: [], unseen: [], why: [], text: "" };
  for (const line of lines) {
    // Beside the log and outside the repository: a file left in it would be a change of its own. Another check can run at the same time.
    const results = join(dirname(ctx.log), `results-${process.pid}.json`);
    rmSync(results, { force: true });
    const notes = ctx.kept ? follow(argv(line).args, { repo: ctx.repo, env: ctx.env, own: ctx.here.own, kept: ctx.kept, print: (t) => ctx.prints?.get(key(t)) }) : null;
    const r = await runs(readable(line, results), notes ? { ...ctx, env: { ...ctx.env, ...notes.env } } : ctx);
    const written = existsSync(results) ? readFileSync(results, "utf8") : null;
    rmSync(results, { force: true });
    const found = endedOf(written === null ? r.text : `${r.text}\n${written}`, ctx.here, ctx.tests, { out: written ?? r.out, dir: argv(line).dir });
    // Go can be asked for all of its packages (`./...`), and none of them may have a test. Asked for one, it has to
    // begin some: that a Go test skips itself, for want of a database, is usual, and would fail the check each time.
    const go = argv(line).args[0] === "go" && (found?.said.size || argv(line).args.some((a) => a.endsWith("...")));
    const none = found && !found.ran && !found.failed.length && !go;
    // Where the output names its files, one that was asked for and is not among them did not run.
    const { dir, args } = argv(line);
    const left = found?.files && args.slice(1).map((a) => join(dir, a).replaceAll("\\", "/")).some((p) => ctx.tests.some((t) => t.file === p) && !found.files.includes(p));
    const broken = !found || found.broken || none || left || (r.code !== 0 && !found.failed.length);
    if (broken) sum.broken.push(line);
    notes?.done(onMap(found?.passed ?? [], ctx.here, ctx.tests, { one: true }).filter((t) => t.name), onMap(found?.failed ?? [], ctx.here, ctx.tests), !broken);
    // Where each failed test says why, the rest of the output adds nothing, unless something else went wrong, too.
    if (found?.why) sum.why.push(...found.why);
    if (r.code !== 0 && (!found?.why || found.broken)) sum.text += `${r.text}\n`;
    if (!found) continue;
    const names = args[0] === "cargo" && args.includes("--") ? args.slice(args.indexOf("--") + 1) : args[0] === "go" && args.includes("-run") ? goNames(args[args.indexOf("-run") + 1]) : [];
    sum.unseen.push(...names.filter((n) => !found.said.has(n)));
    sum.ran += found.ran;
    sum.failed.push(...found.failed);
    sum.passed.push(...found.passed);
  }
  const bad = new Set(sum.failed.map(key));
  sum.failed = [...new Map(sum.failed.map((t) => [key(t), t])).values()];
  sum.passed = sum.passed.filter((t) => !bad.has(key(t)));
  return sum;
}

/** The folder whose files a check of types looks at, where ODIN wrote that check itself; undefined for any other command. */
const typesOf = (line) => {
  const { dir, args } = argv(line);
  if (args[0] !== "npx" || !/^(vue-)?tsc$/.test(args[1])) return undefined;
  const p = args[args.indexOf("-p") + 1];
  const own = args.includes("-p") ? posix.join(dir || ".", posix.dirname(p)) : dir;
  return own === "." ? "" : own;
};
/** Of these checks, those for types that nothing this change touched can fail (ODIN-1150). None in a pipeline, and none where it cannot be told. */
function apartFrom(repo, lines, { paths, text }, env, base) {
  if (jobOf(env) || env.CI || lines.filter((l) => typesOf(l) !== undefined).length < 2) return [];
  try {
    const change = changeOf(repo, { base });
    // Seen from its last commit only: what came before it in the same push is not known.
    return change?.files.length && !change.last ? untouched(lines, typesReach(change, { paths, text }), (line) => (typesOf(line) === undefined ? undefined : foldersOf(typesOf(line), { paths, text }))) : [];
  } catch {
    return [];
  }
}

/** Some of the tests this change was not said to reach, `most` of them, the same ones for the same pick: what fails among them was missed. */
export function sampleOf(tests, { picked, packages = [], pick, most }, runnable = () => true) {
  const out = [];
  const known = new Set(picked.map(key));
  const whole = new Set(picked.filter((t) => !t.name).map((t) => t.file));
  const rest = tests.filter((t) => !known.has(key(t)) && !whole.has(t.file) && !packages.some((p) => !p || t.file.startsWith(`${p}/`)));
  for (const { t } of rest.map((t) => ({ t, at: sha256(`${pick}\0${key(t)}`) })).sort((a, b) => (a.at < b.at ? -1 : 1))) {
    if (out.length >= most) break;
    if (runnable(t)) out.push(t);
  }
  return out;
}

export async function run(opts, { env = process.env, ...deps } = {}) {
  const repo = topOf(resolve(opts.root ?? process.cwd()));
  if (!repo) return { error: "this folder is not in a git repository" };
  const dir = keptIn(repo, env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = join(dir, `${opts.what}.log`);
  writeFileSync(log, "", { mode: 0o600 });
  chmodSync(log, 0o600);
  const here = files(repo);
  const ctx = { repo, log, env, here };
  const paths = execFileSync("git", ["-C", repo, "ls-files", "-z", "-c", "-o", "--exclude-standard"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).split("\0").filter((p) => p && here.has(p));

  if (opts.what === "check") {
    const every = checksOf({ paths, text: here.text });
    const apart = opts.all ? [] : apartFrom(repo, every, { paths, text: here.text }, env, opts.base);
    const lines = every.filter((l) => !apart.includes(l));
    const left = leftOut({ paths, text: here.text });
    const held = notStarted({ paths, text: here.text });
    const more = { ...(apart.length ? { not_reached: apart } : {}), ...(left.length ? { not_checked: left } : {}), ...(held.length ? { not_started: held } : {}) };
    // Where only the change needs no check, that is the answer, and no error.
    if (!lines.length && !apart.length) return { error: `no check was found in this repository's own files${left.length ? `; these packages have their own: ${left.join(", ")}` : ""}${held.length ? `; not started, since they may do more than look: ${held.join(", ")}` : ""}` };
    if (opts.list) return { ok: true, listed: lines, ...more };
    for (const [i, line] of lines.entries()) {
      const { dir: at } = argv(line);
      const { line: readableSo, read } = askedSo(line, json(here.text(at ? `${at}/package.json` : "package.json")).scripts?.lint);
      const r = await runs(readableSo, ctx);
      if (r.code === 0) continue;
      const { problems, text } = problemsOf(read, r, { dir: at, own: here.own });
      // What the tool would have shown a person, beside what it said to this program.
      if (text) appendFileSync(log, `\n${text}\n`);
      // Cargo's own errors, such as a build script that failed, stand beside the compiler's.
      const words = [r.text.replace(/^\{"reason":.*$/gm, ""), text].filter(Boolean).join("\n");
      return { ok: false, commands: lines.slice(0, i + 1), stopped_at: line, ...(problems.length ? { problems: problems.slice(0, MAX_LINES), found: problems.length } : { wrong: wrong(words) }), ...more, log };
    }
    return { ok: true, commands: lines, ...more, log };
  }

  const name = opts.repo ?? nameOf(repo);
  const { tests } = scanned(repo, name);
  ctx.tests = tests;
  const settings = testSettings(repo);
  if (settings.reads && !jobOf(env)) ctx.kept = receipts(repo, { env, days: settings.reads_days });
  const last = join(dir, "failed.json");
  const keep = (failed) => writeFileSync(last, JSON.stringify(onMap(failed, here, tests).slice(0, 500)), { mode: 0o600 });
  const known = new Set(tests.map(key));
  let before = [];
  try {
    before = JSON.parse(readFileSync(last, "utf8")).filter((t) => known.has(key(t)));
  } catch {
    // None is kept yet.
  }
  const told = (r, more) => ({ ok: !r.failed.length && !r.broken.length && !more.unknown?.length && !more.not_shown, ran: r.ran, failed: r.failed, broken: r.broken, ...(r.unseen.length ? { unseen: [...new Set(r.unseen)] } : {}), ...(r.why.length || r.text ? { wrong: [...r.why, ...(r.text ? wrong(r.text) : [])].slice(0, MAX_LINES) } : {}), ...more, log });

  // Every test was asked for: those are among them.
  if (before.length && !opts.all) {
    const r = await tried(commandsFor(here, { tests: before }, tests).commands, ctx);
    // Still failing: nothing else is worth running yet. One that no longer runs (skipped, or gone) is left to the steps that follow.
    if (r.failed.length) {
      keep(r.failed);
      return told(r, { step: "failed before" });
    }
  }

  // ODIN is paused or off for this person: nothing is sent, whatever project this machine works in otherwise.
  const asked = opts.offline ? { error: "nothing was sent, as you wanted" } : await pick(opts, { env, ...deps });
  // What ODIN says of the code each test that only reads files runs on: its receipt holds for that code.
  ctx.prints = new Map((Array.isArray(asked.by_reads) ? asked.by_reads : []).filter((t) => typeof t?.print === "string").map((t) => [key(t), t.print]));
  const every = commandsFor(here, { tests, whole: true }, tests);
  const choice = asked.error ? every : { commands: asked.commands ?? [], apart: asked.apart ?? [], unknown: asked.unknown ?? [] };
  const all = opts.all || Boolean(asked.error) || Boolean(asked.whole);
  const { unknown, apart } = all ? every : choice;
  let r = await tried(choice.commands, ctx);
  const rest = opts.all && !asked.error && !asked.whole;
  const stopped = rest && (r.failed.length || r.broken.length);
  if (rest && !stopped) r = await tried(every.commands, ctx);
  // One left out, for a browser or for want of a tool, may be the one that would have failed.
  const complete = all && !r.broken.length && !every.unknown.length && !every.apart.length && (!opts.all || !r.failed.length || Boolean(asked.whole));
  // In a pipeline some of the tests that were left out run all the same: one that fails was missed, and is picked from then on.
  let sample;
  if (jobOf(env) && settings.sample && asked.pick && !all && !r.failed.length && !r.broken.length) {
    const out = new Set((asked.skip ?? []).map(key));
    const some = sampleOf(tests, { picked: asked.tests.filter((t) => !out.has(key(t))), packages: (asked.packages ?? []).map((p) => p.path), pick: asked.pick, most: settings.sample }, (t) => commandsFor(here, { tests: [t] }, tests).commands.length > 0);
    const s = some.length ? await tried(commandsFor(here, { tests: some }, tests).commands, ctx) : null;
    // One that did not finish says nothing, and does not make the picked ones worth less.
    if (s?.broken.length) sample = { asked: some.length, broken: s.broken };
    else if (s) {
      sample = { asked: some.length, failed: s.failed.length, tests: some };
      r = { ...r, ran: r.ran + s.ran, failed: s.failed, passed: [...r.passed, ...s.passed], why: s.why, text: s.text };
    }
  }
  keep(r.failed);
  // A run that did not finish proves nothing, so ODIN hears nothing of it.
  const heard = asked.pick && !r.broken.length ? await report({ ...opts, pick: asked.pick, all: complete }, { failed: r.failed, passed: r.passed, sampled: sample?.tests }, { env, ...deps }) : null;
  return told(r, {
    step: !all ? "reached by the change" : stopped ? "reached by the change; the others wait until these pass" : apart.length ? "every test but those in a browser" : "every test",
    counts: all ? undefined : asked.counts,
    ...(sample ? { sample: { asked: sample.asked, ...(sample.broken ? { broken: sample.broken } : { failed: sample.failed }) } } : {}),
    ...(!all && asked.read_the_same ? { read_the_same: asked.read_the_same } : {}),
    ...(!all && asked.not_shown ? { not_shown: asked.not_shown } : {}),
    ...(apart.length ? { apart } : {}),
    ...(unknown.length ? { unknown } : {}),
    ...(heard?.missed?.length ? { missed: heard.missed } : {}),
    ...(heard?.not_judged?.length ? { not_judged: heard.not_judged, why_not_judged: heard.why_not_judged } : {}),
    ...(asked.error ? { say: `ODIN was not asked (${asked.error}), so every test was run.` } : asked.say ? { say: asked.say } : {}),
  });
}

export function told(r) {
  if (r.error) return r.error;
  const lines = [];
  if (r.listed) lines.push(`Would run, nothing was started: ${r.listed.join(", ") || "nothing"}.`);
  else if (r.commands) lines.push(r.ok ? (r.commands.length ? `Checked: ${r.commands.join(", ")}.` : "Nothing here has to be checked for this change.") : `${r.stopped_at} found something.`);
  else {
    lines.push(`${r.ran} tests ran (${r.step}${r.counts ? `, ${r.counts.picked} of ${r.counts.all}` : ""}), ${r.failed.length} failed.`);
    for (const t of r.failed.slice(0, 20)) lines.push(`  failed: ${t.name || "the file did not load"} (${t.file})`);
    if (r.failed.length > 20) lines.push(`  and ${r.failed.length - 20} more`);
    for (const b of r.broken) lines.push(`  did not finish, or ran no test: ${b}`);
  }
  if (r.read_the_same) lines.push(`${r.read_the_same} left out: they passed on this same code, and every file they read is as it was.`);
  if (r.sample) lines.push(r.sample.broken ? `A sample of ${r.sample.asked} tests that were not picked did not finish: ${r.sample.broken.join(", ")}` : `A sample of ${r.sample.asked} tests that were not picked ran, too: ${r.sample.failed} failed.`);
  if (r.not_reached) lines.push(`Left out, since this change cannot give an error of types there (--all runs them): ${r.not_reached.join(", ")}.`);
  if (r.not_started) lines.push(`Not started, since they may do more than look: ${r.not_started.join(", ")}. Run them yourself.`);
  if (r.not_checked) lines.push(`Not checked, since nothing at the top runs their own check: ${r.not_checked.join(", ")}.`);
  for (const l of saidOf(r.problems ?? [], MAX_LINES)) lines.push(`  ${l}`);
  if (r.found > (r.problems?.length ?? 0)) lines.push(`  and ${r.found - r.problems.length} more`);
  if (r.problems?.some((p) => p.fix)) lines.push("A fix marked sure is the tool's own and keeps the meaning, as the tool says; look at one that is only suggested before you make it.");
  for (const l of r.ok ? [] : (r.wrong ?? [])) lines.push(`  ${l}`);
  for (const m of r.missed ?? []) lines.push(`Not picked by ODIN: ${m.name || "a test the map does not know"} (${m.file}). It is picked from now on for such a change.`);
  if (r.not_judged?.length) lines.push(`${r.why_not_judged} ${r.not_judged.slice(0, 20).map((m) => `${m.name || "a test the map does not know"} (${m.file})`).join(", ")}`);
  for (const c of r.apart ?? []) lines.push(`Not run here, it needs a browser: ${c}`);
  if (r.unseen?.length) lines.push(`Picked and not built here, so not run: ${r.unseen.slice(0, 20).join(", ")}${r.unseen.length > 20 ? ` and ${r.unseen.length - 20} more` : ""}`);
  if (r.not_shown) lines.push(`${r.not_shown} more tests are reached than one answer names, and did not run: use --all.`);
  if (r.unknown?.length) lines.push(`Not run, no test tool is known for: ${r.unknown.join(", ")}`);
  if (r.say) lines.push(r.say);
  if (r.log) lines.push(`Full output: ${r.log}`);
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
  (r.error ? console.error : console.log)(opts.json ? JSON.stringify(r, null, 2) : told(r));
  process.exitCode = r.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
