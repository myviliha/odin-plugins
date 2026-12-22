#!/usr/bin/env node
// ODIN-190: the plugin's own checks, run in CI before a release: every ODIN manifest is valid JSON with the fields its host needs, all
// of them carry the same version, every file a manifest points at exists, each command and skill has its frontmatter, and the
// marketplaces list only plugins that exist. The OpenAI store package (openai/) is a separate plugin with its own version and its own
// validator (tools/chatgpt-validate.mjs). Usage: node tools/validate-plugin.mjs; exits 1 with every problem listed.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The ODIN plugin's manifests, each with the fields its host requires. */
export const MANIFESTS = [
  { path: "odin/.claude-plugin/plugin.json", host: "Claude Code", needs: ["name", "version", "description"] },
  { path: "odin/.codex-plugin/plugin.json", host: "Codex", needs: ["name", "version", "description"] },
  { path: "odin/plugin.json", host: "ODIN", needs: ["name", "version"] },
  { path: "gemini-extension.json", host: "Gemini CLI", needs: ["name", "version"] },
  { path: "manifest.json", host: "desktop extension", needs: ["name", "version"] },
];
export const MARKETPLACES = [".claude-plugin/marketplace.json", ".agents/plugins/marketplace.json"];

const json = (p) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));

/** Every problem found, as plain sentences; empty when the plugin is ready to release. */
export function problems(root = ROOT) {
  const out = [];
  const versions = new Map();
  for (const m of MANIFESTS) {
    let d;
    try {
      d = JSON.parse(readFileSync(join(root, m.path), "utf8"));
    } catch (e) {
      out.push(`${m.path} (${m.host}) is missing or not valid JSON: ${e.message}`);
      continue;
    }
    for (const f of m.needs) if (!d[f]) out.push(`${m.path} (${m.host}) has no ${f}`);
    if (d.version && !/^\d+\.\d+\.\d+$/.test(d.version)) out.push(`${m.path} version ${d.version} is not MAJOR.MINOR.PATCH`);
    if (d.version) versions.set(m.path, d.version);
    for (const key of ["icon", "hooks", "mcpServers"]) {
      const v = d[key];
      if (typeof v === "string" && v.startsWith("./") && !existsSync(join(root, dirname(m.path).replace(/\/\.(claude|codex)-plugin$/, ""), v))) {
        out.push(`${m.path} points ${key} at ${v}, which does not exist`);
      }
    }
  }
  const distinct = [...new Set(versions.values())];
  if (distinct.length > 1) out.push(`the manifests disagree on the version: ${[...versions].map(([p, v]) => `${p} ${v}`).join(", ")}`);
  const top = readFileSync(join(root, "odin/CHANGELOG.md"), "utf8").match(/^## (\d+\.\d+\.\d+)/m)?.[1];
  if (distinct.length === 1 && top !== distinct[0]) out.push(`the changelog's top entry is ${top}, the manifests say ${distinct[0]}`);
  for (const mp of MARKETPLACES) {
    if (!existsSync(join(root, mp))) continue;
    for (const p of json(mp).plugins ?? []) {
      const src = typeof p.source === "string" ? p.source : p.source?.path;
      if (typeof src === "string" && src.startsWith("./") && !existsSync(join(root, src))) out.push(`${mp} lists ${p.name} at ${src}, which does not exist`);
    }
  }
  for (const dir of ["odin/commands", "skills"]) {
    const full = join(root, dir);
    if (!existsSync(full)) continue;
    for (const f of walk(full).filter((x) => x.endsWith(".md") && !x.endsWith("README.md"))) {
      const text = readFileSync(f, "utf8");
      if (!/^---\n[\s\S]*?\bdescription:\s*\S[\s\S]*?\n---/.test(text)) out.push(`${f.slice(root.length + 1)} has no frontmatter with a description`);
    }
  }
  return out;
}

function walk(d) {
  return readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const found = problems();
  for (const p of found) console.error(`- ${p}`);
  console.log(found.length ? `${found.length} problem(s): fix them before a release` : "the plugin is ready to release");
  process.exit(found.length ? 1 : 0);
}
