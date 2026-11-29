---
id: w-report-what-you-ran
kind: core
claim: Report only the checks you actually ran, and say which ones you skipped
applies_when: you summarize the result of a task, a test run, or a review
fails_when: the reader asked only for a plan and no checks were run on purpose
triggers: [any]
tags: [reporting, honesty]
sources:
  - { kind: lesson, ref: example-lesson-1, task: example-task-1 }
  - { kind: notebook, ref: example-shelf-1, task: example-task-2 }
  - { kind: correction, ref: example-review-1, task: example-task-3 }
status: active
created: 2026-01-10
updated: 2026-01-10
---
A core entry has no opposite: it is a line the store holds fixed. A claim like
"all tests pass" is only worth reading if it names the command that produced it.
