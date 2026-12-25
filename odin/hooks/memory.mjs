/**
 * ODIN's file in Claude Code's own memory (ODIN-1020): how the person works, the project's rules and where things are, so a session
 * starts with a few lines and reads the rest from its own disk. It is one file beside the agent's notes, in the memory folder Claude
 * Code keeps for this folder in the person's home:
 *   ~/.claude/projects/<folder>/memory/odin.md
 * Only the person's account can read it (0600). It holds one project, is replaced whole at each session's start, and is removed when
 * ODIN says the person reaches no project here. The agent's own notes and their index (MEMORY.md) are never touched, a file of that
 * name that ODIN did not write is left alone, and nothing is ever written in a repository, where colleagues would read it.
 * VILIHA_MEMORY=off keeps none. Every function is silent and never throws: with no memory the session gets the whole text, as before.
 * Standard library only.
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

const OURS = "# ODIN's memory of ";
const PLACE = "{memory_file}";

/** The file for this session, from where Claude Code keeps its transcript; null when that is not a Claude Code project folder. */
export function fileOf(transcriptPath) {
  if (typeof transcriptPath !== "string" || !isAbsolute(transcriptPath) || !transcriptPath.endsWith(".jsonl")) return null;
  const folder = dirname(transcriptPath);
  return /[\\/]projects[\\/][^\\/]+$/.test(folder) ? join(folder, "memory", "odin.md") : null;
}

const read = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    return e?.code === "ENOENT" ? null : "";
  }
};

/** Keep ODIN's memory; the file's path, or null when it was not kept. */
export function keep(transcriptPath, text, env = process.env) {
  const file = fileOf(transcriptPath);
  if (!file || env.VILIHA_MEMORY === "off" || typeof text !== "string" || !text.startsWith(OURS)) return null;
  const before = read(file);
  if (before !== null && !before.startsWith(OURS)) return null;
  if (before === text) return file;
  const next = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(next, text, { mode: 0o600, flag: "wx" });
    renameSync(next, file);
    return file;
  } catch {
    try {
      unlinkSync(next);
    } catch {
      // never written
    }
    return null;
  }
}

/** Remove ODIN's memory of this folder; never a file ODIN did not write. */
export function forget(transcriptPath) {
  const file = fileOf(transcriptPath);
  if (!file || !read(file)?.startsWith(OURS)) return false;
  try {
    unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

/** What a session is told at its start: the few lines when the memory was kept, else ODIN's whole text. */
export function startText(body, transcriptPath, env = process.env) {
  if (body?.forget === true || env.VILIHA_MEMORY === "off") forget(transcriptPath);
  const file = body?.start && body?.memory ? keep(transcriptPath, body.memory, env) : null;
  return file ? body.start.replaceAll(PLACE, () => file) : body?.context;
}

/** After a tool put the conversation in an ODIN session (a resume or a new one): its project's memory is kept, and the agent is told
 *  where it is. Null when nothing was kept. `ask` gets the session's context from ODIN. */
export async function afterSession(chosen, transcriptPath, ask, env = process.env) {
  if (!chosen?.odin_session || !fileOf(transcriptPath) || env.VILIHA_MEMORY === "off") return null;
  const r = await ask(chosen.odin_session);
  if (r?.status !== 200) return null;
  if (r.body?.forget === true) forget(transcriptPath);
  const file = keep(transcriptPath, r.body?.memory, env);
  return file ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: `ODIN: this session's project memory is in ${file}: how this person works, the project's rules and where things are. Read it before the first task; ODIN keeps it, never edit it.` } } : null;
}
