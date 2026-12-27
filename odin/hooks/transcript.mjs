/**
 * Reading a session's transcript from its end (ODIN-1070). A long conversation's transcript passes 100 MB, and the hooks only need its
 * last turn, so it is read backwards in blocks and the reading stops as soon as the caller has what it needs. Read only: nothing is
 * kept on this machine. Standard library only.
 */
import { agentOf } from "./agents/index.mjs";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

const BLOCK = 256 * 1024;
const NEWLINE = 0x0a;
/** How far back the last context line is looked for: past this the prompt goes without one rather than wait. */
const LOOK_BACK = 16 * 1024 * 1024;
const PREFIX = "ODIN context: ";

/** The file's lines from the last to the first, blank ones left out, read at most `max` bytes back. A line cut by `max` is not given. */
export function* linesBack(path, { block = BLOCK, max = Infinity } = {}) {
  const fd = openSync(path, "r");
  try {
    let at = fstatSync(fd).size;
    const stop = Math.max(0, at - max);
    // The pieces of the line being put together, the latest first: a character is never cut, since a line is decoded whole.
    let pieces = [];
    while (at > stop) {
      const size = Math.min(block, at - stop);
      at -= size;
      const buf = Buffer.alloc(size);
      let got = 0;
      while (got < size) {
        const n = readSync(fd, buf, got, size - got, at + got);
        if (!n) return;
        got += n;
      }
      let end = size;
      for (let nl = buf.lastIndexOf(NEWLINE); nl >= 0; nl = nl > 0 ? buf.lastIndexOf(NEWLINE, nl - 1) : -1) {
        const text = Buffer.concat([buf.subarray(nl + 1, end), ...pieces]).toString("utf8");
        pieces = [];
        end = nl;
        if (text.trim()) yield text;
      }
      pieces.unshift(buf.subarray(0, end));
    }
    if (stop > 0) return;
    const first = Buffer.concat(pieces).toString("utf8");
    if (first.trim()) yield first;
  } finally {
    closeSync(fd);
  }
}

/** How far back the model's name is looked for: its last answer is among the newest lines, and every checked call waits for this. */
const MODEL_LOOK_BACK = 1024 * 1024;

/** The name of the model that gave the last answer, for the audit (ODIN-756), or null: only the name leaves this machine. */
export function modelNow(path, entry = agentOf("claude-code").entry, lines = (p) => linesBack(p, { max: MODEL_LOOK_BACK })) {
  if (!path) return null;
  try {
    for (const text of lines(path)) {
      const model = entry(JSON.parse(text))?.model;
      if (model) return model;
    }
  } catch {
    // no transcript to read
  }
  return null;
}

/**
 * The context line ODIN last gave this ODIN session, with this prompt's time, or null. Only a line this plugin's own prompt hook added
 * counts, never the same words in a message or a tool's answer, and only one that names `session`: a session never changes company or
 * project, so its line is still true, and another session's is never shown.
 */
export function lastContextLine(path, session, sent, entry = agentOf("claude-code").entry, lines = (p) => linesBack(p, { max: LOOK_BACK })) {
  if (!path || !session) return null;
  try {
    for (const text of lines(path)) {
      if (!text.includes(PREFIX)) continue;
      const e = entry(JSON.parse(text));
      if (e?.who !== "odin") continue;
      const said = e.text.find((c) => c.startsWith(PREFIX));
      if (!said) continue;
      const parts = said.slice(PREFIX.length).split("\n")[0].split(" · ");
      // The newest line decides: one of another session means this session has none yet.
      if (!parts.includes(`Session ${session}`)) return null;
      return [...parts.filter((p) => !p.startsWith("Received ")), `Received ${sent}`].join(" · ");
    }
  } catch {
    // no transcript to read
  }
  return null;
}
