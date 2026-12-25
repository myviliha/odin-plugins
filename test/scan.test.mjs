// Run: node --test test/ (moved from viliha/odin, ODIN-353). The plugin's code scanner (odin/scan): structure and masked findings from small fixture projects,
// sent through an injected fetch. No network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { scanRepo, scanRoot, toDeltas } from "../odin/scan/build.mjs";
import { importsOf } from "../odin/scan/extract.mjs";
import { classify, discoverRepos } from "../odin/scan/files.mjs";
import { findingsFor } from "../odin/scan/health.mjs";
import { parseArgs, run } from "../odin/scan/map.mjs";
import { callsOf, endpointsOf, matchCall, nextRoute, matchedCall } from "../odin/scan/routes.mjs";

/** A git repository in a temp folder holding `files` ({ path: text }). */
function project(files, name = "app", parent = mkdtempSync(join(tmpdir(), "odin-scan-"))) {
  parent = realpathSync(parent);
  const root = join(parent, name);
  mkdirSync(root, { recursive: true });
  execFileSync("git", ["-C", root, "init", "-q"]);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), t);
  }
  return { parent, root, done: () => rmSync(parent, { recursive: true, force: true }) };
}
const set = (...p) => new Set(p);
// Secret-shaped values are built at run time so this file holds none.
const ghp = `ghp_${"aB3dE6gH9j".repeat(4)}`;
const aws = `AKIA${"Q7W2E9R4T1Y6U3I8".slice(0, 16)}`;

test("files are classified; lock files, minified and unknown types are skipped", () => {
  assert.equal(classify("src/a.ts"), "code");
  assert.equal(classify("deploy/app.yaml"), "config");
  assert.equal(classify(".env.local"), "config");
  assert.equal(classify("README.md"), "doc");
  for (const p of ["pnpm-lock.yaml", "dist/a.min.js", "logo.png", "types/x.d.ts"]) assert.equal(classify(p), null, p);
});

test("repositories are found under a root, skipping node_modules and dot folders", () => {
  const a = project({ "a.js": "1" }, "one");
  try {
    for (const dir of ["node_modules/pkg", ".hidden/x", "team/two"]) {
      mkdirSync(join(a.parent, dir), { recursive: true });
      execFileSync("git", ["-C", join(a.parent, dir), "init", "-q"]);
    }
    assert.deepEqual(discoverRepos(a.parent).map((p) => p.slice(a.parent.length)).sort(), ["/one", "/team/two"]);
    assert.deepEqual(discoverRepos(a.root), [a.root], "a root that is itself a repository");
    assert.deepEqual(discoverRepos(a.parent, 1).map((p) => p.slice(a.parent.length)), ["/one"], "depth limit");
  } finally {
    a.done();
  }
});

test("imports resolve for JS/TS, Python, Go and Rust; packages and unknown aliases are not links", () => {
  const js = set("src/a.ts", "src/b/index.ts", "src/c.tsx", "src/d.ts");
  assert.deepEqual(importsOf("src/a.ts", `import x from "./b"; import {y} from './c.js'; const z = require("./d"); import("react"); export * from "@/d"`, js), ["src/b/index.ts", "src/c.tsx", "src/d.ts"]);
  const py = set("pkg/__init__.py", "pkg/a.py", "pkg/sub/b.py", "pkg/sub/__init__.py", "util.py");
  assert.deepEqual(importsOf("pkg/a.py", "from .sub import b\nfrom . import sub\nimport util\nimport os\nfrom requests import get", py), ["pkg/sub/__init__.py", "pkg/sub/b.py", "util.py"]);
  const go = set("go.mod", "internal/db/db.go", "internal/db/db_test.go", "main.go");
  assert.deepEqual(importsOf("main.go", 'import (\n "fmt"\n "acme.dev/app/internal/db"\n)', go, "acme.dev/app"), ["internal/db/db.go"]);
  const rs = set("src/main.rs", "src/store.rs", "src/api/mod.rs", "src/api/users.rs");
  assert.deepEqual(importsOf("src/main.rs", "mod store;\nmod api;\nuse crate::api::users::List;\nuse std::io;", rs), ["src/api/mod.rs", "src/api/users.rs", "src/store.rs"]);
  assert.deepEqual(importsOf("src/api/mod.rs", "mod users;", rs), ["src/api/users.rs"]);
});

