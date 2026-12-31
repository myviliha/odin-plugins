/**
 * Receipts of what a test really read (ODIN-1150), for a test that uses files: each file it read, each it looked for and did not find, each
 * folder it listed, with a print of the answer. A receipt holds only while every one of them still answers the same. Off unless the project
 * says so (`"reads": true` in odin-tests.json), and used only for tests ODIN itself names: that the code is the same, and that nothing else
 * but files is in the way, is told there. Kept on this machine, for this person only; never what stands in a file, and nothing is sent.
 *
 * It is a copy that may be lost: then the test runs. It has a longest age and a largest size (requirements/caching/caching.md).
 * Node's own test tool is followed. Vitest and Jest keep one process for many files, so nothing says which of them read what, and of a test
 * in Python nothing says yet that it uses files only: those always run. Standard library only.
 */
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sha256 } from "./files.mjs";

/** The form of what is kept: one of another form is not read. */
const FORM = 2;
const MOST_FILES = 500;
const MOST_ENTRIES = 20000;
const LARGEST = 64 * 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;

/** Where this machine keeps what belongs to a repository's checks and tests. */
export const keptIn = (repo, env = process.env) => join(env.VILIHA_FAST_LOOP_DIR || join(homedir(), ".config", "viliha", "fast-loop"), sha256(repo).slice(0, 16));

const short = (v) => sha256(v).slice(0, 16);
const kindOf = (st) => (st.isDirectory() ? "folder" : st.isFile() ? "file" : st.isSymbolicLink() ? "link" : "other");
const entries = (dir) => readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));

/** What each kind of question is answered with today; "none" where nothing is there. It throws where that cannot be told. */
const ANSWERS = {
  read(p) {
    const st = statSync(p);
    if (st.isDirectory()) return "folder";
    if (!st.isFile() || st.size > LARGEST) throw new Error("not a file that can be kept");
    return short(readFileSync(p));
  },
  // With who may read, write and start it: `accessSync(hook, X_OK)`.
  there: (p) => `${kindOf(statSync(p))} ${statSync(p).mode}`,
  stat: (p) => [lstatSync(p), statSync(p)].map((st) => `${kindOf(st)} ${st.size} ${st.mode} ${st.mtimeMs}`).join(" "),
  link: (p) => short(`${realpathSync(p)}\n${lstatSync(p).isSymbolicLink() ? readlinkSync(p) : ""}`),
  list: (p) => short(entries(p).map((e) => `${e.name} ${kindOf(e)}`).join("\n")),
  tree(p) {
    const all = [];
    const next = [p];
    for (const dir of next) {
      for (const e of entries(dir)) {
        all.push(`${dir}${sep}${e.name} ${kindOf(e)}`);
        if (e.isDirectory()) next.push(join(dir, e.name));
        if (all.length > MOST_ENTRIES) throw new Error("too large a folder");
      }
    }
    return short(all.join("\n"));
  },
};
const answer = (kind, path) => {
  try {
    return ANSWERS[kind](path);
  } catch (e) {
    return e?.code === "ENOENT" || e?.code === "ENOTDIR" ? "none" : undefined;
  }
};
/** Whether something at `path` moved since the run began: then what the test was told is not what stands there now. */
const moved = (path, since) => {
  const st = lstatSync(path, { throwIfNoEntry: false });
  return Boolean(st) && Math.max(st.mtimeMs, st.ctimeMs) >= since;
};

/** What the machine is, as far as a test can tell it from the tool. */
const machine = () => `${process.platform} ${process.arch} ${process.version}`;

