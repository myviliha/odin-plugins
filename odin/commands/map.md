---
description: Scan this project's code and send its structure to ODIN's Company Map
argument-hint: [project id] [--dry-run]
---

First check odin_state. If ODIN is paused or off for me, say so in one line and stop: nothing is scanned or sent.

Otherwise run the scanner for the current project from the folder that holds its repositories:

`node ${CLAUDE_PLUGIN_ROOT}/scan/map.mjs --project <project id> --session <session id> --json $ARGUMENTS`

Use the project from odin_focus when I gave none, and this conversation's ODIN session id (S-XXXXXX, in the ODIN context line); with no session, leave `--session` out. Add `--dry-run` first when I ask what would be sent, and before the first scan of a project: it sends nothing, and shows the languages, the kinds with examples, how many doc comments go along (`--no-docs` leaves them out) how many findings, pipelines and reduced manifests (CODEOWNERS lines can hold email addresses), and a file on this machine that lists each of them (without sizes, hashes and what single definitions call). Show me that before the first send. The scanner sends structure only (file paths, sizes, hashes, imports, endpoints, screens, and masked health findings), never source text or secret values. For TypeScript, JavaScript, Rust, Python and Go it also sends each file's functions, classes, types and test cases with their lines, their own doc comments, a hash of each and which definitions they call or use; and each pipeline job's name, stage, kind, environment and path filters, never its commands. It also sends each repository's parts and workflow, read from its manifests and reduced on this machine to package names, workspace lists, CI stage names, CODEOWNERS lines and branch words (ODIN-206); report the parts found and the workflow drafts waiting for a manager (odin_rule_layers). Report in a few short lines what was sent (items, links, findings, removed) and the server's report from the output. If it printed an error, say what it was and what to do.

If the server's report lists definitions with no purpose (`no_purpose`), and I ask you to draft them: `odin_map_item` with id `missing-purposes` lists them, most-called and untested first. Draft each from its doc comment, tests, commits and tickets, never from a guess; leave out what you cannot tell. Send them with `odin_map_delta`, delta `{"source":"code","purposes":[{"id":"<item id>","symbol":"<name>","purpose":"…","draft":true}]}`. A drafted purpose says inferred until a person confirms it. A purpose you write for code you just wrote goes the same way without `draft`, and for a test also with `protects` (the requirement or behaviour) and `failure` (what a failure means).