test("endpoints: Express, Hono, Next.js route files, FastAPI, Flask and Axum", () => {
  const ex = endpointsOf("server.js", `import express from "express";\nconst app = express();\napp.get('/users/:id', h);\nrouter.post("/users", auth, h);`);
  assert.deepEqual(ex.map((e) => `${e.method} ${e.path}`), ["GET /users/:id", "POST /users"]);
  assert.equal(ex[1].auth, true);
  assert.deepEqual(endpointsOf("app/api/users/[id]/route.ts", "export async function GET() {}\nexport const DELETE = () => {}").map((e) => `${e.method} ${e.path}`), ["GET /api/users/:id", "DELETE /api/users/:id"]);
  assert.deepEqual(endpointsOf("api.py", `@app.get("/items/{item_id}")\ndef a(): pass\n@router.post("/items")\ndef b(): pass\n@app.route("/old", methods=["POST", "PUT"])\ndef c(): pass\n@app.route("/home")\ndef d(): pass`).map((e) => `${e.method} ${e.path}`), ["GET /items/:item_id", "POST /items", "POST /old", "PUT /old", "GET /home"]);
  assert.deepEqual(endpointsOf("src/main.rs", `Router::new()\n.route("/v1/health", get(health))\n.route("/v1/things/{id}", get(one).delete(del))\n.layer(x);`).map((e) => `${e.method} ${e.path}`), ["GET /v1/health", "GET /v1/things/:id", "DELETE /v1/things/:id"]);
});

test("near misses are not endpoints: a Map.get, a test's supertest call, a file that is not a server", () => {
  assert.deepEqual(endpointsOf("cache.js", `const m = new Map();\nm.get('/key');\ncache.get("/a/b")`), []);
  assert.deepEqual(endpointsOf("a.js", `import express from "express";\nrequest(app).get('/x');\nconfig.get('/x')`), []);
  assert.deepEqual(endpointsOf("client.js", `app.get('/looks/like/a/route')`), [], "no framework named in the file");
});

test("frontend calls match endpoints by path segments, params as wildcards, method respected", () => {
  const eps = [{ id: "e1", method: "GET", path: "/api/users/:id" }, { id: "e2", method: "POST", path: "/api/users" }, { id: "e3", method: "GET", path: "/v1/things/:id" }];
  const calls = callsOf("ui.tsx", "fetch(`/api/users/${id}`);\nfetch('/api/users', { method: 'POST', body });\naxios.get('/api/users/42?x=1');\nfetch(`${BASE}/things/${id}`);\nfetch('https://other.example/api/users')");
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ["GET /api/users/${id}", "POST /api/users", "GET /things/${id}", "GET /api/users/42?x=1"]);
  assert.deepEqual(matchCall(calls[0], eps).map((e) => e.id), ["e1"]);
  assert.deepEqual(matchCall(calls[1], eps).map((e) => e.id), ["e2"]);
  assert.deepEqual(matchCall(calls[3], eps).map((e) => e.id), ["e1"]);
  assert.deepEqual(matchCall(calls[2], eps).map((e) => e.id), ["e3"], "suffix match for a prefixed server path");
  assert.deepEqual(matchCall({ method: "DELETE", path: "/api/users/1" }, eps), [], "a different method does not match");
});

test("Next.js screens: app and pages routes, groups dropped, api and _app excluded", () => {
  assert.deepEqual(nextRoute("src/app/(shop)/cart/[id]/page.tsx"), { kind: "page", route: "/cart/:id" });
  assert.deepEqual(nextRoute("app/page.tsx"), { kind: "page", route: "/" });
  assert.deepEqual(nextRoute("pages/blog/[...slug].tsx"), { kind: "page", route: "/blog/*" });
  assert.equal(nextRoute("pages/_app.tsx"), null);
  assert.equal(nextRoute("pages/api/hello.ts").kind, "route");
  assert.equal(nextRoute("src/components/page.tsx"), null);
});

