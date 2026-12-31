---
description: Find slow build and test settings here, and measure what a faster one brings
argument-hint: [id to measure]
---

From the repository I am working in:

`node ${CLAUDE_PLUGIN_ROOT}/scan/doctor.mjs`

It names slow settings, the change for each and what to mind. It runs, changes and sends nothing.

To know what one brings on this machine, measure it: the same script with `--measure <id>`, and `--package <name>` for a Rust workspace. It runs the build or the tests several times, so tell me first that it takes a while, and run it in the background. It gives the faster setting as a flag and changes no file.

`ts-native` and `ts-native-ftl` appear where the project is on TypeScript 6 or older and I already have a native checker. Measured, they show both times and every error only one of the two tells. The project's own checker still decides before a merge: say so, and never install a checker or put one in its place yourself. A checker that does not end within 10 minutes is stopped; `VILIHA_SPEED_LIMIT` sets other seconds.

Tell me what was found, and for a measured one the time before and after exactly as printed. Never give a number that was not measured. Change a file only after I say yes to that change, then run `/odin:check` once.
