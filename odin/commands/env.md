---
description: Run a program with this repository's environment variables from ODIN, or list, pull and set them
argument-hint: [run|pull|ls|set|diff] ...
---

First check odin_state. If ODIN is paused or off for me, say so in one line and stop.

Take the project from odin_focus when I gave none. When I named no repository, find it with odin_project_repositories: pick the one
whose remote matches this folder's `git remote get-url origin`, and ask me when none or several match.

Then run, from the repository's folder:

`node ${CLAUDE_PLUGIN_ROOT}/scan/env.mjs <command> --project <project id> --repository <repository id> --session <session id> $ARGUMENTS`

Use this conversation's ODIN session id (S-XXXXXX, in the ODIN context line); with no session, leave `--session` out.

The commands:

- `run [--env development] -- <command...>` starts the program with the variables in that one process. Nothing is written to disk.
  Its output comes to you masked: each secret value is shown as `[ODIN:KEY]`. Secrets you may not receive are withheld and named
  on one line. Report the program's result, not the masks.
- `pull [--env development] [--file .env.local]` writes the config values to a file git ignores. Secrets are only comments in it.
  If the file is not ignored, it refuses: tell me to add it to .gitignore.
- `ls [--json]` lists the variables: key, type, the environments that hold a value, and who changed it last. A secret shows as
  `secret (locked)` and never with a value.
- `set KEY [--env a,b] [--type secret|config] [--description <text>]` saves a value. The value comes from a pipe or a hidden
  prompt, never from the command line.
- `diff --env a --env2 b` says which keys are in one environment only, and for the others whether the values are the same,
  by fingerprint.

Never ask me to paste a secret into this chat. For a secret, give me the console link from odin_env_secret_link, or tell me to run
`odin env set KEY` in my own terminal, where I type it at a hidden prompt. A config value you may write yourself with
odin_env_set_config. If the output printed an error, say what it was and what to do in one or two lines.
