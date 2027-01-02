#!/usr/bin/env node
/**
 * The ODIN plugin's gate (ODIN-35, D-27): no rule and no record on this machine. Before each tool call it asks ODIN's server
 * "may I?" and acts on the answer; when a session starts it loads the project's context from the server. The project is found from
 * the repository's remote (or VILIHA_PROJECT). What is sent: the tool's name, the command or the file path, never a file's content.
 *   PreToolUse    POST /v1/gate: deny or ask with the server's reason; allow says nothing, so Claude Code's own permissions apply,
 *                 except an allow with a reason (a colleague changing the same file, ODIN-469), which reaches the agent as context
 *   SessionStart  POST /v1/gate/session: the project's context for the session
 * When the server cannot be reached the call goes ahead and the person is told the gate did not check it; a repository that is no
 * project of theirs, or no token, and the plugin stays out of the way. The one exception is the company's kill switch (ODIN-540):
 * once the server has said the company's agents are stopped, the hook keeps a small latch file (latch.mjs: the reason and when,
 * never a secret) and refuses every call that acts until a fresh answer from the server says they run again, even if the server
 * cannot be reached. A company can also choose that calls that act are refused whenever ODIN cannot be asked (ODIN-1016), which is kept
 * in the same file. At a session's start ODIN's memory of the project is kept in the person's own Claude Code memory (memory.mjs, ODIN-1020). Nothing else is written on this machine, and this file writes nothing itself. Standard library only.
 * This core knows no agent: an adapter (agents/) turns the agent's own format into an action and ODIN's verdict back (ODIN-1076).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { agentOf } from "./agents/index.mjs";
import { printed, within } from "./agents/port.mjs";
import { DEFAULT_AGENT, received } from "./hook.mjs";
import { testChange } from "./loosened.mjs";
import { testSigns } from "./testguard.mjs";
import { COMMITS, handRolled, markers, stagedDiff } from "./standard.mjs";
import { folderHashes, hostName, machineId } from "./machine.mjs";
import { binding, fileLatch, record, recordChoice, refuses } from "./latch.mjs";
import { sessionCache } from "./allowed.mjs";
import { relayed } from "./relay.mjs";
import { carriedOn } from "./carry.mjs";
import { scopeOf, sessionHeader, write } from "./session.mjs";
import { token } from "./stream.mjs";
import { algorithmSigns } from "./algorithms.mjs";
import { newFunctions } from "./adds.mjs";
import { conversationHeader } from "./conversation.mjs";
import { forget, startText } from "./memory.mjs";
import { modelNow } from "./transcript.mjs";

/** The tool input the gate needs: what runs and where, without content (an edit's text, a file's body). */
export function slim(input = {}, tool = "") {
  const keep = ["command", "file_path", "notebook_path", "path", "url"];
  const out = Object.fromEntries(Object.entries(input).filter(([k, v]) => keep.includes(k) && typeof v === "string"));
  // ODIN-930: a standard review's result (which diff, whose role, its findings or the person's words), so ODIN can keep its author
  // from reviewing it and ask the person before an acceptance. Never a file.
  if (REVIEWS.test(tool)) for (const k of ["change", "role", "words"]) if (typeof input[k] === "string") out[k] = input[k].slice(0, PROMPT_SENT);
  // ODIN-930: a sub-agent's task (its description and the start of its prompt, the lead's own words, never a file) so ODIN can brief it.
  if (SPAWNS.has(tool)) {
    if (typeof input.description === "string") out.description = input.description.slice(0, 200);
    if (typeof input.prompt === "string") out.prompt = input.prompt.slice(0, PROMPT_SENT);
  }
  return out;
}

const REVIEWS = /odin_review_change$/;

/** The tools that start a sub-agent (ODIN-930), and how much of its prompt is sent. */
export const SPAWNS = new Set(["Agent", "Task"]);
export const PROMPT_SENT = 2000;

/** A test edit that loosens its assertions (ODIN-538), judged here because the code stays on this machine: only the kinds go to the
 *  server (`{ test_change: "swapped-for-weaker" }`), which holds the edit under its `loosened-test` rule level. */
