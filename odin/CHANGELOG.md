# ODIN plugin changelog

## 0.7.50 (2027-01-02)

- `/odin:check` runs every script of a package that only looks and asks for types or lint, whatever the script is called (ODIN-1168). A
  script that may do more, has no plain name or is reached by nothing is named, and not started.
- The doctor says by which setting a rule is off (ODIN-1168).
- `/odin:map` tells programs of one repository apart by their folder, and reads the routes of NestJS with their version and guards
  (ODIN-1169). `--dry-run` lists what would be sent.
- `/odin:release-check` names migrations that only look harmless (ODIN-1169).

## 0.7.49 (2027-01-01)

- `/odin:tests` picks tests of Go one by one (ODIN-1151): tests, examples and fuzz tests, through packages, modules, `replace`, methods that
  an interface runs, `init`, `TestMain`, and files of any language put into the program. Until now a changed Go file counted for its whole
  package. Each package's tests run in one go, with the fewest build tags that build them on this machine. Where the code does not say what
  a test uses, such as a program whose name is worked out or code a tool has yet to make, the test is always picked. ODIN asks for every
  picked Go test each time, also one that passed; Go itself may answer from its own cache.
- `/odin:check` runs the picked Go tests, where it ran all of them each time. It names a picked one that
  never ran, and does not take a run that was cut off or did not build for one that passed (ODIN-1151).
- `/odin:map` sends the functions, methods, types and tests of Go files, as it does for the other languages (ODIN-1151): names, lines, a
  hash, doc comments and links, never the code.

## 0.7.48 (2026-12-31)

- `/odin:tests` finds more of what a test uses, or always picks the test (ODIN-1154): a built program whose source has another name, setup
  files named at the top of a workspace or through a constant, a program or worker whose name is worked out, another package's folder,
  `npm run`, a package's own command, and rarer forms of Jest, Mocha, Bun, Deno and Rust.
- `/odin:check` tells each error with its file, its line and the tool's own fix, marked sure or only suggested (ODIN-1150). It changes no
  file. It leaves out a check of types that your change cannot reach, and names it; `--all` runs it, and a pipeline always does.
- `/odin:check` names a package that has settings for its types and nothing that checks them (ODIN-1154).
- `/odin:speed` compares your project's TypeScript checker with a native one you already have: both times, and every error only one of
  them tells (ODIN-1150). It installs nothing, and your project's own checker still decides before a merge.
- In a pipeline, `/odin:check` also runs a few tests that were not picked, 10 unless `odin-tests.json` says another `sample` (0 turns it
  off), so ODIN hears of what it missed (ODIN-1150).
- With `"reads": true` in `odin-tests.json`, your computer keeps which files a test of Node's own test tool read: names and prints, never
  what stands in them, and nothing of it is sent (ODIN-1150). A test is left out by it only where ODIN says that it passed on this very code
  and uses nothing but files, and every file it read is as it was.
- `/odin:tests` picks tests of Python one by one (ODIN-1151): pytest and unittest, with fixtures, `conftest.py`, plugins, packages that hand
  names on, patches by text, and programs a test starts. Until now a changed Python file counted for its whole package. Where the code does
  not say what a test uses, the test is always picked. A Python test that passed still runs again each time.
- ODIN hears which definitions use nothing outside the code but files, by name (ODIN-1150). Python's are not among them yet.

## 0.7.47 (2026-12-31)

- `/odin:tests` names the tests your change can reach, and why (ODIN-1137, ODIN-1138, ODIN-1139). It learns from each run what it had not
  named, and then names it for changes like it (ODIN-1140). It only advises: before a release every test runs.
- A test that passed on the same code needs no new run for a while (ODIN-1141). A pass on your computer counts for you only. A test that
  uses the network, the clock, chance or a database always runs, unless the repository's `odin-tests.json` says that it is safe.
- `/odin:check` checks the repository or runs its tests with one command and a short result (ODIN-1142). The full output stays on your
  computer.
