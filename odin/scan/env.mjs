#!/usr/bin/env node
/**
 * /odin:env (ODIN-947): a repository's environment variables from ODIN Vault, on this machine.
 *   node env.mjs run  --project <id> --repository <id> [--env development] [--session S-XXXXXX] -- <command...>
 *   node env.mjs pull --project <id> --repository <id> [--env development] [--file .env.local]
 *   node env.mjs ls   --project <id> --repository <id> [--json]
 *   node env.mjs set  KEY --project <id> --repository <id> [--env a,b] [--type secret|config] [--description <text>]
 *   node env.mjs diff --project <id> --repository <id> --env a --env2 b
 * `run` gives the values to one child process only. Nothing is written to disk.
 * When an agent runs it, or stdout is not a terminal, each secret value in the child's output is replaced by [ODIN:KEY].
 * A value is never taken from the command line: shell history would keep it.
 * VILIHA_API / VILIHA_TOKEN as the hooks. Standard library only.
 */
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { Transform } from "node:stream";
import { finished } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import { sessionHeader } from "../hooks/session.mjs";
import { token } from "../hooks/stream.mjs";

/** Values shorter than this are not masked: they would hide ordinary words. */
export const MIN_MASK = 6;

const VALUE_OPTS = ["--project", "--repository", "--env", "--env2", "--session", "--file", "--type", "--description"];

/** argv after `node env.mjs`. Everything after `--` is the child command, kept as given. */
export function parseArgs(argv) {
  const o = { command: null, args: [], child: [], json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      o.child = argv.slice(i + 1);
      break;
    }
    if (a === "--json") o.json = true;
    else if (VALUE_OPTS.includes(a)) {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      o[a.slice(2)] = argv[++i];
    } else if (a.startsWith("--")) throw new Error(`unknown argument ${a}`);
    else if (o.command === null) o.command = a;
    else o.args.push(a);
  }
  return o;
}

/** For `set`: the positional arguments after the command. Answers the refusal, or null when they are fine. */
export function refuseArgvValue(args) {
  if (args.length > 1) return "a value is never given on the command line (shell history keeps it): pipe it or type it at the prompt";
  return null;
}

/** The run is an agent's when Claude Code or another agent says so in the environment. */
export function isAgent(env = process.env) {
  if (env.CLAUDECODE === "1") return true;
  return ["CLAUDE_CODE_ENTRYPOINT", "ODIN_AGENT", "CURSOR_AGENT"].some((k) => env[k] !== undefined && env[k] !== "");
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The secrets worth masking, longest value first. `secrets` is { KEY: value }. */
function prepare(secrets) {
  const list = Object.entries(secrets ?? {})
    .filter(([, v]) => typeof v === "string" && v.length >= MIN_MASK)
    .sort((a, b) => b[1].length - a[1].length);
  const byValue = new Map();
  for (const [k, v] of list) if (!byValue.has(v)) byValue.set(v, k);
  const pattern = list.length ? new RegExp([...byValue.keys()].map(escape).join("|"), "g") : null;
  const longest = list.length ? list[0][1].length : 0;
  return { pattern, byValue, longest };
}

/** Replace each secret value in text with [ODIN:KEY]. The longest value wins where two overlap. */
export function maskText(text, secrets) {
  const { pattern, byValue } = prepare(secrets);
  if (!pattern) return text;
  return text.replace(pattern, (m) => `[ODIN:${byValue.get(m)}]`);
}

/**
 * A Transform that masks secret values, also when a value is split across chunks.
 * It holds back the last (longest secret length - 1) characters until the next chunk or the end.
 */
export function maskStream(secrets) {
  const { pattern, byValue, longest } = prepare(secrets);
  const decoder = new StringDecoder("utf8");
  const keep = Math.max(longest - 1, 0);
  let carry = "";

  const mask = (text, final) => {
    if (!pattern) return { out: text, rest: "" };
    // A match that starts before `cut` has its whole value in text: no secret is longer than `keep` + 1.
    const cut = final ? text.length : Math.max(text.length - keep, 0);
    let out = "";
    let at = 0;
    pattern.lastIndex = 0;
    for (const m of text.matchAll(pattern)) {
      if (m.index >= cut) break;
      out += text.slice(at, m.index) + `[ODIN:${byValue.get(m[0])}]`;
      at = m.index + m[0].length;
    }
    const stop = Math.max(at, cut);
    out += text.slice(at, stop);
    return { out, rest: text.slice(stop) };
  };

  return new Transform({
    transform(chunk, _enc, done) {
      const { out, rest } = mask(carry + (typeof chunk === "string" ? chunk : decoder.write(chunk)), false);
      carry = rest;
      done(null, out.length ? out : undefined);
    },
    flush(done) {
      const { out } = mask(carry + decoder.end(), true);
      carry = "";
      done(null, out.length ? out : undefined);
    },
  });
}

/** The `ls` table. A secret's value is never printed, whatever the server sent. */
export function formatList(variables) {
  const rows = (variables ?? []).map((v) => [
    String(v.key ?? ""),
    v.type === "secret" ? "secret (locked)" : String(v.type ?? "config"),
    (v.values ?? []).map((x) => x.environment).filter(Boolean).join(", ") || "-",
    `${v.updated_at ?? "-"}${v.updated_by ? ` by ${v.updated_by}` : ""}`,
  ]);
  if (!rows.length) return "No variables yet.";
  const head = ["KEY", "TYPE", "ENVIRONMENTS", "UPDATED"];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]))).join("  ");
  return [line(head), ...rows.map(line)].join("\n");
}

