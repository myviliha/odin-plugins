/**
 * Loaded into each test file's own process by `node --test` when a project keeps receipts of what its tests read (ODIN-1150; reads.mjs
 * starts it). It notes which files the test read, which it looked for and which folders it listed: names and what was asked, never what
 * stands in them. What it cannot follow (another program, a worker, the network, a change to a file that is not the test's own) is noted
 * as `unsure`, and the test always runs. The test itself sees nothing of it. Nothing is sent. Standard library only.
 */
import fs from "node:fs";
import * as modules from "node:module";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** More questions than this are not kept. */
const MOST = 5000;
/** Modules that reach where this cannot look. */
const FAR = /^node:(child_process|worker_threads|cluster|net|https?|http2|tls|dns|dgram|sqlite|inspector|vm|wasi|repl)(\/|$)/;

const ASKS = { readFile: "read", createReadStream: "read", openAsBlob: "read", stat: "stat", lstat: "stat", access: "there", exists: "there", readlink: "link", realpath: "link" };
const CHANGES = "writeFile appendFile createWriteStream rm rmdir unlink truncate utimes lutimes chmod lchmod chown lchown".split(" ");
/** They work on a file that is open already, or on none. */
const OPEN = "close read readv write writev fstat fsync fdatasync ftruncate futimes fchmod fchown unwatchFile".split(" ");