- When your agent adds a function, ODIN names at most three that may already do it (ODIN-1143). It holds nothing. Only the new names are
  sent.
- `/odin:speed` finds slow build and test settings and measures a faster one on your computer (ODIN-1144). It changes no file.
- When your company refuses what ODIN has not checked and an action names a project ODIN does not find, the reason now says so
  (ODIN-1117). It said to check the connection.
- `/odin:login` gives the install command that signs in again (ODIN-1116). Without `--sign-in` the installer keeps the sign-in you have.
- For the first five ODIN hears names and hashes: definitions, tests, files and folders. Never source text, test output or a value.

## 0.7.46 (2026-12-29)

- When an administrator stops all agents, an answer ODIN gave before is used again for 3 seconds at most, counted from when it was
  asked (ODIN-1016). It was up to 120 seconds.
- The checks start without a shell, so they also run on Windows, and commands run through PowerShell and Monitor are checked as Bash
  commands are (ODIN-1097). This needs Claude Code 2.1.139 or newer: on an older one the checks do not start, so update it first.
- `/odin:login` says to run the install in Git Bash on Windows (ODIN-1095).

## 0.7.45 (2026-12-28)

- An edit that skips a test, leaves only one test running or removes a test is held for a person, as a loosened assertion already was
  (ODIN-776). A changed expected value is only noted. Your computer compares the code and sends ODIN the name of the sign, never the code.
- `/odin:release-check` checks a release before it goes out (ODIN-768): whether the old version can serve while the database migration
  runs, and whether the way back is said. Only each statement's kind and table name are sent, never the file.

## 0.7.44 (2026-12-27)

- When a command or an edit fails, the next try of it is checked with ODIN again instead of using the answer of a moment ago
  (ODIN-747). ODIN can then notice an agent that repeats the same failing step and pause it for you. Nothing new is sent or kept.

## 0.7.43 (2026-12-27)

- ODIN counts what your agent uses (ODIN-747): for each reply the name of the model, its token counts, the time and the reply's id, read
  from this conversation's transcript and its helpers'. No prompt, answer, file name or command is sent for it. Ask your agent "what did
  my agents use this month" to see it with an estimated cost. Nothing is limited. Your company sees a project's totals, never yours by
  name. It is counted only where your work is recorded, and not while ODIN is paused. What an agent used before you chose a project is
  never counted to that project. The plugin keeps the time of the last reply it counted on your computer, and nothing else.

## 0.7.42 (2026-12-27)

- Nothing changes in Claude Code. Inside, the hooks are now one part that knows no agent and one small adapter for Claude Code
  (ODIN-1076), so other AI agents can be added without changing the checks. An agent that cannot hold an action for you will have it
  refused, and will be told to ask you.
- Each checked action tells ODIN the name of the model that asks for it (ODIN-756), so your company's audit log can say which model did
  what. It is read from the end of this conversation's transcript; nothing else of the transcript is sent.

## 0.7.41 (2026-12-27)

- A conversation stays in its ODIN session when Claude Code gives it a new id (ODIN-1030): when you send it to the background, and when
  you start it again with `--resume`. You are not asked which session to use. A session you resumed in another agent since is not taken
  back, and a fork you make to work beside the first starts without one. To know the earlier conversation, the plugin reads the last
  lines of your transcripts on this machine; nothing of them is sent.
- When the context window is full, ODIN saves where the work stands before Claude Code compacts it, and gives it back whole after
  (ODIN-1031): the goal, the work in flight, what was decided, what waits, the next step and what to avoid. When ODIN cannot be reached
  the compaction goes on, and your agent tells you that the state was not saved.
- ODIN starts to learn when an agent writes a slow or needless algorithm (ODIN-1066), such as a loop inside a loop over other data or a
  sort written by hand. For now it only watches: nothing is said and no edit waits. The plugin looks at the edit on this machine and
  sends the name of what it saw, never the code.

## 0.7.40 (2026-12-26)

