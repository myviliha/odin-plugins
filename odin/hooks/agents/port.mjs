/**
 * The one contract every AI agent's adapter meets (ODIN-1076, REQ-AGENT-PARITY 4a). The hooks' core knows only these two shapes; an
 * agent's own words for them stay in its adapter. An adapter has no rule, no network call and no state.
 *
 * Action, what an agent is about to do or did, from `parse(raw)`; null for an event ODIN has no use for:
 *   kind        one of KINDS
 *   agent       the adapter's id
 *   session     the agent's own id of the conversation, or null
 *   cwd         the folder the agent works in, or null
 *   transcript  the conversation's file on this machine, or null
 *   began       how a session started (startup, resume, fork, compact), or null
 *   tool        one of TOOLS, or null when the event is about no tool
 *   tool_name   the tool's name as ODIN's gate knows it (Bash, Edit, Write, Read, mcp__server__tool)
 *   tool_input  its input under the names ODIN's gate knows (command, file_path, content, old_string, new_string)
 *   raw_name    the agent's own name for the tool
 *   call        the agent's id of this call, or null
 *   helper      the id of the sub-agent that makes the call, or null
 *
 * Verdict, what ODIN says about it, for `render(verdict, action)`:
 *   decision    one of DECISIONS (allow grants nothing: the agent's own permissions still apply)
 *   reason      why, for ask and deny
 *   context     what the agent is told
 *   notice      what the person is told
 *   rewrite     the tool's whole input, replaced (under the gate's names)
 *
 * Capabilities, what the agent's hooks can do:
 *   ask         hold an action for the person; without it, ODIN refuses and tells the agent to ask the person
 *   rewrite     replace a tool's input; without it, the action goes ahead as it was
 *   failClosed  refuse the action when the hook itself breaks
 */
export const KINDS = Object.freeze(["session-start", "prompt", "before-action", "after-action", "before-compaction", "stop"]);
export const TOOLS = Object.freeze(["command", "edit", "read", "mcp-call", "other"]);
export const DECISIONS = Object.freeze(["allow", "ask", "deny"]);

/** What is wrong with an adapter, as short lines; empty when it meets the contract. */
export function faults(adapter) {
  const wrong = [];
  if (typeof adapter?.id !== "string" || !/^[a-z][a-z0-9-]*$/.test(adapter.id)) wrong.push("id is a short lower-case name");
  for (const f of ["parse", "render"]) if (typeof adapter?.[f] !== "function") wrong.push(`${f} is a function`);
  for (const c of ["ask", "rewrite", "failClosed"]) if (typeof adapter?.capabilities?.[c] !== "boolean") wrong.push(`capabilities.${c} is true or false`);
  return wrong;
}

/** The verdict in what this agent can express. A hold it cannot make is a refusal that says to ask the person, never a silent allow. */
export function within(verdict, capabilities) {
  if (!verdict) return verdict;
  if (verdict.decision === "ask" && !capabilities.ask) {
    return { ...verdict, decision: "deny", reason: `${verdict.reason ?? "ODIN asks for the person's decision."}\nThis agent cannot hold an action for a person, so ODIN refused it. Stop, show the person what you want to do and why, and ask them. Do not work around it.` };
  }
  if (verdict.rewrite && !capabilities.rewrite) {
    const { rewrite: _, ...rest } = verdict;
    return rest;
  }
  return verdict;
}
