---
id: w-full-suite-first
kind: technique
claim: Run the full test suite before trusting a change to shared code
applies_when: a change alters shared fixtures, build configuration, or an interface many modules use
fails_when: the suite takes so long that the change is abandoned half tested, or only one isolated module changed
opposite:
  text: Run only the narrow test first
  cue: the change stays inside one module
  entry: w-narrow-test-first
triggers: [commit, merge]
tags: [testing, shared-code, regression]
sources:
  - { kind: lesson, ref: example-lesson-4, task: example-task-1 }
  - { kind: notebook, ref: example-shelf-4, task: example-task-2 }
  - { kind: correction, ref: example-review-4, task: example-task-3 }
status: active
created: 2026-01-10
updated: 2026-01-10
---
A narrow test cannot see a breakage that lives in a different module.
