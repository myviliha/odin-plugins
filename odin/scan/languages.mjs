/**
 * The languages that stand in a module of their own (ODIN-1151). A new one is one more module and one line here; the scanner asks this table
 * and names no language. JavaScript, TypeScript and Rust came before it and stand in symbols.mjs, resolve.mjs, change.mjs and state.mjs.
 *
 * What an entry gives:
 * - `owns(path)`: whether a file is of this language
 * - `read(text, path, kit)`: the structure of one file, as symbols.mjs says it; `kit` has what the readers share
 * - `manifest`: a pattern for the settings files whose text it needs
 * - `repository(files, { manifests, all })`: { files: with what only the whole repository tells, link(path, sink) }. `link` says where every
 *   reference of a file leads, by `sink`: put(from, hit, kind, line), maybe(from, name), cut(from), count(what, from), spelled(name, from, how)
 *   and `all`, every path of the repository. What cannot be told is `maybe` or `cut`, never left out.
 * - `change`: how two states of a file are compared: `mark`, `comment`, `importEnd(tokens, i)`, `names(import)`, `loads`, `wholeLines`
 * - `unfollowed`: why none of its tests gets a receipt (state.mjs): what its code uses outside itself is not read
 */
import { go } from "./go.mjs";
import { python } from "./python.mjs";

export const LANGUAGES = { python, go };

/** The language of a path in this table, or undefined. */
export const languageOf = (path) => Object.keys(LANGUAGES).find((l) => LANGUAGES[l].owns(path));
/** Whether a language here needs the text of this settings file. */
export const isManifest = (path) => Object.values(LANGUAGES).some((l) => l.manifest.test(path));
