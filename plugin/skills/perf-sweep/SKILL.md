---
name: perf-sweep
description: Run sigil's performance sweep recipe (N+1 queries, indexes, caching, lazy images, optimistic UI proposal), each change proven with tests.
argument-hint: "[cacheTargets=what is safe to cache]"
---

Plan a performance sweep with sigil. Extra parameters from the person: $ARGUMENTS

Call the `sigil_recipe` MCP tool with `name: "perf-sweep"` and, if the person named data that is safe to cache, `params:
{ "cacheTargets": "..." }`. Without MCP, run `npx -y github:aijacob/sigil recipe plan perf-sweep --param cacheTargets="..."`.
Explain that index changes are migrations and wait for the person's approval, caching only touches data they named, and
the optimistic UI step is a proposal document, not a code change.
