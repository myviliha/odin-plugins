---
description: Resume an ODIN session, in any agent
argument-hint: [session id such as S-7K3F9Q]
---

Resume my ODIN session with the odin_resume tool. If I gave an id ($ARGUMENTS), pass it as id. If I gave none, call odin_resume with no id, show me each session as one line (its id, the company and projects it is limited to, what I was doing, its status and when it was last used), and ask me to pick one; then call odin_resume with that id.

Then tell me in two lines where I left off (the goal and the next step) and carry on from there. If the session has ended, say so and offer to fork it with odin_fork_session. If I have no session yet and want one, ask me which company and which of its projects it is for, and call odin_start_session with my answer; never choose for me.
