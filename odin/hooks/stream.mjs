#!/usr/bin/env node
/**
 * The ODIN plugin's one hook (ODIN-61, D-33): each step of a Claude Code session (its start, a prompt, a tool used, files edited,
 * its end) is sent to ODIN's server as an event. Nothing is written on this machine but a session's own choice of company and project and ODIN's memory of its project (memory.mjs)
 * (below): no cache, no log. It never blocks
 * or breaks the session: two seconds at most, silent, and it always exits 0. Metadata by default: a prompt's text is sent so the
 * server can apply the company's setting, and the server drops it unless the company keeps prompts. Only company work is kept
 * (D-37): each event carries its repository's remote, and the server drops it unless that repository is one of the person's
 * projects (or VILIHA_PROJECT names one); a personal folder is never recorded.
 *   VILIHA_TOKEN    an ODIN API token (else, on macOS, the Keychain item service "viliha", account "token")
 *   VILIHA_API      the server (default https://api.viliha.com)
 *   VILIHA_PROJECT  the project these sessions belong to (optional)
 *   VILIHA_RECORD   "off" pauses recording (the gate still asks)
 * The one thing kept on this machine is what a session chose with odin_switch_company or odin_set_focus (session.mjs, ODIN-551): two
 * ids by session id, sent back so one session's choice never moves another.
 * At a prompt it also asks ODIN who and where the person is (ODIN-197, GET /v1/me/context) and adds that line, the prompt's local time and the
 * instruction to open the reply with them; when ODIN does not answer in time it is this session's last line, read back from the transcript (ODIN-1070). At Stop it tells the person how long the turn took (read from the transcript).
 * Standard library only.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { agentOf } from "./agents/index.mjs";
import { sessionCache } from "./allowed.mjs";
import { conversationHeader } from "./conversation.mjs";
import { DEFAULT_AGENT, received, rendered } from "./hook.mjs";
import { relayed } from "./relay.mjs";
import { folderHashes, machineId } from "./machine.mjs";
import { afterSession } from "./memory.mjs";
import { answered, asking, prune, record, scopeOf, sessionHeader, stamp } from "./session.mjs";
import { answers, listed, shownAtStop } from "./worklist.mjs";
import { lastContextLine, linesBack } from "./transcript.mjs";
import { usageOf } from "./usage.mjs";

/** The event for one action, or null when it is not one this plugin records. */
export function toEvent(action, project = process.env.VILIHA_PROJECT || null, remote = null) {
  if (!action) return null;
  const base = { source: action.agent, session: action.session, project, remote };
  switch (action.kind) {
    case "session-start":
      return { ...base, kind: "session_start", summary: `session started (${action.began ?? "startup"}) in ${basename(action.cwd ?? "")}`, detail: { folder: basename(action.cwd ?? "") } };
    case "prompt": {
      const prompt = String(action.prompt ?? "");
      return { ...base, kind: "prompt", summary: `prompt of ${prompt.length} characters`, text: prompt, detail: { length: prompt.length } };
    }
    case "after-action": {
      // The tool's id and whether it worked link the gate's decision to its outcome (ODIN-436); nothing of the result is sent.
      const tool = String(action.tool_name ?? "tool");
      const file = action.tool_input?.file_path ?? action.tool_input?.notebook_path ?? null;
      const link = { tool_use_id: action.call, ok: action.ok };
      if (action.tool === "edit") return { ...base, kind: "edit", summary: `${tool} ${file ? basename(file) : ""}`.trim(), detail: { tool, file: file ? basename(file) : null, ...link } };
      return { ...base, kind: "tool", summary: tool, detail: { tool, ...link } };
    }
    case "stop": {
      // What the agent concluded (ODIN-340), so the next session continues from it; the server keeps the text only when the company
      // keeps prompts, like a prompt's.
      const said = action.transcript ? lastAnswer(action.transcript, { entry: agentOf(action.agent)?.entry }) : null;
      return { ...base, kind: "finish", summary: "session turn finished", ...(said ? { text: said } : {}), detail: {} };
    }
    default:
      return null;
  }
}