- One yes covers the work your agent listed, where ODIN has turned it on for your company (ODIN-1061): Claude Code shows the steps when
  the turn ends, and a plain yes in your next message covers those steps and nothing else. ODIN is told which list you were shown. A
  "yes" sent before you saw the list, a background notice or a prompt your agent scheduled never counts; there you confirm at a link.
  The list carries a short title; a ticket is shown when there is one and is never needed.
- ODIN is quiet by default, where it is turned on for your company (ODIN-1062): a prompt after which nothing changed adds nothing to
  your agent's context, not even the "ODIN context:" line. The line comes at the start and when a part of it changes. If an answer
  never reached your agent, the next prompt asks for it again; the plugin keeps only the time it asked, on your machine.
- A helper agent's calls of ODIN's tools are named to ODIN, so a helper is told what it needs and its lead still hears it (ODIN-1063).

## 0.7.39 (2026-12-26)

- The line with your company, project and session no longer goes missing when ODIN answers slowly (ODIN-1070): a slow request is asked a
  second time, and if ODIN still does not answer, your agent gets this session's last line and is told so. It is read back from the
  conversation's own transcript, so nothing new is kept on your machine, and a line of another session is never shown.
- Each step is quicker in a long conversation: the transcript is read from its end, not whole.

## 0.7.38 (2026-12-26)

- The engineering standard is enforced in Claude Code (ODIN-930): the gate is told which sub-agent makes a call, the name of the
  staged diff a commit would record (a hash and its file names), the names of the files that tell the repository's kind, and an ARIA
  role an edit writes by hand (only the role). Never a file's content or a diff.
- A project's standard only warns until a person approves it on the console; a high-risk change still asks you.

## 0.7.37 (2026-12-25)

- Shorter command output also covers searches and listings (`rg`, `grep`, `git grep`, `find`): a file or folder path repeated on
  many lines is written once, and past a set number of matches in one file the rest are counted and the file named. The lines shown
  are as they were, warnings and errors are never cut, and the full output is kept (ODIN-1047).
- A command followed by `head`, `tail` or `sort`, or ending `2>/dev/null`, is now recognised.
- The console can show what share of command output was covered: ODIN is sent totals of characters only, while the feature is on.

## 0.7.36 (2026-12-25)

- Shorter command output, a feature of paid ODIN plans (ODIN-125, ODIN-1047): off until your company turns it on; the
  command and its output never leave your machine.
- The code map knows what is inside each file (ODIN-1038 to ODIN-1046): `/odin:map` also sends the functions, classes, types and test cases of TypeScript, JavaScript, Rust and Python files with their lines, doc comments and which definitions they call, each link certain, inferred or guessed, and each pipeline job's kind, environment and path filters. Never a function's body, a constant's value or a pipeline's commands. A call on a value is followed by the types written and returned in the code; a name of one word found in only one place is no longer guessed.
- In Claude Code a session starts with a few lines (the goal, the work in flight, the next step, what to avoid) and reads the rest from
  a file ODIN keeps in Claude's own memory for the folder: how you work, the project's rules and where things are. It is yours alone,
  holds one project and no credential, and is removed when you no longer reach the project. `VILIHA_MEMORY=off` keeps none (ODIN-1020).

## 0.7.35 (2026-12-24)

- A company can choose that agents change, run and send nothing while ODIN cannot check them (unreachable, an error, an expired sign-in or the rate limit); reading goes on. The default stays as before (ODIN-1016).

## 0.7.34 (2026-12-24)

- The agent no longer works out "Finished HH:MM · took Xm Ys" (ODIN-1009). It ran commands for it and still wrote a wrong time, while
  the line shown when the turn ends ("ODIN · took 18s") is measured.

## 0.7.33 (2026-12-24)

- The gate sends the commit a branch is at and how many commits it has (ODIN-1003), so ODIN can tell the next agent which commit was
  last tested and how many commits the code has moved on since. Never a file or a command's output.

## 0.7.32 (2026-12-23)

- No more "Stop hook reported a problem" after a turn that edited files (ODIN-990): the reminder to keep the working state now
  comes at the first edit, during the turn. The Stop hook still asks if it was not kept.

