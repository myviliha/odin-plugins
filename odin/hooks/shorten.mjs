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
 *   - What a file holds is never changed: a search is only rearranged (a repeated path written once), and what a rule cuts is named.
 *   - How much command output there was, so the console can say what share was covered, is kept as numbers only and sent as totals.
 * Claude Code lets a hook replace the output of a command that worked, not of one that failed, so a failed run is read whole.
 * Standard library only.
 */
import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { holdsKey } from "../scan/health.mjs";
import { conversationHeader } from "./conversation.mjs";
import { DEFAULT_AGENT, received, rendered } from "./hook.mjs";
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
  let c = String(command ?? "").replace(new RegExp(re.drop, "g"), "");
  // Quoted words (a search pattern with a | in it) are not the command's own parts.
  if (re.mask) c = c.replace(new RegExp(re.mask, "g"), "Q");
  c = c.trim();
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

/**
 * A search or a listing, rearranged: matches of one file under its name, paths of one folder under its name, each line otherwise as it
 * was. Past `cap` matches in a file the rest are counted and the file named; a line matching `always` is never one of them.
 */
function group(text, rule, always) {
  const hit = new RegExp(rule.hit);
  const path = new RegExp(rule.path);
  const lines = text.split("\n");
  const folder = (l) => (path.test(l) && !hit.test(l) ? l.slice(0, l.replace(/\/$/, "").lastIndexOf("/") + 1) : "");
  const out = [];
  const seen = new Map();
  const cut = new Map();
  let grouped = false;
  for (let i = 0; i < lines.length; ) {
    const m = lines[i].match(hit);
    const dir = m ? "" : folder(lines[i]);
    let j = i + 1;
    if (m) {
      while (j < lines.length && lines[j].match(hit)?.[1] === m[1]) j += 1;
      const kept = [];
      for (const line of lines.slice(i, j)) {
        const n = (seen.get(m[1]) ?? 0) + 1;
        seen.set(m[1], n);
        if (n > rule.cap && !always.test(line.slice(m[1].length))) cut.set(m[1], (cut.get(m[1]) ?? 0) + 1);
        else kept.push(line);
      }
      if (kept.length > 1) {
        out.push(`${m[1]}:`, ...kept.map((l) => `  ${l.slice(m[1].length + 1)}`));
        grouped = true;
      } else out.push(...kept);
    } else if (dir) {
      while (j < lines.length && folder(lines[j]) === dir) j += 1;
      if (j - i > 2) {
        out.push(dir, ...lines.slice(i, j).map((l) => `  ${l.slice(dir.length)}`));
        grouped = true;
      } else out.push(...lines.slice(i, j));
    } else out.push(lines[i]);
    i = j;
  }
  let left = 0;
  for (const [file, n] of cut) {
    out.push(rule.more.replace("{n}", String(n)).replace("{file}", () => file));
    left += n;
  }
  return { text: grouped || left ? out.join("\n") : text, left, grouped };
}

/** The text without the lines the kind's rules name, and how many those were. A line matching `rules.always` is never left out. */
export function shorten(kind, text, rules) {
  if (!text) return { text, left: 0 };
  const always = new RegExp(rules.always, "i");
  if (kind.fold) return fold(text, kind.fold, always);
  if (kind.group) return group(text, kind.group, always);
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

/** The numbers of command output not yet told to ODIN, one file for each ODIN session, beside the kept outputs. */
const tallyOf = (env, session) => join(`${outputsDir(env)}-seen`, `${String(session ?? "none").replace(/[^\w-]/g, "")}.txt`);

/** Note one output's size. A number that cannot be kept is only a number less. */
function count(file, chars) {
  try {
    mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${chars}\n`, { mode: 0o600 });
  } catch {
    // nothing to do
  }
}

/** What was noted, and forget it. */
function drain(file) {
  try {
    const mine = `${file}.${process.pid}`;
    renameSync(file, mine);
    const sizes = readFileSync(mine, "utf8").split("\n").filter(Boolean).map(Number).filter((n) => Number.isSafeInteger(n) && n >= 0);
    rmSync(mine, { force: true });
    return { outputs: sizes.length, chars: sizes.reduce((a, b) => a + b, 0) };
  } catch {
    return { outputs: 0, chars: 0 };
  }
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

/** The shortened output and its counts, or null to leave the output as it is. */
function shortened(action, r, rules, env) {
  const stderr = typeof r.stderr === "string" ? r.stderr : "";
  const before = r.stdout.length + stderr.length;
  if (before < rules.min) return null;
  const kind = kindOf(action.tool_input?.command, rules);
  if (!kind) return null;
  const o = shorten(kind, r.stdout, rules);
  const e = shorten(kind, stderr, rules);
  const left = o.left + e.left;
  if (!left && !o.grouped && !e.grouped) return null;
  const full = stderr ? `${r.stdout}\n--- stderr ---\n${stderr}` : r.stdout;
  if (holdsKey(full)) return null;
  const dir = outputsDir(env);
  const note = (path) => `\n[ODIN ${left ? `left out ${left} lines that ${kind.note}` : kind.group.same}. Full output: ${path}]`;
  // The gain is judged before anything is written; the path is no longer than this.
  if (o.text.length + e.text.length + note(join(dir, "x".repeat(84))).length > before * rules.worth) return null;
  const stdout = o.text + note(keep(action.call, full, dir));
  return {
    saved: { kind: kind.kind, before, after: stdout.length + e.text.length, lines: left },
    output: { stdout, ...(stderr ? { stderr: e.text } : {}) },
  };
}

/** ODIN's verdict on one call's output, or null to leave the output as it is. */
export async function answer(action, { env = process.env, send = odin } = {}) {
  if (/^(?:off|0|false)$/i.test(env.VILIHA_SHORTEN ?? "")) return null;
  if (action?.kind !== "after-action" || action.failed || action.tool !== "command") return null;
  const r = action.response;
  if (!r || typeof r !== "object" || typeof r.stdout !== "string" || r.interrupted || r.isImage || r.is_error) return null;
  const before = r.stdout.length + (typeof r.stderr === "string" ? r.stderr.length : 0);
  const session = scopeOf(action.session, env).odin_session;
  const tally = tallyOf(env, session);
  // An output Claude Code saved to a file of its own is only a part here, so the full one could not be kept.
  if (before < FLOOR || r.persistedOutputPath) {
    count(tally, before);
    return null;
  }
  const said = await send("/v1/gate/shorten", null, { env, session });
  const rules = said?.on === true && said.rules?.version === 1 ? said.rules : null;
  if (!rules) {
    // Off: what was noted while it was off is not part of what it covered. Not reached: keep it for the next time.
    if (said) drain(tally);
    else count(tally, before);
    return null;
  }
  const done = shortened(action, r, rules, env);
  const tell = [];
  // Counts only: never the command, the output or where it ran.
  if (done) tell.push(send("/v1/gate/shorten/saved", done.saved, { env, session, ms: TELL_MS }));
  if (said.seen === true) {
    const seen = drain(tally);
    tell.push(send("/v1/gate/shorten/seen", { outputs: seen.outputs + 1, chars: seen.chars + before, covered: done ? before : 0 }, { env, session, ms: TELL_MS }));
  } else drain(tally);
  await Promise.all(tell);
  return done && { decision: "allow", output: done.output };
}

async function main(agent = DEFAULT_AGENT) {
  const { adapter, action } = (await received(agent)) ?? {};
  try {
    const out = action && rendered(adapter, await answer(action), action);
    if (out) process.stdout.write(out);
  } catch {
    // the agent keeps the original output
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2]);
