---
name: sigil
description: Use sigil when the person wants a coding goal done by a team of agents with proof (tests, an independent review and a receipt), wants several tasks run in parallel, wants a hard budget, or asks about sigil runs, receipts, approvals, memory or spend.
---

# sigil

sigil runs coding work as a team of agents in isolated git worktrees. Every task is verified by the project's own
tests, reviewed by an independent agent, claim-checked against the diff, gated for security, and recorded in a receipt.
The person's own branch never changes until they merge.

## How to use it from here

Prefer the `sigil` MCP tools when they are available:

- `sigil_plan` to plan a goal. It returns the predicted files, risks and a cost estimate. Nothing runs yet.
- A person must approve the run. Never try to approve it yourself. Tell them to run `sigil approve <run-id>`
  or to use `sigil console`.
- `sigil_start` starts an approved run in the background. `sigil_status` shows progress and any question from a stuck agent.
- `sigil_receipt` and `sigil_explain` show what happened and the evidence for it.

Without the MCP tools, use the CLI through Bash: `npx -y github:aijacob/sigil <command>`.

## Rules

- Do not approve runs, merge results or turn off the kill switch on the person's behalf.
- Report results from receipts, not from memory: quote the checks and review score the receipt shows.
- If the project is not set up, suggest `npx -y github:aijacob/sigil init` and show its preview to the person first.