export function changed(input, read, exists = existsSync) {
  const kinds = testChange(input.tool_name, input.tool_input ?? {}, read);
  // ODIN-517: the first file written into a folder that does not exist yet, so the gate can ask before a new service is scaffolded.
  const file = input.tool_name === "Write" ? input.tool_input?.file_path : null;
  const fresh = typeof file === "string" && file && !exists(dirname(file));
  // ODIN-930: a role the edit writes by hand, for ODIN to hold where the design system ships the component.
  const roles = handRolled(input.tool_name, input.tool_input ?? {}, read);
  // ODIN-1066: the names of the clear signs of an algorithm in the new code; the code itself is never sent.
  const signs = algorithmSigns(input.tool_name, input.tool_input ?? {});
  // ODIN-776: a test skipped, run alone or removed, or an expected value changed: its name only.
  const weak = testSigns(input.tool_name, input.tool_input ?? {}, read);
  // ODIN-1143: the names of the functions it adds, so ODIN can name existing ones that may already do it.
  const adds = newFunctions(input.tool_name, input.tool_input ?? {}, read);
  return { ...(kinds ? { test_change: kinds } : {}), ...(weak ? { test_signs: weak } : {}), ...(roles ? { hand_rolled: roles } : {}), ...(signs ? { algorithm_signs: signs } : {}), ...(adds ? { new_functions: adds } : {}), ...(fresh ? { new_folder: true } : {}) };
}

const git = (cwd, args) => {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1000 }).trim() || null;
  } catch {
    return null;
  }
};

/** Like `git`, but empty output is "" (a command that worked and found nothing) and only a failure is null, and nothing is trimmed. */
const gitRaw = (cwd, args) => {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000, maxBuffer: 8 * 1024 * 1024 });
  } catch {
    return null;
  }
};

/** The commit and its count as ODIN takes them; nothing when git gave none (a folder with no commit yet). */
const commit = (head, count) => ({ ...(/^[0-9a-f]{7,64}$/.test(head ?? "") ? { head } : {}), ...(/^\d+$/.test(count ?? "") ? { commits: Number(count) } : {}) });

/** Where the session runs: the repository's remote, root and branch (the ticket it names goes on the presence ODIN records, ODIN-469),
 *  the commit it is at and how many commits it has (ODIN-1003: whether a branch's last test still holds), and the machine's home and
 *  temporary folders. */
export function where(cwd, run = git) {
  return { remote: run(cwd, ["remote", "get-url", "origin"]), root: run(cwd, ["rev-parse", "--show-toplevel"]), branch: run(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]), ...commit(run(cwd, ["rev-parse", "HEAD"]), run(cwd, ["rev-list", "--count", "HEAD"])), home: homedir(), tmp: tmpdir() };
}

/** A shell command that pushes, or commits (earned autonomy, ODIN-541): the files it ships or commits are sent so ODIN can tell what kind
 *  of work it is. They are evidence for the record and for a commit that names no ticket; ODIN never lets a push through on them. */
const PUSHES = /(?:^|[;&|]\s*|&&\s*)git\s+(?:-[Cc]\s+\S+\s+)*push\b/;
/** The most changed files sent with a push. A longer list is cut, and ODIN then never lifts it (it cannot tell what it is). */
export const MAX_PATHS = 500;

/**
 * The files a push would send, from the repository's own history: those changed between the branch's upstream (else origin's
 * default branch) and HEAD, at most MAX_PATHS. Only a path, never content. Null when it cannot be told or is cut short: ODIN then
 * treats the push as work it cannot classify and asks a person, so a missing list never lets anything through.
 */
export function changedFiles(cwd, run = git) {
  const base = run(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]) ?? run(cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (!base) return null;
  return listed(run(cwd, ["diff", "--raw", "-z", "--no-renames", `${base}...HEAD`]));
}

