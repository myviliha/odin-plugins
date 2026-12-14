---
description: Check this repository's prompt files against ODIN's accepted rules and decisions
argument-hint: [file or folder]
---

Check whether this repository's prompt files still agree with ODIN. Read $ARGUMENTS, or with nothing given CLAUDE.md, AGENTS.md and every file under .cursor/rules/ (skip CLAUDE.local.md and anything personal). Call odin_check_prompt_files with this project and each file's name and whole text. It reads only.

Tell me, in this order and plainly:

1. How many statements are already in the record.
2. What the files say that the record does not (`new_in_file`): list them, and offer /odin:prompts to propose them for a person to accept.
3. What contradicts an accepted rule or decision (`contradicts`): show both sides. A person settles it in the record; do not change either.
4. Whether the ODIN block in a file is out of date: offer /odin:export to replace it.

Do not edit any file and do not commit. This is a check that I ask for, not something that runs by itself.
