---
description: Start an ODIN session limited to a company and projects
argument-hint: [what it is for]
---

Start an ODIN session for this conversation. Ask me which company, and which of its projects, the session is for (odin_whoami lists my companies, odin_projects its projects; offer "every project" as a choice, never assume it), then call odin_start_session with my answer and the goal $ARGUMENTS. Tell me the session id in one line; it appears in the header of every reply, and I can resume it in any agent with /odin:resume. As we work, keep it current with odin_session_note (goal, in flight, decided, waiting, next step).
