# sigil plugin for Claude Code

sigil runs coding work as a team of agents that prove their work. Each task runs in its own git worktree, is verified
by your project's tests, reviewed by an independent agent, checked for false claims against the diff, gated for
secrets and risky code, and recorded in a receipt you can share. Your branch never changes until you merge.

This plugin adds the sigil MCP server and these skills:

- `/sigil:run <goal>` plans a run and shows the predicted files, risks and cost for you to approve
- `/sigil:status [run]` shows progress, approvals waiting and questions from stuck agents
- `/sigil:fix --issue 12 | --ci` turns a ticket or failing CI run into a verified fix
- `/sigil:perf-sweep` runs the performance sweep recipe

Install in Claude Code:

```
/plugin install sigil --marketplace aijacob/sigil
```

Setup: run `npx -y github:aijacob/sigil init` in your repository once. Approvals always come from you, through
`sigil approve` or `sigil console`; agents cannot approve their own work.

Full documentation: https://github.com/aijacob/sigil
