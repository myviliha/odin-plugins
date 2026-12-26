/**
 * One yes covers the listed work (ODIN-1061). When the agent lists its steps (odin_list_work), this shows the person that list, in the
 * server's own words, as the last thing of the turn, and names it (its hash) beside their next prompt. ODIN decides whether the prompt
 * is a plain yes and what the yes covers; nothing is decided here.
 *
 * The yes must be the person's, about this list. So a prompt counts only after the list was shown at the end of a turn: one typed
 * earlier answers something else. A notice the app sends itself is no answer. In a conversation whose agent scheduled a prompt, or
 * where the list cannot be shown whole, the person confirms at the link instead.
 *
 * Kept beside the session's choice (session.mjs) until the person answers: ~/.config/viliha/sessions/<session id>.list.json, readable by
 * the person only. Every function is silent and never throws: without the file a yes covers nothing and ODIN asks as before.
 */
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bodyOf, dir, failed, SAFE_ID } from "./session.mjs";

/** Nobody reads a list and answers faster: a prompt this soon after it was waiting in the queue already. */
export const READ_MS = 1500;
/** The longest list shown here. Claude Code cuts a longer hook message, and a yes to a cut list would cover what was not seen. */
export const SHOWN_MAX = 8000;
/** The tools that send a prompt later without the person. */
const SCHEDULES = new Set(["ScheduleWakeup", "CronCreate"]);
/** Prompts the app writes itself: a finished background task, another agent's message. */
const NOTICE = /^\s*(\[SYSTEM NOTIFICATION|<(task-notification|system-reminder|agent-message|teammate-message|cross-session-message)\b)/i;

const fileOf = (id, env) => (typeof id === "string" && SAFE_ID.test(id) ? join(dir(env), `${id}.list.json`) : null);

function load(id, env) {
  try {
    return JSON.parse(readFileSync(fileOf(id, env), "utf8")) ?? {};
  } catch {
    return {};
  }
}

function keep(id, state, env) {
  const file = fileOf(id, env);
  if (!file) return false;
  try {
    if (!state.list && !state.scheduled) {
      unlinkSync(file);
      return true;
    }
    mkdirSync(dir(env), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** The waiting list in a tool's answer, with only what is shown, or null. */
function listOf(response) {
  const body = failed(response) ? null : bodyOf(response);
  const l = body?.list;
  if (l?.state !== "waiting" || typeof l.hash !== "string" || !l.hash || !Array.isArray(l.steps) || !l.steps.length || !l.steps.every((s) => typeof s === "string")) return null;
  return { hash: l.hash, name: String(l.name ?? l.ticket ?? ""), steps: l.steps, link: typeof body.link === "string" ? body.link : null, hours: Number(body.hours) || null };
}

/** After a tool call: keep the list just made, drop one that ended, and remember that the agent scheduled a prompt. */
export function listed(input, { env = process.env } = {}) {
  if (input?.hook_event_name !== "PostToolUse") return;
  const name = String(input.tool_name ?? "");
  const id = input.session_id;
  if (SCHEDULES.has(name)) {
    if (input.tool_input?.stop !== true) keep(id, { ...load(id, env), scheduled: true }, env);
  } else if (name.endsWith("__odin_list_work")) {
    // The newest list replaces an earlier one, and a list ODIN did not take leaves none to answer.
    keep(id, { scheduled: load(id, env).scheduled, list: listOf(input.tool_response) ?? undefined }, env);
  } else if (name.endsWith("__odin_end_work_list")) {
    keep(id, { scheduled: load(id, env).scheduled }, env);
  }
}

/**
 * What the person reads when the turn ends with a list waiting, or null. Shown once. `heard` is false when prompts are not sent to ODIN
 * (recording is off), so a yes here would not arrive.
 */
export function shownAtStop(id, { env = process.env, now = Date.now(), heard = true } = {}) {
  const state = load(id, env);
  const l = state.list;
  if (!l || l.shown !== undefined) return null;
  const steps = l.steps.map((s, i) => `  ${i + 1}. ${s}`).join("\n");
  const time = l.hours ? ` for ${l.hours} ${l.hours === 1 ? "hour" : "hours"}` : "";
  const whole = `ODIN · ${l.name}: your yes covers these steps${time}\n${steps}\nAnything else still asks you.`;
  const fits = whole.length <= SHOWN_MAX;
  const here = heard && !state.scheduled && fits;
  // Without the time it was shown, no prompt answers it.
  if (!keep(id, { ...state, list: { ...l, shown: here ? now : "link" } }, env)) return null;
  if (here) return `${whole} Reply yes to agree, or say what to change.`;
  const at = l.link ? `Confirm at ${l.link}` : "Ask your agent to list the work again";
  return fits ? `${whole} ${at}` : `ODIN · ${l.name}: the list of ${l.steps.length} steps is too long to show here. ${at}`;
}

/** The hash of the list this prompt answers, or null. One prompt answers it; a list to confirm at the link stays there. */
export function answers(input, { env = process.env, now = Date.now() } = {}) {
  if (input?.hook_event_name !== "UserPromptSubmit" || NOTICE.test(String(input.prompt ?? ""))) return null;
  const state = load(input.session_id, env);
  const at = state.list?.shown;
  if (typeof at !== "number" || now - at < READ_MS) return null;
  // Dropped before it is sent: were it kept, a later yes about something else could answer it too.
  return keep(input.session_id, { scheduled: state.scheduled }, env) ? state.list.hash : null;
}
