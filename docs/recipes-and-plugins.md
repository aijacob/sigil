# Recipes and plugins

## Recipes

A recipe is a reusable plan. Built-in recipes: `feature-with-tests`, `fix-bug`, `upgrade-dependency`,
`fix-flaky-test`, `test-gaps`, `security-sweep`, `perf-sweep`, `add-docs`, `docs-sync`.

```bash
sigil recipe list
sigil recipe plan fix-bug --param bug="totals are off by one cent"
sigil recipe run upgrade-dependency --param package=express --param version=5
```

Add your own as `.sigil/recipes/<name>.json`:

```json
{
  "name": "add-endpoint",
  "description": "Add a REST endpoint with validation, tests and docs.",
  "params": { "path": { "description": "URL path", "required": true } },
  "brief": "Add endpoint {{path}}",
  "tasks": [
    { "title": "Add {{path}} with validation and tests", "type": "feature", "complexity": "medium", "specFirst": true,
      "acceptance": ["Invalid input returns 400 with a clear message", "Tests cover success and failure"] },
    { "title": "Document {{path}}", "type": "docs", "complexity": "small", "deps": ["1"] }
  ]
}
```

`deps` refer to other tasks by their position (starting at 1) or their `id`.

## Plugins

A plugin bundles recipes, agent prompts and extra checks:

```bash
sigil plugin new ./my-plugin acme          # scaffold
sigil plugin validate ./my-plugin
sigil keygen --out ~/.sigil-keys --name acme
sigil plugin sign ./my-plugin --key ~/.sigil-keys/acme.key.pem
```

People who install it first trust your public key, then install:

```bash
sigil trust acme.pub.pem
sigil plugin install ./my-plugin
```

`sigil-plugin.json`:

```json
{
  "name": "acme",
  "version": "1.0.0",
  "description": "Acme house rules",
  "recipes": ["recipes/add-endpoint.json"],
  "agents": ["agents/acme-reviewer.md"],
  "checks": [{ "name": "licenses", "kind": "lint", "command": "npx license-checker --onlyAllow \"MIT;ISC\"" }]
}
```

Installed plugins' checks run with your project's checks. Installation refuses unsigned plugins and plugins signed by
keys you have not trusted, unless you pass `--allow-unsigned` (which is recorded in the audit log).