test("a repository scan: items with hashes and links, endpoints, screens, a call link, parts, no source text", () => {
  const p = project({
    "web/app/users/page.tsx": `import { load } from "../../lib/load";\nexport default function P(){ fetch("/api/users"); return null }`,
    "web/lib/load.ts": "export const load = 1;",
    "web/app/api/users/route.ts": "export async function GET() {}",
    "api/main.py": "from .db import q",
    "api/db.py": "q = 1",
    "node_modules/x/index.js": "ignored",
    ".gitignore": "secret.txt\n",
    "secret.txt": "ignored by git",
    "logo.png": "binary",
    ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`web/gen/f${i}.ts`, `export const n${i} = ${i};`])),
  });
  try {
    const s = scanRepo(p.root, "app");
    const by = Object.fromEntries(s.items.map((i) => [i.id, i]));
    assert.ok(by["code:app/web/app/users/page.tsx"] && !by["code:app/secret.txt"] && !by["code:app/node_modules/x/index.js"] && !by["code:app/logo.png"]);
    assert.match(by["code:app/web/lib/load.ts"].hash, /^[0-9a-f]{64}$/);
    assert.equal(by["code:app/web/app/users/page.tsx"].part, "app/web");
    assert.ok(by["code:app/web/app/users/page.tsx"].links.some((l) => l.kind === "imports" && l.to === "code:app/web/lib/load.ts"));
    assert.ok(by["code:app/web/app/users/page.tsx"].links.some((l) => l.kind === "contains" && l.to === "code:app/screen:/users"));
    assert.ok(by["code:app/web/app/users/page.tsx"].links.some((l) => l.kind === "calls" && l.to === "code:app/route:GET /api/users"));
    assert.equal(by["code:app/route:GET /api/users"].kind, "endpoint");
    assert.equal(by["code:app/screen:/users"].kind, "screen");
    assert.deepEqual(by["code:app/api/main.py"].links, [{ to: "code:app/api/db.py", kind: "imports", sure: "certain" }]);
    assert.deepEqual(s.parts.map((x) => x.id).sort(), ["app", "app/api", "app/web"]);
    assert.ok(s.parts.filter((x) => x.parent).every((x) => x.parent === "app"));
    for (const i of s.items) assert.ok(!("text" in i), "structure only");
    assert.ok(!JSON.stringify(s).includes("export const load"), "no source text in the payload");
  } finally {
    p.done();
  }
});

test("a small repository is one part", () => {
  const p = project({ "a/x.js": "1", "b/y.js": "2" });
  try {
    assert.deepEqual(scanRepo(p.root, "app").parts.map((x) => x.id), ["app"]);
  } finally {
    p.done();
  }
});

test("deltas: removed ids come from the previous send, chunks respect the cap, parts travel once", () => {
  const scan = { parts: [{ id: "r", label: "r" }], items: Array.from({ length: 7 }, (_, i) => ({ id: `code:r/${i}`, hash: String(i), links: [], findings: [] })), repos: ["r"] };
  const ds = toDeltas(scan, { "code:r/0": "0", "code:r/gone": "x" }, { size: 3, request: "q1" });
  assert.deepEqual(ds.map((d) => d.items.length), [2, 3, 2], "a removed id counts toward the cap too (the plugin's own tests cover the byte cap)");
  assert.deepEqual(ds.map((d) => d.deleted), [["code:r/gone"], [], []]);
  assert.deepEqual(ds.map((d) => d.parts.length), [1, 0, 0]);
  assert.ok(ds.every((d) => d.source === "code" && d.request === "q1"));
});

// Health pack: each rule fires on the real thing and stays quiet on its near miss.
const rules = (path, text, kind = "code", test = false) => findingsFor(path, text, { kind, test }).map((f) => f.check);

