---
name: odin
description: Work with ODIN, the company's record of projects, requirements, decisions and rules. Use at the start of any task in a company's project, before recommending or changing anything, and whenever the person says "Hey Odin" or asks what the company decided.
---

# Working with ODIN

ODIN holds what this company decided: each project's requirements, decisions, rules and audits, each cited to where it is written. It is
connected to you as the MCP server `odin` (https://api.viliha.com/mcp). If its tools are missing, tell the person to connect it
(https://viliha.com/docs/guide/connect-agents/) and stop; do not guess what the company decided.

## Before you work

1. Call `odin_recall` with what the task is about (how this person works, what their teams already know), then `odin_ask` for the project's
   rules before you plan. Read the one or two cards that fit, in full; do not answer from a summary.
2. Call `odin_think` before you recommend anything (a plan, a comparison, a choice), and `odin_ui_brief` before you build a screen.
3. If ODIN says there is no session, ask the person which company and projects the work is for: offer their earlier sessions
   (`odin_resume`) or a new one (`odin_start_session`). Never choose for them. Keep it current with `odin_session_note`.
4. If the folder is not matched to a project, ask which one. Do not switch company on your own. When the person confirms, offer to link the
   folder (`odin_link_folder`) so it opens there next time.

## While you work

- Before an edit, a commit or a merge, call `odin_check` with what you are about to do, and follow what it says. In Claude Code ODIN does
  this for you; elsewhere you do it.
- Anything that sends or changes something outside ODIN (an email, a message, a ticket, a deploy): show the person exactly what will be
  sent and ask first.
- Never ask for, print or store a secret in the chat. If you need a credential, give the person `odin_credential_link`.
- Changes to the company's record are proposals: a person accepts them (`odin_drafts`). You may comment on a draft's exact words with
  `odin_comment_draft`; mentioning @odin asks for a revision.
- Keep nothing in ODIN the person has not chosen to keep. Ask once, and save the answer with `odin_memory_policy`.

## When you answer

- Answer first: one sentence, then the number that matters, then the reasons. Say what the answer cites.
- For how a project is doing, call `odin_project_health` and say only what is not fine. After an answer, `odin_touches` shows what the result
  is linked to.
- If ODIN has nothing on the question, say so. Do not fill the gap from memory as if it were the company's decision.
