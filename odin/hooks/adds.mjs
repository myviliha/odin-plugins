/**
 * The functions an edit adds (ODIN-1143, FL-11), found here because the code stays on this machine: only their names go to ODIN, which
 * names existing ones that may already do it. A name the old text or the file already has is not new. Standard library only.
 */
import { lstatSync, readFileSync } from "node:fs";
import { langOf, read as symbolsOf } from "../scan/symbols.mjs";

const TEST = /(?:^|\/)(?:tests?|__tests__|spec|e2e|fixtures|benches|examples)\/|[._-](?:test|spec)\.\w+$|(?:^|\/)test_[^/]+$|(?:^|\/)conftest\.py$/i;
const MOST = 5;
/** A longer text is a generated file, or a move: an edit is not held up to read it. */
const MAX_CHARS = 200_000;
/** The same for all the texts of one edit together. */
const MAX_EDIT = 60_000;

function functions(path, text) {
  if (typeof text !== "string" || !text) return new Set();
  try {
    return new Set(symbolsOf(path, text).symbols.filter((s) => ["function", "method", "component"].includes(s.kind)).map((s) => s.name.split(/\.|::/).at(-1).replace(/~\d+$/, "")));
  } catch {
    return new Set();
  }
}

/** At most five new names, or null. `read(path)` gives the file as it is; one that is not there has none. */
export function newFunctions(tool, input = {}, read = (p) => readFileSync(p, "utf8")) {
  const path = input.file_path;
  if (typeof path !== "string" || !langOf(path) || TEST.test(path.replaceAll("\\", "/"))) return null;
  const edits = tool === "Write" ? [{ new_string: input.content }] : tool === "MultiEdit" ? (Array.isArray(input.edits) ? input.edits : []) : tool === "Edit" ? [input] : [];
  if (edits.reduce((n, e) => n + (typeof e?.new_string === "string" ? e.new_string.length : 0), 0) > MAX_EDIT) return null;
  const added = new Set(edits.flatMap((e) => [...functions(path, e?.new_string)]));
  if (!added.size) return null;
  let now = "";
  // Looked at before it is opened: a pipe never ends, a link leads elsewhere, and a file too long is not read for its length.
  try {
    const there = lstatSync(path, { throwIfNoEntry: false });
    if (there && (!there.isFile() || there.size > MAX_CHARS * 4)) return null;
  } catch {
    // A path that cannot be looked at, as one too long or behind a closed folder.
    return null;
  }
  try {
    now = read(path) ?? "";
  } catch {
    // A new file.
  }
  // What a file that long has already is not known, so nothing can be called new.
  if (now.length > MAX_CHARS) return null;
  for (const n of functions(path, now)) added.delete(n);
  return added.size ? [...added].slice(0, MOST) : null;
}
