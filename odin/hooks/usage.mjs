/**
 * What the agent's replies used (ODIN-747): for each reply the model's name, its token counts, the time and the reply's id, read from
 * the conversation's file. Never a prompt, an answer, a file name or a command.
 *
 * Each action sends the replies since the one before it. How far that is, is kept on this machine beside the session's choice, as a time
 * and nothing else. A reply made before the conversation's company, project or session was chosen, or while recording was off, is never
 * sent: it belongs to the work it was made for. Standard library only.
 */
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chosenAt, usedOf } from "./session.mjs";
import { linesBack } from "./transcript.mjs";

/** A helper's id is only ever part of a file's name. */
const PLAIN = /^[\w-]+$/;
/** The most read back at once: more than a long turn, far less than a whole conversation. */
const MOST = { replies: 200, bytes: 16 * 1024 * 1024 };
const HELPER_FILES = 20;

/** The replies made after `since` (a time in milliseconds) in one conversation's file, the newest first, each once. */
export function repliesIn(path, entry, since) {
  const found = new Map();
  try {
    for (const line of linesBack(path, { max: MOST.bytes })) {
      let e = null;
      try {
        e = entry(JSON.parse(line));
      } catch {
        continue; // a line still being written, or cut
      }
      const at = Date.parse(e?.at ?? "");
      if (at <= since) break;
      if (!(at > since)) continue;
      for (const used of e.used ?? []) if (!found.has(used.id)) found.set(used.id, { ...used, at: e.at });
      if (found.size >= MOST.replies) break;
    }
  } catch {
    // unreadable from here on: what was read counts
  }
  return [...found.values()];
}

/** The helpers' ids whose files changed after `since`, the newest first. A link leads to another conversation, which counts its own. */
function fresh({ folder, prefix, suffix }, since) {
  let names = [];
  try {
    names = readdirSync(folder).filter((n) => n.startsWith(prefix) && n.endsWith(suffix));
  } catch {
    // this conversation has no helpers
  }
  return names
    .flatMap((name) => {
      try {
        const s = lstatSync(join(folder, name));
        const id = name.slice(prefix.length, -suffix.length);
        return s.isFile() && s.mtimeMs > since && PLAIN.test(id) ? [{ id, at: s.mtimeMs }] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, HELPER_FILES)
    .map((f) => f.id);
}

const kept = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
};
/** Written whole or not at all: tools that run side by side write it at the same time. */
function keep(file, mark) {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const next = `${file}.${process.pid}.json`;
    writeFileSync(next, JSON.stringify(mark), { mode: 0o600 });
    renameSync(next, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * The replies to send with this action, or none. `recording` false moves on without sending, so what was made meanwhile never is.
 * The first action of a conversation this machine knows nothing of sends nothing either: what came before it is not known to be ODIN's.
 */
export function usageOf(action, adapter, { recording = true, env = process.env, now = Date.now() } = {}) {
  const file = action?.transcript ? usedOf(action.session, null, env) : null;
  if (!file) return [];
  const mark = kept(file);
  if (!recording || !(mark.from > 0) || !(mark.at > 0)) {
    keep(file, { from: now, at: now });
    return [];
  }
  if (action.kind !== "after-action" && action.kind !== "stop") return [];
  const chosen = chosenAt(action.session, { env });
  const from = Math.max(mark.from, chosen);
  const read = (path, markFile, since, more) => {
    const replies = repliesIn(path, adapter.entry, Math.max(since, chosen));
    // Nothing is sent that could not be marked as sent: it would be sent again in the next project.
    return replies.length === 0 || keep(markFile, { ...more, at: Date.parse(replies[0].at) }) ? replies : [];
  };
  const helpers = adapter.helpers(action.transcript);
  const ofHelper = (id) => {
    const own = usedOf(action.session, id, env);
    return own ? read(join(helpers.folder, `${helpers.prefix}${id}${helpers.suffix}`), own, kept(own).at ?? from, {}) : [];
  };
  if (action.helper) return helpers && PLAIN.test(action.helper) ? ofHelper(action.helper) : [];
  const mine = read(action.transcript, file, mark.at, { from: mark.from });
  // A helper may have ended after its last tool, when no hook of it runs: the turn's end looks at them all.
  return action.kind === "stop" && helpers ? [...mine, ...fresh(helpers, from).flatMap(ofHelper)] : mine;
}
