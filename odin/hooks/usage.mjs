/**
 * What the agent's replies used (ODIN-747): for each reply the model's name, its token counts, the time and the reply's id, read from
 * the conversation's file. Never a prompt, an answer, a file name or a command. The same reply is sent more than once on purpose, so a
 * lost event loses no count: ODIN counts an id once. Read only: nothing is kept on this machine. Standard library only.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { linesBack } from "./transcript.mjs";

/** A helper's id is only ever part of a file's name. */
const PLAIN = /^[\w-]+$/;

/** After a tool ran: the newest replies, enough to cover tools that ran side by side. */
const LATEST = { replies: 5, prompts: Infinity, bytes: 1024 * 1024 };
/** At the turn's end: back over the prompt before too, whose turn may have been interrupted and so never ended. */
const TURN = { replies: 200, prompts: 2, bytes: 16 * 1024 * 1024 };
/** A helper agent's last replies: it may have ended after its last tool, when no hook of it runs. */
const HELPER = { replies: 20, prompts: Infinity, bytes: 1024 * 1024 };
const HELPER_FILES = 20;
const HELPER_FRESH_MS = 60 * 60 * 1000;

/** The replies in one conversation's file, the newest first, each once. */
export function repliesIn(path, entry, { replies, prompts, bytes }) {
  const found = new Map();
  let asked = 0;
  try {
    for (const line of linesBack(path, { max: bytes })) {
      const e = entry(JSON.parse(line));
      if (e?.who === "person" && ++asked >= prompts) break;
      if (e?.used && e.model && !found.has(e.used.id)) {
        if (found.size >= replies) break;
        found.set(e.used.id, { ...e.used, model: e.model, at: e.at });
      }
    }
  } catch {
    // unreadable from here on: what was read counts
  }
  return [...found.values()];
}

/** The helpers' files changed lately, the newest first. A link leads to another conversation, which counts its own. */
function fresh({ folder, prefix, suffix }, now) {
  let names = [];
  try {
    names = readdirSync(folder).filter((n) => n.startsWith(prefix) && n.endsWith(suffix));
  } catch {
    // this conversation has no helpers
  }
  return names
    .flatMap((name) => {
      try {
        const path = join(folder, name);
        const s = lstatSync(path);
        return s.isFile() && now - s.mtimeMs < HELPER_FRESH_MS ? [{ path, at: s.mtimeMs }] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, HELPER_FILES)
    .map((f) => f.path);
}

/** The replies to send with this action, or none. */
export function usageOf(action, adapter, now = Date.now()) {
  if (!action?.transcript) return [];
  const helpers = adapter.helpers(action.transcript);
  if (action.kind === "after-action") {
    if (!action.helper) return repliesIn(action.transcript, adapter.entry, LATEST);
    return helpers && PLAIN.test(action.helper) ? repliesIn(join(helpers.folder, `${helpers.prefix}${action.helper}${helpers.suffix}`), adapter.entry, LATEST) : [];
  }
  if (action.kind !== "stop") return [];
  const ofHelpers = helpers ? fresh(helpers, now).flatMap((p) => repliesIn(p, adapter.entry, HELPER)) : [];
  return [...repliesIn(action.transcript, adapter.entry, TURN), ...ofHelpers];
}
