# Policy

`.sigil/policy.json` decides what agents may do. It is enforced by the guard hook on every Claude Code tool call,
re-checked on every diff by the security gate, and meant to be committed so the whole team shares it.

Your file is merged over safe defaults. Deny lists only grow: to drop a default rule, name it in `removeDefaultDeny`,
which keeps the exception visible in review.

```json
{
  "deny": {
    "paths": ["infra/prod/**"],
    "commands": ["docker *"]
  },
  "allow": {
    "commands": ["npm test", "npm run *", "npx tsc --noEmit"]
  },
  "network": false,
  "allowShellOperators": false,
  "protectedBranches": ["main", "master", "production", "release/*"],
  "requireApproval": ["auth", "payments", "migrations", "deletion", "dependencies", "ci", "infra", "secrets"],
  "maxFilesChanged": 60,
  "reviewers": ["github-username"],
  "agentTiers": { "reviewer": "read", "builder": "run", "docs": "write" },
  "blockOnHighRiskPatterns": false,
  "removeDefaultDeny": []
}
```

| Key | Meaning |
| --- | --- |
| `deny.paths` | Globs relative to the project. A glob without `/` also matches by file name anywhere, like `.gitignore`. Defaults cover `.env*`, keys, `.npmrc`, `.pypirc`, `secrets/`, `.git/` and `.sigil/`. |
| `deny.commands` | Always refused, even if also allowed. Defaults cover push, remote and config changes, publish, `rm -rf`, `sudo`, `curl`, `wget`, `ssh`, `scp`. |
| `allow.commands` | What agents with the `run` tier may execute. `*` matches anything; `npm run *` also matches `npm run`. Your test, lint, type-check and build commands are added at init. |
| `network` | Allow `WebFetch` and `WebSearch` for the `network` tier. |
| `allowShellOperators` | Leave `false`. When `true`, chained commands are checked word by word instead of being refused. |
| `protectedBranches` | `sigil merge` refuses these without `--yes`. |
| `requireApproval` | Risk categories that always wait for a person, even in auto mode. |
| `maxFilesChanged` | A task changing more files than this is blocked by the security gate. |
| `reviewers` | Requested as reviewers on pull requests opened by `sigil pr`. |
| `agentTiers` | `read` (Read, Glob, Grep), `write` (+ Edit, Write), `run` (+ allowed commands), `network` (+ web tools if `network` is on). |
| `blockOnHighRiskPatterns` | Make high-severity code patterns (SQL concatenation, disabled TLS, `eval`, unsafe deserialisation) block merges instead of only warning. |

## Interactive sessions

`sigil init --guard-all` also installs the guard hook for your own Claude Code sessions in this repo. There, only the
deny lists apply (Claude Code's own permission prompts cover everything else), and the kill switch blocks everything.
