#!/usr/bin/env node
/**
 * Build the archive a company uploads as a new version of its ChatGPT plugin (ChatGPT workspace settings, Plugins, Upload new version).
 *
 *   node tools/chatgpt-package.mjs [out.zip]                      default: ./odin-chatgpt-plugin-<version>.zip
 *   node tools/chatgpt-package.mjs --app <registered app id> [--version x.y.z] [out.zip]   default: ./odin-chatgpt-workspace-<version>.zip
 *
 * --app (or ODIN_CHATGPT_APP) builds the workspace copy: an uploaded ZIP cannot bring its own MCP server, so without a link to an MCP
 * app already registered in the workspace (chatgpt.com/plugins, Add custom MCP server, Create as a plugin) it installs as skills only
 * and is marked "Desktop only". The link is a root .app.json naming the app's id, and `apps: "./.app.json"` in OpenAI's settings.
 * Tested 18 Dec 2026: the id without its "plugin_" prefix (asdk_app_...) uploads and installs on the web; with the prefix the upload is
 * refused. The marketplace package never carries this link: the id is private to one workspace. --version sets the workspace copy's
 * own version (a new upload must differ from the one the workspace shows); the marketplace version stays pinned in the source.
 *
 * OpenAI's portable layout (developers.openai.com/plugins/build/plugins): plugin.json and mcp.json at the archive root, skills/ and
 * assets/ beside them, and OpenAI's own settings under plugin.json `extensions["com.openai"]`. The `openai/` package keeps the Codex
 * layout (.codex-plugin/plugin.json, .mcp.json) and stays the one source of the facts; this script rewrites it into the portable one.
 * The store-review test cases are left out: the plugin is for the company's own workspace, not the marketplace.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { root } from "./packages.mjs";
import { checkZip } from "./chatgpt-validate.mjs";

const src = join(root, "openai");
const codex = JSON.parse(readFileSync(join(src, ".codex-plugin/plugin.json"), "utf8"));
const mcp = JSON.parse(readFileSync(join(src, ".mcp.json"), "utf8"));

/** The portable root manifest: identity and portable components at the top, OpenAI's settings under extensions. */
export function portable(c) {
  const { mcpServers: _m, skills: _s, interface: ui, extensions: _e, ...identity } = c;
  return {
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    ...identity,
    extensions: { "com.openai": { interface: ui } },
  };
}

/** The registered app's id as .app.json takes it: the address bar shows plugin_asdk_app_..., the file wants asdk_app_... */
export function appId(id) {
  return String(id).trim().replace(/^plugin_/, "");
}

/** The workspace copy's manifest: the portable one, linked to the registered app. */
export function withApp(m) {
  return { ...m, extensions: { ...m.extensions, "com.openai": { ...m.extensions["com.openai"], apps: "./.app.json" } } };
}

/** The .app.json that links the package to the registered app. */
export function appFile(id) {
  return { apps: { odin: { id: appId(id) } } };
}

/** The portable MCP file: the same servers, with the schema the portable format names. */
export function portableMcp(m) {
  return { $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", ...m };
}

if (import.meta.url === pathToFileURLSafe(process.argv[1])) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--app");
  const app = at >= 0 ? args.splice(at, 2)[1] : process.env.ODIN_CHATGPT_APP;
  if (at >= 0 && !app) throw new Error("--app needs the registered app's id (asdk_app_... or plugin_asdk_app_...)");
  const vat = args.indexOf("--version");
  const version = vat >= 0 ? args.splice(vat, 2)[1] : codex.version;
  if (version !== codex.version && !app) throw new Error("--version is for the workspace copy (--app); the marketplace version is pinned in openai/.codex-plugin/plugin.json");
  const manifest = { ...portable(codex), version };
  const stage = mkdtempSync(join(tmpdir(), "odin-chatgpt-"));
  try {
    writeFileSync(join(stage, "plugin.json"), JSON.stringify(app ? withApp(manifest) : manifest, null, 2) + "\n");
    if (app) writeFileSync(join(stage, ".app.json"), JSON.stringify(appFile(app), null, 2) + "\n");
    writeFileSync(join(stage, "mcp.json"), JSON.stringify(portableMcp(mcp), null, 2) + "\n");
    cpSync(join(src, "skills"), join(stage, "skills"), { recursive: true });
    cpSync(join(src, "assets"), join(stage, "assets"), { recursive: true });
    const out = resolve(args[0] ?? `odin-chatgpt-${app ? "workspace" : "plugin"}-${version}.zip`);
    rmSync(out, { force: true });
    const files = ["plugin.json", "mcp.json", "skills", "assets", ...(app ? [".app.json"] : [])];
    execFileSync("zip", ["-q", "-r", "-X", "-D", out, ...files, "-x", "*.DS_Store"], { cwd: stage });
    const broken = checkZip(out);
    if (broken.length) throw new Error(`the archive breaks OpenAI's documented rules:\n  ${broken.join("\n  ")}`);
    console.log(out);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function pathToFileURLSafe(p) {
  return p ? new URL(`file://${resolve(p)}`).href : "";
}
