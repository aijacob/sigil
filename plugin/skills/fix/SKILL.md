---
name: fix
description: Ticket-to-Fix. Turn a GitHub issue, Linear or Jira ticket, or the latest failing CI run into a verified fix with sigil.
argument-hint: "--issue 12 | --ci | --linear ENG-1 | --jira PROJ-2"
---

Run sigil's Ticket-to-Fix with these arguments: $ARGUMENTS

Run `npx -y github:aijacob/sigil fix $ARGUMENTS` with Bash. It reproduces the problem with a failing test, fixes the root cause,
verifies, reviews and writes a receipt. It asks the person to approve before starting; do not pass `--yes` unless the
person asked for it. Summarise the result from the receipt.