test("hard-coded credentials fire, are masked, and ignore placeholders and environment reads", () => {
  const fs = findingsFor("src/a.js", `const t = "${ghp}";\nconst k = "${aws}";`, { kind: "code" });
  assert.deepEqual(fs.map((f) => f.check), ["hardcoded-secret", "hardcoded-secret"]);
  assert.deepEqual(fs.map((f) => f.hint), ["src/a.js:1", "src/a.js:2"]);
  assert.ok(!JSON.stringify(fs).includes(ghp.slice(4, 20)) && !JSON.stringify(fs).includes(aws.slice(4)), "the value is never in a finding");
  assert.equal(new Set(fs.map((f) => f.fingerprint)).size, 2);
  assert.deepEqual(rules("a.js", `const pw = "${"hunter2".repeat(1)}";`), [], "short value");
  assert.deepEqual(rules("a.js", `const apiKey = process.env.API_KEY;\nconst token = "your-token-goes-here-please";\nconst secret = "\${SECRET_FROM_VAULT_1234}";`), []);
  assert.deepEqual(rules("a.js", `const secret = "aaaaaaaaaaaaaaaaaaaaaaaa";`), [], "no entropy");
  assert.deepEqual(rules("a.js", `const sk = "sk-short";\nconst x = "AKIA-not-a-key";`), []);
  assert.deepEqual(rules("a.js", `const api_key = "Zq8x2Lm4Nv7Bc1Rt5Yw9Kd3H";`), ["hardcoded-secret"], "a secret-named assignment with a long mixed value");
  assert.deepEqual(rules("k.pem", "-----BEGIN RSA PRIVATE KEY-----", "config"), ["hardcoded-secret"]);
  assert.equal(findingsFor("test/a.test.js", `x = "${ghp}"`, { kind: "code", test: true })[0].severity, "low", "a test fixture is low");
  assert.deepEqual(rules("README.md", `x = "${ghp}"`, "doc"), [], "docs are not scanned");
});

test("secret-named browser-exposed variables fire; public-by-design names do not", () => {
  assert.deepEqual(rules(".env", "NEXT_PUBLIC_STRIPE_SECRET_KEY=abc\nVITE_DB_PASSWORD=x", "config"), ["public-env-secret", "public-env-secret"]);
  assert.deepEqual(rules("c.ts", "const k = process.env.NEXT_PUBLIC_SERVICE_ROLE_KEY"), ["public-env-secret"]);
  assert.deepEqual(rules(".env", "NEXT_PUBLIC_API_URL=x\nVITE_STRIPE_PUBLISHABLE_KEY=pk_x\nSECRET_KEY=server\nNEXT_PUBLIC_POSTHOG_KEY=y", "config"), []);
});

test("CORS allow-all fires; a named origin does not", () => {
  for (const t of [`cors({ origin: "*" })`, `res.setHeader("Access-Control-Allow-Origin", "*")`, `allow_origins=["*"]`, `app.use(cors())`, `CorsLayer::permissive()`]) assert.deepEqual(rules("a.js", t), ["cors-allow-all"], t);
  for (const t of [`cors({ origin: "https://app.acme.dev" })`, `cors({ origin: allowed })`, `allow_origins=["https://a.dev"]`, `app.use(cors(opts))`, `// origin: "*" is wrong`.replace("// ", "x = ").replace("x = origin", "origin_note")]) assert.deepEqual(rules("a.js", t), [], t);
});

test("an Express route without the auth its neighbours use is flagged; consistent, blanket and public routes are not", () => {
  const head = `import express from "express";\nconst router = express.Router();\n`;
  const odd = head + `router.get("/a", auth, h);\nrouter.post("/b", auth, h);\nrouter.delete("/c", h);\n`;
  const f = findingsFor("r.js", odd, { kind: "code" });
  assert.deepEqual(f.map((x) => [x.check, x.hint]), [["endpoint-no-auth", "r.js:5"]]);
  assert.deepEqual(rules("r.js", head + `router.get("/a", auth, h);\nrouter.post("/b", auth, h);\n`), [], "all protected");
  assert.deepEqual(rules("r.js", head + `router.get("/a", h);\nrouter.post("/b", h);\n`), [], "no auth convention in the file: no claim");
  assert.deepEqual(rules("r.js", head + `router.use(auth);\nrouter.get("/a", auth, h);\nrouter.delete("/c", h);\n`), [], "blanket middleware");
  assert.deepEqual(rules("r.js", head + `router.get("/a", auth, h);\nrouter.post("/login", h);\nrouter.get("/c", h);\n`), [], "public path and read-only route");
  assert.deepEqual(rules("r.test.js", odd, "code", true), [], "tests are skipped");
});