## 0.7.31 (2026-12-23)

- A new sign-in takes effect at once (ODIN-988): the hooks' relay kept the token it started with, so after `/odin:login` every
  action could still be checked, and warned "NO SESSION", under the old sign-in until the relay had been idle for 30 minutes.
- The package version now carries 0.7.30's changes too: 0.7.30 was released without its version number.

## 0.7.30 (2026-12-22)

- `/odin:login` (ODIN-982): the approval page no longer offers to limit a machine; the sign-in is the person only.
- `/odin:env` and `scan/env.mjs` (ODIN-947): a repository's environment variables from ODIN Vault. `run` starts a program with
  them in that one process and writes nothing to disk; when an agent runs it, or the output is not a terminal, each secret value
  in the output is replaced by `[ODIN:KEY]`, also when it is split across chunks. `pull` writes the config values only to a file
  git ignores, with mode 600. `ls` lists keys, types and environments, never a secret's value. `set` reads the value from a pipe
  or a hidden prompt and refuses one given on the command line. `diff` compares two environments by fingerprint.

## 0.7.29 (2026-12-22)

- The gate is faster (ODIN-518): a plain allow for the same edit target or command is reused for two minutes in the same session,
  company, project and ODIN session, never for a push, a commit, a sub-agent, while agents are stopped, or for an edit the machine
  flagged (a test that loosens its assertions, ODIN-538; the first file in a new folder, ODIN-517): those are judged every time.
- A new service is caught at its first file or its scaffolding command (ODIN-517): the gate asks before `cargo new`, `pnpm create`
  and the like, and before the first file written into a new folder under crates, apps, packages or services.
- A sub-agent starts with ODIN's brief added to its prompt: the session, the working state, the rules for its task (ODIN-930).
- `/odin:review` reviews a change with ODIN's staged method and the change's requirements, business case and architecture, and
  checks for hard-coded values (ODIN-932).
- The session start sends the machine's timezone, so a person with none set gets theirs (ODIN-933).
- `/odin:map` sends each repository's parts and workflow from its manifests, reduced on the machine (ODIN-206), and finds screens
  in Remix, SvelteKit, Nuxt, Astro and routers defined in code, reading .vue, .svelte and .astro files (ODIN-185).
- Every ODIN manifest carries one version, checked by a test, the plugin is validated in CI, and the changelog is dated (ODIN-190).

## 0.7.28 (2026-12-22)

- The prompt hook no longer fails with "hook failed, ended without an exit code" (ODIN-905). It keeps its own budget of 3.5 seconds,
  under Claude Code's limit: when ODIN is slow to answer (a busy machine, a deploy), the prompt still gets its time and the line that
  ODIN could not be reached, and the hook exits cleanly. The sign-in token is read from the Keychain once per hook, and the prompt hook
  is given 10 seconds.

## 0.7.27 (2026-12-19)

