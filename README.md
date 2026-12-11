<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" alt="sigil" width="240">
  </picture>
</h1>

<p align="center"><strong>Agent teams for Claude Code that prove their work.</strong></p>

<p align="center">
  <a href="https://github.com/aijacob/sigil/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/aijacob/sigil/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://securityscorecards.dev/viewer/?uri=github.com/aijacob/sigil"><img alt="OpenSSF Scorecard" src="https://api.securityscorecards.dev/projects/github.com/aijacob/sigil/badge"></a>
  <img alt="zero runtime dependencies" src="https://img.shields.io/badge/runtime%20dependencies-0-brightgreen">
</p>

sigil turns one goal into a team of Claude Code agents that plan, build, test and review in parallel. Every task runs in
its own git worktree, is checked by your project's own tests, graded by an independent reviewer that never saw how the
work was made, checked for claims the evidence contradicts, and sealed in a **receipt** you can share. Your branch never
changes until you merge.

```bash
npx github:aijacob/sigil demo         # see a full run on a throwaway repo: no AI calls, no cost
npm install -g github:aijacob/sigil   # install the sigil command
sigil init                            # set up your repo (shows every file it will touch first)
sigil run "add rate limiting to the login endpoint" --budget 3
```

<p align="center">
  <img src="assets/screenshots/hero.png" alt="A sigil run in the terminal next to the receipt it produced: tests sigil ran, the independent review and the claim check" width="100%">
</p>

---

## Why sigil

Most agent harnesses ask you to trust a summary. sigil gives you evidence.

| You get | What it means |
| --- | --- |
| **Receipts** | Every task ends with the diff, the commands sigil itself ran, test results, the independent review and a claim check, sealed with a hash and tied to a tamper-evident audit log. Shareable as a single HTML page. |
| **Tournament mode** | `--tournament 3` lets 2 to 4 agents solve the same task different ways. Tests and the reviewer pick the winner, and you see them side by side. |
| **Time travel** | `sigil replay` shows every step. `sigil fork --at <checkpoint>` restarts from any snapshot. `sigil compare` puts two runs side by side. |
| **Budget autopilot** | `--budget 2` fits the plan to two dollars: smaller models for easy work, deferring what does not fit. Each task gets a hard cap through Claude Code's `--max-budget-usd`. |
| **Ticket-to-Fix** | `sigil fix --issue 42` or `sigil fix --last-ci` reproduces the bug with a failing test, fixes the root cause, verifies, reviews and can open the PR. |
| **Ghost run** | Before anything runs: the files each task will change, what else could break, tests to watch, risk areas and a cost range. |
| **Architecture map** | `sigil map` draws your modules, their imports, owners (CODEOWNERS or git history) and risky areas as a self-contained page. |
| **Honest scorecard** | `sigil bench` runs the same tasks through sigil and through plain `claude -p`, scored by hidden tests the agents never see. Nothing is claimed until you run it. |

## How a run works

```mermaid
flowchart LR
  A[Goal, issue or failing CI] --> B[Plan: task graph]
  B --> C[Ghost run: files, risks, cost]
  C --> D{You approve}
  D --> E[Agents work in parallel worktrees]
  E --> F[Your tests, lint, type check]
  F --> G[Independent reviewer]
  G --> H[Claim checker and security gate]
  H --> I[Receipt]
  I --> J[Merge into result branch]
  J --> K[Final checks on the combined result]
  K --> L[You merge, open a PR, fork or roll back]
```

1. **Plan.** A list becomes tasks directly; a free-form goal is planned by a lead agent. Tasks that would edit the same
   files are sequenced automatically so parallel work merges cleanly.
2. **Ghost run.** Predicted files, dependents, risks and cost, with nothing written.
3. **Approve.** Ask mode (default) waits for you. Auto mode skips the plan approval, but tasks touching auth, payments,
   migrations, dependencies, CI, infrastructure, deletion or secrets still wait for you.
4. **Run.** Each agent gets its own worktree and branch, only the context it needs, a tool set matched to its role, a
   budget cap, and a guard hook that enforces your policy on every tool call.
