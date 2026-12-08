#!/usr/bin/env node
// The conversation's id for ODIN's MCP calls (ODIN-551, Suman 2026-12-08: a Claude Code session working in PULSE answered with RESOLVE
// LABS after another session switched company). Claude Code sends no conversation id on its MCP calls (no Mcp-Session-Id comes back,
// and no session id reaches MCP servers), so ODIN kept one company for every Claude Code session of the person. Claude Code runs this
// as the server's `headersHelper` at the session's start and on every reconnect; the command starts it with `exec`, so its parent is
// Claude Code's own process. The id is that process's id hashed with the machine's name: the same for the whole session, across
// reconnects, and different in every other session running at the same time. It prints only {"Odin-Conversation": "..."}: never a
// credential, so the sign-in is unchanged. Standard library only, and it runs no other program (the plugin's supply-chain rule).
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { pathToFileURL } from "node:url";

/** The header ODIN keys this conversation's company and project by. */
export function conversationHeader(parent = process.ppid, host = hostname()) {
  const id = createHash("sha256").update(`claude-code:${host}:${parent}`).digest("hex").slice(0, 32);
  return { "Odin-Conversation": `claude-code-${id}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.stdout.write(JSON.stringify(conversationHeader()));