/**
 * The paths of `git diff --raw -z` output (`:old new sha sha status NUL path NUL`): an array (empty when there are none), or null when
 * the output is not that or any change touches a symbolic link (mode 120000) or a submodule (160000): a link or a submodule can hide
 * what a path holds, so ODIN is then sent nothing and proves no kind.
 */
function parse(out) {
  if (out === null || out === undefined) return null;
  const parts = out.split("\0");
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = parts[i].match(/^:(\d{6}) (\d{6}) /);
    if (!m || m[1] === "120000" || m[2] === "120000" || m[1] === "160000" || m[2] === "160000") return null;
    files.push(parts[i + 1]);
  }
  return files;
}

/** One diff's paths, or null when there are none, too many, or it cannot be trusted (see `parse`). */
export function listed(out) {
  const files = parse(out);
  return files && files.length > 0 && files.length <= MAX_PATHS ? files : null;
}

/**
 * The files a commit might record: the union of every tracked change since HEAD (the working tree, which is what `-a` records) and
 * what is staged (the index, which is what a plain commit records; a file staged and then restored in the working tree is in the
 * index only), de-duplicated, renames as a deletion and an addition. Whatever the line says, the list never shows fewer files than the
 * commit takes. At most MAX_PATHS; null when either diff cannot be read or is untrustworthy, the union is empty or is cut short, or
 * a change touches a link or a submodule.
 */
export function stagedFiles(cwd, run = gitRaw) {
  const tree = parse(run(cwd, ["diff", "--raw", "-z", "--no-renames", "HEAD"]));
  const index = parse(run(cwd, ["diff", "--cached", "--raw", "-z", "--no-renames"]));
  if (!tree || !index) return null;
  const files = [...new Set([...tree, ...index])];
  return files.length > 0 && files.length <= MAX_PATHS ? files : null;
}

/**
 * The folder a tool call acts in: the file's own folder (or its nearest existing parent, for a new file), the folder a command
 * starts with `cd` into, else the session's. A session started above the repositories is checked like one started inside them.
 */
export function placeOf(input, exists = existsSync) {
  const cwd = input.cwd ?? process.cwd();
  const t = input.tool_input ?? {};
  let dir = cwd;
  const file = t.file_path ?? t.notebook_path;
  if (typeof file === "string" && file) dir = dirname(resolve(cwd, file));
  else if (typeof t.command === "string") {
    const cd = t.command.match(/^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:&&|;)/);
    if (cd) dir = resolve(cwd, (cd[1] ?? cd[2] ?? cd[3]).replace(/^~(?=\/|$)/, homedir()));
    const at = t.command.match(/\bgit\s+-C\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/);
    if (at) dir = resolve(dir, (at[1] ?? at[2] ?? at[3]).replace(/^~(?=\/|$)/, homedir()));
  }
  while (!exists(dir) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

/**
 * The repositories in a folder's subfolders, two levels down at most (ODIN-338): a session started in a folder that is not a
 * repository (such as ~/Documents/projects) still finds its company and project from the repositories it holds. Only their remotes
 * are read; at most 40, hidden folders and node_modules skipped.
 */
export function remotesBelow(cwd, run = git, list = (d) => readdirSync(d, { withFileTypes: true }), max = 40) {
  const found = [];
  const walk = (dir, depth) => {
    if (found.length >= max || depth > 2) return;
    let entries = [];
    try {
      entries = list(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (found.length >= max) return;
      if (!e.isDirectory() || e.name.startsWith(".") || e.name === "node_modules") continue;
      const sub = join(dir, e.name);
      if (existsSync(join(sub, ".git"))) {
        const r = run(sub, ["remote", "get-url", "origin"]);
        if (r && !found.includes(r)) found.push(r);
      } else walk(sub, depth + 1);
    }
  };
  walk(cwd, 1);
  return found;
}

/** This plugin's version, from its manifest beside the hooks (ODIN-350); null if unreadable. */
export function pluginVersion() {
  try {
    return JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".claude-plugin", "plugin.json"), "utf8")).version ?? null;
  } catch {
    return null;
  }
}

