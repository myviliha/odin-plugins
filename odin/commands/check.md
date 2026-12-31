---
description: Check this repository, or run the tests the current change reaches, with one command
argument-hint: [check | test] [--all]
---

First check odin_state. If ODIN is paused or off for me, put `--offline` behind the second command and leave `--project` and `--session` out: then nothing is sent, and every test runs. Say so in one line.

From the repository I am working in, for types and lint:

`node ${CLAUDE_PLUGIN_ROOT}/scan/check.mjs check`

For tests:

`node ${CLAUDE_PLUGIN_ROOT}/scan/check.mjs test --project <project id> --session <session id>`

I asked for: "$ARGUMENTS". `check` is the first command only, `test` the second only, nothing is both, one after the other. Put `--all` behind the second when I gave it.

Use the project from odin_focus when I gave none, and this conversation's ODIN session id (S-XXXXXX, in the ODIN context line). A run can take minutes: give it the time, or run it in the background.

It finds the commands in the repository's own files (Cargo, Vitest, Jest, node, pytest, Go) and runs them here. Tests that failed last time come first; while one of them still fails, nothing else runs. Then come the tests the change can reach. `--all` then runs every test: do that before a merge into a shared branch and before a release. Tests that need a browser are named, not run. When ODIN cannot be asked, every test runs.

It prints a short result and where the full output is. Read that file only for what the short result leaves open. The output stays on this machine. ODIN is sent names and hashes: the definitions that changed and what they call, a hash of each file, and the names of the tests that ended; never source text or output.

Tell me in a few short lines what ran, what failed and why, and what ODIN had not picked.
