#!/usr/bin/env node
/**
 * Shorter command output (ODIN-125, ODIN-1047), a feature of the company's ODIN plan: the agent reads what a long command found, not
 * every line that says all is well. Which commands and which lines is not in this plugin (REQ-THIN-CLIENT): for each long output ODIN is
 * asked (GET /v1/gate/shorten), and only while it is on for this person does it give the rules, which are used once and never kept.
 * ODIN says no when the plan does not include it, the company has not turned it on, the person turned it off, they are signed out, or it
 * cannot be asked: the agent then gets the full output. VILIHA_SHORTEN=off stops it on this machine.
 *
 * What it holds to:
 *   - The command and its output never leave this machine. What is sent afterwards is counts: the kind, the characters before and
 *     after, the lines left out.
 *   - The command itself is never changed, so ODIN's gate judges what really runs.
 *   - The full output can be read again: if it cannot be kept, or holds a key, the agent gets the original.
 *   - Any fault, or too little to gain, and the agent gets the original.
 * Claude Code lets a hook replace the output of a command that worked, not of one that failed, so a failed run is read whole.
 * Standard library only.
 */
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { holdsKey } from "../scan/health.mjs";
import { conversationHeader } from "./conversation.mjs";
import { scopeOf, sessionHeader } from "./session.mjs";
import { token } from "./stream.mjs";

/** An output shorter than this is not worth asking about; the server's rules may ask for more. */
const FLOOR = 2000;
/** Full outputs kept: this many, for this long. */
const KEEP = 50;
const KEEP_MS = 24 * 60 * 60 * 1000;
/** How long the question and the counts may each take: the hook has five seconds in all. */
const ASK_MS = 1500;
const TELL_MS = 800;

/** What a command is, one of the rules' kinds, or null when any part of it is something else. */
export function kindOf(command, rules) {
  const re = rules.command;
  const c = String(command ?? "").replace(new RegExp(re.drop, "g"), "").trim();
  if (!c || new RegExp(re.refuse).test(c)) return null;
  let kind = null;
  for (const part of c.split(new RegExp(re.split))) {
    const p = part.trim().replace(new RegExp(re.prefix), "");
    if (!p || new RegExp(re.skip).test(p)) continue;
    const hit = rules.kinds.find((k) => new RegExp(k.command).test(p));
    if (!hit || (kind && kind !== hit)) return null;
    kind = hit;
  }
  return kind;
}

/** A line as a terminal would show it: no colours, and only the last state of a line that was drawn over. A line whose drawn-over part
 *  must always be read keeps all of it. */
function shown(raw, always) {
  // eslint-disable-next-line no-control-regex
  const plain = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r+$/, "");
  const parts = plain.split("\r");
  return parts.slice(0, -1).some((p) => always.test(p)) ? plain : parts.at(-1);
}

/** The middle of each run of lines that differ only in their time left out and counted: the first and the last stay. */
function fold(text, rule, always) {
  const lines = text.split("\n").map((l) => shown(l, always));
  const stamp = new RegExp(rule.stamp);
  const indented = new RegExp(rule.indented);
  // An indented line belongs to the one above it, so it is never folded.
  const key = (l) => {
    const rest = l.replace(stamp, "$1");
    return always.test(l) || !l.trim() || /^\s/.test(l) || indented.test(rest) ? null : rest;
  };
  const out = [];
  let left = 0;
  for (let i = 0; i < lines.length; ) {
    const k = key(lines[i]);
    let j = i + 1;
    while (k !== null && j < lines.length && key(lines[j]) === k) j += 1;
    if (j - i > rule.longer_than) {
      out.push(lines[i], rule.marker.replace("{n}", String(j - i - 2)), lines[j - 1]);
      left += j - i - 2;
    } else {
      out.push(...lines.slice(i, j));
    }
    i = j;
  }
  return { text: out.join("\n"), left };
}

/** The text without the lines the kind's rules name, and how many those were. A line matching `rules.always` is never left out. */
export function shorten(kind, text, rules) {
  if (!text) return { text, left: 0 };
  const always = new RegExp(rules.always, "i");
  if (kind.fold) return fold(text, kind.fold, always);
  const quiet = (kind.quiet ?? []).map((q) => new RegExp(q));
  const block = kind.block;
  const opens = block ? new RegExp(block.after) : null;
  const out = [];
  let left = 0;
  let details = false; // inside an indented block printed under a line that was left out
  let after = false;
  for (const raw of text.split("\n")) {
    const line = shown(raw, always);
    if (after && line.trim() === block.open) details = true;
    after = false;
    if (details) {
      if (always.test(line)) out.push(line);
      else left += 1;
      if (line.trim() === block.close) details = false;
      continue;
    }
    if (!always.test(line) && quiet.some((re) => re.test(line))) {
      left += 1;
      after = opens?.test(line) ?? false;
      continue;
    }
    out.push(line);
  }
  // A block that never closed was not what it looked like.
  return details ? { text, left: 0 } : { text: out.join("\n"), left };
}