/** POST to the server: `{ status, body }`, status 0 when it could not be reached in time. Never throws. */
export async function post(path, body, { api = process.env.VILIHA_API ?? "https://api.viliha.com", auth = token(), fetchImpl = fetch, ms = 3000, session = null } = {}) {
  try {
    // The conversation's id, as the MCP calls and the context call send it: the server keeps "which folder is this conversation in" under it
    // (folder links), so a session start without it never tells ODIN where the conversation is. The ODIN session beside it (ODIN-686).
    const res = await fetchImpl(`${api.replace(/\/+$/, "")}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${auth}`, ...conversationHeader(), ...sessionHeader(session) }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: {} };
  }
}

/** Tools that only read files on this machine (ODIN-521). The server allows them whatever they touch (its `decide` has no rule for
 *  them), so asking it cost about half a second a call for an answer that was always "allow": Albert's benchmark found bug fixes 2 to 4
 *  times slower with the gate on. They are not sent; a test on the server keeps its side in step. */
export const LOCAL_READS = new Set(["Read", "Glob", "Grep"]);

/** Tools that only read or plan, and so go on while the company's agents are stopped (ODIN-540); the server's list, kept in step by a test. */
export const READS_WHILE_STOPPED = new Set(["Read", "Glob", "Grep", "LS", "WebSearch", "TodoWrite", "ToolSearch"]);
const READ_WORDS = new Set(["get", "list", "search", "read", "fetch", "view", "query", "find", "describe", "lookup", "show", "count", "browse", "retrieve"]);
const WRITE_WORDS = new Set([
  "send", "post", "create", "update", "delete", "remove", "add", "comment", "transition", "publish", "upload", "write", "set", "put", "patch", "edit", "move",
  "assign", "merge", "close", "reopen", "reply", "share", "invite", "archive", "run", "execute", "exec", "trigger", "deploy", "approve", "reject", "submit",
  "sync", "push", "link", "unlink", "resume", "upsert", "insert", "start", "stop", "cancel", "restore", "import", "export", "rename", "transfer", "grant", "revoke",
  "react", "forward", "schedule", "book", "pay", "order", "email", "message", "notify", "draft", "save", "store", "install", "invoke", "call", "subscribe",
]);
const OURS = /^mcp__(?:odin|ODIN|claude_ai_ODIN|odin-hosted|viliha|plugin_odin_\w+|plugin_viliha_\w+)__/;

/** The words of a tool's own name, lower case: split at `_`, `-`, `.` and a lower-to-upper change. */
export function nameWords(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
}

/** Whether a tool call acts (ODIN-540): it changes, runs, sends or publishes. The same answer as the server's `odin_gate::acts`, for
 *  when the server cannot be asked: anything not known to only read acts. */
export function acts(tool) {
  if (READS_WHILE_STOPPED.has(tool)) return false;
  const parts = tool.split("__");
  if (parts[0] !== "mcp" || parts.length < 3) return true;
  const words = nameWords(parts.slice(2).join("__"));
  if (OURS.test(tool)) return words.some((w) => WRITE_WORDS.has(w));
  return !(words.some((w) => READ_WORDS.has(w)) && !words.some((w) => WRITE_WORDS.has(w)));
}

const deny = (reason) => ({ decision: "deny", reason });
const tell = (notice) => ({ decision: "allow", notice });

/** What the hook says when the server cannot be asked while the company's agents are stopped: the last reason it gave. */
export function stillStopped(latch) {
  const say = latch.say || "Every AI agent of your company is stopped by an administrator.";
  const since = latch.since ? ` (told at ${latch.since})` : "";
  return `ODIN gate: refused. ${say}${since}\nODIN cannot be reached to say they run again, so this stays refused until it answers that they do. Reading goes on.`;
}

