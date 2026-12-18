# Changelog

## Unreleased

- Published on npm as `@aijacob/sigil` (npm refused the plain `sigil` name as too close to an existing package). Install with `npm install -g @aijacob/sigil` or run `npx @aijacob/sigil`; the `sigil` command is unchanged. The Claude Code plugin, MCP setup and generated schedules now install from npm instead of GitHub.

## 1.0.0

First release.

- Planning: list and free-form goals, model planning with a JSON schema, dependencies, conflict sequencing, risk
  flags, cost and time estimates, ghost runs, budget autopilot, spec-first mode, recipes.
- Execution: parallel git worktrees, Claude Code, Codex and command providers with failover, context compiler, loop
  detector, checkpoints, pause, steer, skip, stop, kill switch, resume, tournament mode, agent-resolved merges.
- Verification: project checks with flaky detection and one retry, independent reviewer, claim checker, security
  gate, regression snapshots, sealed receipts (JSON, Markdown, HTML).
- Memory and learning: project and team memory, decision log, outcome-based routing, review-driven rules.
- CI and supply chain: tests on Linux, macOS and Windows with Node 20 to 26, Docker image and Action self-tests,
  CodeQL, OpenSSF Scorecard and Dependabot; every action pinned to a commit SHA and the base image to a digest. The
  GitHub Action installs sigil from its own ref, so it works without the npm package.
- Brand: the sigil mark (a seal holding a sprout: the curl for new work, the check for proof, three dots for tests,
  review and claim check) in the console, receipts and favicons; logo, icon, screenshots and social preview in
  `assets/`.
- Security: policy as code, guard hook, permission tiers, injection guard, secrets scanner, hash-chained audit log,
  signed plugins, SBOM.
- Interfaces: CLI, terminal views, web console, status line, notifications (desktop, ntfy, Slack, Discord,
  Telegram), OpenTelemetry export.
- Integrations: Claude Code plugin and MCP server, GitHub issues, CI, PR reviews and PRs, Linear, Jira, GitHub
  Action, Docker.
- Tooling: architecture map, scheduled runs, prompt evals, benchmark harness, demo.