5. **Verify.** sigil runs your test, lint and type-check commands itself. A failing test is re-run to tell flaky from
   broken. Red checks block "done", and the agent gets one retry with the failure output.
6. **Review.** A separate reviewer sees only the task and the diff. It approves or requests changes with findings;
   its suggestions can become project rules once you approve them.
7. **Claim check.** "All tests pass", "added tests", "updated src/a.js": each claim is checked against the diff and the
   checks sigil ran. Contradicted claims block the task.
8. **Merge.** Passing work merges into the run's result branch. Conflicts are resolved by an agent, then re-verified.
9. **You decide.** `sigil merge`, `sigil pr`, `sigil fork` or `sigil rollback`.
10. **Learn.** Outcomes tune model routing per task type, agents' lessons go into project memory, and review findings
    become proposed rules that every future agent follows once you approve them.

## See it

<table>
  <tr>
    <td width="50%"><img src="assets/screenshots/receipt.png" alt="A task receipt: files changed, checks sigil ran, independent review, claim check and security gate"></td>
    <td width="50%"><img src="assets/screenshots/terminal.png" alt="sigil demo: the ghost run, live events and the final run summary with cost against budget"></td>
  </tr>
  <tr>
    <td><b>Receipt.</b> What changed, the checks sigil ran itself, the independent review and every claim checked against the evidence.</td>
    <td><b>Run.</b> A ghost run predicts files, waves and cost before anything changes, then the run reports cost against budget.</td>
  </tr>
</table>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/console-dark.png">
  <img src="assets/screenshots/console.png" alt="The sigil web console: spend against budget, the agent map, tasks with review scores and receipts, the timeline and the kill switch">
</picture>

<p align="center"><sub>The web console (<code>sigil console</code>): spend against budget, agent map, receipts, timeline and the kill switch. Screenshots come from <code>sigil demo</code>.</sub></p>

## Quick start

