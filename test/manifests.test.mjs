// Run: node --test test/. ODIN-190: every ODIN manifest carries the same version as the changelog's top entry, and the plugin passes
// its own validation (tools/validate-plugin.mjs), so a release never ships manifests that disagree.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MANIFESTS, ROOT, problems } from "../tools/validate-plugin.mjs";

test("the plugin as it stands has no problems", () => {
  assert.deepEqual(problems(), []);
});

test("every ODIN manifest has the same version", () => {
  const versions = MANIFESTS.map((m) => JSON.parse(readFileSync(join(ROOT, m.path), "utf8")).version);
  assert.equal(new Set(versions).size, 1, versions.join(", "));
});

test("a manifest left behind on an older version is found", () => {
  const copy = mkdtempSync(join(tmpdir(), "odin-plugin-"));
  cpSync(ROOT, copy, { recursive: true, filter: (p) => !p.includes(`${ROOT}/.git`) });
  const p = join(copy, "gemini-extension.json");
  const d = JSON.parse(readFileSync(p, "utf8"));
  writeFileSync(p, JSON.stringify({ ...d, version: "0.0.1" }));
  assert.ok(problems(copy).some((x) => x.includes("disagree on the version")));
});

test("the changelog's top entry carries its release date", () => {
  const top = readFileSync(join(ROOT, "odin/CHANGELOG.md"), "utf8").match(/^## \S+.*$/m)?.[0] ?? "";
  assert.match(top, /\(\d{4}-\d{2}-\d{2}\)$/, `dated like "## 0.7.28 (2026-12-22)": ${top}`);
});