test("a FastAPI route without the dependency its neighbours use is flagged; near misses are not", () => {
  const head = `from fastapi import APIRouter, Depends\nrouter = APIRouter()\n`;
  const odd = head + `@router.get("/a")\ndef a(user=Depends(get_current_user)):\n    pass\n@router.post("/b")\ndef b(x: int):\n    pass\n`;
  assert.deepEqual(findingsFor("r.py", odd, { kind: "code" }).map((x) => x.hint), ["r.py:6"]);
  assert.deepEqual(rules("r.py", head + `@router.post("/b")\ndef b(x: int):\n    pass\n`), [], "no convention");
  assert.deepEqual(rules("r.py", `from fastapi import APIRouter, Depends\nrouter = APIRouter(dependencies=[Depends(get_current_user)])\n@router.get("/a")\ndef a(user=Depends(get_current_user)):\n    pass\n@router.post("/b")\ndef b(x: int):\n    pass\n`), [], "router-wide dependency");
  assert.deepEqual(rules("r.py", head + `@router.get("/a")\ndef a(user=Depends(get_current_user)):\n    pass\n@router.post("/b")\ndef b(db=Depends(get_db)):\n    pass\n`), ["endpoint-no-auth"], "a db dependency is not auth");
  assert.deepEqual(rules("r.py", head + `@router.get("/a")\ndef a(user=Depends(get_current_user)):\n    pass\n@router.get("/b")\ndef b():\n    pass\n`), [], "read-only route");
});

test("findings attach to the file item in a scan, with a stable fingerprint across scans", () => {
  const p = project({ "src/conf.js": `export const t = "${ghp}";\n` });
  try {
    const a = scanRepo(p.root, "app").items[0];
    const b = scanRepo(p.root, "app").items[0];
    assert.equal(a.findings.length, 1);
    assert.equal(a.findings[0].fingerprint, b.findings[0].fingerprint);
    assert.ok(!JSON.stringify(a).includes(ghp));
  } finally {
    p.done();
  }
});

// The command: send, dry run, off switch, cache.
const fake = (status = 200) => {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => (calls.push({ url, init, body: JSON.parse(init.body) }), { status, json: async () => ({ ok: true, report: "mapped" }) }) };
};

