/** The agents ODIN's hooks run in (ODIN-1076). A new agent is one adapter file and one line here; it is listed only when it passes the
 *  shared conformance test (test/agents.test.mjs). */
import { claudeCode } from "./claude-code.mjs";

export const AGENTS = Object.freeze([claudeCode]);

/** The adapter an agent's hook configuration names, or null when there is none of that name. */
export const agentOf = (id) => AGENTS.find((a) => a.id === id) ?? null;