/** The receipts of one repository on this machine. */
export function receipts(repo, { env = process.env, days = 7, now = Date.now } = {}) {
  const at = join(keptIn(repo, env), "reads.json");
  let kept = {};
  try {
    const read = JSON.parse(readFileSync(at, "utf8"));
    if (read.form === FORM && read.files && typeof read.files === "object") kept = read.files;
  } catch {
    // None is kept yet, or it cannot be read: every test runs.
  }
  const holding = new Map(); // a file -> whether its receipt holds, looked up once in a run
  const holds = (file) => {
    const r = Object.hasOwn(kept, file) ? kept[file] : null;
    if (!r || r.machine !== machine() || !(now() - r.at < days * DAY) || r.at > now() || !Array.isArray(r.asked)) return false;
    return r.asked.every(([kind, path, was]) => Object.hasOwn(ANSWERS, kind) && was !== undefined && answer(kind, path) === was);
  };
  return {
    /** Whether this test passed on this very code, as ODIN's print of all it reaches says, and everything its file asked for answers the same. */
    has({ file, name, print }) {
      if (typeof print !== "string" || !print) return false;
      if (!holding.has(file)) holding.set(file, holds(file));
      const passed = holding.get(file) ? kept[file].passed : null;
      return Boolean(passed) && typeof passed === "object" && Object.hasOwn(passed, name) && passed[name] === print;
    },
    /** Keep what one run gave: [{ file, asked: [[kind, path]], passed: { name: print } }], begun at `since`. */
    keep(all, since) {
      for (const { file, asked, passed } of all) {
        delete kept[file];
        const said = asked.map(([kind, path]) => [kind, path, moved(path, since) ? undefined : answer(kind, path)]);
        if (Object.keys(passed).length && said.every(([, , a]) => a !== undefined)) kept[file] = { at: since, machine: machine(), passed, asked: said };
      }
      const last = Object.entries(kept).filter(([, r]) => now() - r.at < days * DAY).sort((a, b) => b[1].at - a[1].at).slice(0, MOST_FILES);
      mkdirSync(dirname(at), { recursive: true, mode: 0o700 });
      // Whoever reads at this moment finds the old ones or the new, never half of them.
      writeFileSync(`${at}.${process.pid}`, JSON.stringify({ form: FORM, files: Object.fromEntries(last) }), { mode: 0o600 });
      renameSync(`${at}.${process.pid}`, at);
    },
    /** One that failed, or could not be followed, has none. */
    drop(files) {
      for (const f of files) delete kept[f];
    },
  };
}

const HERE = dirname(fileURLToPath(import.meta.url));
/** What the tools write down of what they installed: a test's use of a package is told by these, not by the package's own files. */
const INSTALLED = ["node_modules/.package-lock.json", "node_modules/.pnpm/lock.yaml", "node_modules/.yarn-state.yml", "node_modules/.yarn-integrity"];
/** The tools that can be followed, and what is set so that they load the note taker. */
const TOOLS = [
  {
    begins: ["node", "--test"],
    env: (env) => ({ NODE_OPTIONS: `${env.NODE_OPTIONS ? `${env.NODE_OPTIONS} ` : ""}--import=${pathToFileURL(join(HERE, "reads-node.mjs")).href}`, ODIN_READS_WAS: env.NODE_OPTIONS ?? "" }),
  },
];

/**
 * Follow one run: null for a tool that cannot be. `env` is what the run gets beside its own; `done(passed, failed)` reads the notes, keeps
 * the receipts and takes the notes away. `passed` and `failed` are the map's tests, [{ file, name }]; `own` turns a path into the repository's;
 * `print(test)` is what ODIN says of the code this test passed on: one of which it says nothing has no receipt.
 */
export function follow(args, { repo, env, own, kept, print = () => undefined }) {
  const tool = TOOLS.find((t) => t.begins.every((w, i) => args[i] === w));
  if (!tool) return null;
  const into = mkdtempSync(join(tmpdir(), "odin-reads-"));
  const since = Date.now();
  return {
    env: { ...tool.env(env), ODIN_READS: into, ODIN_READS_REPO: realpathSync(repo) },
    done(passed, failed, complete) {
      try {
        const bad = new Set(failed.map((t) => t.file));
        kept.drop(bad);
        const notes = readdirSync(into).flatMap((f) => {
          try {
            return [JSON.parse(readFileSync(join(into, f), "utf8"))];
          } catch {
            return [];
          }
        });
        const byFile = new Map();
        for (const t of passed) byFile.set(t.file, { ...byFile.get(t.file), ...(print(t) ? { [t.name]: print(t) } : {}) });
        const all = [];
        for (const [file, names] of byFile) {
          const its = notes.filter((n) => own(n.file) === file);
          // One process a file: with more of them, or none, it is not told who read what.
          if (complete && its.length === 1 && !its[0].unsure && !bad.has(file)) all.push({ file, passed: names, asked: [...its[0].asked, ...INSTALLED.map((f) => ["read", join(repo, f)])] });
          else kept.drop([file]);
        }
        kept.keep(all, since);
        return all.length;
      } finally {
        rmSync(into, { recursive: true, force: true });
      }
    },
  };
}

