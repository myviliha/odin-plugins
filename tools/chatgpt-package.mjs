#!/usr/bin/env node
/**
 * Build the archive a company uploads as a new version of its ChatGPT plugin (ChatGPT workspace settings, Plugins, Upload new version).
 *
 *   node tools/chatgpt-package.mjs [out.zip]     default: ./odin-chatgpt-plugin-<version>.zip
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

/** The portable MCP file: the same servers, with the schema the portable format names. */
export function portableMcp(m) {
  return { $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", ...m };
}

if (import.meta.url === pathToFileURLSafe(process.argv[1])) {
  const stage = mkdtempSync(join(tmpdir(), "odin-chatgpt-"));
  try {
    writeFileSync(join(stage, "plugin.json"), JSON.stringify(portable(codex), null, 2) + "\n");
    writeFileSync(join(stage, "mcp.json"), JSON.stringify(portableMcp(mcp), null, 2) + "\n");
    cpSync(join(src, "skills"), join(stage, "skills"), { recursive: true });
    cpSync(join(src, "assets"), join(stage, "assets"), { recursive: true });
    const out = resolve(process.argv[2] ?? `odin-chatgpt-plugin-${codex.version}.zip`);
    rmSync(out, { force: true });
    execFileSync("zip", ["-q", "-r", "-X", "-D", out, "plugin.json", "mcp.json", "skills", "assets", "-x", "*.DS_Store"], { cwd: stage });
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
