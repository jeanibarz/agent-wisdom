---
name: Bug report
about: Something in wisdom behaves incorrectly — a wrong result, a crash, or a surprising error.
title: "bug: "
labels: bug
---

<!--
Thanks for the report! agent-wisdom leans on concrete evidence, so a short repro with
real output beats a description every time. Please keep
the fields below filled in — they are what makes a bug fast to triage.
-->

## What happened

<!-- The actual behavior: the wrong result, the error text, or the crash. -->

## What you expected

<!-- What should have happened instead. -->

## Minimal repro

<!--
The shortest sequence of `wisdom` commands that reproduces it, with the output,
and the entry file(s) involved (synthetic content is fine). A fresh store dir is
ideal, e.g. WISDOM_DIR=$(mktemp -d) wisdom validate
-->

```
$ wisdom ...
```

## Environment

- `agent-wisdom` version (`npm ls -g agent-wisdom`):
- OS / platform (e.g. macOS 14, Ubuntu 24.04, Windows 11 WSL2):
- Node version (`node --version`):
