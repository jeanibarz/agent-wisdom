---
id: w-reproduce-before-fix
kind: technique
claim: Reproduce a bug with a failing test before you change any code
applies_when: a bug report describes behaviour you have not yet seen fail yourself
fails_when: the failure appears only under production conditions that cannot be scripted locally
opposite:
  text: Start from the code and form a hypothesis first
  cue: the report already includes a stack trace that points at one line
triggers: [plan, triage]
tags: [debugging, bug-fix, regression]
sources:
  - { kind: lesson, ref: example-lesson-6, task: example-task-1 }
  - { kind: notebook, ref: example-shelf-6, task: example-task-2 }
  - { kind: correction, ref: example-review-6, task: example-task-3 }
status: active
created: 2026-01-10
updated: 2026-01-10
---
A fix without a failing test first proves nothing: you cannot tell it from a coincidence.