/** What the hook says when ODIN gives no decision and the company chose to refuse what acts then (ODIN-1016): why, and what to do. */
export function notChecked(status, project = null) {
  const [why, fix] =
    status === 0
      ? ["ODIN cannot be reached", "Check the connection, then try again."]
      : status === 404
        ? [`ODIN was reached and found no project${project ? ` "${project}"` : " for this folder"} that the person is assigned to`, "Name one of the person's projects (odin_projects), or have an administrator assign them."]
      : status === 401
        ? ["this machine's ODIN sign-in has expired or was revoked", "The person signs in again with /odin:login."]
        : status === 429
          ? ["ODIN's rate limit was reached", "Wait a minute, then try again."]
          : [`ODIN answered with an error (${status})`, "Try again in a moment."];
  return `ODIN gate: refused. ${why}, and your company chose that agents change, run and send nothing that ODIN has not checked. Reading goes on. ${fix} Do not work around it; an administrator changes this in the ODIN console (Policy, Guard Rails, Agents).`;
}

/** The session folder's own name (its last part, never the path), so ODIN can match a folder that has no repository to a project by its
 *  name and ask the person to confirm. Nothing for the home or temporary folder, or the root: those say nothing about a project. */
export function folderName(dir, at = {}) {
  if (typeof dir !== "string" || !dir || dir === at.home || dir === at.tmp || dirname(dir) === dir) return null;
  const name = basename(dir);
  return name && name.length <= 120 ? name : null;
}

