/**
 * What only this machine can tell ODIN's server for the engineering standard (ODIN-930). Never a file's content: the name of the
 * staged diff a commit would record (a hash and its file names), the names of the files that tell the repository's kind, and the
 * roles an edit adds by hand (only the role's name). ODIN decides what each means. Standard library only; git is run by the gate.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** A command that commits, however git is pointed at its folder. */
export const COMMITS = /(?:^|[;&|\n]\s*)git\s+(?:-[Cc]\s+\S+\s+)*commit\b/;

/** The command without its data: heredoc bodies and quoted text. */
const bare = (command) =>
  command
    .replace(/<<-?\s*(['"]?)([A-Za-z_]\w*)\1[^\n]*\n[\s\S]*?\n\s*\2(?![\w])/g, "")
    .replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");

/** Options of `git commit` that take the next word as their value. */
const TAKES_VALUE = /^(?:-[a-zA-Z]*[mFCct]|--(?:message|file|author|date|reuse-message|reedit-message|template|trailer|fixup|squash|cleanup))$/;

/** Whether the command commits more than is staged now: it stages first, or commits with `-a`, `-p` or paths. */
export function stagesMore(command) {
  const text = bare(command);
  if (/(?:^|[;&|\n]\s*)git\s+(?:-[Cc]\s+\S+\s+)*(?:add|rm|mv)\b/.test(text)) return true;
  const args = text.match(/\bgit\s+(?:-[Cc]\s+\S+\s+)*commit\b([^;&|\n]*)/)?.[1] ?? "";
  const words = args.split(/\s+/).filter(Boolean);
  return words.some((w, i) => {
    if (/^-[a-zA-Z]*[aiop][a-zA-Z]*$/.test(w.split("m")[0] || w) || /^--(?:all|include|only|patch|interactive|pathspec)/.test(w)) return true;
    return !w.startsWith("-") && !/^\d*[<>]/.test(w) && !(i > 0 && TAKES_VALUE.test(words[i - 1]));
  });
}

/** The staged diff a commit would record: what identifies exactly it, and its files. Null when git cannot tell. */
export function stagedDiff(dir, command, run) {
  const raw = run(dir, ["diff", "--cached", "--raw", "--no-renames", "--abbrev=40", "-z"]);
  if (raw === null || raw === undefined) return null;
  const parts = raw.split("\0");
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) files.push(parts[i + 1]);
  return { digest: createHash("sha256").update(raw).digest("hex"), files: files.slice(0, 2000), partial: stagesMore(command) };
}

const read = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
const json = (file) => {
  try {
    return JSON.parse(read(file));
  } catch {
    return null;
  }
};
const list = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** Whether a workspace declares at least one member that is there: `apps/*` or a folder's own path. */
function hasMember(root, patterns) {
  return patterns.some((p) => {
    if (typeof p !== "string" || p.startsWith("!")) return false;
    const star = p.indexOf("*");
    const base = join(root, star < 0 ? p : p.slice(0, star));
    const folders = star < 0 ? [base] : list(base).map((n) => join(base, n));
    return folders.some((f) => existsSync(join(f, "package.json")) || existsSync(join(f, "Cargo.toml")));
  });
}

/** What one folder's files tell, by file name: the markers it gives (odin-gate's `MARKERS`). */
const BY_NAME = [
  [/^turbo\.json$/, "turbo"],
  [/^nx\.json$/, "nx"],
  [/^go\.work$/, "go-work"],
  [/^(?:go\.mod|pyproject\.toml|requirements\.txt|Gemfile|composer\.json|package\.json|Cargo\.toml|pom\.xml|build\.gradle(?:\.kts)?|pubspec\.yaml|Package\.swift|.+\.csproj)$/, "manifest"],
  [/^(?:\.claude-plugin|\.codex-plugin|gemini-extension\.json)$/, "plugin"],
  [/(?:\.tf|^Chart\.yaml|^kustomization\.yaml|^Pulumi\.yaml)$/, "infra"],
  [/^(?:serverless\.ya?ml|samconfig\.toml)$/, "serverless"],
  [/(?:^dbt_project\.yml|\.ipynb)$/, "data"],
  [/(?:^platformio\.ini|\.ino)$/, "embedded"],
];

/** What a folder's manifests say inside. */
function inside(dir, names) {
  const found = [];
  if (names.includes("package.json")) {
    const p = json(join(dir, "package.json")) ?? {};
    const workspaces = Array.isArray(p.workspaces) ? p.workspaces : p.workspaces?.packages;
    if (Array.isArray(workspaces) && hasMember(dir, workspaces)) found.push("members");
    const deps = { ...p.dependencies, ...p.devDependencies };
    if (deps["react-native"] || deps.expo) found.push("mobile");
    if (p.bin || deps.electron || deps["@tauri-apps/api"]) found.push("cli");
    if ((p.exports || p.main) && p.private !== true) found.push("library");
  }
  if (names.includes("pnpm-workspace.yaml")) {
    const block = (read(join(dir, "pnpm-workspace.yaml")) ?? "").match(/^packages:\s*\n((?:\s+-.*\n?)+)/m)?.[1] ?? "";
    if (hasMember(dir, [...block.matchAll(/-\s*['"]?([^'"\n#]+?)['"]?\s*$/gm)].map((m) => m[1]))) found.push("members");
  }
  if (names.includes("Cargo.toml") && /^\[workspace\][^[]*^members\s*=/m.test(read(join(dir, "Cargo.toml")) ?? "")) found.push("cargo-workspace");
  if (names.includes("pom.xml") && /<modules>/.test(read(join(dir, "pom.xml")) ?? "")) found.push("maven-modules");
  if (names.some((n) => /^settings\.gradle(\.kts)?$/.test(n) && /^\s*include\b/m.test(read(join(dir, n)) ?? ""))) found.push("gradle-modules");
  if (names.includes("pubspec.yaml") && /^\s*flutter:/m.test(read(join(dir, "pubspec.yaml")) ?? "")) found.push("mobile");
  if (names.includes("manifest.json") && json(join(dir, "manifest.json"))?.manifest_version) found.push("plugin");
  if (/^(?:e2e|tests?)$/.test(basename(dir)) && names.some((n) => /^(?:playwright|cypress)\.config\./.test(n))) found.push("tests");
  return found;
}

/** The markers of the repository's kind around `dir`: its folders up to the repository's root. */
export function markers(dir, root) {
  if (!root) return [];
  const found = new Set();
  let at = dir;
  let sql = false;
  for (let depth = 0; depth < 20; depth++) {
    const names = list(at);
    for (const name of names) for (const [pattern, marker] of BY_NAME) if (pattern.test(name)) found.add(marker);
    for (const marker of inside(at, names)) found.add(marker);
    sql ||= names.some((n) => n === "migrations" || n.endsWith(".sql"));
    if (at === root || dirname(at) === at) break;
    at = dirname(at);
  }
  if (!found.has("manifest")) {
    if (existsSync(join(root, "config", "project.json"))) found.add("record");
    else if (sql) found.add("database");
  }
  return [...found];
}

const SCREEN = /\.(tsx|jsx|vue|svelte|html)$/;
/** The design system's own folders, and tests, may write these roles. */
const OWN = /(^|\/)(components\/ui|design-system|packages\/ui|tests?|__tests__)\/|\.(test|spec|stories)\.[a-z]+$/;
const ROLE = /\brole\s*=\s*\{?\s*["'](dialog|alertdialog|menu|listbox|combobox|tablist)["']/g;

/** The roles an edit adds by hand, comma separated, or null. A native `<dialog>` is not one. */
export function handRolled(tool, input = {}, current = read) {
  const file = typeof input.file_path === "string" ? input.file_path.replace(/\\/g, "/") : "";
  if (!SCREEN.test(file) || OWN.test(file)) return null;
  let before = "";
  let after = "";
  if (tool === "Edit") [before, after] = [input.old_string, input.new_string];
  else if (tool === "MultiEdit" && Array.isArray(input.edits)) [before, after] = ["old_string", "new_string"].map((k) => input.edits.map((e) => e?.[k] ?? "").join("\n"));
  else if (tool === "Write") [before, after] = [current(input.file_path) ?? "", input.content];
  const count = (text) => [...String(text ?? "").replace(/<dialog\b[^>]*>/g, "").matchAll(ROLE)].reduce((n, m) => n.set(m[1], (n.get(m[1]) ?? 0) + 1), new Map());
  const was = count(before);
  const added = [...count(after)].filter(([role, n]) => n > (was.get(role) ?? 0)).map(([role]) => role);
  return added.length ? added.join(",") : null;
}