- The sign-in on your machine is you, and each conversation works in one ODIN session (ODIN-686, REQ-DEVICE-GRANTS FR-15, FR-16).
  The plugin sends the session the tools gave the conversation (start, resume or fork) as the `Odin-Session` header on every gate,
  events and context call, through the relay or directly, and on `/odin:map`'s upload (`--session`); `Odin-Conversation` is sent as
  before, now on the events too. Inside a session no company choice is sent: the session's company is the one ODIN uses. Without a
  session, what ODIN answers (the gate's "NO SESSION" notice, events not filed) is shown to you and the agent in ODIN's words.
- `/odin:project`, `/odin:personal` and `/odin:space` work within the session's projects; for anywhere else they say what to do,
  never switch: best, open a new chat in that project's folder and start or resume a session there; or end this session first
  (`odin_end_session`) and start another.
- `/odin:login`: click Approve this device and leave Advanced closed; the console may ask for your second factor first.
- The relay has a new address, so a relay of an earlier version still running after the update is not used: it would not pass the
  session on. With a server older than ODIN-686 nothing changes: it ignores the header.

## 0.7.26 (2026-12-17)

- The Plugin has a new licence. It is no longer MIT: it may be used only with the ODIN service, under an account in good standing,
  and may not be copied, changed, passed on or run against another server. Versions published before 0.7.26 stay under MIT for the
  people who already have them. Nothing else changes in how the plugin works.

## 0.7.25 (2026-12-17)

- Nothing of ODIN's is written into your repository any more. The map scan kept its list of sent files in a hidden folder inside the
  scanned folder; it now keeps it in your own configuration folder (`~/.config/viliha/map`), so a scan is as quick as before and the
  repository stays a normal repository. A folder an older version left behind is taken over once and removed.
- `/odin:export` is gone: ODIN no longer writes rule files (AGENTS.md, CLAUDE.md, Cursor rules) into a repository. Your agent gets the
  rules from ODIN while you are signed in. `/odin:import` still reads your own files and writes nothing.

## 0.7.24 (2026-12-16)

- `/odin:map` sends a large scan in several requests, each under the server's 1 MiB; before, a scan of a few thousand files went in one
  request and was refused (413). It also works with the plugin's own sign-in, once ODIN's server has ODIN-655: that sign-in stays
  read-only and may send the code map only.

## 0.7.23 (2026-12-16)

- `/odin:plugin <plugin> configure` walks a connection step by step in any plugin, AWS, Google Cloud and Azure included, and
  `/odin:plugin <plugin> <action>` runs one action, showing only what the person's ODIN permission allows; a change is held for
  approval. `/odin:do <what>` does anything else the console can do, through the matching ODIN tool, within the same permission
  (ODIN-647). The tools they use (`odin_cloud_setup`, `odin_connect_cloud`) work in every agent, not only Claude Code.
- The reminder to keep the working state now comes right after a commit, push, merge or merge request, as a line of context while the agent
  is still working. Before, it only came when the turn ended, and showed as "Stop hook reported a problem" (ODIN-343). The end-of-turn
  hold stays as the fallback.

## 0.7.22 (2026-12-16)

- The line at the top of a reply no longer depends on how the hook names its conversation. When the tools put a conversation in an ODIN
  session (start, resume or fork), the hook keeps that session id and sends it with its context request; ODIN checks it is the
  person's own live session and answers the same company, project and session the tools show. The answer also says which rule decided
  it. Any agent's adapter can do the same: ODIN, not the plugin, decides (REQ-SESSIONS 9a).

## 0.7.21 (2026-12-15)

- The line at the top of each reply now follows the session the tools are in. Claude Code runs a hook through a shell, so a hook named its
  conversation by that throwaway shell and never found the session the tools had attached: the line said another company and "No
  session" while the calls were in the right company and session. Every hook now starts with `exec`, so a hook and the tools name the
  same conversation.

## 0.7.20 (2026-12-14)

- `/odin:graph` shows how a project's documents connect (`odin_knowledge_graph`): who made, read, asked about and shared each, and when, in
  order. `odin_save_context` saves what a person read or shared where ODIN cannot see it (a web page and the questions asked, a message in
  Slack), private unless the person says to show it to the project. A person sees their own reading; colleagues' reading shows only when
  the project turns it on (`odin_set_activity_sharing`).

## 0.7.19 (2026-12-14)

- `/odin:knowledge` shows what a project's documents say (`odin_brain`): where they disagree, which are copies, the topics and sources. For a
  language ODIN's patterns do not read, the agent reads the documents and sends the quantities it finds (`odin_record_claims`, each checked
  word for word against the document). The agent never settles a conflict or chooses a copy: the person does.

## 0.7.18 (2026-12-14)

- `/odin:probe` checks that ODIN's gate holds on this project (`odin_probe_gate`): sample actions put to ODIN's rules, nothing run, nothing
  written. It says what held and what it does not test (whether this computer has the plugin; an agent running without it).

## 0.7.17 (2026-12-14)