/** ODIN's verdict on one action (agents/port.mjs), or null when there is nothing to say. */
export async function check(action, { env = process.env, place = where, send = post, latch = fileLatch(), files = changedFiles, staged = stagedFiles, diff = (dir, command) => stagedDiff(dir, command, gitRaw), cache = NO_CACHE, conversation = conversationHeader()["Odin-Conversation"] } = {}) {
  const project = env.VILIHA_PROJECT || null;
  const at = place(placeOf(action));
  if (action.kind === "session-start") {
    // ODIN-1030: the same conversation under a new id asks for its ODIN session, before anything can say that it has none.
    const moved = carriedOn(action, conversation);
    const own = moved ? { ...moved.choice, company: null } : scopeOf(action.session);
    // Started above the repositories: send theirs, so the session starts in their company and project (ODIN-338).
    const remotes = at.remote || own.project || project ? [] : remotesBelow(placeOf(action));
    const r = await send("/v1/gate/session", { project: own.project ?? project, company: own.company ?? null, remote: at.remote, remotes, plugin: pluginVersion(), folder: folderName(action.cwd ?? process.cwd(), at), machine: machineId(env), host: hostName(), folders: folderHashes(action.cwd ?? process.cwd(), { home: at.home, tmp: at.tmp }), timezone: machineTimezone(env), began: action.began, ...(moved ? { continues: moved.from } : {}) }, own.odin_session);
    // ODIN alone decides: a session resumed elsewhere since is not this conversation's any more. With no answer nothing is changed.
    if (moved && r.status === 200) write(action.session, { ...moved.choice, conversation, ...(r.body.carried === false ? { odin_session: null } : {}) });
    if (r.status !== 200) {
      // The person's sign-in no longer holds: what ODIN kept for them here goes (ODIN-1020).
      if (r.status === 401 || r.status === 403) forget(action.transcript);
      const stopped = binding(latch.read());
      if (stopped) return tell(`ODIN could not be reached, and your company's agents were stopped when it last answered: ${stopped.say || "an administrator stopped them"} Their actions stay refused until ODIN says they run again.`);
      if (refuses(latch.read())) return tell(notChecked(r.status, own.project ?? project));
      return r.status === 0 ? tell("ODIN could not be reached: this session starts without the project's context, and the gate cannot check its actions.") : null;
    }
    // Setup not finished (ODIN-136): the person sees it too, at every session's start until it is done or snoozed.
    const notice = r.body.notice?.say;
    return { decision: "allow", ...(notice ? { notice } : {}), context: startText(r.body, action.transcript, env) };
  }
  if (action.kind !== "before-action") return null;
  if (LOCAL_READS.has(action.tool_name)) return null;
  // The company and project this session chose for itself (ODIN-551), then VILIHA_PROJECT (a machine-wide default), then its folder's.
  const own = scopeOf(action.session);
  // The files a push would ship, or a commit would record (ODIN-541): what decides the kind of work for earned autonomy.
  const command = action.tool === "command" && typeof action.tool_input?.command === "string" ? action.tool_input.command : "";
  const pushes = PUSHES.test(command);
  const commits = !pushes && COMMITS.test(command);
  const paths = pushes ? files(placeOf(action)) : commits ? staged(placeOf(action)) : null;
  // ODIN-930: the staged diff a commit would record (also when the same line pushes it), and what tells the repository's kind.
  const committed = COMMITS.test(command) ? diff(placeOf(action), command) : null;
  // ODIN-518: the same edit target or command the server allowed plainly a moment ago in this session goes ahead without asking again;
  // never a push or a commit, never while the company's agents are stopped (allowed.mjs).
  // Never for what the machine itself flagged (a loosened test, ODIN-538; a new folder, ODIN-517): the server judges each of those.
  // The key carries the scope, so an allow in one company, project or ODIN session is never reused in another.
  const flagged = changed(action);
  // A helper agent's call of an ODIN tool is always named to ODIN, so what it is told is kept apart from its lead's (ODIN-1063).
  const helper = Boolean(action.helper) && /^mcp__.*__odin_\w+$/.test(String(action.tool_name));
  const cacheable = !helper && !pushes && !commits && !committed && !SPAWNS.has(action.tool_name) && !REVIEWS.test(action.tool_name) && Object.keys(flagged).length === 0;
  const scope = JSON.stringify([own.company ?? null, own.project ?? project, own.odin_session ?? null, at.remote ?? null, action.helper, at.branch ?? null]);
  const cached = { ...(action.tool_input ?? {}), "odin-scope": scope };
  if (cacheable && !binding(latch.read()) && cache.seen(action.tool_name, cached)) return null;
  // ODIN-756: which model acts, for the audit. A helper agent may run another than the conversation's, so none is named for it.
  const model = action.helper ? null : modelNow(action.transcript, agentOf(action.agent)?.entry);
  const asked = Date.now();
  const r = await send("/v1/gate", { ...(model ? { model } : {}), project: own.project ?? project, company: own.company ?? null, ...at, session: action.session, source: action.agent, tool_name: action.tool_name, tool_input: { ...slim(action.tool_input, action.tool_name), ...flagged }, tool_use_id: action.call, ...(paths ? { paths } : {}), agents: true, ...(action.helper ? { agent: action.helper } : {}), ...(committed ? { diff: committed } : {}), markers: markers(placeOf(action), at.root) }, own.odin_session);
  // The company's kill switch (ODIN-540): once told its agents are stopped, a call that acts is refused until a fresh answer says
  // otherwise, whether the server is away (status 0) or answers with anything but a decision.
  if (r.status !== 200) {
    const stopped = binding(latch.read());
    if (stopped && acts(action.tool_name)) return deny(stillStopped(stopped));
    if (refuses(latch.read()) && acts(action.tool_name)) return deny(notChecked(r.status, own.project ?? project));
    return r.status === 0 ? tell(`ODIN could not be reached: ${action.raw_name} ran without the gate's check.`) : null;
  }
  // One entry per company, from the company the server names: another company's "running" never lifts this one's stop.
  if (typeof r.body.agents_stopped === "boolean") {
    const before = latch.read();
    const refusal = r.body.rule === "agents-stopped" && typeof r.body.reason === "string" ? r.body.reason.replace(/^ODIN gate: refused\.\s*/, "").split("\n")[0] : null;
    const after = recordChoice(record(before, r.body.company ?? null, r.body.agents_stopped, refusal), r.body.company ?? null, r.body.unreachable);
    if (after !== before) latch.write(after);
  }
  // The server's notice about the call (ODIN-686: "NO SESSION: ..." when the conversation has none), told to the person and the agent
  // in the server's own words.
  const notice = typeof r.body.notice === "string" && r.body.notice ? r.body.notice : null;
  const told = notice ? { notice } : {};
  // An allow with a reason goes ahead and tells the agent (a colleague on the same file, ODIN-469; a steer); it grants nothing, so
  // the agent's own permissions still apply.
  // ODIN-930: a sub-agent starts with ODIN's brief (the session, the working state, the rules for its task, how workers work) added
  // to its prompt, so it knows what its lead knows without the lead having to write it all.
  if (r.body.decision === "allow" && typeof r.body.brief === "string" && r.body.brief) {
    const briefed = withBrief(action.tool_input, r.body.brief);
    if (briefed) return { ...told, decision: "allow", reason: "ODIN added its context for the sub-agent (ODIN-930).", rewrite: briefed };
  }
  if (r.body.decision === "allow") {
    const say = [typeof r.body.reason === "string" ? r.body.reason : "", notice ?? ""].filter(Boolean).join("\n");
    if (!say && cacheable && r.body.agents_stopped !== true) cache.keep(action.tool_name, cached, asked);
    return say ? { ...told, decision: "allow", context: say } : null;
  }
  return { ...told, decision: r.body.decision === "ask" ? "ask" : "deny", reason: r.body.reason };
}

