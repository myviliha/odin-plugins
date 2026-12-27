/**
 * What one Claude Code session chose for itself (ODIN-551). A token belongs to a person and a person has many sessions open, so a
 * switch of company or project made in one session must not decide where another is. When a session calls odin_switch_company or
 * odin_set_focus, the PostToolUse hook keeps the choice here, keyed by the session's id, and every context and gate request of that
 * session sends it back (`company`, `project`, `focus`) beside the folder's remote. A session that chose nothing sends nothing and
 * follows its folder, then the person's default.
 * The ODIN session (`S-XXXXXX`) the tools put the conversation in is kept here too and sent as the `Odin-Session` header on every
 * gate, events and context call (REQ-DEVICE-GRANTS FR-15, ODIN-686): the session is the boundary, and its company is the one the
 * server uses, so inside a session no company choice is sent. A server older than ODIN-686 ignores the header. The file holds ids and a time, nothing secret, and is a few bytes:
 *   ~/.config/viliha/sessions/<session id>.json     (VILIHA_SESSIONS_DIR moves it)
 * Files not touched for VILIHA_SESSION_KEEP_DAYS (7) are removed. Every function is silent and never throws: without the file the
 * session simply follows its folder. Standard library only.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const SAFE_ID = /^[A-Za-z0-9_-]{8,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOOLS = { switch: "__odin_switch_company", focus: "__odin_set_focus" };
/** The tools that put a conversation in an ODIN session (`S-XXXXXX`) or take it out; the server checks the id on every request. */
const SESSION_TOOLS = { in: ["__odin_start_session", "__odin_resume", "__odin_fork_session"], out: "__odin_end_session" };
const SESSION_ID = /^S-[A-Z0-9]{4,12}$/;

export const dir = (env = process.env) => env.VILIHA_SESSIONS_DIR || join(homedir(), ".config", "viliha", "sessions");
const fileOf = (id, env) => (typeof id === "string" && SAFE_ID.test(id) ? join(dir(env), `${id}.json`) : null);

/** The text of a tool's response: Claude Code gives an MCP tool's answer as content blocks, a string or an object. */
export function textOf(response) {
  if (response == null) return "";
  if (typeof response === "string") return response;
  if (Array.isArray(response)) return response.map(textOf).join("\n");
  if (typeof response === "object") return typeof response.text === "string" ? response.text : textOf(response.content ?? "");
  return "";
}

/** The first JSON object found in a tool's response, or null. */
export function bodyOf(response) {
  for (const part of [textOf(response), ...(Array.isArray(response) ? response.map(textOf) : [])]) {
    try {
      const v = JSON.parse(part.trim());
      if (v && typeof v === "object") return v;
    } catch {
      // not JSON: try the next block
    }
  }
  return null;
}

export const failed = (response) => response?.is_error === true || response?.isError === true || /^error:/i.test(textOf(response).trim());

/**
 * The choice a tool call made, given the session's earlier one: `{ company, project, focus }` (each null when not chosen), or null
 * when the call chose nothing (another tool, a failure, an answer that cannot be read). A switch of company clears the project: it
 * named a project of the company left. A project is kept by its id, read from the answer, never from the words the person used.
 */
export function chosenBy(toolName, toolInput, toolResponse, before = null) {
  const name = String(toolName ?? "");
  if (failed(toolResponse)) return null;
  // REQ-SESSIONS 9a: the session id the tools gave this conversation, kept to send back; the server alone decides what it means.
  const inSession = SESSION_TOOLS.in.some((t) => name.endsWith(t));
  if (inSession) {
    const body = bodyOf(toolResponse);
    const id = String(body?.session?.id ?? body?.id ?? "");
    return SESSION_ID.test(id) ? { company: before?.company ?? null, project: before?.project ?? null, focus: before?.focus ?? null, odin_session: id } : null;
  }
  if (name.endsWith(SESSION_TOOLS.out)) {
    const ended = String(toolInput?.id ?? "");
    return before?.odin_session && ended === before.odin_session ? { company: before.company ?? null, project: before.project ?? null, focus: before.focus ?? null, odin_session: null } : null;
  }
  if (name.endsWith(TOOLS.switch)) {
    const company = String(toolInput?.company ?? "").trim();
    return UUID.test(company) ? { company: company.toLowerCase(), project: null, focus: null, odin_session: before?.odin_session ?? null } : null;
  }
  if (!name.endsWith(TOOLS.focus)) return null;
  const kept = { company: before?.company ?? null, odin_session: before?.odin_session ?? null };
  const kind = String(toolInput?.kind ?? "");
  if (kind === "personal" || kind === "everything") return { ...kept, project: null, focus: kind };
  if (kind !== "project") return { ...kept, project: null, focus: null };
  const id = bodyOf(toolResponse)?.id;
  return typeof id === "string" && id ? { ...kept, project: id, focus: null } : null;
}