- Customer prompts into ODIN context. `/odin:prompts` reads a prompt (pasted, a file or folder, or the repository's CLAUDE.md, AGENTS.md and
  Cursor rules) as a bundle: rules, decisions and requirements become drafts for a person to accept; facts, procedures, templates and
  examples are kept with the tools that hold them; a role and a one-off task stay in the prompt. It shows what it found first
  (`odin_convert_prompts` with `dry_run`) and writes only on a yes. The same statement in several files is merged, and a statement that
  says the opposite of one already in the record is flagged. Credentials are left out.
- `/odin:drift` checks the prompt files against the accepted record on demand (`odin_check_prompt_files`): what the record already holds,
  what the files say that it does not, what contradicts it, and whether the ODIN block in a file is out of date.

## 0.7.16 (2026-12-11)

- Fix: linking a folder ("Hey Odin, link this folder to my project") failed in a real session with "this conversation never told ODIN which
  folder it is in". The session start, and every call the gate makes, went to ODIN without the conversation's id, so ODIN could not keep the
  folder under it. They now send the same `Odin-Conversation` id as the MCP calls and the context call, directly and through the relay (the
  hook works the id out and the relay forwards it only when it has ODIN's own shape). Update to this version, then start a new session in the
  folder to link it.

## 0.7.15 (2026-12-11)

- Folder links per machine. The plugin keeps a random machine id in `~/.config/viliha/machine-id` (only the person can read it) and sends it, the
  computer's name, the folder's name and a hash of the folder's path and of each parent's (never a path) when a session starts and with each
  prompt's context request. ODIN registers the computer under the person's account, and a folder the person linked to a project on this
  computer opens in that company and project with no repository needed. `odin_link_folder`, `odin_folder_links`, `odin_unlink_folder` and
  `odin_forget_machine` are the agent's tools for it.
- A folder ODIN cannot match no longer opens in the token's company. The session start says the token's company is only a default, loads no
  company's working state, shows earlier work as background only, and, when the folder's name matches one of the person's projects in any
  company, asks them to confirm it before switching (the PULSE folder that opened in another company, 2026-12-11).
- Claude Code's install command names other agents it finds on the computer and says how to connect each; it changes none of them.

## 0.7.14 (2026-12-10)

- ODIN sessions (REQ-SESSIONS). `/odin:session` starts a session limited to the company and projects you choose; `/odin:resume [id]`
  lists your sessions (id, company and project, what you were doing, status) and resumes one in this conversation, in any agent. The
  context line now carries the session id, because the hook sends this conversation's id with its request. A conversation with no
  session is told in that line to ask you which company and projects it is for (the company can turn this off).

## 0.7.13 (2026-12-10)

- A session's events go to the company it chose (ODIN-551). The hook sends the session's chosen company (`odin_switch_company`) beside
  its events, as it already did for the context line, so a personal token files each session's work in that session's company. A
  token bound to one company files nothing in another, and its context line says NOT SWITCHED with the fix.
- `/odin:login` asks for a personal token with no project chosen, and to approve the browser sign-in with no project ticked: a token
  bound to one company or project kept every session, its events and the gate there. The installer (`api.viliha.com/install`) asks ODIN
  whether a token is bound (`GET /v1/me`, `credential.bound`) and refuses one that is. Every ODIN token starts with odink_, so the
  prefix says nothing.

## 0.7.12 (2026-12-08)

- Each Claude Code session's calls to ODIN's tools name their conversation (ODIN-551). Claude Code sends no conversation id to MCP
  servers, so ODIN kept one company and project for every Claude Code session of a person: switching company in one session moved the
  others, and their tool answers showed the wrong company (a session in PULSE AI LABS answered with RESOLVE LABS). The plugin now gives
  ODIN's server a `headersHelper` that sends `Odin-Conversation`, made from the Claude Code process (its id and start time, hashed with
  the machine's name): the same for the whole session and across reconnects, different in every other session, and never a credential.

## 0.7.11 (2026-12-05)

- One plugin again. The copy published from viliha/odin-plugins and this one had drifted apart since 0.7.3: each carried changes the
  other did not. This version holds both. Back from the published copy: the remotes below a folder (ODIN-338), the turn's last
  answer (ODIN-340), the working state kept before a turn that changed work ends (ODIN-343), the plugin's version at the session's
  start and `/odin:version` (ODIN-350, 357), `/odin:help` (ODIN-360), and the marketplace files (Codex manifest, icon, privacy policy,
  license). Kept from this copy: the gate-outcome link (ODIN-436), a colleague's allow reason (ODIN-469), loosened tests (ODIN-538),
  the kill-switch latch (ODIN-540), the files a commit or push ships (ODIN-541), each session's own company and project (ODIN-551).
  viliha/odin is the source from now on; odin-plugins is published from it.

## 0.7.10 (2026-12-04)

- An edit that loosens a test is held for a person (ODIN-538): the hook compares an Edit, MultiEdit or Write of a test file with what it replaces on your machine, and when an exact assertion became a weaker one, a tolerance widened, an assertion was commented out or removed, it sends the server only the kind of change (never the code). The server asks you under the `loosened-test` rule, which a company can set to watch, steer, ask or block.
- The company's kill switch holds when ODIN cannot be reached (ODIN-540): once ODIN's server has said an administrator stopped every agent of the company, the gate keeps refusing every action that changes, runs or sends, until a fresh answer from that company says the agents run again (one entry per company, so another company's answer never lifts it). It remembers only the reason and the time, in `~/.config/viliha/agents-stopped.json`; reading goes on. With no stop in force nothing changes: an unreachable ODIN still lets a call go ahead and says so.
- Each session keeps its own company and project (ODIN-551). Switching company or project in one tab or session no longer changes another: a new session in another tab showed the project of whatever session had chosen last. A session's choice (odin_switch_company, odin_set_focus) is kept on your machine under that session's id, two ids and a time in `~/.config/viliha/sessions`, and sent with the context line and the gate's checks together with the folder's repository. A session that chose nothing follows its folder, then your default. Session files not used for 7 days are removed (`VILIHA_SESSION_KEEP_DAYS`).
- Earned autonomy (ODIN-541): before a `git commit` the gate sends the names of the files the commit could record (the working tree and the index together, a rename as two paths), and before a `git push` the files it would ship, at most 500 and never their content. When a change touches a symbolic link or a submodule, or the list cannot be read, nothing is sent and ODIN proves no kind of work from it. ODIN uses the list only to tell what kind of work it is: it never lets a push through on it.

## 0.7.9 (2026-12-02)

- A tool that only reads files on your machine (Read, Glob, Grep) no longer waits on ODIN's gate (ODIN-521): the server always allowed it, and asking cost about half a second a call. Edits, writes, shell commands and every other tool are still checked.

## 0.7.8 (2026-12-01)

- Agents see each other's work (ODIN-469): the gate's call carries the session's git branch, so the presence ODIN records on an edited file names its ticket; and an allow that comes with a reason (a colleague changing the same file, a steer) reaches the agent as context instead of being dropped. It grants nothing: Claude Code's own permissions still apply.

## 0.7.7 (2026-12-01)

- The watch's false alarms, again (ODIN-455): a tracked file deleted with `rm` is no longer reported as damage, staged or not, since git gives it back whole (`git restore`); a file still there that lost nearly all its lines still is. The count reads as git counts lines ("lost 125 of 126", not "of 127").

## 0.7.6 (2026-11-29)

- The watch's false alarms (ODIN-432): a change already staged (`git add`, `git rm`) is deliberate, so a file deleted on purpose during a refactor is no longer reported as damage; an unstaged deletion still is. The miss now reads "<file> lost N of M lines" instead of "cut <file>", which was read as the `cut` command.

## 0.7.5 (2026-11-29)

- The gate's decisions are linked to what the tool did (ODIN-436): the PreToolUse hook sends the tool's id, and the PostToolUse and PostToolUseFailure hooks send the same id with whether it worked. Nothing of the tool's result is sent.

## 0.7.5 (2026-11-27, published from odin-plugins)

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
