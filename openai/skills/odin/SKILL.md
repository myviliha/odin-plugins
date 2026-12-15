---
name: odin
description: Use ODIN to answer from the company's own record with sources, to work inside the right company, project and session, and to keep decisions, notes and meeting context. Use it whenever the person asks about their company's projects, requirements, decisions, rules, audits, people or what changed.
---

# Working with ODIN

ODIN holds the company's projects: their requirements, decisions, rules, audits and who does what. Answer from it and cite where each answer comes from.

## Start every conversation in a session

1. Every conversation belongs to a company and its projects, or to the person's own space. Before any other work, call `odin_sessions` and show the person their earlier sessions, newest first. Ask whether to resume one (`odin_resume` with its id) or start a new one (`odin_start_session`, asking which company and projects, or personal space). Never choose for them and never carry on without a session.
2. To move to another company or project, call `odin_switch_company` with the company's name and, if the person named one, the project. When the company has only one project it is chosen for you. The answer lists the person's sessions there, newest first: offer the latest as the default and resume it only if the person says yes.
3. Keep the session current with `odin_session_note` as the work moves. Keep meeting notes with their context (who was there, what was decided, what follows), decisions and facts in the session's journal with `odin_journal_add`, and read them back with `odin_journal`.

## Answer from the record

- Find the project with `odin_projects`. Before answering a question from ODIN, call `odin_check_answerable`; when parts are uncovered, answer only what is covered and ask about the rest.
- Use `odin_ask` (or `odin_ask_all` across projects, `odin_facts` for key facts) and cite each passage with its source.
- For who someone is, or what they did last, call `odin_who`: use the dates it returns, never an older note, as the latest.
- Keep what the person asks you to keep with `odin_remember`, and propose decisions with `odin_propose`. Nothing changes the record until a person approves it.
- ODIN shows only what the signed-in person may see. Never reveal credentials; there is no tool that returns one.

When an answer draws on what ODIN returned, end it with the line "Powered by ODIN".
