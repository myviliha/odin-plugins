/** Claude Code's hook format, in and out (ODIN-1076; the contract is port.mjs). ODIN's gate took its tool names from Claude Code, so
 *  names and inputs pass through unchanged. */
const KIND = {
  SessionStart: "session-start",
  UserPromptSubmit: "prompt",
  PreToolUse: "before-action",
  PostToolUse: "after-action",
  PostToolUseFailure: "after-action",
  PreCompact: "before-compaction",
  Stop: "stop",
};
const EVENT = { "session-start": "SessionStart", prompt: "UserPromptSubmit", "before-action": "PreToolUse", "after-action": "PostToolUse" };
const TOOL = { Bash: "command", Edit: "edit", MultiEdit: "edit", Write: "edit", NotebookEdit: "edit", Read: "read", Glob: "read", Grep: "read" };

const toolOf = (name) => (typeof name !== "string" ? null : Object.hasOwn(TOOL, name) ? TOOL[name] : name.startsWith("mcp__") ? "mcp-call" : "other");

export const claudeCode = Object.freeze({
  id: "claude-code",
  capabilities: Object.freeze({ ask: true, rewrite: true, failClosed: false }),

  parse(raw) {
    const event = raw?.hook_event_name;
    if (typeof event !== "string" || !Object.hasOwn(KIND, event)) return null;
    return {
      kind: KIND[event],
      agent: "claude-code",
      session: raw.session_id ?? null,
      cwd: raw.cwd ?? null,
      transcript: raw.transcript_path ?? null,
      began: raw.source ?? null,
      tool: toolOf(raw.tool_name),
      tool_name: raw.tool_name,
      tool_input: raw.tool_input ?? {},
      raw_name: raw.tool_name ?? null,
      call: raw.tool_use_id ?? null,
      helper: raw.agent_id ?? null,
    };
  },

  render(verdict, action) {
    if (!verdict) return null;
    const told = verdict.notice ? { systemMessage: verdict.notice } : {};
    const hookEventName = EVENT[action.kind];
    const say = (fields) => ({ ...told, hookSpecificOutput: { hookEventName, ...fields } });
    if (verdict.decision !== "allow") return say({ permissionDecision: verdict.decision, permissionDecisionReason: verdict.reason });
    if (verdict.rewrite) return say({ permissionDecision: "allow", permissionDecisionReason: verdict.reason, updatedInput: verdict.rewrite });
    if (verdict.context !== undefined) return say({ additionalContext: verdict.context });
    return verdict.notice ? told : null;
  },
});
