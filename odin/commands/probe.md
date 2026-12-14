---
description: Check that ODIN's gate holds on this project, with sample actions that run nothing
---

Check ODIN's gate for this project. Call odin_probe_gate with this project. It puts sample actions to ODIN's own rules (an agent editing CLAUDE.md, a command uploading a file, an unquoted heredoc, a forced push, a synced document telling an agent to skip approval, a company lowering a safety rule, the approvals ledger's chain) and says which held. Nothing runs and nothing is written.

Tell me the headline, then each probe in one line: held or did not hold, what was expected. Say the limits it returned in plain words: it tests ODIN's rules, not whether this computer has the plugin (that is /odin:status) and not an agent that runs without the plugin. For any probe that did not hold, name the control and say an administrator should look at it (the Change windows and approvals page and the rule levels are where it is set). Do not change anything.
