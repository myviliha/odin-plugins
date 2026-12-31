/**
 * The code as it is now, for test receipts (ODIN-1141): a hash of every file, of the tools and of the kind of machine, and which
 * definitions use something outside the code (the network, the clock, chance, a database, files, another program, the environment). A test
 * that reaches one of those always runs. Names, kinds and hashes only: never source text, a value or a setting. Standard library only.
 */
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { unseen, untracked } from "./change.mjs";
import { behindLink, plainText, sha256 } from "./files.mjs";
import { tokens } from "./lex.mjs";
import { LANGUAGES } from "./languages.mjs";
import { finder, NAMES_MODULES } from "./modules.mjs";
import { langOf } from "./symbols.mjs";

const SHORT = 16;
const short = (v) => sha256(v).slice(0, SHORT);

/** By language: what the code itself says, comments and strings taken out, and the modules it brings in. */
const OUTSIDE = {
  rust: {
    "the clock": /\bnow\(\)|\b(Instant|SystemTime|Utc|Local|OffsetDateTime)::(now|today)\w*\b|\bUNIX_EPOCH\b|\belapsed\(|\bsleep(_ms|_until)?\(|\b\w+_deadline\(|\btime::(\*|interval|timeout)|\btime::\{[^;]*\b(interval|timeout)|\b(interval|timeout)(_at)?\(|\b(recv|wait|park|read|write|connect)_timeout\w*\(/,
    chance: /\brand::|\b(proptest|quickcheck|arbtest)\b|\bthread_rng\b|\bgetrandom\b|\bOsRng\b|\bfastrand\b|\b(new_v4|now_v7|now_v1|new_v7)\b/,
    "the network": /\b(TcpStream|TcpListener|UdpSocket|UnixStream|UnixListener)\b|\breqwest\b|\bhyper\b|\bureq\b|\btonic\b|\bnet::/,
    "a database": /\b(sqlx|diesel|rusqlite|tokio_postgres|postgres|redis|duckdb|mongodb|sea_orm)\b/,
    files: /\bfs(::| as )|\bFile::(open|create|options)\b|\bOpenOptions\b|\btempfile\b|\bread_dir\(|\.(exists|try_exists|is_file|is_dir|is_symlink|canonicalize|metadata|symlink_metadata|read_link)\(\)|::(exists|try_exists|is_file|is_dir|is_symlink|canonicalize|symlink_metadata|read_link)\b/,
    "the environment": /\benv::(?!consts\b|\w*Error\b)[\w{*]|\benv as \w|\boption_env!|\bstdin\b|\bprocess::id\b|\bcurrent\(\)\.id\(|\bavailable_parallelism\b/,
    "another program": /\bCommand(::new\b| as \w)|\bprocess::(Command\b|\{[^;]*\bCommand\b)/,
  },
  js: {
    // `new Date` with nothing in its brackets, or without any, and `Date` handed on under another name.
    "the clock": /\bDate\.now\b|\b(globalThis|window|self|global)\.Date\b|\bnew Date(\(\)|(?![\w(]))|(?<!new |[\w.])Date\(\)|[=(,]Date\b(?![(.:])|\{Date[,}]|\bperformance\b(?=[.)=,;}]|$)|\bset(Timeout|Interval|Immediate)\b|\bAbortSignal\.timeout\b|\brequest(AnimationFrame|IdleCallback)\b|\bTemporal\.Now\b|\.format(ToParts)?\(\)|\bDateTime\.(now|local|utc)\b|\b(dayjs|moment)(\.utc)?\(\)|\bis(Past|Future|Today|Tomorrow|Yesterday|This[A-Z]\w+)\b|[a-z](ToNow|OfToday|OfTomorrow|OfYesterday)/,
    // `Math` handed on or asked by a name worked out can be asked for anything.
    chance: /\.random\b|\bMath\[|[=(,{]Math(?=[),;}]|$)|\brandom\b[^=;]*\}=Math\b|\bgetRandomValues\b|\brandom(UUID|Bytes|Int|Fill|FillSync)\b|\bgenerate(KeyPair|Key|Prime)(Sync)?\b|\bcreate(ECDH|DiffieHellman)\b|\bnanoid\b|\buuidv?[147]?\(\)/,
    "the network": /(?<![\w.$])fetch\b(?!:)|\b(globalThis|window|self|global)(\.fetch\b|\[)|\bsendBeacon\b|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\baxios\b/,
    // Whatever is taken in this way is not followed.
    "a module taken in while running": /\bcreateRequire\(/,
    "the environment": /\bpath\.resolve\(|(?<![\w.])process\b(?![(:\w])|\b(globalThis|global)\.process\b|\.\.\.process\b|\bimport\.meta\.env\b|(?<![\w.])(Deno|Bun)\b/,
  },
};

/**
 * Packages known to use nothing outside the code by themselves, or only through names OUTSIDE finds. Any other package counts as outside:
 * what is not known is not guessed.
 */
const UNKNOWN = "a package ODIN does not know to stay inside the code";
const UNSEEN = "a file git does not hold";
const PURE = {
  js: new Set(
    ("react react-dom react-is preact vue svelte solid-js scheduler next/link next/image next/navigation next/dynamic next/server next/font vitest jest @jest/globals chai sinon expect " +
      "@testing-library/react @testing-library/user-event @testing-library/jest-dom @testing-library/dom @testing-library/vue @testing-library/svelte " +
      "clsx classnames tailwind-merge class-variance-authority lucide-react radix-ui recharts react-hook-form @hookform/resolvers react-markdown remark-gfm uqr " +
      // Not lodash, rxjs, dayjs, luxon or typescript: each hands out the clock, chance or files under names of its own.
      "zod yup joi ajv valibot superstruct ramda immer fp-ts redux @reduxjs/toolkit react-redux zustand jotai reselect date-fns big.js bignumber.js decimal.js " +
      "semver marked tslib csstype prop-types use-sync-external-store server-only client-only").split(" "),
  ),
  rust: new Set(
    ("serde serde_json serde_derive serde_yaml toml chrono chrono_tz uuid regex thiserror anyhow eyre tracing log base64 hex sha2 sha1 md5 hmac url bytes once_cell lazy_static itertools indexmap either " +
      "smallvec arrayvec bitflags num num_traits num_bigint rust_decimal bigdecimal unicode_segmentation unicode_normalization aho_corasick memchr csv quick_xml heck semver strum strum_macros derive_more " +
      "async_trait futures futures_util futures_core pin_project tokio parking_lot crossbeam dashmap rayon pretty_assertions rstest syn quote proc_macro2").split(" "),
  ),
};
/** Node's own modules that only work on what they are given. */
const NODE = /^(node:)?(assert|buffer|console|events|module|path|punycode|querystring|stream|string_decoder|test|url|util|zlib|crypto|async_hooks|diagnostics_channel)(\/|$)/;
/** The modules of Node and its packages whose use is outside the code. */
const MODULES = [
  [/^(node:)?(net|http|https|http2|dgram|tls|dns)(\/|$)|^(axios|got|undici|node-fetch|ws|socket\.io-client|playwright|@playwright\/test|puppeteer|supertest)$/, "the network"],
  [/^(node:)?(process|os)$/, "the environment"],
  [/^(node:)?timers(\/|$)/, "the clock"],
  [/^(faker|@faker-js\/faker|nanoid|uuid|fast-check|@fast-check\/\w+|jsverify)(\/|$)/, "chance"],
  [/^(node:)?fs(\/|$)|^(fs-extra|graceful-fs)$/, "files"],
  [/^(node:)?(child_process|worker_threads|cluster)$|^execa$/, "another program"],
  [/^(pg|mysql2?|redis|ioredis|mongodb|mongoose|better-sqlite3|sqlite3|knex|typeorm|drizzle-orm|@prisma\/client)(\/|$)|^node:sqlite$/, "a database"],
];
/** What a module of that name uses outside the code; undefined for nothing. `own` are the names of the repository's own packages. */
function moduleOf(name, own) {
  const known = MODULES.find(([re]) => re.test(name));
  if (known) return known[1];
  const whole = name.split("/").slice(0, name.startsWith("@") ? 2 : 1).join("/");
  if (/^([./#]|[@~]\/|$)/.test(name) || own.has(whole) || NODE.test(name)) return undefined;
  return PURE.js.has(whole) || PURE.js.has(name.split("/").slice(0, 2).join("/")) ? undefined : UNKNOWN;
}

/** What the repository's manifests say: its own packages, and the crates it takes in that are not known to stay inside the code. */
function packagesOf(paths, text) {
  const own = new Set();
  const crates = new Set();
  for (const p of paths) {
    if (/(^|\/)package\.json$/.test(p)) own.add(text(p).match(/^\s*"name"\s*:\s*"([^"]+)"/m)?.[1]);
    if (!/(^|\/)Cargo\.toml$/.test(p)) continue;
    own.add(text(p).match(/^\[package\][^[]*?^name\s*=\s*"([^"]+)"/ms)?.[1].replaceAll("-", "_"));
    for (const [, head, body] of text(p).matchAll(/^\[([^\]\n]*dependencies[^\]\n]*)\]([^]*?)(?=^\[|$(?![^]))/gm)) {
      const one = head.match(/dependencies\.["']?([\w-]+)/);
      for (const name of one ? [one[1]] : [...body.matchAll(/^\s*["']?([\w-]+)["']?\s*[.=]/gm)].map((m) => m[1])) crates.add(name.replaceAll("-", "_"));
    }
  }
  return { own, crates: new Set([...crates].filter((c) => !own.has(c) && !PURE.rust.has(c))) };
}

/** A file's lines without comments, strings and spaces that mean nothing, and its strings, each with the two tokens before it. */
function bare(text, lang) {
  const lines = [];
  const strings = [];
  let last = null;
  const all = tokens(text, lang).tokens;
  for (const [i, t] of all.entries()) {
    if (t.t === "str") strings.push({ ...t, before: [all[i - 2]?.v, all[i - 1]?.v] });
    else lines[t.line] = `${lines[t.line] ?? ""}${last && last.line === t.line && last.t !== "p" && t.t !== "p" ? " " : ""}${t.v}`;
    last = t.t === "str" ? { ...t, t: "p" } : t;
  }
  return { lines, strings };
}

/** Every use of something outside the code in a file: { name of a definition ("" for the file's own top level): a Set of what it uses }. */
function usesOf(path, text, symbols, { own = new Set(), crates = new Set(), where = () => null } = {}) {
  const lang = langOf(path);
  if (!lang) return {};
  if (LANGUAGES[lang]) return { "": new Set([LANGUAGES[lang].unfollowed]) };
  const { lines, strings } = bare(text, lang);
  const found = Object.create(null); // a definition can be called `toString`
  const at = (line) => {
    let best;
    for (const s of symbols) if (s.line <= line && line <= (s.end ?? s.line) && (!best || (s.end ?? s.line) - s.line <= (best.end ?? best.line) - best.line)) best = s;
    return best?.name ?? "";
  };
  const put = (line, what) => (found[at(line)] ??= new Set()).add(what);
  // What begins on a line may end two lines further down: `process\n  ?.env`.
  const signs = Object.entries(OUTSIDE[lang]);
  const whole = Object.keys(lines).map(Number);
  const join2 = (a, b) => (/\w$/.test(a) && /^\w/.test(b) ? `${a} ${b}` : a + b);
  const said = (l) => l.replace(/\?\.(?=[([])/g, "").replaceAll("?.", ".");
  whole.forEach((n, k) => {
    const l = lines[n];
    const more = whole.slice(k + 1, k + 3).reduce((a, m) => join2(a, lines[m]), l);
    const own = said(l).length;
    const text = said(more);
    for (const [what, re] of signs) if (re.test(text) && text.search(re) < own) put(n, what);
    if (lang === "rust" && crates.size) for (const m of l.matchAll(/(?<![\w:])(?:use |extern crate )?(\w+)(?=::|;| as )/g)) if (crates.has(m[1])) put(n, UNKNOWN);
  });
  /** A line, with the start of the same statement further up. Kept for the next text on that line. */
  let last = { n: -1, text: "" };
  const begun = (n) => {
    if (last.n === n) return last.text;
    const up = lines.slice(Math.max(0, n - 8), n).filter(Boolean).join(" ");
    last = { n, text: `${up.slice(up.lastIndexOf(";") + 1)} ${lines[n] ?? ""}` };
    return last.text;
  };
  for (const s of strings) {
    // Code in quotes: `#[serde(default = "Utc::now")]`. Any text after a `=` is looked at so: at worst a test runs that need not.
    if (lang === "rust" && s.before[1] === "=") {
      for (const [what, re] of signs) if (re.test(s.v)) put(s.line, what);
      for (const [, crate] of s.v.matchAll(/(?<![\w:])(\w+)(?=::)/g)) if (crates.has(crate)) put(s.line, UNKNOWN);
    }
    const line = begun(s.line);
    const module = ["from", "import"].includes(s.before[1]) || (s.before[1] === "(" && ["import", "require", "mock", "createRequire", "importActual", "requireActual"].includes(s.before[0]));
    // One of the repository's own that git holds nowhere, or whose inside is not read: nothing here says when it changes.
    const to = lang === "js" && module && where(s.v, path);
    const what = to ? (to.gone || to.lost ? UNSEEN : undefined) : lang === "js" && module && moduleOf(s.v, own);
    if (what) put(s.line, what);
    // A path worked out from the folder the program was started in.
    if (lang === "js" && module && /^(node:)?path(\/|$)/.test(s.v) && /\bresolve\b/.test(line)) put(s.line, "the environment");
    // A file taken in while building stands in its package, which counts as a whole; one from further up does not.
    if (lang === "rust" && /\binclude(_str|_bytes)?!\(/.test(line) && s.v.includes("../")) put(s.line, "files");
    if (lang === "rust" && /\benv!\(/.test(line) && !/^CARGO_(PKG|MANIFEST|CRATE)_/.test(s.v)) put(s.line, "the environment");
  }
  return found;
}

/** What each definition is said to use: the first thing found. */
const firstOf = (uses) => Object.fromEntries(Object.entries(uses).map(([name, what]) => [name, [...what][0]]));
/** The definitions whose every use of something outside the code is files: a receipt of what was read can stand for them (ODIN-1150). */
const onlyFiles = (uses) => Object.keys(uses).filter((name) => uses[name].size === 1 && uses[name].has("files"));

/** The definitions of a file that use something outside the code: { name ("" for its own top level): what }. */
export const outsideOf = (path, text, symbols, known) => firstOf(usesOf(path, text, symbols, known));

const git = (repo, args, input) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", input, maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "ignore"], timeout: 60000 });
const split = (raw) => raw.split("\0").filter(Boolean);

/** Every file git sees, with the hash git gives its content as it is on the disk. It throws when one of them cannot be told. */
function contents(repo) {
  const out = new Map();
  for (const line of split(git(repo, ["ls-files", "-s", "-z"]))) {
    const m = line.match(/^\d+ ([0-9a-f]+) \d\t(.*)$/s);
    if (m) out.set(m[2], m[1]);
  }
  // Files git was told not to look at are looked at here.
  const there = [];
  const linked = behindLink(repo);
  for (const p of new Set([...split(git(repo, ["diff", "--name-only", "--no-renames", "-z"])), ...unseen(repo), ...untracked(repo)])) {
    // Names go to git one a line, and one that is no text cannot be asked for.
    if (/[\n\r\ufffd]/.test(p)) throw new Error("a file name git cannot be asked about");
    // What is found through a linked folder stands elsewhere; the link itself is a name of its own here.
    if (linked(p)) {
      out.delete(p);
      continue;
    }
    const st = lstatSync(join(repo, p), { throwIfNoEntry: false });
    // A link is where it leads, as git keeps it; what stands there is not read. A pipe or a device says nothing that could be kept.
    if (st?.isSymbolicLink()) out.set(p, sha256(readlinkSync(join(repo, p))));
    else if (st && !st.isFile() && !st.isDirectory()) throw new Error("neither a file nor a folder");
    else if (st) there.push(p);
    else out.delete(p);
  }
  if (there.length) {
    const ids = git(repo, ["hash-object", "--stdin-paths"], `${there.join("\n")}\n`).trim().split("\n");
    there.forEach((p, i) => out.set(p, ids[i]));
  }
  return out;
}

/** A tool's version as the repository has it chosen, "" when it cannot be told. Nothing is fetched for it. */
const ask = (repo) => ({ cwd: repo, env: { ...process.env, RUSTUP_AUTO_INSTALL: "0" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 });
const version = (said) => {
  try {
    return said().trim();
  } catch {
    return "";
  }
};
/** A toolchain file can name a folder whose `rustc` would then be run: such a one is not asked. */
const ownRustc = (repo) => {
  for (let dir = repo; ; dir = dirname(dir)) {
    for (const f of ["rust-toolchain.toml", "rust-toolchain"]) {
      if (!existsSync(join(dir, f))) continue;
      const text = plainText(dir, f);
      return !text || /\bpath["']?\s*=/.test(text) || /^\s*[./~]/.test(text);
    }
    if (dirname(dir) === dir) return false;
  }
};
const TOOLS = { rust: (repo) => (ownRustc(repo) ? "" : version(() => execFileSync("rustc", ["-V"], ask(repo)))), js: () => process.version, python: (repo) => version(() => execFileSync("python3", ["-V"], ask(repo))) };
/** Settings files git does not see, and tests read all the same. */
const SETTINGS = [".env", ".env.local", ".env.test", ".env.test.local"];

/** The files that fix the versions of what a manifest takes in. They count though git ignores them. */
const LOCKS = { "package.json": ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"], "Cargo.toml": ["Cargo.lock"] };
const TAKES = { "package.json": /"(d|devD|peerD|optionalD)ependencies"\s*:\s*\{\s*"/, "Cargo.toml": /^\[[^\]\n]*dependencies[^\]\n]*\][^\n]*\n(?:[ \t]*(?:#[^\n]*)?\n)*[ \t]*["\w]/m };
/** What npm, pnpm and yarn write down of what they installed. */
const INSTALLED = ["node_modules/.package-lock.json", "node_modules/.pnpm/lock.yaml", "node_modules/.yarn-state.yml", "node_modules/.yarn-integrity", ".pnp.cjs"];
const above = (dir) => (dir ? [dir, ...above(dirname(dir) === "." ? "" : dirname(dir))] : [""]);

/**
 * What a project says of its tests in `odin-tests.json`: `safe`, the folders it is safe to keep a receipt of, whatever they use; `sample`,
 * how many of the tests left out a pipeline runs all the same (0: none); `reads`, whether receipts of what tests read are kept, and
 * `reads_days`, for how long.
 */
export function testSettings(repo) {
  let said = {};
  try {
    said = JSON.parse(plainText(repo, "odin-tests.json")) ?? {};
  } catch {
    // It has none, or none that can be read: the defaults.
  }
  const number = (v, usual, least, most) => (Number.isInteger(v) ? Math.min(Math.max(v, least), most) : usual);
  return {
    safe: Array.isArray(said.safe) ? said.safe.filter((s) => typeof s === "string" && s).slice(0, 100) : [],
    sample: number(said.sample, 10, 0, 50),
    reads: said.reads === true,
    reads_days: number(said.reads_days, 7, 1, 30),
  };
}

/** The state of a repository: { mark, tools, files, other, outside, only_files, safe }. `scan` is the scan of the same moment; null when it cannot be told. */
export function stateOf(repo, scan, { tools = TOOLS, env = process.env } = {}) {
  let all;
  try {
    all = contents(repo);
  } catch {
    return null;
  }
  const said = (p) => plainText(repo, p);
  const isFile = (p) => statSync(join(repo, p), { throwIfNoEntry: false })?.isFile();
  const locks = new Set();
  for (const p of all.keys()) {
    const name = basename(p);
    if (!(name in LOCKS) || !TAKES[name].test(said(p))) continue;
    const found = above(dirname(p) === "." ? "" : dirname(p)).flatMap((dir) => LOCKS[name].map((l) => (dir ? `${dir}/${l}` : l))).filter(isFile);
    // Nothing says which versions the tests ran with: no receipt can.
    if (!found.length) return null;
    found.forEach((f) => locks.add(f));
    // What is installed can be another version than the lock says, so the tool's own list of it counts, too. Without one no receipt can.
    if (name !== "package.json") continue;
    const at = dirname(found[0]) === "." ? "" : `${dirname(found[0])}/`;
    const list = INSTALLED.map((f) => at + f).find(isFile);
    if (!list) return null;
    locks.add(list);
  }
  const manifests = Object.fromEntries([...all.keys()].filter((p) => NAMES_MODULES.test(p)).map((p) => [p, said(p)]));
  const known = { ...packagesOf(all.keys(), said), where: finder({ manifests, set: new Set(scan.items.filter((i) => i.symbols).map((i) => i.path)), all: new Set(all.keys()) }) };
  const files = {};
  const outside = {};
  const only_files = {};
  const langs = new Set();
  for (const i of scan.items) {
    const id = all.get(i.path);
    if (i.kind !== "code" || !i.symbols || !id) continue;
    files[i.path] = id.slice(0, SHORT);
    langs.add(langOf(i.path));
    let text;
    try {
      text = readFileSync(join(repo, i.path), "utf8");
    } catch {
      return null;
    }
    const uses = usesOf(i.path, text, i.symbols, known);
    if (Object.keys(uses).length) outside[i.path] = firstOf(uses);
    const only = onlyFiles(uses);
    if (only.length) only_files[i.path] = only;
  }
  const folders = new Map();
  const put = (path, id) => {
    const dir = dirname(path) === "." ? "" : dirname(path);
    folders.set(dir, [...(folders.get(dir) ?? []), `${path} ${id}`]);
  };
  for (const [p, id] of all) if (!(p in files)) put(p, id);
  const packages = [...all.keys()].filter((p) => /(^|\/)(package\.json|Cargo\.toml|pyproject\.toml)$/.test(p)).map((p) => (dirname(p) === "." ? "" : dirname(p)));
  const settings = [...new Set([...packages, ""])].flatMap((dir) => SETTINGS.map((name) => (dir ? `${dir}/${name}` : name))).filter(isFile);
  try {
    for (const p of new Set([...settings, ...locks])) if (!all.has(p)) put(p, sha256(readFileSync(join(repo, p))));
  } catch {
    // One that this person may not read: a test may, and nothing says what stands in it.
    return null;
  }
  // Nothing says which tool the tests ran with: no receipt can.
  const versions = [...langs].filter(Boolean).sort().map((l) => (tools[l] ? tools[l](repo) : l));
  if (versions.includes("")) return null;
  const other = Object.fromEntries([...folders].sort().map(([dir, list]) => [dir, short(list.sort().join("\n"))]));
  const state = { tools: short([process.platform, process.arch, Intl.DateTimeFormat().resolvedOptions().timeZone, env.TZ ?? "", env.LC_ALL || env.LANG || "", ...versions].join("\n")), files, other, outside, only_files, safe: testSettings(repo).safe };
  return { mark: short(JSON.stringify([state.tools, Object.entries(files).sort(), Object.entries(other)])), ...state };
}
