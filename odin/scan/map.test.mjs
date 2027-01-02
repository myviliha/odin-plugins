import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { discoverRepos } from "./files.mjs";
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

test("a work tree is the same code once more, and is not another repository", () => {
  const top = mkdtempSync(join(tmpdir(), "odin-trees-"));
  const git = (dir, ...a) => execFileSync("git", ["-C", dir, "-c", "user.name=a", "-c", "user.email=a@example.com", "-c", "commit.gpgsign=false", ...a], { stdio: "ignore" });
  const main = join(top, "cafe");
  mkdirSync(main);
  git(main, "init", "-q");
  git(main, "commit", "-q", "--allow-empty", "-m", "first");
  for (const n of ["cafe-a", "cafe-b"]) git(main, "worktree", "add", "-q", "--detach", join(top, n));
  const names = (root) => discoverRepos(root).map((d) => d.split(/[\\/]/).at(-1));
  assert.deepEqual(names(top), ["cafe"]);
  assert.deepEqual(names(join(top, "cafe-b")), ["cafe-b"], "one scanned by itself is itself");
  rmSync(top, { recursive: true, force: true });
});

test("a dry run sends nothing and shows what would be sent", async () => {
  const root = repo({ "a.ts": "/** Pours a cup. */\nexport function pour() {}\n", "notes.md": "# secret plan" });
  const env = { VILIHA_MAP_DIR: mkdtempSync(join(tmpdir(), "odin-cache-")) };
  const f = fake();
  const r = await run({ root, project: "shop", depth: 1, dry: true }, { env, fetchImpl: f.fetchImpl, auth: "t" });
  assert.equal(f.calls.length, 0);
  assert.deepEqual([r.would_send.files, r.would_send.definitions, r.would_send.doc_comments, r.would_send.examples.doc], [{ ".ts": 1 }, 1, 1, ["notes.md"]]);
  const list = readFileSync(r.would_send.list, "utf8");
  assert.match(list, /pour\tdoc comment: Pours a cup/);
  assert.doesNotMatch(list, /secret plan/);
  const bare = await run({ root, project: "shop", depth: 1, dry: true, docs: false }, { env, fetchImpl: f.fetchImpl, auth: "t" });
  assert.equal(bare.would_send.doc_comments, 0);
});

test("a dry run shows the findings, the pipelines and the reduced manifests, too (ODIN-1169)", async () => {
  const root = repo({ "a.ts": "export const a = 1;\n", ".gitlab-ci.yml": "build:\n  stage: build\n  script: [make]\n" });
  const env = { VILIHA_MAP_DIR: mkdtempSync(join(tmpdir(), "odin-cache-")) };
  const r = await run({ root, project: "shop", depth: 1, dry: true, repositoryOf: () => "cafe/shop", manifestsOf: () => [{ path: ".gitlab/CODEOWNERS", content: "* dana@example.com" }] }, { env, fetchImpl: fake().fetchImpl, auth: "t" });
  assert.deepEqual([r.would_send.pipelines, r.would_send.manifests], [1, { CODEOWNERS: 1 }]);
  const list = readFileSync(r.would_send.list, "utf8");
  assert.match(list, /manifest\tcafe\/shop\t.*dana@example\.com/);
  assert.match(list, /pipeline\t.*build/);
});

test("parts that are refused are an error, although the code was sent", async () => {
  const root = repo({ "a.ts": "export const a = 1;\n" });
  const env = { VILIHA_MAP_DIR: mkdtempSync(join(tmpdir(), "odin-cache-")) };
  const fetchImpl = async (url) => new Response(JSON.stringify(url.endsWith("/parts") ? { error: "a personal token is read-only" } : {}), { status: url.endsWith("/parts") ? 403 : 200 });
  const r = await run({ root, project: "shop", depth: 1, repositoryOf: () => "cafe/shop", manifestsOf: () => [{ path: "package.json" }] }, { env, fetchImpl, auth: "t" });
  assert.equal(r.sent, true);
  assert.match(r.error, /not the parts of 1 repository: cafe\/shop: a personal token is read-only/);
});
