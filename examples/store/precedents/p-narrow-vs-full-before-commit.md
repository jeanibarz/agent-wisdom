---
id: p-narrow-vs-full-before-commit
situation: choosing between the narrow test and the full suite before a commit
ruling: win
winner: w-narrow-test-first
loser: w-full-suite-first
cue: no shared fixture, build configuration or public interface changed
dissent:
  - by: example-reviewer-2
    claim: the narrow test misses breakage in modules that import the changed one, so run the full suite whenever it takes under five minutes
    ref: example-ruling-3
created: 2026-01-10
sources:
  - { kind: lesson, ref: example-ruling-1, task: example-task-1 }
  - { kind: notebook, ref: example-ruling-2, task: example-task-2 }
---
When the cue holds, the narrow test wins. When it does not, the full suite wins,
and the precedent does not apply.
