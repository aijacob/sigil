# Threat model

## Assets

Your source code and its history, secrets on the machine (environment, keys, tokens), your git remotes, your money
(model spend), and the integrity of the record of what agents did.

## Actors

- **The person running sigil.** Trusted. The only actor who can approve, merge, change policy or turn off the kill switch.
- **Agents.** Capable but fallible, and steerable by any text they read. Treated as untrusted.
- **Content authors.** Anyone who can put text in front of an agent: repository files, dependencies, issue and PR
  comments, CI logs, web pages. Treated as potentially hostile.
- **Other local processes and web pages.** May try to reach the console or the MCP server.

## Trust boundaries and controls

1. **Agent to filesystem.** Each agent works in its own worktree outside your repo. The PreToolUse guard hook checks
   every file path after resolving symlinks, and denies protected paths. The main repository, including its policy,
   is outside the agent's folder, so an agent cannot edit its own rules.
2. **Agent to shell.** Commands are split without a shell and must match the allowlist; shell operators are refused.
   The deny list (push, publish, curl, ssh, sudo, `rm -rf` and more) always wins.
3. **Agent to network.** Web tools are disabled unless the policy enables them.
4. **Content to agent.** Untrusted text is wrapped as data with an unguessable boundary and screened. Memory written by
   agents is wrapped when shown to later agents; memory written by people is not.
5. **Agent to your branch.** Work lands on `sigil/<run>/...` branches. Your branch changes only through `sigil merge`,
   which refuses protected branches unless you confirm and refuses to run with uncommitted changes.
6. **Agent to approval.** Approvals are recorded with who gave them. MCP clients cannot approve or merge.
7. **Browser to console.** Loopback bind, token, cookie flags, Host and Origin checks, custom write header, CSP.
8. **Plugin to sigil.** Signed packages only, verified against keys you added.
9. **Sigil to the outside world.** No telemetry. Notifications and traces are opt-in and redacted.

## Out of scope

A compromised operating system or user account; a malicious model provider; a person who approves a harmful change;
test scripts in the repository that are themselves malicious (sigil runs them as you would).