export const outputsDir = (env = process.env) => env.VILIHA_OUTPUTS_DIR || join(homedir(), ".config", "viliha", "outputs");

/** Keep the full output, readable only by the person; the file's path. Older and surplus ones go. Throws when it cannot be kept. */
export function keep(id, text, dir, now = Date.now()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${String(id || now).replace(/[^\w-]/g, "").slice(0, 80) || now}.txt`);
  writeFileSync(path, text, { mode: 0o600 });
  const old = readdirSync(dir)
    .filter((f) => f.endsWith(".txt") && join(dir, f) !== path)
    .map((f) => ({ f: join(dir, f), at: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  old.forEach(({ f, at }, i) => {
    if (i >= KEEP - 1 || now - at > KEEP_MS) rmSync(f, { force: true });
  });
  return path;
}

/** Ask or tell ODIN: the answer's body, or null for anything but a 200 in time. Never throws. */
export async function odin(path, body, { env = process.env, session = null, ms = ASK_MS, auth = token(env), fetchImpl = fetch } = {}) {
  if (!auth) return null;
  const api = env.VILIHA_API ?? "https://api.viliha.com";
  try {
    const res = await fetchImpl(`${api.replace(/\/+$/, "")}${path}`, {
      method: body ? "POST" : "GET",
      // The ODIN session says whose company this is (ODIN-686).
      headers: { authorization: `Bearer ${auth}`, ...(body ? { "content-type": "application/json" } : {}), ...conversationHeader(), ...sessionHeader(session) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(ms),
    });
    return res.status === 200 ? await res.json() : null;
  } catch {
    return null;
  }
}

/** The hook's answer for one call, or null to leave the output as it is. */
export async function answer(input, { env = process.env, send = odin } = {}) {
  if (/^(?:off|0|false)$/i.test(env.VILIHA_SHORTEN ?? "")) return null;
  if (input.hook_event_name !== "PostToolUse" || input.tool_name !== "Bash") return null;
  const r = input.tool_response;
  // An output Claude Code saved to a file of its own is only a part here, so the full one could not be kept.
  if (!r || typeof r !== "object" || typeof r.stdout !== "string" || r.interrupted || r.isImage || r.is_error || r.persistedOutputPath) return null;
  const stderr = typeof r.stderr === "string" ? r.stderr : "";
  const before = r.stdout.length + stderr.length;
  if (before < FLOOR) return null;
  const session = scopeOf(input.session_id, env).odin_session;
  const said = await send("/v1/gate/shorten", null, { env, session });
  const rules = said?.on === true && said.rules?.version === 1 ? said.rules : null;
  if (!rules || before < rules.min) return null;
  const kind = kindOf(input.tool_input?.command, rules);
  if (!kind) return null;
  const o = shorten(kind, r.stdout, rules);
  const e = shorten(kind, stderr, rules);
  const left = o.left + e.left;
  if (!left) return null;
  const full = stderr ? `${r.stdout}\n--- stderr ---\n${stderr}` : r.stdout;
  if (holdsKey(full)) return null;
  const dir = outputsDir(env);
  const note = (path) => `\n[ODIN left out ${left} lines that ${kind.note}. Full output: ${path}]`;
  // The gain is judged before anything is written; the path is no longer than this.
  if (o.text.length + e.text.length + note(join(dir, "x".repeat(84))).length > before * rules.worth) return null;
  const stdout = o.text + note(keep(input.tool_use_id, full, dir));
  // Counts only: never the command, the output or where it ran.
  await send("/v1/gate/shorten/saved", { kind: kind.kind, before, after: stdout.length + e.text.length, lines: left }, { env, session, ms: TELL_MS });
  return { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: { ...r, stdout, ...(stderr ? { stderr: e.text } : {}) } } };
}

async function main() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  try {
    const out = await answer(JSON.parse(raw || "{}"));
    if (out) process.stdout.write(JSON.stringify(out));
  } catch {
    // the agent keeps the original output
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
