---
description: Review a change the way ODIN reviews: its purpose, requirements and architecture first, then the code in stages, each finding verified
argument-hint: <the change: a merge request, a pull request, a branch, or nothing for the current branch against develop>
---

Review this change with ODIN's method (ODIN-932): $ARGUMENTS

1. Find the change: its title, description, branch and changed files (for the current branch, `git diff --name-only` against its base). Read the diff.
2. Call odin_code_review with the project, title, description, branch and paths. It returns the stages, the text of the tickets and requirements the change names, the business case, the architecture, decisions and rule cards for those paths, each area with its risk, and what is missing.
3. Work through the stages in order: prepare, understand the purpose, gather the context (read the code around the diff, not only the diff), map the areas, review the design, review by lane, verify each finding against the code, then report and decide. One lane is hard-coding: flag any address, id, email, price, limit, time window, credential, environment name or switch written into the code instead of a setting, configuration, the database or a named constant. Read any passage you need in full with odin_read.
4. Report only verified findings, most severe first, each with where, what, why it matters for the business case, a failure scenario and a fix; then what was good and what could not be checked.
5. Ask me before recording the outcome with odin_review_change. Never review a change you wrote in this conversation as if independent.
