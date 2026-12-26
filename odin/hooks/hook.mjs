/**
 * How every one of ODIN's hooks begins and ends (ODIN-1076): the agent's event read from standard input through its adapter, and ODIN's
 * verdict given back in the agent's own format. The agent is the one its hook configuration names (`gate.mjs <agent>`); Claude Code's
 * names none. Standard library only.
 */
import { agentOf } from "./agents/index.mjs";
import { printed, within } from "./agents/port.mjs";

export const DEFAULT_AGENT = "claude-code";

/** ODIN's verdict as this agent reads it, or null when there is nothing to say. */
export const rendered = (adapter, verdict, action) => printed(adapter.render(within(verdict, adapter.capabilities), action));

/** The event this hook was started with: `{ raw, adapter, action }`, or null when it is not one ODIN has a use for. An agent ODIN does
 *  not know is said on standard error, or a mistyped name in a hook configuration would switch ODIN off without a word. */
export async function received(agent = DEFAULT_AGENT, stdin = process.stdin) {
  let text = "";
  for await (const chunk of stdin) text += chunk;
  const adapter = agentOf(agent);
  if (!adapter) {
    process.stderr.write(`ODIN: no agent is called "${agent}", so this hook did nothing. Check the hook's configuration.\n`);
    return null;
  }
  try {
    const raw = JSON.parse(text || "{}");
    const action = adapter.parse(raw);
    return action && { raw, adapter, action };
  } catch {
    return null;
  }
}
