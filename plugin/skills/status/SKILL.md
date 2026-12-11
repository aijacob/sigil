---
name: status
description: Show the status of the latest sigil run, including approvals waiting and questions from stuck agents.
argument-hint: "[run-id]"
---

Show sigil status for $ARGUMENTS (the latest run if empty).

Call the `sigil_status` MCP tool (or run `npx -y github:aijacob/sigil status $ARGUMENTS`). Summarise: tasks done, cost against
budget, anything waiting for the person's approval, and any question a stuck agent asked. For a finished run, call
`sigil_explain` and point to the receipt.