function begin(into, repo) {
  const real = { ...fs };
  const asked = new Map();
  const own = new Set(); // how the paths begin that the test made itself
  let unsure = "";
  const not = (why) => (unsure ||= why);
  const pathOf = (x) => (typeof x === "string" ? resolve(x) : x instanceof URL ? fileURLToPath(x) : Buffer.isBuffer(x) ? resolve(x.toString()) : null);
  /** Where a path leads through links, also one whose last parts are not there. */
  const placeOf = (p) => {
    let at = p;
    let rest = "";
    for (;;) {
      try {
        return join(real.realpathSync(at), rest);
      } catch {
        if (dirname(at) === at) return p;
        rest = rest ? join(basename(at), rest) : basename(at);
        at = dirname(at);
      }
    }
  };
  const mine = (p) => [...own].some((o) => p.startsWith(o) || `${p}${sep}` === o);
  const note = (kind, x) => {
    let p = pathOf(x);
    if (p === null || mine(p)) return;
    // What is installed is told by the lock and the tool's own list, which every receipt holds. A package of the repository's own only
    // stands there as a link.
    if (p.includes(`${sep}node_modules${sep}`)) {
      p = placeOf(p);
      if (p.includes(`${sep}node_modules${sep}`)) return;
    }
    if (asked.size >= MOST && !asked.has(p)) return void not("it asks for too many files");
    asked.set(p, (asked.get(p) ?? new Set()).add(kind));
  };
  const change = (x) => {
    const p = pathOf(x);
    if (p !== null && !mine(p)) not("it changes a file that is not its own");
  };
  const makes = (x, prefix) => {
    const p = pathOf(x);
    if (p === null || mine(p)) return;
    if (!prefix && (p.startsWith(repo + sep) || real.existsSync(p))) return void (real.existsSync(p) ? note("there", p) : not("it makes a folder in the repository"));
    const begins = prefix ? p + (/[\\/]$/.test(String(x)) ? sep : "") : p + sep;
    if (prefix && begins.startsWith(repo + sep)) return void not("it makes a folder in the repository");
    own.add(begins);
    // The same place by its real name: a system's folder for passing files is often a link.
    try {
      own.add(join(real.realpathSync(dirname(begins)), basename(begins)) + (begins.endsWith(sep) ? sep : ""));
    } catch {
      // Its folder is not there yet.
    }
  };
  /** Put a note before a function; whoever calls it gets what it always gave. */
  const wrap = (on, name, before) => {
    const was = on[name];
    if (typeof was !== "function") return;
    const now = function (...args) {
      try {
        before(args);
      } catch {
        not("what it asked could not be noted");
      }
      return new.target ? Reflect.construct(was, args, was) : Reflect.apply(was, this, args);
    };
    for (const key of Reflect.ownKeys(was)) if (key !== "prototype") Object.defineProperty(now, key, { ...Object.getOwnPropertyDescriptor(was, key), configurable: true });
    if (typeof was.native === "function") {
      Object.defineProperty(now, "native", { value: was.native, writable: true, configurable: true });
      wrap(now, "native", before);
    }
    on[name] = now;
  };
  const opens = ([path, flags]) => (flags === undefined || typeof flags === "function" || flags === null || flags === "r" || flags === "rs" || flags === 0 ? note("read", path) : change(path));
  const patch = (on) => {
    for (const name of Object.keys(on)) {
      // A class of its own (`ReadStream`) opens its file by what stands here, too.
      if (typeof on[name] !== "function" || !/^[a-z]/.test(name)) continue;
      const plain = name.replace(/Sync$/, "");
      if (OPEN.includes(plain)) continue;
      if (plain === "open") wrap(on, name, opens);
      else if (/^(readdir|opendir)$/.test(plain)) wrap(on, name, ([path, how]) => note(how?.recursive ? "tree" : "list", path));
      else if (ASKS[plain]) wrap(on, name, ([path]) => note(ASKS[plain], path));
      else if (CHANGES.includes(plain)) wrap(on, name, ([path]) => change(path));
      else if (plain === "mkdir") wrap(on, name, ([path]) => makes(path, false));
      else if (plain === "mkdtemp") wrap(on, name, ([path]) => makes(path, true));
      else if (plain === "copyFile") wrap(on, name, ([from, to]) => (note("read", from), change(to)));
      else if (plain === "rename") wrap(on, name, ([from, to]) => (change(from), change(to)));
      else if (/^(symlink|link)$/.test(plain)) wrap(on, name, () => not("it makes a link"));
      else wrap(on, name, () => not(`it uses ${name}, which is not followed`));
    }
  };
  patch(fs.promises);
  patch(fs);
  modules.syncBuiltinESMExports();
  modules.registerHooks({
    resolve(spec, context, next) {
      let to;
      try {
        to = next(spec, context);
      } catch (e) {
        not("it asks for a module that is not there");
        throw e;
      }
      if (FAR.test(to.url)) not(`it takes in ${to.url}`);
      return to;
    },
    load(url, context, next) {
      if (url.startsWith("file:")) note("read", new URL(url.replace(/[?#].*$/, "")));
      return next(url, context);
    },
  });
  wrap(process, "dlopen", () => not("it loads a program of the machine"));
  wrap(process, "binding", () => not("it reaches inside Node"));
  wrap(process, "getBuiltinModule", ([name]) => FAR.test(`node:${String(name).replace(/^node:/, "")}`) && not(`it takes in ${name}`));
  if (typeof globalThis.fetch === "function") wrap(globalThis, "fetch", () => not("it uses the network"));
  process.on("exit", () => {
    const said = { file: resolve(process.argv[1]), unsure, asked: [...asked].flatMap(([p, kinds]) => [...kinds].map((k) => [k, p])) };
    try {
      real.writeFileSync(join(into, `${process.pid}.json`), JSON.stringify(said), { mode: 0o600 });
    } catch {
      // Without it no receipt is kept.
    }
  });
}

const { ODIN_READS: into, ODIN_READS_REPO: repo, ODIN_READS_WAS: was } = process.env;
// `node --test` itself hands this on; each test file has a process of its own, and only there it is asked.
if (into && repo && process.env.NODE_TEST_CONTEXT) {
  // What the test starts itself gets none of this.
  if (was) process.env.NODE_OPTIONS = was;
  else delete process.env.NODE_OPTIONS;
  for (const name of ["ODIN_READS", "ODIN_READS_REPO", "ODIN_READS_WAS"]) delete process.env[name];
  // An older Node cannot say which modules it loads: then nothing is noted, and every test runs.
  if (process.argv[1] && typeof modules.registerHooks === "function") begin(into, repo);
}
