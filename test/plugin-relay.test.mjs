// Run: node --test test/ (moved from viliha/odin, ODIN-353). The ODIN plugin's relay (odin/hooks/relay.mjs, research/LOCAL-EDGE-2026-11-21.md): one kept-open
// connection for the hooks, forwarding only the gate and event calls to its own server, and nothing kept on the machine.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { PATHS, relayed, serve, socketPath, viaRelay } from "../odin/hooks/relay.mjs";

const API = "https://api.example";
const dir = mkdtempSync(join(tmpdir(), "relay-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;

/** A relay on its own socket, with a fake server that records each call and answers `reply`. */
async function relay(reply = { decision: "allow" }, extra = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => (calls.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) }), new Response(JSON.stringify(reply), { status: 200 }));
  const socket = join(dir, `r${++n}.sock`);
  const server = serve({ api: API, auth: "odink_t", fetchImpl, ...extra });
  await new Promise((ok) => server.listen(socket, ok));
  return { socket, calls, close: () => new Promise((ok) => server.close(ok)) };
}

test("a gate call goes through the relay to its server, with the token, and the answer comes back", async () => {
  const r = await relay({ decision: "deny", reason: "read CARDS first" });
  const out = await viaRelay("/v1/gate", { tool_name: "Edit" }, { api: API, socket: r.socket });
  assert.deepEqual(out, { status: 200, body: { decision: "deny", reason: "read CARDS first" } });
  assert.deepEqual([r.calls[0].url, r.calls[0].auth, r.calls[0].body.tool_name], ["https://api.example/v1/gate", "Bearer odink_t", "Edit"]);
  await r.close();
});

test("the conversation's id from the hook reaches the server as a header, and nothing else passes as one", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => (seen.push(init.headers), new Response("{}", { status: 200 }));
  const socket = join(dir, `r${++n}.sock`);
  const server = serve({ api: API, auth: "odink_t", fetchImpl });
  await new Promise((ok) => server.listen(socket, ok));
  const id = `claude-code-${"ab12".repeat(8)}`;
  await viaRelay("/v1/gate/session", {}, { api: API, socket, conversation: id });
  await viaRelay("/v1/gate/session", {}, { api: API, socket, conversation: "anything\r\nX-Evil: 1" });
  await viaRelay("/v1/gate/session", {}, { api: API, socket });
  assert.equal(seen[0]["Odin-Conversation"], id);
  assert.equal(seen[1]["Odin-Conversation"], undefined, "an id that is not ODIN's own shape is not forwarded");
  assert.equal(seen[2]["Odin-Conversation"], undefined);
  await new Promise((ok) => server.close(ok));
});

test("the ODIN session from the hook reaches the server as Odin-Session, and only an id of ODIN's shape (ODIN-686)", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => (seen.push(init.headers), new Response("{}", { status: 200 }));
  const socket = join(dir, `r${++n}.sock`);
  const server = serve({ api: API, auth: "odink_t", fetchImpl });
  await new Promise((ok) => server.listen(socket, ok));
  await viaRelay("/v1/gate", {}, { api: API, socket, session: "S-7BDRRT" });
  await viaRelay("/v1/events", {}, { api: API, socket, session: "S-7BDRRT\r\nX-Evil: 1" });
  await viaRelay("/v1/gate/session", {}, { api: API, socket });
  const r = await relayed("/v1/events", {}, { socket, env: { VILIHA_API: API }, session: "S-FORK99", direct: async () => assert.fail("the relay answered") });
  assert.equal(r.status, 200);
  assert.deepEqual(seen.map((h) => h["Odin-Session"]), ["S-7BDRRT", undefined, undefined, "S-FORK99"]);
  await new Promise((ok) => server.close(ok));
});

test("the relay forwards only the gate and event calls, and only to the server it was started for", async () => {
  const r = await relay();
  assert.equal(await viaRelay("/v1/admin/people", {}, { api: API, socket: r.socket }), null, "another path: refused, the hook calls directly");
  assert.equal(await viaRelay("/v1/gate", {}, { api: "https://evil.example", socket: r.socket }), null, "another server: refused");
  assert.equal(r.calls.length, 0, "nothing was forwarded");
  assert.deepEqual([...PATHS].sort(), ["/v1/events", "/v1/gate", "/v1/gate/session"]);
  await r.close();
});

test("an event handed over without waiting is answered at once and still reaches the server", async () => {
  const r = await relay();
  const out = await viaRelay("/v1/events", { events: [{ kind: "finish" }] }, { api: API, wait: false, socket: r.socket });
  assert.equal(out.status, 202);
  for (let i = 0; i < 50 && !r.calls.length; i++) await new Promise((ok) => setTimeout(ok, 10));
  assert.equal(r.calls[0].body.events[0].kind, "finish");
  await r.close();
});

test("with no relay the hook calls the server itself and starts a relay for next time", async () => {
  let started = 0;
  const out = await relayed("/v1/gate", {}, { socket: join(dir, "none.sock"), env: { VILIHA_API: API }, start: () => started++, direct: async () => ({ status: 200, body: { decision: "allow" } }) });
  assert.deepEqual([out.body.decision, started], ["allow", 1]);
  const r = await relay({ decision: "ask" });
  const via = await relayed("/v1/gate", {}, { socket: r.socket, env: { VILIHA_API: `${API}/` }, start: () => started++, direct: async () => assert.fail("not called") });
  assert.deepEqual([via.body.decision, started], ["ask", 1], "a running relay is used; the trailing slash does not matter");
  await r.close();
});

test("after a new sign-in the relay takes the new token; a token it cannot read is never forwarded with the old one (ODIN-988)", async () => {
  let stored = "odink_t";
  const r = await relay({}, { reread: () => stored });
  const call = (auth) => viaRelay("/v1/gate", {}, { api: API, socket: r.socket, auth });
  await call("odink_t");
  stored = "odink_new";
  await call("odink_new");
  assert.equal(await call("odink_other"), null, "refused: the hook calls the server itself");
  assert.deepEqual(r.calls.map((c) => c.auth), ["Bearer odink_t", "Bearer odink_new"]);
  await r.close();
});

test("the relay leaves after its idle time", async () => {
  let idle = false;
  const r = await relay({}, { idleMs: 30, onIdle: () => (idle = true) });
  await new Promise((ok) => setTimeout(ok, 80));
  assert.ok(idle);
  await r.close();
});

test("the relay keeps no rule and writes nothing but its socket; the socket is the user's own", () => {
  const src = readFileSync(new URL("../odin/hooks/relay.mjs", import.meta.url), "utf8");
  assert.ok(!/writeFile|appendFile|mkdir|createWriteStream|fs\/promises/.test(src));
  assert.ok(!/CARDS\.md|test:e2e|NOTHING_LEAVES|gate-policy/.test(src), "the rules are the server's");
  assert.match(src, /chmodSync\(socket, 0o600\)/);
  assert.equal(socketPath("darwin", "sam", "/tmp/x"), "/tmp/x/viliha-relay-3-sam.sock", "a new address: a relay of 0.7.30 or before keeps its first sign-in");
  assert.equal(socketPath("win32", "sam"), "\\\\.\\pipe\\viliha-relay-3-sam");
});
