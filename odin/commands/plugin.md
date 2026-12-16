---
description: Connect a plugin, or run one of its actions, within your ODIN permission
argument-hint: <plugin> configure | <plugin> <action> [input]
---

Work with the ODIN plugin and request in $ARGUMENTS. The first word is the plugin (aws, gcp, azure, github, gitlab, jira, slack...); the rest is `configure` or an action name with its input.

**configure**: call odin_plugin_setup for the plugin and walk me through it one step at a time, giving each step's link and checking with me before the next. For aws, gcp and azure call odin_cloud_setup (for aws with my 12-digit account ID, which you ask for) and give me the launch link; I open it myself in my own cloud account. When I say it is made, call odin_connect_cloud, first with check true, then to connect. For any other plugin finish with odin_connect. A password, token or key never goes through this chat: give me the page from odin_credential_link.

**an action**: call odin_plugin for the plugin and show only the actions my ODIN permission lets me run. Run the one I named with odin_plugin_run. A reading action runs at once. An action that sends or changes something is held: show me exactly what will be sent, ask, and only when I agree call odin_override with the same input and run it again. If I may not do it, say so plainly and who can, from odin_who.

With no action, list the plugin's actions with what each reads or changes. Say what you did and what is left.