/** `diff`: keys in one environment only, and for keys in both whether the fingerprints match. Values are never compared. */
export function diffEnvs(variables, a, b) {
  const lines = [];
  for (const v of variables ?? []) {
    const x = (v.values ?? []).find((y) => y.environment === a);
    const y = (v.values ?? []).find((z) => z.environment === b);
    if (!x && !y) continue;
    if (x && !y) lines.push({ key: v.key, status: `only in ${a}` });
    else if (!x && y) lines.push({ key: v.key, status: `only in ${b}` });
    else lines.push({ key: v.key, status: x.fingerprint && x.fingerprint === y.fingerprint ? "same" : "different" });
  }
  return lines;
}

// ---------------------------------------------------------------- the API

function apiOf(env) {
  return (env.VILIHA_API ?? "https://api.viliha.com").replace(/\/+$/, "");
}

function repoPath(o) {
  return `/v1/projects/${encodeURIComponent(o.project)}/repositories/${encodeURIComponent(o.repository)}/env`;
}

/** One call. Answers { status, body } or throws an Error with a sentence for the person. */
async function call(o, method, path, { body, text = false, env = process.env, fetchImpl = fetch, auth = token(env) } = {}) {
  if (!auth) throw new Error("not signed in: no ODIN token (run /odin:login)");
  const headers = { authorization: `Bearer ${auth}`, ...sessionHeader(o.session) };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (isAgent(env)) headers["odin-agent"] = "1";
  let res;
  try {
    const api = apiOf(env);
    res = await fetchImpl(`${api}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  } catch {
    throw new Error("the ODIN server could not be reached");
  }
  if (res.status < 200 || res.status >= 300) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `the server answered ${res.status}`);
  }
  return { status: res.status, body: text ? await res.text() : await res.json().catch(() => ({})) };
}

function need(o, ...names) {
  for (const n of names) if (!o[n]) throw new Error(`--${n} is needed`);
}

// ---------------------------------------------------------------- the commands

async function runCommand(o, deps) {
  need(o, "project", "repository");
  if (!o.child.length) throw new Error("nothing to run: put the command after --, as in: odin env run --env development -- pnpm dev");
  const environment = o.env ?? "development";
  const { body: h } = await call(o, "POST", "/v1/env/handout", { ...deps, body: { project: o.project, repository: o.repository, environment } });
  const values = h.values ?? {};
  const secrets = Object.fromEntries((h.secrets ?? []).filter((k) => typeof values[k] === "string").map((k) => [k, values[k]]));
  if ((h.withheld ?? []).length) process.stderr.write(`odin env: withheld from you in ${environment}: ${h.withheld.join(", ")}\n`);

  const masked = isAgent(process.env) || !process.stdout.isTTY;
  const child = spawn(o.child[0], o.child.slice(1), {
    env: { ...process.env, ...values },
    stdio: ["inherit", masked ? "pipe" : "inherit", masked ? "pipe" : "inherit"],
  });
  const outputs = [];
  if (masked) {
    for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      const m = maskStream(secrets);
      from.pipe(m).pipe(to, { end: false });
      outputs.push(finished(m));
    }
  }
  // Ctrl-C reaches the child from the terminal already: we only wait for it. A SIGTERM or SIGHUP sent to us is passed on.
  process.on("SIGINT", () => {});
  for (const sig of ["SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill(sig));
  return await new Promise((done) => {
    child.on("error", (e) => {
      process.stderr.write(`odin env: could not start ${o.child[0]}: ${e.code ?? e.message}\n`);
      done(127);
    });
    child.on("close", async (code, signal) => {
      // Let the masked output drain before the exit.
      await Promise.allSettled(outputs);
      if (code !== null) done(code);
      else done(128 + ({ SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 }[signal] ?? 0));
    });
  });
}

/** True when git ignores the file. Not in a repository, or not ignored: false. */
export function gitIgnores(file, run = execFileSync) {
  try {
    run("git", ["check-ignore", "-q", file], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function pullCommand(o, deps) {
  need(o, "project", "repository");
  const file = o.file ?? ".env.local";
  if (!gitIgnores(file)) throw new Error(`${file} is not ignored by git: add it to .gitignore first, so it is never committed`);
  const environment = o.env ?? "development";
  const { body } = await call(o, "GET", `${repoPath(o)}/export?environment=${encodeURIComponent(environment)}`, { ...deps, text: true });
  writeFileSync(file, body, { mode: 0o600 });
  chmodSync(file, 0o600);
  console.log(`Wrote the config values of ${environment} to ${file} (secrets appear as comments only; use odin env run for them).`);
  return 0;
}

async function lsCommand(o, deps) {
  need(o, "project", "repository");
  const { body } = await call(o, "GET", `${repoPath(o)}/variables`, deps);
  console.log(o.json ? JSON.stringify(body, null, 2) : formatList(body));
  return 0;
}

/** The value, from a pipe or typed at a hidden prompt. Never from argv. */
async function readValue(key) {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const parts = [];
    for await (const c of stdin) parts.push(typeof c === "string" ? Buffer.from(c) : c);
    return Buffer.concat(parts).toString("utf8").replace(/\r?\n$/, "");
  }
  process.stderr.write(`Value for ${key} (input hidden): `);
  return await new Promise((done, fail) => {
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const finish = (err) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      process.stderr.write("\n");
      if (err) fail(err);
      else done(value);
    };
    const onData = (s) => {
      for (const ch of s) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") return finish();
        if (ch === "\u0003") return finish(new Error("cancelled"));
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function setCommand(o, deps) {
  const refused = refuseArgvValue(o.args);
  if (refused) throw new Error(refused);
  const key = o.args[0];
  if (!key) throw new Error("name the variable: odin env set KEY");
  need(o, "project", "repository");
  if (o.type && !["secret", "config"].includes(o.type)) throw new Error("--type is secret or config");
  const envs = (o.env ?? "development").split(",").map((s) => s.trim()).filter(Boolean);
  const value = await readValue(key);
  if (!value) throw new Error("no value given: nothing was saved");
  const body = { key, values: Object.fromEntries(envs.map((e) => [e, value])), source: "cli" };
  if (o.type) body.type = o.type;
  if (o.description) body.description = o.description;
  const { body: v } = await call(o, "PUT", `${repoPath(o)}/variables`, { ...deps, body });
  if (o.json) console.log(JSON.stringify({ ...v, values: (v.values ?? []).map((x) => ({ ...x, value: v.type === "secret" ? null : x.value })) }, null, 2));
  else {
    console.log(`Saved ${key} (${v.type ?? body.type ?? "default type"}) in ${envs.join(", ")}.`);
    for (const w of v.warnings ?? []) console.log(`Warning: ${w}`);
  }
  return 0;
}

async function diffCommand(o, deps) {
  need(o, "project", "repository", "env", "env2");
  const { body } = await call(o, "GET", `${repoPath(o)}/variables`, deps);
  const lines = diffEnvs(body, o.env, o.env2);
  if (o.json) console.log(JSON.stringify(lines, null, 2));
  else if (!lines.length) console.log(`Neither ${o.env} nor ${o.env2} holds a variable.`);
  else for (const l of lines) console.log(`${l.key}: ${l.status}`);
  return 0;
}

const COMMANDS = { run: runCommand, pull: pullCommand, ls: lsCommand, set: setCommand, diff: diffCommand };

export async function main(argv = process.argv.slice(2), deps = {}) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    console.error(`odin env: ${e.message}`);
    return 2;
  }
  o.project = o.project ?? process.env.VILIHA_PROJECT;
  const cmd = COMMANDS[o.command];
  if (!cmd) {
    console.error("odin env: run, pull, ls, set or diff");
    return 2;
  }
  try {
    return await cmd(o, deps);
  } catch (e) {
    console.error(`odin env: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // exitCode, not exit(): output still buffered for a pipe is written first.
  main().then((code) => {
    process.exitCode = code;
  });
}
