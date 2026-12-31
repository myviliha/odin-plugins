---
description: Find slow build and test settings here, and measure what a faster one brings
argument-hint: [id to measure]
---

From the repository I am working in:

`node ${CLAUDE_PLUGIN_ROOT}/scan/doctor.mjs`

It names slow settings, the change for each and what to mind. It runs, changes and sends nothing.

To know what one brings on this machine, measure it: the same script with `--measure <id>`, and `--package <name>` for a Rust workspace. It runs the build or the tests several times, so tell me first that it takes a while, and run it in the background. It gives the faster setting as a flag and changes no file.

Tell me what was found, and for a measured one the time before and after exactly as printed. Never give a number that was not measured. Change a file only after I say yes to that change, then run `/odin:check` once.
