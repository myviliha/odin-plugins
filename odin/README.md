# ODIN for Claude Code

**Install:** `/plugin marketplace add myviliha/odin-plugins` and `/plugin install odin@viliha`, then sign the hooks in once with the command below. **Or in one command, for every session of this user:** `curl -fsSL https://api.viliha.com/install | sh`. It asks for your
personal token (ODIN console, Settings, API tokens), keeps it in the macOS Keychain (else `~/.config/viliha/token`, readable
only by you), fetches this plugin from ODIN and installs it with `claude plugin install odin@viliha --scope user`. Run it
again to update.

Your company's projects, rules and decisions in Claude Code through ODIN's hosted MCP, the gate that checks each action, and
every session recorded on ODIN's server. Nothing of the framework or of a project's record is on this machine (ODIN-35, ODIN-61).

- **MCP:** `https://api.viliha.com/mcp`; Claude Code opens the browser to sign in the first time.
- **The gate:** before each tool call the plugin asks ODIN whether it may run (the rule cards read, no forbidden command, nothing
  sent outside the project); a refusal names what to read, which the agent reads with `odin_read`. At a session's start it loads the
  project's context. The project is found from the repository's remote; it sends the command or the file path, never a file's
  content. If ODIN cannot be reached, the call goes ahead and you are told it was not checked.
- **Sessions:** the sign-in on this machine is you, not a company. Each conversation works in one ODIN session (`S-XXXXXX`), limited
  to a company and the projects you choose; the plugin keeps the session the tools gave the conversation and sends it as the
  `Odin-Session` header on every gate, events and context call. Without a session the gate checks only what is harmful anywhere and
  records nothing, and ODIN says so. A session never switches company or project: open a new chat in that project's folder, or end
  the session (`odin_end_session`) and start another.
- **Personal stays personal:** only work in a repository of one of your projects (or the project `VILIHA_PROJECT` names) is
  recorded; anything else on this machine is not. `VILIHA_RECORD=off` pauses recording.
- **The watch:** after each action it checks whether a file was emptied or a tracked file lost nearly all its lines, and reports
  that as a miss (paths and line counts, never content); ODIN alerts your administrators and learns a gate rule from it.
- **Recording:** the hooks send each step (session start, prompt, tool, edited file, finish) to ODIN. Shorter output, below, is off until your company turns it on.
  A prompt's text is kept only if your company turns that on; otherwise only its length.
  Right after your agent shows you a list of work, ODIN compares your answer with a plain yes; whether its text is kept is
  the same choice of your company's. The list waits in
  `~/.config/viliha/sessions`, readable by you only, until you answer.
- **Memory:** in Claude Code, ODIN keeps one file of its own in Claude's memory for the folder
  (`~/.claude/projects/<folder>/memory/odin.md`): how you work, the project's rules and where things are, so a session starts at once.
  Only your account on this computer can read it. It holds one project and no credential, is replaced at each session's start and
  removed when you no longer reach the project. Your agent's own notes are never touched. `VILIHA_MEMORY=off` keeps none.
- **Token for the hooks:** a personal token (Settings, API tokens, Create personal token: read-only, acting as you) in
  `VILIHA_TOKEN`, or on macOS in the Keychain:
  `security add-generic-password -s viliha -a token -w "$(pbpaste)"`. Optional: `VILIHA_PROJECT` names the project.

## Shorter command output (ODIN-125, ODIN-1047)

A feature of paid ODIN plans, off until your company's administrator turns it on in the ODIN console; you can turn it off for yourself
there, or on one machine with `VILIHA_SHORTEN=off`. While it is on, a long output of a test run, a build, an install, a linter, git or
a log that worked reaches the agent without the lines that say nothing. A long search or listing has each repeated path written once,
and past a set number of matches in one file the rest are counted and the file named. Errors, failures and warnings stay, the command
itself is never changed, the text of a shown line is never changed, and a failed command is read whole.

The rules of what to leave out are not in the plugin: ODIN gives them when asked, and only while the feature is on for you. When your plan
ends, you sign out or ODIN cannot be reached, you get the full output.

The command and its output never leave this machine. ODIN is sent counts only (the kind of command, the characters before and after, the
lines left out) and, to show what share of command output was covered, totals of characters, which the console shows. The full output is kept in `~/.config/viliha/outputs`, readable only by you: the last 50,
cleared after a day when the next one is kept. An output that holds a known kind of key is neither shortened nor kept.

## Environment variables (ODIN-947)

A repository's variables live in ODIN Vault, per environment (development, staging, uat, production and more). `/odin:env`, or
`node scan/env.mjs` in a terminal:

- `run --project <id> --repository <id> [--env development] -- <command...>`: starts the program with the variables in that one
  process. Nothing is written to disk. When an agent runs it, or the output is not a terminal, each secret value in the output is
  shown as `[ODIN:KEY]`.
- `pull [--env development] [--file .env.local]`: writes the config values to a file git ignores, with mode 600. Secrets are only
  comments in it.
- `ls [--json]`: the variables, their type, the environments that hold a value, and who changed them last. Never a secret's value.
- `set KEY [--env a,b] [--type secret|config]`: saves a value read from a pipe or a hidden prompt. Never from the command line.
- `diff --env a --env2 b`: keys in one environment only, and same or different for the rest, by fingerprint.
