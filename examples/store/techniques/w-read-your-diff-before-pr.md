---
id: w-read-your-diff-before-pr
kind: technique
claim: Read your own complete diff before opening a pull request
applies_when: you are about to open a pull request for a change you wrote yourself
fails_when: the diff is a mechanical rename produced by a tool and verified by the compiler
opposite:
  text: Open a draft pull request early and review it there
  cue: you want feedback on the direction before the details are settled
triggers: [pr-create, review]
tags: [pull-request, review, code-review]
sources:
  - { kind: lesson, ref: example-lesson-7, task: example-task-1 }
  - { kind: notebook, ref: example-shelf-7, task: example-task-2 }
  - { kind: correction, ref: example-review-7, task: example-task-3 }
status: active
created: 2026-01-10
updated: 2026-01-10
---
Stray debug lines and unrelated edits are cheapest to catch before a second person sees them.
