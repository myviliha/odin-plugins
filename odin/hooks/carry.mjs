/**
 * One conversation stays in its ODIN session when the agent gives it a new id (ODIN-1030). Claude Code does so in two ways:
 *   - it moves the conversation to a new one (sent to the background): the old transcript's last lines name the new conversation, in a
 *     `continued-in` line. A fork the person makes to work beside the first has no such line, so it is never taken for the same one.
 *   - it is started again (`--resume`): the conversation's own id stays, and the process, which ODIN's tools know it by, is another.
 * What is found here is only a claim: ODIN carries the session on only while the earlier conversation still holds it, and only for the
 * person it belongs to. Read only: the transcripts' last lines, on this machine; nothing of them is sent. Standard library only.
 */
import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { dir, read } from "./session.mjs";
import { linesBack } from "./transcript.mjs";

/** How far back in a transcript the line is looked for, and how many of the latest conversations are looked at. */
const LOOK_BACK = 64 * 1024;
const LATEST = 40;

/** The conversations of this machine that ODIN knows, the latest first. */
function known(env) {
  const at = dir(env);
  return readdirSync(at)
    .filter((name) => /^[A-Za-z0-9_-]+\.json$/.test(name))
    .map((name) => ({ id: basename(name, ".json"), when: statSync(join(at, name)).mtimeMs }))
    .sort((a, b) => b.when - a.when)
    .slice(0, LATEST)
    .map((x) => x.id);
}

/** The conversation this one was before the agent moved it here, or null. */
export function movedFrom(id, transcriptPath, { env = process.env, lines = (p) => linesBack(p, { max: LOOK_BACK }) } = {}) {
  if (!id || !transcriptPath) return null;
  try {
    for (const before of known(env)) {
      if (before === id || !read(before, { env }).odin_session) continue;
      try {
        for (const text of lines(join(dirname(transcriptPath), `${before}.jsonl`))) {
          if (!text.includes("continued-in")) continue;
          const line = JSON.parse(text);
          if (line?.type !== "continued-in") continue;
          if (line.continuedInSessionId === id) return before;
          break;
        }
      } catch {
        // no transcript of that conversation in this folder
      }
    }
  } catch {
    // no sessions kept yet
  }
  return null;
}

/** What a conversation that starts now carries on: `{ from, choice }`, the id ODIN's tools knew it by and what it had chosen, or null.
 *  Takes the action an agent's adapter gives (agents/port.mjs). */
export function carriedOn(action, conversation, { env = process.env, lines } = {}) {
  if (action?.kind !== "session-start") return null;
  const own = read(action.session, { env });
  const before = own.odin_session ? null : movedFrom(action.session, action.transcript, { env, ...(lines ? { lines } : {}) });
  const choice = before ? read(before, { env }) : own;
  return choice.odin_session && choice.conversation && choice.conversation !== conversation ? { from: choice.conversation, choice } : null;
}
