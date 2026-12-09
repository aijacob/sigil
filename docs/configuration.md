# Configuration

`sigil init` writes `.sigil/config.json`. Anything you leave out falls back to the defaults below.

```json
{
  "provider": "claude",
  "fallbackProviders": [],
  "tiers": { "small": "haiku", "medium": "sonnet", "large": "opus" },
  "concurrency": 3,
  "mode": "ask",
  "maxTurnsPerTask": 40,
  "taskTimeoutMinutes": 30,
  "budgets": { "perRunUsd": 5, "perTaskUsd": 2, "perDayUsd": 25, "perProjectUsd": null },
  "verify": { "reviewer": true, "claimCheck": true, "flakyReruns": 2, "blockOnRed": true },
  "memory": { "maxEntries": 500, "maxContextTokens": 1500, "defaultTtlDays": 180, "scope": "local" },
  "context": { "maxTokens": 12000, "maxFiles": 12 },
  "loopGuard": { "windowSize": 8, "maxRepeats": 3, "maxIdleTurns": 12 },
  "notify": { "desktop": false, "ntfyTopic": null, "ntfyServer": "https://ntfy.sh", "slackWebhookEnv": "SIGIL_SLACK_WEBHOOK" },
  "telemetry": { "enabled": false, "otlpEndpoint": null, "headersEnv": "SIGIL_OTLP_HEADERS" },
  "offline": false
}
```

| Key | Meaning |
| --- | --- |
| `provider` | `claude`, `codex`, `command` (any CLI or local model) or `scripted` (tests and demos only). |
| `fallbackProviders` | Tried in order when the provider cannot run at all. Never used to retry a task that ran and failed. |
| `tiers` | Model for small, medium and large tasks. Values are passed to the provider's `--model`. |
| `mode` | `ask` waits for your approval of every plan; `auto` starts at once. Risky tasks wait for approval in both. |
| `budgets` | Dollar limits. Each Claude Code task gets `--max-budget-usd` set to what is left; new tasks do not start once a limit is reached. `null` turns a limit off. |
| `verify.reviewer` | Run the independent reviewer. With `verify.requireReview` (default `true`), a task cannot pass without a review. |
| `verify.minReviewScore` | Score from 0 to 10 needed to pass (default 7). Critical or high findings always fail. |
| `verify.retries` | Retries after failing checks, with the failure output given to the agent (default 1). |
| `verify.reviewerTier` | Model tier for the reviewer (default `medium`). |
| `memory.scope` | `local` (gitignored) or `team` (`.sigil/team/memory.jsonl`, meant to be committed). |
| `context` | Token budget and file count for the context each agent is given up front. Agents can still read other files. |
| `loopGuard` | When to stop an agent that repeats itself or reads without changing anything. |
| `notify` | Set `desktop: true` or an `ntfyTopic` for phone push. Slack, Discord and Telegram are read from env vars: `SIGIL_SLACK_WEBHOOK`, `SIGIL_DISCORD_WEBHOOK`, `SIGIL_TELEGRAM_TOKEN` + `SIGIL_TELEGRAM_CHAT_ID`. |
| `telemetry` | Set `enabled: true` and an OTLP endpoint (for example AgentPulse or an OpenTelemetry collector). Headers come from `SIGIL_OTLP_HEADERS` in `key=value,key2=value2` form. |
| `offline` | Refuses cloud providers and sends no notifications or telemetry. Use with the `command` provider and a local model. |
| `pricing` | USD per million tokens per model family, used for estimates only. Real cost comes from the provider. |
| `providers.claude.extraArgs` | Extra arguments for `claude -p`. |
| `providers.command.template` | Command for the `command` provider. Placeholders: `{promptFile}`, `{model}`, `{cwd}`. |

## Environment variables

| Variable | Use |
| --- | --- |
| `SIGIL_HOME` | Where task worktrees live (default: `~/.cache/sigil`, or `%LOCALAPPDATA%\sigil` on Windows). |
| `LINEAR_API_KEY` | For `sigil fix --linear`. |
| `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` | For `sigil fix --jira`. |
| `NO_COLOR`, `FORCE_COLOR` | Output colour. |
