#!/usr/bin/env node
/**
 * One source for what every agent package says about ODIN (Suman 2026-12-11: ODIN reaches many agents, each with its own package, and
 * the copies drifted: the Gemini extension said 0.7.11 while the plugin was 0.7.15).
 *
 *   node tools/packages.mjs check   exit 1 and list every package field that differs from manifest.json
 *   node tools/packages.mjs write   set those fields in place; nothing else in a package changes
 *
 * Only the shared facts follow the manifest: name, version, author, home page, repository, licence, the MCP address and the policy
 * pages. Each package keeps what is its host's own (descriptions, interface, review test cases, keywords). A package listed in
 * `pins` keeps its own version: the ChatGPT package is the one under review at OpenAI, and a store listing is versioned by what was
 * submitted, so it moves only when it is resubmitted.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The shared fields of each package, as [path in the package (keys joined with /), the value from the manifest]. */
export const targets = (m) => {
  const author = (withEmail) => (withEmail ? m.author : { name: m.author.name, url: m.author.url });
  const version = (file) => m.pins?.[file] ?? m.version;
  return {
    "odin/plugin.json": [["name", m.name], ["version", version("odin/plugin.json")], ["author", author(true)], ["homepage", m.homepage], ["repository", m.repository], ["license", m.license]],
    "odin/.claude-plugin/plugin.json": [["name", m.name], ["version", version("odin/.claude-plugin/plugin.json")], ["author", author(false)], ["homepage", m.homepage], ["repository", m.repository], ["license", m.license], ["privacyPolicyUrl", m.pages.privacy]],
    "odin/.codex-plugin/plugin.json": [["name", m.name], ["version", version("odin/.codex-plugin/plugin.json")], ["author", author(true)], ["homepage", m.homepage], ["repository", m.repository], ["license", m.license], ["interface/websiteURL", m.homepage], ["interface/privacyPolicyURL", m.pages.privacy], ["interface/termsOfServiceURL", m.pages.terms]],
    "openai/.codex-plugin/plugin.json": [["name", m.name], ["version", version("openai/.codex-plugin/plugin.json")], ["author", author(true)], ["homepage", m.homepage], ["repository", m.repository], ["license", m.license], ["interface/websiteURL", m.homepage], ["interface/supportURL", m.pages.support], ["interface/privacyPolicyURL", m.pages.privacy], ["interface/termsOfServiceURL", m.pages.terms]],
    "gemini-extension.json": [["name", m.name], ["version", version("gemini-extension.json")], ["mcpServers/odin/httpUrl", m.mcp.url]],
    "odin/.mcp.json": [["mcpServers/odin/url", m.mcp.url]],
    "odin/mcp.json": [["mcpServers/odin/url", m.mcp.url]],
    "openai/.mcp.json": [["mcpServers/odin/type", "streamable-http"], ["mcpServers/odin/url", m.mcp.url], ["mcpServers/odin/extensions/com.openai/auth/authorizationUrl", `${m.mcp.authorizationServer}/oauth/authorize`], ["mcpServers/odin/extensions/com.openai/auth/tokenUrl", `${m.mcp.authorizationServer}/oauth/token`], ["mcpServers/odin/extensions/com.openai/auth/registrationUrl", `${m.mcp.authorizationServer}/oauth/register`]],
  };
};

const get = (obj, path) => path.split("/").reduce((o, k) => (o == null ? undefined : o[k]), obj);
function set(obj, path, value) {
  const keys = path.split("/");
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  o[keys.at(-1)] = value;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export const manifest = (dir = root) => JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));

/** Every shared field that differs: { file, path, was, should }. With `fix`, the packages are repaired in place. */
export function drift(dir = root, fix = false) {
  const found = [];
  for (const [file, fields] of Object.entries(targets(manifest(dir)))) {
    const path = join(dir, file);
    const json = JSON.parse(readFileSync(path, "utf8"));
    let changed = false;
    for (const [p, should] of fields) {
      const was = get(json, p);
      if (same(was, should)) continue;
      found.push({ file, path: p, was, should });
      if (fix) {
        set(json, p, should);
        changed = true;
      }
    }
    if (changed) writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`);
  }
  return found;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const mode = process.argv[2];
  if (mode !== "check" && mode !== "write") {
    console.error("usage: packages.mjs check|write");
    process.exit(2);
  }
  const found = drift(root, mode === "write");
  for (const d of found) console.log(`${mode === "write" ? "set " : "drift"} ${d.file}  ${d.path}: ${JSON.stringify(d.was)} -> ${JSON.stringify(d.should)}`);
  if (found.length === 0) console.log("every package says what manifest.json says");
  process.exit(mode === "check" && found.length ? 1 : 0);
}