/** What the hook prints for one input of an agent, or null to say nothing: its adapter reads it and prints ODIN's verdict. */
export async function answer(input, { agent = DEFAULT_AGENT, ...deps } = {}) {
  const adapter = agentOf(agent);
  const action = adapter?.parse(input);
  if (!action) return null;
  const verdict = await check(action, deps);
  return adapter.render(within(verdict, adapter.capabilities), action);
}

/** No reuse: what `answer` uses unless the hook's own run passes the session cache (ODIN-518), so every other caller asks each time. */
export const NO_CACHE = Object.freeze({ seen: () => false, keep() {} });

/** The sub-agent's input with ODIN's brief added after the lead's own prompt (ODIN-930); null when there is no prompt to add it to, or it
 *  is there already (a retried call). */
export function withBrief(toolInput, brief) {
  if (!toolInput || typeof toolInput.prompt !== "string" || toolInput.prompt.includes("ODIN brief for this sub-agent")) return null;
  return { ...toolInput, prompt: `${toolInput.prompt}\n\n---\n${brief}` };
}

/** Installed but not signed in (a GitHub marketplace install skips the installer's token step): say so once, at the session's start,
 *  to the person and to the agent, instead of staying silent (2026-11-21: a whole night of work went past the gate unnoticed). */
export function signedOut(input, env = process.env, agent = DEFAULT_AGENT) {
  const adapter = agentOf(agent);
  const action = adapter?.parse(input);
  if (action?.kind !== "session-start") return null;
  const api = (env.VILIHA_API ?? "https://api.viliha.com").replace(/\/+$/, "");
  const say = `ODIN is installed but not signed in, so the gate is off: nothing checks this session's edits or records its work. Sign in with: curl -fsSL ${api}/install | sh (it asks for your ODIN token), then start a new session.`;
  return adapter.render({ decision: "allow", notice: say, context: `${say} Until then, call odin_recall and odin_ask yourself before working, and tell the person once.` }, action);
}

async function main(agent = DEFAULT_AGENT) {
  const got = await received(agent);
  if (!got) return;
  const auth = token();
  const say = (out) => out && process.stdout.write(printed(out));
  if (!auth) return void say(signedOut(got.raw, process.env, agent));
  // Through the relay's open connection when it answers, else directly (research/LOCAL-EDGE-2026-11-21.md).
  const conversation = conversationHeader()["Odin-Conversation"];
  // The ODIN session goes on every call, through the relay or directly (ODIN-686).
  say(await answer(got.raw, { agent, cache: sessionCache(got.action.session), send: (path, body, session) => relayed(path, body, { auth, conversation, session, direct: () => post(path, body, { auth, session }) }) }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).finally(() => process.exit(0));
}

/** ODIN-933: the machine's timezone (an IANA name), so a person with none yet gets theirs; ODIN never replaces one they chose. */
export function machineTimezone(env = process.env) {
  const named = String(env.TZ ?? "").trim().replace(/^:/, "");
  if (/^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+)*$/.test(named) && named.length <= 64) return named;
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}
