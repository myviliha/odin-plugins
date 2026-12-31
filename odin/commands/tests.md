---
description: Which tests the current change can reach, why, and the shortest command that runs them
argument-hint: [--base <branch>]
---

First check odin_state. If ODIN is paused or off for me, say so in one line and stop: nothing is sent, and every test should run.

From the repository I am working in:

`node ${CLAUDE_PLUGIN_ROOT}/scan/tests.mjs --project <project id> --session <session id> --json $ARGUMENTS`

Use the project from odin_focus when I gave none, and this conversation's ODIN session id (S-XXXXXX, in the ODIN context line). It compares the work, saved or not, with the commit it started from, and sends names and hashes: the definitions that changed, what they call, which definitions use something outside the code, and a hash of each file; never source text.

Tell me in a few short lines: how many tests of how many are reached, whole packages with their reason, the `commands`, and `callers_to_check` when what a caller can notice has changed. Run the commands if I asked you to test; those under `apart` need a browser: run them only where this project runs them. The picked tests come first; they do not replace the full run. Not picked, because the code does not say it: examples in Rust's doc comments, a program started by a name made while running, a macro of another crate. `receipts` counts those that passed before on the very same code; the commands leave them out only where an administrator of the project allowed that. Before a release every test runs, whatever was picked.

Where every test is picked because the code map is of another day, say so and offer to send it again (`/odin:map`): the next questions are then answered from it.

After a run of every test, report it, so ODIN learns how well it picks: keep the output in a file outside the repository and call the same script with `--project`, `--session`, `--ran <pick>`, `--log <file>` and `--all`. Leave `--all` out when only some tests ran. Change nothing in between: a run on other code, or one for which everything was picked, says nothing of how well ODIN picks. It reads the output of cargo test, pytest, `node --test --test-reporter=tap`, and the file vitest writes with `--reporter=json --outputFile=<file>`, or jest with `--json --outputFile=<file>` (name one outside the repository, and give it as the log); only the names of the tests that passed and failed are sent. If a failed test was not picked, name it to me.

If it printed an error, say what it was and what to do.
