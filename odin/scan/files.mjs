/**
 * The scanner's file layer: find the repositories under a folder, list each one's files the way git sees them, classify them,
 * and read the ones worth reading. Structure only leaves this machine, never a file's text. Standard library only.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";

export const MAX_BYTES = 1_000_000;
/** A source file may be larger and still be read: a long test file holds many of the tests the map is for (ODIN-1041). */
export const MAX_CODE_BYTES = 4_000_000;

/** What makes a folder a package, as ODIN's server sees it: a file that is no code counts for the nearest one above it. */
export const PACKAGE = /(^|\/)(Cargo\.toml|package\.json|pyproject\.toml|setup\.py|go\.mod|pom\.xml|build\.gradle(\.kts)?|composer\.json|Gemfile)$/;

const CODE = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts", ".py", ".go", ".rs", ".java", ".rb", ".php", ".kt", ".swift", ".cs", ".vue", ".svelte", ".astro", ".proto"]);
const CONFIG = new Set([".json", ".yaml", ".yml", ".toml", ".env", ".ini", ".cfg"]);
const DOC = new Set([".md", ".mdx", ".rst", ".txt"]);
const LOCKS = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "Cargo.lock", "poetry.lock", "composer.lock", "Gemfile.lock", "go.sum", "bun.lockb"]);

/** "code", "config", "doc", or null for a file the scanner does not look at (binary, lock file, minified). */
export function classify(path) {
  const name = basename(path);
  if (LOCKS.has(name) || /\.min\.(js|css)$/.test(name) || /\.d\.ts$/.test(name)) return null;
  if (name === ".env" || name.startsWith(".env.")) return "config";
  const ext = extname(name).toLowerCase();
  if (CODE.has(ext)) return "code";
  if (CONFIG.has(ext)) return "config";
  if (DOC.has(ext)) return "doc";
  return null;
}

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");
export const isTestPath = (p) => /(^|\/)(tests?|__tests__|spec|e2e|fixtures?)(\/|$)|\.(test|spec)\.[a-z]+$|(^|\/)(test_[^/]+|tests?)\.py$|_tests\.py$|_test\.(go|py|[cm]?[jt]sx?)$/.test(p);

/** The repository a linked work tree belongs to (its `.git` is a file that names it), or null for a repository of its own. */
function mainOf(dir) {
  try {
    const at = readFileSync(join(dir, ".git"), "utf8").match(/^gitdir:\s*(.+?)[/\\]\.git[/\\]worktrees[/\\]/)?.[1];
    return at ? realpathSync(resolve(dir, at)) : null;
  } catch {
    return null; // a folder, or a repository that is gone
  }
}

/**
 * Repository folders at or under `root` (depth-limited; node_modules and dot folders skipped; a repository is not searched inside). A work
 * tree is the same code once more (ODIN-1169): it counts only where neither its repository nor another of its work trees is there.
 */
export function discoverRepos(root, depth = 3) {
  const out = [];
  const walk = (dir, d) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.name === ".git")) return void out.push(dir);
    if (d >= depth) return;
    for (const e of entries) if (e.isDirectory() && e.name !== "node_modules" && !e.name.startsWith(".")) walk(join(dir, e.name), d + 1);
  };
  walk(resolve(root), 0);
  const seen = new Set(out.filter((d) => !mainOf(d)).map((d) => realpathSync(d)));
  return out.filter((d) => {
    const main = mainOf(d);
    return !main || (!seen.has(main) && Boolean(seen.add(main)));
  });
}

/**
 * Tells whether a path is reached through a folder that is a link. What stands behind one can be outside the repository, and git, which
 * still names the files that stood there before, does not hold it.
 */
export function behindLink(repo) {
  const known = new Map([["", false]]);
  const link = (dir) => {
    if (!known.has(dir)) known.set(dir, link(dir.slice(0, Math.max(0, dir.lastIndexOf("/")))) || Boolean(lstatSync(join(repo, dir), { throwIfNoEntry: false })?.isSymbolicLink()));
    return known.get(dir);
  };
  return (path) => link(path.slice(0, Math.max(0, path.lastIndexOf("/"))));
}

/** The repository's files (tracked and untracked, ignores honoured), as sorted forward-slash paths. Empty when git fails. */
export function listFiles(repo, run = execFileSync) {
  try {
    const linked = behindLink(repo);
    const raw = run("git", ["-C", repo, "ls-files", "-co", "--exclude-standard", "-z"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], timeout: 30000 });
    return [...new Set(raw.split("\0").filter((p) => p && !/(^|\/)(node_modules|\.odin|\.next)\//.test(p) && !linked(p)))].sort();
  } catch {
    return [];
  }
}

/** The text of a manifest or a settings file, "" where there is none: a link, a device and a file too long to be one are not read. */
export function plainText(repo, path) {
  try {
    const abs = join(repo, path);
    const st = lstatSync(abs);
    return st.isFile() && st.size <= MAX_CODE_BYTES ? readFileSync(abs, "utf8") : "";
  } catch {
    return "";
  }
}

/** One file's facts: { size, mtime, text } or null when it is not a regular file or is over the cap. Text is kept in memory only. */
export function readFact(repo, path) {
  try {
    const abs = join(repo, path);
    const st = lstatSync(abs);
    if (!st.isFile() || st.size > (classify(path) === "code" ? MAX_CODE_BYTES : MAX_BYTES)) return null;
    const buf = readFileSync(abs);
    if (buf.includes(0)) return null;
    return { size: st.size, mtime: st.mtime.toISOString(), hash: sha256(buf), text: buf.toString("utf8") };
  } catch {
    return null;
  }
}