/** What this session chose, or an empty choice. */
export function read(id, { env = process.env, load = (f) => readFileSync(f, "utf8") } = {}) {
  const file = fileOf(id, env);
  if (!file) return {};
  try {
    const c = JSON.parse(load(file));
    const kept = { company: UUID.test(c.company ?? "") ? c.company : null, project: typeof c.project === "string" ? c.project : null, focus: c.focus === "personal" || c.focus === "everything" ? c.focus : null, odin_session: SESSION_ID.test(c.odin_session ?? "") ? c.odin_session : null };
    return SAFE_ID.test(c.conversation ?? "") ? { ...kept, conversation: c.conversation } : kept;
  } catch {
    return {};
  }
}

/** Keep a choice for the session; false when it could not be kept (the session then follows its folder). */
export function write(id, choice, { env = process.env, save = (f, text) => (mkdirSync(dir(env), { recursive: true, mode: 0o700 }), writeFileSync(f, text, { mode: 0o600 })) } = {}) {
  const file = fileOf(id, env);
  if (!file || !choice) return false;
  try {
    save(file, JSON.stringify({ company: choice.company ?? null, project: choice.project ?? null, focus: choice.focus ?? null, odin_session: choice.odin_session ?? null, ...(choice.odin_session && choice.conversation ? { conversation: choice.conversation } : {}), at: new Date().toISOString() }));
    return true;
  } catch {
    return false;
  }
}

/** Record what a tool call that ran chose, if it chose anything. Returns the choice kept, or null. `conversation` is the id ODIN's tools
 *  know this conversation by, kept beside its ODIN session so the session carries on when that id changes (carry.mjs, ODIN-1030). */
export function record(action, { conversation, ...opts } = {}) {
  if (action?.kind !== "after-action" || action.failed) return null;
  const id = action.session;
  const choice = chosenBy(action.tool_name, action.tool_input, action.response, read(id, opts));
  return choice && write(id, conversation ? { ...choice, conversation } : choice, opts) ? choice : null;
}

/** A session kept by a plugin that did not write the conversation beside it gets it at the next prompt. */
export function stamp(id, conversation, opts = {}) {
  const own = read(id, opts);
  return own.odin_session && !own.conversation ? write(id, { ...own, conversation }, opts) : false;
}

/** The fields a request carries for this session: only what it chose. Inside an ODIN session no company is sent: the session's own
 *  company is the one the server uses (REQ-DEVICE-GRANTS FR-15, FR-16), and a different one would only have its events refused. */
export function scopeOf(id, opts = {}) {
  const c = read(id, opts);
  return Object.fromEntries(Object.entries({ company: c.odin_session ? null : c.company, project: c.project, focus: c.focus, odin_session: c.odin_session }).filter(([, v]) => v));
}

/** When this session last chose its company, project or ODIN session, in milliseconds; 0 when it chose nothing. */
export function chosenAt(id, { env = process.env } = {}) {
  try {
    return Date.parse(JSON.parse(readFileSync(fileOf(id, env), "utf8")).at) || 0;
  } catch {
    return 0;
  }
}

/** Where it is kept how far this conversation's replies were counted (usage.mjs), or a helper's of it. */
export const usedOf = (id, helper, env = process.env) => (typeof id === "string" && SAFE_ID.test(id) ? join(dir(env), `${id}${helper ? `.${helper}` : ""}.used.json`) : null);

const askedOf =(id, env) => (typeof id === "string" && SAFE_ID.test(id) ? join(dir(env), `${id}.asked.json`) : null);

/**
 * A prompt is about to ask ODIN (ODIN-1062). ODIN tells a conversation each thing once, so it must know when an answer never arrived:
 * a file that holds only the time stands from before the asking until the answer is here. True when an earlier prompt's still stands.
 */
export function asking(id, { env = process.env } = {}) {
  const file = askedOf(id, env);
  if (!file) return false;
  try {
    const before = existsSync(file);
    mkdirSync(dir(env), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify({ at: new Date().toISOString() }), { mode: 0o600 });
    return before;
  } catch {
    return false;
  }
}

/** ODIN's answer arrived and was handed to the agent. */
export function answered(id, { env = process.env } = {}) {
  const file = askedOf(id, env);
  try {
    if (file) unlinkSync(file);
  } catch {
    // gone already
  }
}

/** The header that names the conversation's ODIN session to the server, or none when the id is not one (REQ-DEVICE-GRANTS FR-15). */
export const sessionHeader = (id) => (SESSION_ID.test(id ?? "") ? { "Odin-Session": id } : {});

/** Remove the session files not touched for `days`; how many went. */
export function prune({ env = process.env, now = Date.now(), days = Number(env.VILIHA_SESSION_KEEP_DAYS) || 7 } = {}) {
  let gone = 0;
  try {
    const d = dir(env);
    for (const name of readdirSync(d)) {
      if (!name.endsWith(".json")) continue;
      try {
        if (now - statSync(join(d, name)).mtimeMs > days * 86_400_000) (unlinkSync(join(d, name)), gone++);
      } catch {
        // gone already
      }
    }
  } catch {
    // no folder yet
  }
  return gone;
}
