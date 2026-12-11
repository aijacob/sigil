---
name: run
description: Plan a sigil run for a coding goal and show the ghost run (files, risks, cost) for the person to approve.
argument-hint: "<goal in plain English>"
---

Plan this goal with sigil: $ARGUMENTS

1. Call the `sigil_plan` MCP tool with the goal as `brief`. If the MCP tool is not available, run
   `npx -y github:aijacob/sigil plan "<goal>"` with Bash.
2. Show the person the plan: tasks, files each task will change, risks and the cost estimate.
3. Ask them to approve with `sigil approve <run-id>` (or in `sigil console`). Do not approve it yourself.
4. Once they say it is approved, call `sigil_start` and report progress with `sigil_status`.