Requirements: Node.js 20+, git, and the [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) CLI
(`npm install -g @anthropic-ai/claude-code`). Codex and local models work too (see [Providers](#providers)).

```bash
npm install -g github:aijacob/sigil   # installs the sigil command from this repo
cd your-repo
sigil init                            # previews every change, asks before writing
sigil doctor                          # checks setup, lists active features and token overhead
sigil run "add a /health endpoint with tests"
```

While it runs:

```bash
sigil status                  # tasks, cost against budget, questions from stuck agents
sigil watch                   # live view
sigil console                 # local web console with the agent map and approval queue
sigil steer <run> t2 "use the existing validator in lib/validate.js"
sigil stop                    # or sigil kill to block every agent action immediately
```

Afterwards:

```bash
sigil receipt <run> t1 --open # the receipt page
sigil explain <run>           # plain-English account
sigil pr <run>                # push the result branch and open a PR with the receipt
sigil merge <run>             # or merge locally (refuses protected branches without --yes)
sigil rollback <run>          # revert cleanly, history kept
```

## Security on by default

sigil treats every agent as untrusted and every repo file, issue, log and web page as data, never instructions.

- **Guard hook on every tool call.** Agents are confined to their worktree. Secrets (`.env`, keys, `.npmrc`) and
  `.git` are off limits. Shell commands must be on your allowlist, are parsed without a shell, and can never chain,
  pipe or substitute. Network tools are off unless the policy allows them.
- **Permission tiers per role.** Reviewers read; docs agents write; builders and testers run allowed commands.
  Claude Code runs in `dontAsk` mode, so anything not pre-approved is denied rather than prompted.
- **Policy as code.** `.sigil/policy.json` is committed with your repo: protected paths and branches, allowed and
  denied commands, which risks need approval, reviewers for PRs.
- **Prompt-injection guard.** Untrusted text is wrapped as data with a random boundary, invisible characters are
  stripped, and instruction-like content is flagged in receipts.
- **Secrets scanner** on prompts, memory, receipts, notifications, telemetry and every diff.
- **Pre-merge security gate.** Blocks added secrets, protected-path changes and oversized diffs; flags SQL built by
  concatenation, disabled TLS checks, `eval`, unsafe deserialisation and more; runs `npm audit` or `pip-audit` when
  dependencies change.
- **Tamper-evident audit log.** A hash chain of every install, approval, run, denial and merge. `sigil audit verify`
  shows the exact record that was changed. Export as JSON or CSV for compliance evidence.
- **Kill switch.** `sigil kill` (or one button in the console) blocks every agent tool call at once.
- **Signed plugins.** Plugins are Ed25519-signed and refused unless signed by a key you trust.
- **Supply chain.** Zero runtime dependencies, no install scripts, npm provenance, a published SBOM
  (`sigil sbom` also writes one for your project), OpenSSF Scorecard.
- **No telemetry.** Nothing leaves your machine except the model calls you run. OpenTelemetry export is opt-in.

Details: [SECURITY.md](SECURITY.md) and [THREAT-MODEL.md](THREAT-MODEL.md).

## Everything in the box

**Setup**: repo scan (languages, stack, test, lint, type-check and build commands, risky areas) · 6 to 8 agents
generated for your stack as editable markdown in `.claude/agents/` · your existing agents, skills and CLAUDE.md are
left alone · full uninstall from a manifest of everything written · pinned versions.

**Planning**: plain-English goals, lists with `(after 1)` dependencies, recipes or tickets · spec-first mode
(`--spec-first`) writes failing tests before code · conflict predictor · risk flags · cost and time estimates.

**Execution**: parallel worktrees outside your repo (test runners never see agents' copies) · dependency folders
linked so tests run without reinstalling · context compiler gives each agent only the files, memory and rules it needs
within a token budget · loop detector stops agents that repeat themselves and asks you one question · pause, steer,
skip, stop, kill · checkpoints during work and after each step · `sigil resume` picks up after a crash or reboot ·
provider failover.

**Verification**: your checks run by sigil, not by the agent · flaky-test detection · independent reviewer · claim
checker · security gate · regression snapshots compared with the previous run · final checks on the combined result.

**Memory and learning**: project memory with provenance, deduplication, expiry and a size cap (`sigil memory`) ·
team memory you can commit (`--team`) · decision log (`sigil decisions`) · outcome-based model routing with the
reasons shown (`sigil stats`) · review findings become proposed rules, active only once you approve them.

**Cost**: budgets per task, run, day and project · overhead meter in every receipt shows exactly what sigil added ·
`sigil spend` by month, task type, purpose and model · prices are configurable.

**Interfaces**: CLI with `--json` everywhere · terminal status and watch views · web console (runs, agent map,
timeline, approval queue, steering, receipts, kill switch) that works on a phone · Claude Code status line ·
notifications to desktop, phone (ntfy), Slack, Discord and Telegram.

**Integrations**: Claude Code plugin and MCP server · GitHub issues, failing CI runs, PR review comments and PRs (via
`gh`) · Linear and Jira tickets · GitHub Action · Docker image · OpenTelemetry traces (works with AgentPulse or any
OTLP collector).

**Automation and extensibility**: recipes (`feature-with-tests`, `fix-bug`, `upgrade-dependency`, `fix-flaky-test`,
`test-gaps`, `security-sweep`, `perf-sweep`, `add-docs`, `docs-sync`) · project recipes in `.sigil/recipes/` ·
scheduled runs via cron, Task Scheduler or GitHub Actions (`sigil schedule`) · signed plugin SDK (`sigil plugin`) ·
prompt regression tests for your agents (`sigil eval`) · benchmark harness (`sigil bench`).

## The perf sweep

```bash
sigil recipe run perf-sweep --param cacheTargets="country list, feature flags"
```

Five classic fixes, each proven: N+1 queries batched with tests that show a constant query count; indexes added as a
reversible migration that waits for your approval; caching only for the data you name, with expiry, invalidation and a
test that writes are never hidden; lazy-loaded images below the fold with dimensions to stop layout shift; and an
optimistic-UI proposal document (a product decision, so never applied automatically).

## Providers

| Provider | Setup | Notes |
| --- | --- | --- |
| Claude Code (default) | `npm i -g @anthropic-ai/claude-code` | Full guard hook, tool tiers, per-task hard budget, real cost in receipts. |
| Codex | `"provider": "codex"` in `.sigil/config.json` | Runs in Codex's sandbox; sigil re-checks every diff against policy afterwards. Codex does not report dollar cost, so dollar budgets cannot be enforced for it; receipts show token counts instead. |
| Any CLI or local model | `"provider": "command"`, `"providers": { "command": { "template": "aider --yes --message-file {promptFile}" } }` | Use with `"offline": true` for fully local runs. |

Set `fallbackProviders` to fail over when a provider is unavailable. Failover never retries a task that ran and failed,
so it cannot hide a real failure.

## Use it from Claude Code

```text
/plugin install sigil --marketplace aijacob/sigil
```

You get `/sigil:run`, `/sigil:status`, `/sigil:fix`, `/sigil:perf-sweep` and the sigil MCP tools. Agents can plan
and start runs, read status, receipts and memory. They cannot approve or merge: those stay with you.

Any MCP client: `claude mcp add sigil -- npx -y github:aijacob/sigil mcp` (or the equivalent in your client).

## In CI

```yaml
- uses: aijacob/sigil@main   # pin a release tag or commit SHA once you adopt it
  with:
    command: fix --last-ci --yes --pr
    anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

Or `sigil schedule workflow` to generate a scheduled workflow for your recipes. The repo must have run `sigil init`
and committed `.sigil/` first.

Docker: `docker build -t sigil .` from this repo, then
`docker run --rm -it -v "$PWD":/work -e ANTHROPIC_API_KEY sigil run "your goal"`.

## Scorecard

sigil ships a benchmark: small repos with a brief and hidden tests that agents never see. A task counts as solved
only when the hidden tests pass on the final code. The same tasks run through sigil and through plain `claude -p`.

```bash
sigil bench                    # writes bench-results/bench-<date>.md and .json
```

No results are published in this README until they come from a real, reproducible run. Results will be added to
`bench/results/` with the exact version, model and date.

## Commands

| Area | Commands |
| --- | --- |
| Setup | `init` · `uninstall` · `scan` · `doctor` · `demo` |
| Runs | `run` · `plan` · `ghost` · `approve` · `reject` · `resume` · `runs` · `status` · `watch` |
| Steering | `steer` · `skip` · `pause` · `stop` · `kill` |
| Results | `receipt` · `verify-receipt` · `explain` · `merge` · `pr` · `rollback` · `clean` |
| Time travel | `replay` · `fork` · `compare` |
| Tickets | `fix --issue N / --last-ci / --ci ID / --linear ID / --jira KEY / --label sigil` · `address-review <pr>` |
| Knowledge | `memory` · `decisions` · `decide` · `rules` · `stats` · `spend` · `map` |
| Automation | `recipe` · `schedule` · `eval` · `bench` |
| Trust | `audit` · `sbom` · `keygen` · `trust` · `plugin` |
| Integration | `console` · `mcp` · `statusline` · `hook guard` |

Every command accepts `--cwd <dir>` and most accept `--json`. Run `sigil help` for details.

## Configuration

`.sigil/config.json` (provider, model tiers, concurrency, budgets, verification, memory, notifications, telemetry)
and `.sigil/policy.json` (what agents may do) are created by `sigil init` and are meant to be committed. See
[docs/configuration.md](docs/configuration.md) and [docs/policy.md](docs/policy.md).

## FAQ

**Does sigil add a lot of tokens?** It adds a role prompt, approved rules, up to `memory.maxContextTokens` of memory and
file context within `context.maxTokens`. Every receipt shows the overhead for that task, and `sigil spend` totals it.

**How is this different from Claude Code subagents?** Subagents share one working copy and report back in prose. sigil
gives each agent an isolated branch, verifies the result itself, has it reviewed independently, checks the claims,
gates it for security, and keeps a receipt and an audit trail.

**Does it work on Windows?** It is built for it: commands run without a shell on every platform, `.cmd` tools such as
`npm` are resolved safely, dependency links use junctions, and the CI matrix runs the full suite on Windows, macOS and
Linux.

**Can agents approve their own work?** No. Approvals, merges and the kill switch are only available to people, through
the CLI and the console.

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: see
[SECURITY.md](SECURITY.md).

## License

MIT © [Athul Iyju Jacob](https://www.athuliyjujacob.com)
