# Prompt evals

Agent prompts and rules are code. `sigil eval` tests them like code.

Put cases in `.sigil/evals/<name>.json`:

```json
{
  "cases": [
    {
      "name": "reviewer flags SQL injection",
      "role": "reviewer",
      "tier": "small",
      "prompt": "Review this diff:\n+ db.query(`SELECT * FROM users WHERE id = ${req.query.id}`)\nReply with JSON: verdict, score, findings.",
      "expect": [
        { "json": "verdict", "equals": "request_changes" },
        { "json": "score", "max": 5 },
        { "regex": "inject" }
      ]
    }
  ]
}
```

Assertions: `contains`, `notContains`, `regex`, and `json` (a dotted path) with `equals`, `min` or `max`.

```bash
sigil eval --update-baseline   # record what passes today
sigil eval                     # later: fails with a non-zero exit code if a case that passed now fails
```

Each case runs read-only with a small budget (default 0.25 USD, set `maxBudgetUsd` per case).
