---
description: Scan this project's code and send its structure to ODIN's Company Map
argument-hint: [project id] [--dry-run]
---

First check odin_state. If ODIN is paused or off for me, say so in one line and stop: nothing is scanned or sent.

Otherwise run the scanner for the current project from the folder that holds its repositories:

`node ${CLAUDE_PLUGIN_ROOT}/scan/map.mjs --project <project id> --session <session id> --json $ARGUMENTS`

Use the project from odin_focus when I gave none, and this conversation's ODIN session id (S-XXXXXX, in the ODIN context line); with no session, leave `--session` out. Add `--dry-run` first when I ask what would be sent. The scanner sends structure only (file paths, sizes, hashes, imports, endpoints, screens, and masked health findings), never source text or secret values. It also sends each repository's parts and workflow, read from its manifests and reduced on this machine to package names, workspace lists, CI stage names, CODEOWNERS lines and branch words (ODIN-206); report the parts found and the workflow drafts waiting for a manager (odin_rule_layers). Report in a few short lines what was sent (items, links, findings, removed) and the server's report from the output. If it printed an error, say what it was and what to do.
