// Run: node --test tools/
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { drift, root } from "./packages.mjs";

const copy = () => {
  const dir = mkdtempSync(join(tmpdir(), "odin-packages-"));
  for (const f of ["manifest.json", "gemini-extension.json", "odin", "openai"]) cpSync(join(root, f), join(dir, f), { recursive: true });
  return dir;
};
const read = (dir, f) => JSON.parse(readFileSync(join(dir, f), "utf8"));

test("every package in the repository says what manifest.json says", () => {
  assert.deepEqual(drift(root), []);
});

test("a package that says something else is found, and repaired without touching what is its host's own", () => {
  const dir = copy();
  const gemini = read(dir, "gemini-extension.json");
  gemini.version = "0.0.1";
  gemini.mcpServers.odin.httpUrl = "https://elsewhere.example/mcp";
  gemini.description = "Gemini's own words";
  writeFileSync(join(dir, "gemini-extension.json"), JSON.stringify(gemini));
  const found = drift(dir);
  assert.deepEqual(found.map((d) => d.path).sort(), ["mcpServers/odin/httpUrl", "version"]);
  assert.equal(drift(dir, true).length, 2);
  assert.deepEqual(drift(dir), [], "repaired");
  assert.equal(read(dir, "gemini-extension.json").description, "Gemini's own words", "its own description stays");
});

test("the ChatGPT package keeps its pinned version while the others follow the manifest", () => {
  const dir = copy();
  const m = read(dir, "manifest.json");
  m.version = "9.9.9";
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(m));
  drift(dir, true);
  assert.equal(read(dir, "odin/plugin.json").version, "9.9.9");
  assert.equal(read(dir, "odin/.claude-plugin/plugin.json").version, "9.9.9");
  assert.equal(read(dir, "gemini-extension.json").version, "9.9.9");
  assert.equal(read(dir, "openai/.codex-plugin/plugin.json").version, "0.7.2", "pinned: the store listing moves only when it is resubmitted");
});
