# Security policy

## Reporting a vulnerability

Please report security issues privately through GitHub's
[private vulnerability reporting](https://github.com/aijacob/sigil/security/advisories/new). Do not open a public issue.
You will get an acknowledgement within 3 working days and a fix or mitigation plan within 14 days for confirmed issues.
Fixed issues are published as GitHub Security Advisories with credit, unless you prefer otherwise.

## Supported versions

The latest minor release receives security fixes.

## What sigil protects against

See [THREAT-MODEL.md](THREAT-MODEL.md) for the full model. In short, sigil assumes agents can be wrong or manipulated,
and treats repository content, tickets, CI logs, web pages and other agents' output as untrusted data.

| Risk | Control | Where |
| --- | --- | --- |
| Agent reads or writes outside its task | Worktree confinement in the guard hook; symlinks resolved before every check | `src/hooks/guard.js`, `src/util/paths.js` |
| Agent reads secrets | Protected paths (`.env*`, keys, `.npmrc`, `.git`) denied on every tool call | `src/security/policy.js` |
| Command injection | Commands parsed without a shell; `;`, `&&`, pipes, backticks, `$()` and redirects refused; allowlist per project | `src/util/exec.js` |
| Prompt injection | Untrusted text wrapped with a random boundary, invisible characters stripped, instruction-like text flagged | `src/security/injection.js` |
| Secret leakage | Secrets redacted from prompts, memory, receipts, audit records, notifications and telemetry; added secrets block merges | `src/security/secrets.js`, `src/security/gate.js` |
| Unreviewed risky changes | Auth, payments, migrations, dependencies, CI, infrastructure, deletion and secrets always need a person's approval | `src/plan/risk.js` |
| Agents approving themselves | Approval, merge and kill switch are not exposed over MCP | `src/mcp/server.js` |
| Local web console abuse | Binds to 127.0.0.1, one-time token, HttpOnly SameSite=Strict cookie, Host header check (DNS rebinding), custom header plus Origin check on writes (CSRF), strict CSP, no CORS | `src/ui/console.js` |
| Path traversal and prototype pollution through ids | Every id validated; null-prototype maps; forbidden keys refused | `src/util/ids.js` |
| Tampering with history | Hash-chained audit log; receipts sealed with a hash and the audit head | `src/security/audit.js`, `src/verify/receipts.js` |
| Malicious plugins | Ed25519 signatures over every file; unknown signers and changed files refused | `src/security/signing.js` |
| Supply chain | Zero runtime dependencies, no install scripts, npm provenance, SBOM | `package.json`, `.github/workflows/release.yml` |

## Limits

- The guard hook applies to Claude Code agents. Codex runs inside Codex's own sandbox; sigil re-checks its diff against
  the policy afterwards rather than intercepting each tool call.
- The injection detector is a set of heuristics. It flags and wraps; it cannot prove text is safe.
- sigil runs your project's test commands. Treat a repository's test scripts with the same trust as running them yourself.
