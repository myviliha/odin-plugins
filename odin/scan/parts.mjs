/**
 * ODIN-206: what ODIN needs to split a repository into parts and read its workflow, reduced on this machine so no source text leaves
 * it: a manifest's name and workspace list, a Cargo workspace's members, submodule paths, CODEOWNERS lines (paths and owners), a CI
 * file's stage names and whether it deploys, CONTRIBUTING's branch and review words, and turbo's task names. The server finds the
 * parts and keeps the workflow as drafts a person accepts. Standard library only.
 */
import { execFileSync } from "node:child_process";
import { listFiles, readFact } from "./files.mjs";

const NAMES = new Set(["package.json", "Cargo.toml", "pnpm-workspace.yaml", "nx.json", "turbo.json", ".gitmodules", "CODEOWNERS", ".gitlab-ci.yml", "CONTRIBUTING.md", "project.json"]);
/** The most manifests one repository sends. */
export const MAX_MANIFESTS = 2000;

/** Whether a path is one the parts reader looks at. */
export function wanted(path) {
  const name = path.split("/").pop();
  if (NAMES.has(name)) return true;
  return /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path);
}

/** A file reduced to what the server reads. Never more than the listed fields; unknown files reduce to nothing. */
export function reduce(path, text) {
  const name = path.split("/").pop();
  const lines = String(text ?? "").split(/\r?\n/);
  const yamlList = (key) => {
    const out = [];
    let inside = false;
    for (const l of lines) {
      const t = l.trim();
      if (t.startsWith(`${key}:`)) inside = true;
      else if (inside && t.startsWith("-")) out.push(t.slice(1).trim().replace(/^['"]|['"]$/g, ""));
      else if (inside && t && !t.startsWith("#")) break;
    }
    return out;
  };
  switch (name) {
    case "package.json":
    case "nx.json":
    case "project.json":
    case "turbo.json": {
      let v;
      try {
        v = JSON.parse(text);
      } catch {
        return "";
      }
      if (name === "package.json") return JSON.stringify({ name: typeof v.name === "string" ? v.name : undefined, workspaces: v.workspaces });
      if (name === "turbo.json") return JSON.stringify({ tasks: Object.fromEntries(Object.keys(v.tasks ?? v.pipeline ?? {}).map((k) => [k, {}])) });
      return JSON.stringify({ name: typeof v.name === "string" ? v.name : undefined });
    }
    case "Cargo.toml": {
      const keep = [];
      let section = "";
      let members = false;
      for (const l of lines) {
        const t = l.trim();
        if (/^\[.*\]$/.test(t)) section = t;
        if (section === "[package]" && /^name\s*=/.test(t)) keep.push("[package]", t);
        if (section === "[workspace]") {
          if (t === "[workspace]" || /^members\s*=/.test(t)) members = true;
          if (members) keep.push(t);
          if (members && t.includes("]") && !t.startsWith("[workspace")) members = false;
        }
      }
      return keep.join("\n");
    }
    case "pnpm-workspace.yaml":
      return ["packages:", ...yamlList("packages").map((g) => `  - '${g}'`)].join("\n");
    case ".gitmodules":
      return lines.filter((l) => /^\s*path\s*=/.test(l)).map((l) => l.trim()).join("\n");
    case "CODEOWNERS":
      return lines.map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).slice(0, 200).join("\n");
    case "CONTRIBUTING.md": {
      const low = String(text).toLowerCase();
      return ["develop", "main", "review"].filter((w) => low.includes(w)).join(" ");
    }
    default: {
      // A CI file: its stage names, and whether it deploys (never its scripts or variables).
      const stages = yamlList("stages");
      const deploys = /^\s*environment:/m.test(text) || /deploy/i.test(text);
      return [stages.length ? ["stages:", ...stages.map((s) => `  - ${s}`)].join("\n") : "", deploys ? "environment: deploy" : ""].filter(Boolean).join("\n");
    }
  }
}

/** The repository as the code host names it (host/path), from its origin; null when it has none. */
export function repositoryOf(repo, run = execFileSync) {
  let url;
  try {
    url = String(run("git", ["-C", repo, "remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 })).trim();
  } catch {
    return null;
  }
  return remoteKey(url);
}

/** host/path from a remote URL, as the server keys repositories (https, ssh:// or scp-like). */
export function remoteKey(url) {
  let host, path;
  const m = String(url).match(/^(?:https?|ssh):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/);
  if (m) [, host, path] = m;
  else {
    const s = String(url).match(/^(?:[^@]+@)?([^:]+):(.+)$/);
    if (!s) return null;
    [, host, path] = s;
  }
  path = path.replace(/\/+$/, "").replace(/\.git$/, "").toLowerCase();
  return host && path.includes("/") ? `${host.toLowerCase()}/${path}` : null;
}

/** The reduced manifests of one repository. */
export function manifestsOf(repo, { list = listFiles, read = readFact } = {}) {
  return list(repo)
    .filter(wanted)
    .slice(0, MAX_MANIFESTS)
    .map((path) => ({ path, content: reduce(path, read(repo, path)?.text ?? "") }));
}
