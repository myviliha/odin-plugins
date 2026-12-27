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

const textIn = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "");
const toolOf = (name) => (typeof name !== "string" ? null : Object.hasOwn(TOOL, name) ? TOOL[name] : name.startsWith("mcp__") ? "mcp-call" : "other");
const count = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0);
/** A reply's tokens (ODIN-747). Claude Code writes one reply as several lines with one id and the same counts. Its passes hold what was
 *  used; the totals above them agree, but now and then are written as zero. */
function usedBy(message) {
  const u = message?.usage;
  if (!u || typeof message.id !== "string") return null;
  const passes = Array.isArray(u.iterations) && u.iterations.length ? u.iterations : [u];
  const sum = (of) => passes.reduce((n, p) => n + of(p), 0);
  const hour = (p) => count(p?.cache_creation?.ephemeral_1h_input_tokens);
  return {
    id: message.id,
    input: sum((p) => count(p?.input_tokens)),
    output: sum((p) => count(p?.output_tokens)),
    cache_read: sum((p) => count(p?.cache_read_input_tokens)),
    cache_write: sum((p) => Math.max(0, count(p?.cache_creation_input_tokens) - hour(p))),
    cache_write_hour: sum(hour),
    speed: typeof u.speed === "string" ? u.speed : "standard",
  };
}

export const claudeCode =Object.freeze({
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
      prompt: raw.prompt ?? null,
      response: raw.tool_response,
      failed: event === "PostToolUseFailure",
      ok: event !== "PostToolUseFailure" && raw.tool_response?.is_error !== true && raw.tool_response?.interrupted !== true,
      again: raw.stop_hook_active === true,
    };
  },

  render(verdict, action) {
    if (!verdict) return null;
    if (action.kind === "before-compaction") return verdict.context ?? null;
    const told = verdict.notice ? { systemMessage: verdict.notice } : {};
    const hookEventName = EVENT[action.kind];
    const say = (fields) => ({ ...told, hookSpecificOutput: { hookEventName, ...fields } });
    if (action.kind === "stop") return verdict.decision !== "allow" ? { ...told, decision: "block", reason: verdict.reason } : verdict.notice ? told : null;
    if (verdict.output) return say({ updatedToolOutput: { ...action.response, ...verdict.output } });
    if (verdict.decision !== "allow") return say({ permissionDecision: verdict.decision, permissionDecisionReason: verdict.reason });
    if (verdict.rewrite) return say({ permissionDecision: "allow", permissionDecisionReason: verdict.reason, updatedInput: verdict.rewrite });
    if (verdict.context !== undefined) return say({ additionalContext: verdict.context });
    return verdict.notice ? told : null;
  },

  entry(line) {
    const said = line?.attachment;
    if (said?.type === "hook_additional_context" && said.hookEvent === "UserPromptSubmit") return { who: "odin", at: null, text: [said.content].flat().filter((c) => typeof c === "string"), calls: [] };
    const content = line?.message?.content;
    if (line?.type === "user") {
      const typed = typeof content === "string" || (Array.isArray(content) && content.some((b) => b?.type === "text"));
      return typed && !line.isMeta ? { who: "person", at: line.timestamp ?? null, text: textIn(content), calls: [] } : null;
    }
    if (line?.type !== "assistant") return null;
    const calls = Array.isArray(content) ? content.filter((b) => b?.type === "tool_use").map((b) => ({ tool: toolOf(b.name), tool_name: String(b.name ?? ""), tool_input: b.input ?? {} })) : [];
    // Claude Code writes its own notices as answers of "<synthetic>", which is no model.
    const model = typeof line.message?.model === "string" && !line.message.model.startsWith("<") ? line.message.model : null;
    return { who: "agent", at: line.timestamp ?? null, text: textIn(content), calls, model, used: usedBy(line.message) };
  },

  helpers(transcript) {
    return transcript.endsWith(".jsonl") ? { folder: `${transcript.slice(0, -".jsonl".length)}/subagents`, prefix: "agent-", suffix: ".jsonl" } : null;
  },
});