test("run sends the delta to the project's map endpoint with the token, then reports removed files next time", async () => {
  const p = project({ "a.js": "export const a = 1;", "b.js": "export const b = 2;" });
  try {
    const f = fake();
    const mapDir = mkdtempSync(join(tmpdir(), "odin-map-"));
    const env = { VILIHA_API: "https://api.example/", VILIHA_MAP_DIR: mapDir };
    const r = await run({ root: p.root, project: "p 1", request: "r-1", depth: 3 }, { env, fetchImpl: f.fetchImpl, auth: "tok" });
    assert.equal(r.sent, true);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, "https://api.example/v1/projects/p%201/map/delta");
    assert.equal(f.calls[0].init.headers.authorization, "Bearer tok");
    assert.equal(f.calls[0].body.source, "code");
    assert.equal(f.calls[0].body.request, "r-1");
    assert.deepEqual(f.calls[0].body.items.map((i) => i.id), ["code:app/a.js", "code:app/b.js"]);
    assert.deepEqual(r.reports, [{ ok: true, report: "mapped" }]);
    assert.ok(!existsSync(join(p.root, ".odin")), "nothing of ODIN's is written into the scanned folder");
    assert.equal(execFileSync("git", ["-C", p.root, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" }).toLowerCase().includes("odin"), false, "the repository holds nothing of ODIN's");
    assert.ok(existsSync(mapDir) && readdirSync(mapDir).length === 1, "the cache is kept outside the repository");
    rmSync(join(p.root, "b.js"));
    const f2 = fake();
    await run({ root: p.root, project: "p 1" }, { env, fetchImpl: f2.fetchImpl, auth: "tok" });
    assert.deepEqual(f2.calls[0].body.deleted, ["code:app/b.js"]);
    assert.deepEqual(f2.calls[0].body.items.map((i) => i.id), ["code:app/a.js"]);
  } finally {
    p.done();
  }
});

test("a cache an older plugin left inside the repository is taken over and removed", async () => {
  const p = project({ "a.js": "export const a = 1;" });
  try {
    const mapDir = mkdtempSync(join(tmpdir(), "odin-map-"));
    const old = join(p.root, ".odin");
    mkdirSync(old);
    writeFileSync(join(old, ".gitignore"), "*\n");
    writeFileSync(join(old, "map-cache.json"), JSON.stringify({ x: { "code:app/gone.js": "h" } }));
    const f = fake();
    await run({ root: p.root, project: "x" }, { env: { VILIHA_MAP_DIR: mapDir }, fetchImpl: f.fetchImpl, auth: "tok" });
    assert.deepEqual(f.calls[0].body.deleted, ["code:app/gone.js"], "the old cache still reports what was removed");
    assert.ok(!existsSync(old), "the folder ODIN left in the repository is gone");
  } finally {
    p.done();
  }
});

test("run does not send on a dry run, when recording is off, or without a token; a failed send keeps the old cache", async () => {
  const p = project({ "a.js": "export const a = 1;" });
  try {
    const f = fake();
    const dry = await run({ root: p.root, project: "x", dry: true }, { env: { VILIHA_MAP_DIR: mkdtempSync(join(tmpdir(), "odin-map-")) }, fetchImpl: f.fetchImpl, auth: "tok" });
    assert.equal(dry.summary.items, 1);
    assert.equal(dry.sent, false);
    for (const env of [{ VILIHA_RECORD: "off" }, { VILIHA_MAP: "off" }]) assert.match((await run({ root: p.root, project: "x" }, { env, fetchImpl: f.fetchImpl, auth: "tok" })).error, /off/);
    assert.match((await run({ root: p.root, project: "x" }, { env: {}, fetchImpl: f.fetchImpl, auth: null })).error, /not signed in/);
    assert.match((await run({ root: p.root }, { env: {}, fetchImpl: f.fetchImpl, auth: "t" })).error, /no project/);
    assert.equal(f.calls.length, 0);
    assert.ok(!existsSync(join(p.root, ".odin")), "nothing cached without a send");
    const envFail = { VILIHA_MAP_DIR: mkdtempSync(join(tmpdir(), "odin-map-")) };
    const bad = await run({ root: p.root, project: "x" }, { env: envFail, fetchImpl: fake(500).fetchImpl, auth: "tok" });
    assert.match(bad.error, /500/);
    assert.ok(!existsSync(join(p.root, ".odin")));
    assert.deepEqual(readdirSync(envFail.VILIHA_MAP_DIR), [], "a failed send keeps no cache");
    const down = await run({ root: p.root, project: "x" }, { env: envFail, fetchImpl: async () => { throw new Error("net"); }, auth: "tok" });
    assert.match(down.error, /could not be reached/);
  } finally {
    p.done();
  }
});

test("a root with two repositories scans both, names kept apart when folders share a name", () => {
  const a = project({ "x.js": "1" }, "svc");
  mkdirSync(join(a.parent, "other"));
  const b = project({ "y.js": "2" }, "svc", join(a.parent, "other"));
  try {
    const s = scanRoot(a.parent);
    assert.deepEqual(s.repos.sort(), ["svc", "svc-2"]);
    assert.equal(new Set(s.items.map((i) => i.id)).size, 2);
  } finally {
    a.done();
  }
});

test("arguments", () => {
  assert.deepEqual(parseArgs(["--project", "p", "--dry-run", "--json", "--root", "/r", "--depth", "2"]), { json: true, dry: true, depth: 2, project: "p", root: "/r" });
  assert.throws(() => parseArgs(["--nope"]));
});

test("a link says how sure it is (ODIN-1036): one exact match is inferred, a path's tail or several are guessed", () => {
  const at = (method, path) => ({ method, path, id: `${method} ${path}` });
  const ends = [at("GET", "/v1/users/:id"), at("POST", "/orders"), at("POST", "/orders"), at("GET", "/v1/shop/cart")];
  const sure = (method, path) => matchedCall({ method, path }, ends);
  assert.equal(sure("GET", "/v1/users/${id}").sure, "inferred");
  assert.equal(sure("POST", "/orders").sure, "guessed", "two endpoints fit");
  assert.deepEqual([sure("GET", "/shop/cart").sure, sure("GET", "/shop/cart").found.length], ["guessed", 1], "only its tail fits");
  assert.equal(sure("GET", "/nothing/here").found.length, 0);
});
