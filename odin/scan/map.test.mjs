import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "./map.mjs";

const repo = (files) => {
  const root = mkdtempSync(join(tmpdir(), "odin-repo-"));
  execFileSync("git", ["-C", root, "init", "-q"]);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
};
const fake = () => {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => (calls.push({ url, body: JSON.parse(init.body) }), { status: 200, json: async () => ({ ok: true }) }) };
};

test("a scan writes nothing of ODIN's into the repository and still reports removed files next time", async () => {
  const root = repo({ "a.js": "export const a = 1;", "b.js": "export const b = 2;" });
  const mapDir = mkdtempSync(join(tmpdir(), "odin-map-"));
  try {
    const env = { VILIHA_API: "https://api.example", VILIHA_MAP_DIR: mapDir };
    const first = fake();
    assert.equal((await run({ root, project: "p" }, { env, fetchImpl: first.fetchImpl, auth: "t" })).sent, true);
    assert.ok(!existsSync(join(root, ".odin")), "no folder of ODIN's in the repository");
    assert.equal(readdirSync(mapDir).length, 1, "the cache is kept outside the repository");
    rmSync(join(root, "b.js"));
    const second = fake();
    await run({ root, project: "p" }, { env, fetchImpl: second.fetchImpl, auth: "t" });
    assert.equal(second.calls[0].body.deleted.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(mapDir, { recursive: true, force: true });
  }
});

test("a cache an older plugin left inside the repository is taken over and removed", async () => {
  const root = repo({ "a.js": "export const a = 1;" });
  const mapDir = mkdtempSync(join(tmpdir(), "odin-map-"));
  try {
    mkdirSync(join(root, ".odin"));
    writeFileSync(join(root, ".odin", ".gitignore"), "*\n");
    writeFileSync(join(root, ".odin", "map-cache.json"), JSON.stringify({ x: { "code:gone.js": "h" } }));
    const f = fake();
    await run({ root, project: "x" }, { env: { VILIHA_MAP_DIR: mapDir }, fetchImpl: f.fetchImpl, auth: "t" });
    assert.deepEqual(f.calls[0].body.deleted, ["code:gone.js"]);
    assert.ok(!existsSync(join(root, ".odin")), "the folder ODIN left behind is gone");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(mapDir, { recursive: true, force: true });
  }
});
