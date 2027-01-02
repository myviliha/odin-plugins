---
description: Before a release, check that its database migration and its rollback plan are safe
---

Check this branch before it is released. Run `node "${CLAUDE_PLUGIN_ROOT}/hooks/migrations.mjs"` in this repository (add the target branch when it is not the default one). It reads the migrations this branch adds, on this machine, and prints each statement's kind and table only. `unread` names the migration files it cannot read (written in a program's language, or of a tool it does not know).

Ask me how this release would be taken back, unless I already said. Then call odin_check_release with this project, the release (its merge request, version or ticket), the statements it printed (an empty list when it found no migration and `unread` is empty; leave the statements out when `unread` names a file: then what it does is not known) and my rollback plan. Never send a migration's text.

Tell me the answer first: whether the old version can serve while it runs. Then each statement that is unsafe or not known, with what to do instead, one line each, and what the rollback plan still misses. Name every file of `unread`: a person reads those, and while there is one, never say that the release carries no migration or that it is safe. Change nothing.
