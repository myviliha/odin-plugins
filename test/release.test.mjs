// Run: node --test test/ (moved from viliha/odin, ODIN-353). Release discipline (ODIN-190): the plugin's version is the one its changelog's top entry describes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (p) => readFileSync(fileURLToPath(new URL(`../odin/${p}`, import.meta.url)), "utf8");

test("plugin.json's version matches the top entry of the plugin changelog", () => {
  const version = JSON.parse(read(".claude-plugin/plugin.json")).version;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const top = read("CHANGELOG.md").match(/^## (\S+)/m)?.[1];
  assert.equal(top, version, "bump plugin.json and add a changelog entry together");
});

test("changelog versions are listed newest first and each has at least one line", () => {
  const entries = [...read("CHANGELOG.md").matchAll(/^## (\d+)\.(\d+)\.(\d+)\n([\s\S]*?)(?=^## |$(?![\s\S]))/gm)];
  assert.ok(entries.length >= 2);
  for (const e of entries) assert.match(e[4], /^- /m, `entry ${e[1]}.${e[2]}.${e[3]} is empty`);
  for (let i = 1; i < entries.length; i++) {
    const a = entries[i - 1].slice(1, 4).map(Number);
    const b = entries[i].slice(1, 4).map(Number);
    assert.ok(a[0] * 1e6 + a[1] * 1e3 + a[2] > b[0] * 1e6 + b[1] * 1e3 + b[2], "newest first");
  }
});

test("the changelog uses no em dash", () => {
  assert.ok(!read("CHANGELOG.md").includes(String.fromCharCode(0x2014)));
});
