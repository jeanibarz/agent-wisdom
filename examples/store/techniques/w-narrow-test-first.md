---
id: w-narrow-test-first
kind: technique
claim: Run the narrow test before the full suite
applies_when: a change touches one module and its own tests are quick to run
fails_when: the change alters shared fixtures, build configuration, or a public interface other modules use
opposite:
  text: Run the full suite first
  cue: shared fixtures or build configuration changed
  entry: w-full-suite-first
triggers: [commit, review]
tags: [testing, commit]
sources:
  - { kind: lesson, ref: example-lesson-3, task: example-task-1 }
  - { kind: notebook, ref: example-shelf-3, task: example-task-2 }
  - { kind: correction, ref: example-review-3, task: example-task-3 }
status: active
created: 2026-01-10
updated: 2026-01-10
---
A fast, narrow signal first saves minutes per iteration. The full suite still runs before merge.
