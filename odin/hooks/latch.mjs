/**
 * The company kill switch's latch (ODIN-540): the one thing the ODIN plugin keeps on the machine. When the server says the company's
 * agents are stopped, the gate hook writes the reason and the time here, one entry per company (a person may belong to several);
 * while a company's entry is there, the hook refuses every call that acts even if the server cannot be reached, and a fresh answer
 * from that company that the agents run again removes only its entry. Beside it, the companies that chose to have calls that act
 * refused while ODIN cannot be asked (ODIN-1016). It holds no secret and no content.
 * Standard library only.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Where the plugin remembers that a company's agents are stopped. */
export const latchFile = () => join(homedir(), ".config", "viliha", "agents-stopped.json");

/** The state: `{ last, companies: { <company id>: { since, say } }, refuse?: { <company id>: true } }`, `last` the company the gate last
 *  heard from, `refuse` those that chose to refuse while ODIN cannot be asked. */
export const empty = () => ({ last: null, companies: {} });

/** Note one answer from the server for `company` (its id, or null from a server that does not say): the state after it. A company
 *  that says its agents run again loses only its own entry. Returns the same object when nothing changed. */
export function record(state, company, stopped, say, now = new Date().toISOString()) {
  const key = company ?? "unknown";
  const was = state?.companies?.[key];
  const next = { ...state, last: key, companies: { ...(state?.companies ?? {}) } };
  if (stopped === true) next.companies[key] = { since: was?.since ?? now, say: say || was?.say || "" };
  else if (stopped === false) delete next.companies[key];
  return JSON.stringify(next) === JSON.stringify(state) ? state : next;
}

/** Note what `company` chose for the time ODIN cannot be asked (ODIN-1016): "refuse", or "allow" (the default, which keeps nothing).
 *  Anything else (a server that does not say) changes nothing. */
export function recordChoice(state, company, choice) {
  const key = company ?? "unknown";
  if ((choice !== "refuse" && choice !== "allow") || (choice === "refuse") === (state?.refuse?.[key] === true)) return state;
  const { refuse: was, ...rest } = state ?? empty();
  const refuse = { ...(was ?? {}) };
  if (choice === "refuse") refuse[key] = true;
  else delete refuse[key];
  return { ...rest, last: key, ...(Object.keys(refuse).length ? { refuse } : {}) };
}

/** Whether a call that acts is refused while ODIN cannot be asked: the company last heard from chose so, or, when that is not known, any. */
export function refuses(state) {
  const chosen = Object.keys(state?.refuse ?? {});
  return state?.last && state.last !== "unknown" ? chosen.includes(state.last) : chosen.length > 0;
}

/** The entry that binds a call made while the server cannot be asked: the company the gate last heard from when it is latched;
 *  when that is not known, any latched company (refuse while any is). Null when nothing binds. */
export function binding(state) {
  const all = Object.values(state?.companies ?? {});
  if (!all.length) return null;
  const last = state.last && state.companies[state.last];
  if (last) return last;
  return state.last && state.last !== "unknown" ? null : all[0];
}

/** The latch on disk: `read()` gives the state or null, `write(state)` keeps it (an empty one removes the file), `clear()` removes it.
 *  Never throws: a latch that cannot be written cannot be kept, and one that cannot be read is treated as set (fails closed). */
export function fileLatch(file = latchFile()) {
  return {
    read() {
      try {
        const v = JSON.parse(readFileSync(file, "utf8"));
        return v && typeof v === "object" && v.companies && typeof v.companies === "object" ? v : { last: null, companies: { unknown: { since: null, say: "" } } };
      } catch (e) {
        return e?.code === "ENOENT" ? null : { last: null, companies: { unknown: { since: null, say: "" } } };
      }
    },
    write(state) {
      if (!Object.keys(state?.companies ?? {}).length && !Object.keys(state?.refuse ?? {}).length) return this.clear();
      try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
      } catch {}
    },
    clear() {
      try {
        rmSync(file, { force: true });
      } catch {}
    },
  };
}
