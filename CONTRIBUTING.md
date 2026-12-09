# Contributing

Thanks for helping. sigil keeps a small core with zero runtime dependencies, so most changes are plain Node.js.

```bash
git clone https://github.com/aijacob/sigil && cd sigil
npm run check        # lint + full test suite (no network or API key needed)
node bin/sigil.js demo
```

- Tests use the scripted provider, so they never call a model. New features need tests.
- Every claim in the README must be backed by code and, where it is a number, by a script that reproduces it.
- Keep user-facing text plain and specific. Errors should say what to do next.
- Security-relevant changes (anything touching `src/security`, `src/hooks`, `src/util/exec.js`, `src/util/paths.js`
  or the console) need a test that shows the attack being blocked.
- Good first issues are labelled `good first issue`.

By contributing you agree your work is released under the MIT license.
