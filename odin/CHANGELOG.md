# ODIN plugin changelog

## 0.7.9 (2026-12-02)

- A tool that only reads files on your machine (Read, Glob, Grep) no longer waits on ODIN's gate (ODIN-521): the server always allowed it, and asking cost about half a second a call. Edits, writes, shell commands and every other tool are still checked.

## 0.7.8 (2026-12-01)

- Agents see each other's work (ODIN-469): the gate's call carries the session's git branch, so the presence ODIN records on an edited file names its ticket; and an allow that comes with a reason (a colleague changing the same file, a steer) reaches the agent as context instead of being dropped. It grants nothing: Claude Code's own permissions still apply.

## 0.7.7 (2026-12-01)

- The watch's false alarms, again (ODIN-455): a tracked file deleted with `rm` is no longer reported as damage, staged or not, since git gives it back whole (`git restore`); a file still there that lost nearly all its lines still is. The count reads as git counts lines ("lost 125 of 126", not "of 127").

## 0.7.6 (2026-11-29)

- The watch's false alarms (ODIN-432): a change already staged (`git add`, `git rm`) is deliberate, so a file deleted on purpose during a refactor is no longer reported as damage; an unstaged deletion still is. The miss now reads "<file> lost N of M lines" instead of "cut <file>", which was read as the `cut` command.

## 0.7.5 (2026-11-27)

- `/odin:help` (ODIN-360): every ODIN command with what it does, read from the plugin's own command files so the list never drifts, plus the plugin version and where the guide is.
- `/odin:version` works (ODIN-357): it read the plugin folder from an environment variable the command shell does not have and crashed, and Claude Code refused the served-version line's `${VILIHA_API:-...}`. Both lines now run in node, with the plugin folder passed in and `~/.viliha/plugin/odin` as the fallback.

## 0.7.4 (2026-11-26)

- `/odin:version` (ODIN-350): the plugin version on this machine, the one ODIN serves for install, and the one-line update when it is behind. The session start also sends the plugin's version, so ODIN says when this machine is behind.

## 0.7.3 (2026-11-26)

- The same context in every folder (ODIN-338): a session started in a folder that is not a repository (such as ~/Documents/projects) sends the remotes of the repositories in its subfolders, so ODIN starts it in their company and project. Only the remotes are read.
- A new session continues where you left off (ODIN-340): when a turn ends, the agent's last answer (at most 2,000 characters, read from the session transcript) is sent with the turn's end, so ODIN can hand it to your next session. The server keeps it only when your company keeps prompts.
- The working state is kept (ODIN-343): a turn that edited files or committed, pushed, merged or opened a merge request asks the agent, once, to update your working state (odin_update_working_state) before it ends, so your next session in any agent continues without rethinking.

## 0.7.2 (2026-11-24)

- Your rules travel with you (ODIN-254): `/odin:export` writes the project's accepted rules and decisions from ODIN into AGENTS.md, CLAUDE.md and Cursor's rules as one marked block, and `/odin:import` proposes the instructions already in those files to ODIN as drafts for a person to accept.

## 0.7.1 (2026-11-24)

- You never have to say "use ODIN" (ODIN-240): every prompt now carries ODIN's short lead for the agent: on a new task, recall what is known and ask the project's rules before planning, think a recommendation through, and get the brief before building a screen. ODIN's server writes the lead and leaves it out while ODIN is paused.

## 0.7.0 (2026-11-23)

- Every reply shows who and where (ODIN-197): at each prompt the plugin asks ODIN for the context line (company, project, space, your name, email and role, the time ODIN received the prompt) and hands it to the agent with the prompt's local time, to open the reply with. The agent closes the reply with "Finished HH:MM · took Xm Ys". If ODIN cannot be reached in time the prompt carries only its time and the closing instruction.
- When a turn ends, Claude Code shows "ODIN · took Xm Ys", read from the session transcript (read only; nothing is written on your machine).
- What the line shows is yours to change in plain words ("hide my email in the header", "show login time", "I am in +05:30"); ODIN keeps it in your persona.

## 0.6.1 (2026-11-23)

- The product is named ODIN everywhere the plugin shows text: its messages, README and manifest say ODIN, not Viliha. Settings that installs depend on are unchanged (VILIHA_TOKEN, VILIHA_API, the Keychain service, the marketplace id and `odin@viliha`).

## 0.6.0

- Company Map code scanner: `/odin:map` scans the repositories under the current folder and sends their structure to ODIN's Company Map: files with sizes and hashes, imports between files, HTTP endpoints, the frontend calls that reach them, and Next.js screens. Source text and secret values are never sent.
- Code health findings, masked: hard-coded credentials, secret-named browser-exposed variables, CORS that allows every origin, and mutating routes missing the auth their neighbours use.
- `--dry-run --json` prints what would be sent. Nothing is sent when recording is off.
- Trust: CHECKSUMS.txt lists the sha256 of every plugin file (`node tools/checksums.mjs check`), and tests pin the plugin's network and process use.

## 0.5.2

- Earlier releases; see the repository history.