/** The repository's remote, or null outside a repository: how the server tells company work from personal. */
export function remoteOf(cwd) {
  try {
    return execFileSync("git", ["-C", cwd, "remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1000 }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * The token: from the environment, else the macOS Keychain, else ~/.config/viliha/token (where the installer keeps it off macOS);
 * null when there is none (the hook then does nothing).
 */
export function token(
  env = process.env,
  read = () => execFileSync("security", ["find-generic-password", "-s", "viliha", "-a", "token", "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1000 }).trim(),
  file = () => readFileSync(join(homedir(), ".config", "viliha", "token"), "utf8").trim(),
) {
  if (env.VILIHA_TOKEN) return env.VILIHA_TOKEN;
  for (const from of [read, file]) {
    try {
      const t = from();
      if (t) return t;
    } catch {
      // not kept there
    }
  }
  return null;
}

/** The events' body (ODIN-551): the session's chosen company beside them, so a personal token files the work where the session is;
 *  without a choice the server uses the person's default. `lost`: the last prompt's answer never arrived, so ODIN tells it again. */
export function eventsBody(event, company = null, lost = false, usage = []) {
  return { events: [event], ...(company ? { company } : {}), ...(lost ? { lost: true } : {}), ...(usage.length ? { usage } : {}) };
}

/** Send one event; resolves to the HTTP status, or 0 when the server could not be reached in time. Never throws. */
export async function send(event, { api = process.env.VILIHA_API ?? "https://api.viliha.com", auth = token(), fetchImpl = fetch, ms = 2000, company = null, session = null } = {}) {
  if (!event || !auth) return 0;
  const base = api.replace(/\/+$/, "");
  try {
    const res = await fetchImpl(`${base}/v1/events`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${auth}`, ...conversationHeader(), ...sessionHeader(session) }, body: JSON.stringify(eventsBody(event, company)), signal: AbortSignal.timeout(ms) });
    return res.status;
  } catch {
    return 0;
  }
}

/** Send one event and read ODIN's answer: { status, body }, status 0 when the server could not be reached. Never throws. */
export async function sendRead(event, { api = process.env.VILIHA_API ?? "https://api.viliha.com", auth = token(), fetchImpl = fetch, ms = 2000, company = null, session = null, lost = false, usage = [] } = {}) {
  if (!event || !auth) return { status: 0, body: {} };
  const base = api.replace(/\/+$/, "");
  try {
    const res = await fetchImpl(`${base}/v1/events`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${auth}`, ...conversationHeader(), ...sessionHeader(session) }, body: JSON.stringify(eventsBody(event, company, lost, usage)), signal: AbortSignal.timeout(ms) });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: {} };
  }
}

/** One request to ODIN with the conversation's and the session's ids; never throws. */
async function postJson(path, body, { api = process.env.VILIHA_API ?? "https://api.viliha.com", auth, session = null, ms = 2000 }) {
  try {
    const res = await fetch(`${api.replace(/\/+$/, "")}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${auth}`, ...conversationHeader(), ...sessionHeader(session) }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: {} };
  }
}

/** A time as the server writes it in the reply line: `23 Nov 14:03 (UTC+05:30)`, on this machine's clock. */
export function clock(at = new Date()) {
  const off = -at.getTimezoneOffset();
  const pad = (n) => String(Math.trunc(n)).padStart(2, "0");
  const zone = `${off < 0 ? "-" : "+"}${pad(Math.abs(off) / 60)}:${pad(Math.abs(off) % 60)}`;
  const month = at.toLocaleString("en-GB", { month: "short" });
  return { text: `${pad(at.getDate())} ${month} ${pad(at.getHours())}:${pad(at.getMinutes())} (UTC${zone})`, offset: zone };
}

/** How long one ask for the context line may take, when a second is sent beside a slow first, and how long both have together. */
const CONTEXT_MS = 2500;
const CONTEXT_AGAIN_MS = 700;

/** One ask for the context line: `{ line, show, answered }`. `show` is false when ODIN says the conversation already has this line
 *  (ODIN-1062); a server that does not say shows it. `answered` is false only when ODIN could not be reached or was failing. */
async function askContext({ api, auth, fetchImpl, ms, offset, scope, lost }) {
  const base = api.replace(/\/+$/, "");
  try {
    // Where this session is (ODIN-551): its own choice, then its folder; a request that names neither gets the person's default.
    const where = ["company", "project", "focus", "odin_session", "remote", "session", "machine", "folders"].filter((k) => scope[k]).map((k) => `&${k}=${encodeURIComponent(scope[k])}`).join("");
    const res = await fetchImpl(`${base}/v1/me/context?prompt=true${lost ? "&lost=true" : ""}&utc_offset=${encodeURIComponent(offset)}${where}`, { headers: { authorization: `Bearer ${auth}`, ...conversationHeader(), ...sessionHeader(scope.odin_session) }, signal: AbortSignal.timeout(ms) });
    if (!res.ok) return { line: null, answered: !(res.status >= 500) };
    const body = await res.json().catch(() => null);
    return typeof body?.line === "string" && body.line ? { line: body.line, show: body.show !== false, answered: true } : { line: null, answered: true };
  } catch {
    return { line: null, answered: false };
  }
}

/**
 * Who and where for the reply (ODIN-197): `{ line, show, answered }`. A slow or failed first ask is followed by a second on its own
 * connection, and the first answer wins (ODIN-1070). The second is always shown: ODIN may count the line as told by the first, whose
 * answer never came. Never throws.
 */
export async function readContext({ api = process.env.VILIHA_API ?? "https://api.viliha.com", auth = token(), fetchImpl = fetch, ms = CONTEXT_MS, again = CONTEXT_AGAIN_MS, offset = clock().offset, scope = {}, lost = false } = {}) {
  // Signed out is not a slow ODIN: the last line is not used then.
  if (!auth) return { line: null, answered: true };
  const ask = (left) => askContext({ api, auth, fetchImpl, ms: left, offset, scope, lost });
  const first = ask(ms);
  let timer;
  const slow = new Promise((done) => (timer = setTimeout(done, again, null)));
  const early = await Promise.race([first, slow]);
  clearTimeout(timer);
  if (early?.answered) return early;
  const second = ask(Math.max(1, ms - again)).then((a) => (a.line ? { ...a, show: true } : a));
  const won = await Promise.any([first, second].map(async (a) => ((await a).answered ? a : Promise.reject(new Error("no answer"))))).catch(() => null);
  return won ?? { line: null, answered: false };
}

/** The context line as `{ line, show }`, or null when it cannot be had in time. Never throws. */
export async function fetchContext(opts) {
  const { line, show } = await readContext(opts);
  return line ? { line, show } : null;
}

/** What the prompt says of who and where: ODIN's line; when ODIN did not answer in time, this session's last one, said to be so. A
 *  refusal is an answer: the last line is not used then. */
export function replyOf({ line, show = true, answered }, last, sent) {
  return !line && !answered && last ? { line: last, sent, kept: true } : { line, show, sent };
}

/** "1m 12s", "45s" or "2h 3m": how long a turn took. */
export function took(ms) {
  const secs = Math.max(0, Math.round(ms / 1000));
  const [h, m, s] = [Math.floor(secs / 3600), Math.floor((secs % 3600) / 60), secs % 60];
  return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
}

/** A conversation's entries in ODIN's own words, the newest first; `read` gives the whole text instead (the tests). */
function* newestFirst(path, { entry = agentOf(DEFAULT_AGENT).entry, read } = {}) {
  for (const line of read ? read(path).split("\n").filter((l) => l.trim()).reverse() : linesBack(path)) {
    const e = entry(JSON.parse(line));
    if (e) yield e;
  }
}

/** When the person's last prompt was sent, read from the session transcript (read only: nothing is kept here); null if unreadable. */
export function turnStart(transcriptPath, opts) {
  try {
    for (const e of newestFirst(transcriptPath, opts)) if (e.who === "person" && e.at) return new Date(e.at);
  } catch {
    // no transcript to read
  }
  return null;
}

/** The agent's last answer in the session transcript, at most 2,000 characters (read only); null if unreadable (ODIN-340). */
export function lastAnswer(transcriptPath, { max = 2000, ...opts } = {}) {
  try {
    for (const e of newestFirst(transcriptPath, opts)) if (e.who === "agent" && e.text.trim()) return e.text.trim().slice(0, max);
  } catch {
    // no transcript to read
  }
  return null;
}

/** What the person is told when a turn ends: how long it took, shown beside the reply. Null when it cannot be told. */
export function stopOut(started, now = new Date()) {
  if (!(started instanceof Date) || Number.isNaN(started.getTime())) return null;
  return `ODIN · took ${took(now - started)}`;
}

/** ODIN's routing question (D-76) for the agent to ask the person, as the prompt hook's added context; null when there is none. */
export function askOut(body, reply = null) {
  const ask = body?.ask;
  const parts = [];
  // Who and where, and when this prompt was sent (ODIN-197). The time a turn took is measured and shown by the Stop hook, so the agent
  // is told not to work it out: it ran commands for it and still wrote a wrong time (ODIN-1009). All of it once, and again only when
  // the line changed (ODIN-1062): the server decides.
  if (reply && reply.show !== false) {
    const sent = `Prompt sent ${reply.sent}.`;
    const close = "do not write when you finished or how long it took, and run nothing to find out: ODIN shows the measured time when the turn ends.";
    const kept = reply.kept ? " ODIN did not answer in time, so the line is this session's last one." : "";
    parts.push(reply.line ? `ODIN context: ${reply.line}\n${sent}${kept} Open your reply with the ODIN context line exactly as given; ${close}` : `${sent} ODIN could not be reached for the context line; ${close}`);
  }
  // What to do through ODIN on this prompt, without the person having to mention it (ODIN-240); the server leaves it out while paused.
  if (typeof body?.lead === "string" && body.lead) parts.push(body.lead);
  if (ask?.question && ask?.id) parts.push(`ODIN asks the person, before you go on: ${ask.question} Ask them in one short line, then call odin_route_answer with id ${ask.id} and the project they choose (or personal if it is not company work).`);
  // Another company's work was kept out (security fix 2026-11-21): the agent asks the person whose work it is.
  if (typeof body?.foreign?.say === "string" && body.foreign.say) parts.push(body.foreign.say);
  // Why the events were not filed, in the server's words (ODIN-686: no ODIN session, or another company than the session's).
  if (typeof body?.say === "string" && body.say) parts.push(body.say);
  // What colleagues noted or handed over since this person's last turn (ODIN-137).
  if (typeof body?.updates === "string" && body.updates) parts.push(body.updates);
  return parts.length ? parts.join("\n\n") : null;
}

/**
 * Whether this turn changed the work without keeping the working state (ODIN-343): it edited files or committed, pushed, merged or
 * released, and never called odin_update_working_state. Read from the transcript since the person's last prompt (read only).
 */
const WORK = /\bgit\s+(commit|push|merge)\b|\bglab\s+mr\s+(create|merge)\b|\bgh\s+pr\s+(create|merge)\b/;
/** A command that commits, pushes, merges or opens a merge request. */
const movesWork = (c) => c?.tool === "command" && WORK.test(String(c.tool_input?.command ?? ""));

/** What this turn did since the person's last prompt: whether it changed the work, and whether it kept the working state. */
function turnWork(transcriptPath, opts) {
  let changed = false;
  let kept = false;
  let edits = 0;
  for (const e of newestFirst(transcriptPath, opts)) {
    if (e.who === "person") break;
    for (const c of e.calls) {
      if (c.tool_name.endsWith("odin_update_working_state")) kept = true;
      if (c.tool === "edit") {
        changed = true;
        edits += 1;
      }
      if (movesWork(c)) changed = true;
    }
  }
  return { changed, kept, edits };
}

export function stateOwed(transcriptPath, opts) {
  try {
    const { changed, kept } = turnWork(transcriptPath, opts);
    return changed && !kept;
  } catch {
    return false;
  }
}

/**
 * Right after the turn's first file edit, or a commit, push, merge or merge request, while the agent is still working, remind it to keep the working state: said here,
 * in the turn, it is a line of context; left to the Stop hook it ends the turn with "Stop hook reported a problem" (Suman 2026-12-16).
 */
export function workOut(action, kept, edits = 1) {
  if (action?.kind !== "after-action" || action.failed || kept) return null;
  // ODIN-990: an edit is said once, at the first; a later one would repeat the same line.
  if (!(action.tool === "edit" && edits <= 1) && !movesWork(action)) return null;
  return "ODIN: that changed the work. Call odin_update_working_state now with the sections that moved (in_flight, decided, waiting, next_step, how_to, avoid), so the next session in any agent continues without rethinking; then carry on.";
}

/** Why the turn may not end yet, when the working state is owed: it continues once, to update it (never twice in a row). */
export function stateOut(owed, again) {
  if (!owed || again) return null;
  return "ODIN: this turn changed the work. Before finishing, call odin_update_working_state with the sections that moved (in_flight, decided, waiting, next_step, how_to, avoid), so the next session in any agent continues without rethinking. Then finish.";
}

/**
 * Before a conversation is compacted (ODIN-1031): ODIN writes where the work stands into the session's journal, and what this prints is
 * what Claude Code tells the summary to keep. Nothing of the conversation is sent, only its id and project. It never holds the
 * compaction up: when ODIN does not answer, the summary is told to keep the work itself and to say so to the person. A helper agent's
 * own compaction changes nothing of the session: its summary keeps the task its lead gave it.
 */
export const HELPER_KEEPS = "This is a helper agent's conversation: keep in the summary, word for word, the whole task it was given, its limits, and what it must hand back; then what is done and what is left.";
export const NOT_SAVED = "ODIN could not save where the work stands before this compaction. Keep in the summary: the goal, the work in progress, what was decided, the person's requests and corrections in their own words, what was checked, what waits for the person, and the next step. Tell the person in one line that ODIN did not save the state. Never write a credential in it.";
export async function compactOut(action, { session, project = null, send }) {
  if (action.helper) return HELPER_KEEPS;
  if (!session) return null;
  const r = await send("/v1/gate/compaction", { session: action.session, project });
  if (r.status !== 200) return NOT_SAVED;
  return typeof r.body?.say === "string" && r.body.say ? r.body.say : null;
}

/**
 * The hook's own budget (ODIN-905): Claude Code kills a hook that runs past its limit (5 seconds, 10 for the prompt) and shows "hook
 * failed, ended without an exit code". The steps can add to more than that on a busy machine or while ODIN deploys (git, the Keychain,
 * the relay, then a direct send), so the hook stops itself first: at the prompt it answers with what it has (the time, and that ODIN
 * could not be reached), and it always exits 0.
 */
export const BUDGET_MS = 3500;
let written = false;
let late = null;
export function write(text, out = (t) => process.stdout.write(t)) {
  if (written || !text) return false;
  written = true;
  out(text);
  return true;
}
/** What the prompt hears if the budget runs out before ODIN answers. */
export function lateOut(sent, last = null) {
  return askOut({}, replyOf({ line: null, answered: false }, last, sent));
}
export function deadline(ms = BUDGET_MS, end = () => (write(late), process.exit(0))) {
  const t = setTimeout(end, ms);
  t.unref?.();
  return t;
}

async function main(agent = DEFAULT_AGENT) {
  const got = await received(agent);
  if (!got) return;
  const { adapter, action } = got;
  const { entry } = adapter;
  const recording = process.env.VILIHA_RECORD !== "off";
  const [prompt, stop] = [action.kind === "prompt", action.kind === "stop"];
  const text = (verdict) => rendered(adapter, verdict, action);
  const tell = (context) => (context ? text({ decision: "allow", context }) : null);
  const conversation = conversationHeader()["Odin-Conversation"];
  if (action.kind === "before-compaction") {
    if (!recording) return;
    const { odin_session: session, project } = scopeOf(action.session);
    if (session && !action.helper) late = tell(NOT_SAVED);
    write(tell(await compactOut(action, { session, project: project ?? process.env.VILIHA_PROJECT ?? null, send: (path, body) => postJson(path, body, { auth: token(), session }) })));
    return;
  }
  if (prompt) stamp(action.session, conversation);
  // A failed action is asked about again, so ODIN can see an agent that repeats it (ODIN-747).
  if (action.kind === "after-action" && !action.ok) sessionCache(action.session).drop(action.tool_name, action.tool_input);
  // The time a turn took, said to the person when it ends: told even when recording is off, since nothing is sent for it.
  const done = stop && action.transcript ? stopOut(turnStart(action.transcript, { entry })) : null;
  // The working state is kept before a turn that changed the work ends (ODIN-343), unless recording is off.
  const hold = stateOut(stop && recording && action.transcript ? stateOwed(action.transcript, { entry }) : false, action.again);
  let remind = null;
  if (recording && action.kind === "after-action" && action.transcript) {
    try {
      const turn = turnWork(action.transcript, { entry });
      remind = workOut(action, turn.kept, turn.edits);
    } catch {
      remind = null;
    }
  }
  // A list of work waiting for the person's yes is the last thing they read of the turn (ODIN-1061), so not while the turn goes on.
  listed(action);
  const shown = stop && !hold ? shownAtStop(action.session, { heard: recording }) : null;
  const notice = [done, shown].filter(Boolean).join("\n") || undefined;
  if (hold) write(text({ decision: "deny", reason: hold, notice }));
  else if (notice || remind) write(text({ decision: "allow", notice, context: remind ?? undefined }));
  const now = clock();
  // This session's last line, for when ODIN does not answer in time (ODIN-1070): read before anything that can be slow.
  const last = prompt ? lastContextLine(action.transcript, scopeOf(action.session).odin_session, now.text, entry) : null;
  if (prompt) late = tell(lateOut(now.text, last));
  // The token is read once (the Keychain can take a second each time).
  const auth = token();
  // What this session chose is kept before anything is asked, so the very next prompt and tool call carry it (ODIN-551).
  const chosen = record(action, { conversation });
  if (action.kind === "session-start") prune();
  const remote = remoteOf(action.cwd ?? process.cwd());
  // The machine and the hashes of the folder and its parents (never a path): a folder the person linked to a project on this machine
  // is found from them (folder links per machine).
  const folders = folderHashes(action.cwd ?? process.cwd()).join(",");
  const scope = { ...scopeOf(action.session), session: action.session, remote, machine: folders ? machineId() : null, folders };
  // Whether the last prompt's answer never arrived (the hook ran out of time, ODIN was away): what it said is then told again.
  const lost = prompt && Boolean(auth) && asking(action.session);
  // What the replies since the last action used (ODIN-747): the model's name and numbers only.
  const usage = usageOf(action, adapter, { recording });
  if (!recording) {
    // Recording paused: the prompt still hears who and where it is.
    const here = prompt ? await readContext({ auth, offset: now.offset, scope, lost }) : null;
    if (prompt) write(tell(askOut({}, replyOf(here, last, now.text))));
    if (here?.line) answered(action.session);
    return;
  }
  const event = toEvent(action, process.env.VILIHA_PROJECT || null, remote);
  if (!event) return;
  // Which list the person was shown before this prompt: ODIN alone decides whether the prompt is a yes to it.
  const list = answers(action);
  if (list) event.detail.work_list = list;
  // The conversation just entered an ODIN session: its project's memory is kept beside the event being sent (ODIN-1020).
  const remembered = chosen?.odin_session
    ? afterSession(chosen, action.transcript, (session) => {
        const body = { project: process.env.VILIHA_PROJECT || null, remote, machine: scope.machine, folders: folders ? folders.split(",") : [] };
        const conversation = conversationHeader()["Odin-Conversation"];
        return relayed("/v1/gate/session", body, { auth, wait: true, ms: 2000, conversation, session, direct: () => postJson("/v1/gate/session", body, { auth, session }) });
      }).catch(() => null)
    : null;
  // Only the prompt's answer is read (ODIN's routing question, colleagues' updates); every other event is handed to the relay,
  // which sends it after this hook has returned, so the session never waits for it (research/LOCAL-EDGE-2026-11-21.md).
  // The reply line is asked for beside the event, so the prompt waits for neither twice.
  const [{ status, body }, here] = await Promise.all([relayed("/v1/events", eventsBody(event, scope.company, lost, usage), { auth, wait: prompt, ms: 2000, conversation: conversationHeader()["Odin-Conversation"], session: scope.odin_session, direct: () => sendRead(event, { auth, company: scope.company, session: scope.odin_session, lost, usage }) }), prompt ? readContext({ auth, offset: now.offset, scope, lost }) : null]);
  write(tell((prompt ? askOut(body, replyOf(here, last, now.text)) : null) ?? (await remembered)));
  if (prompt && here?.line && status >= 200 && status < 300) answered(action.session);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  deadline();
  main(process.argv[2]).finally(() => process.exit(0));
}
