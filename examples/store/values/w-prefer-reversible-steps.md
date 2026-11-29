---
id: w-prefer-reversible-steps
kind: value
claim: Prefer a small step that can be undone over a large step that cannot
applies_when: you plan a change to a shared system and more than one route reaches the goal
fails_when: keeping the old and the new path alive at once costs more than the risk it removes
opposite:
  text: Make one decisive change and accept that it cannot be rolled back
  cue: the old path is already broken and a half-migrated state is worse than either end
promotes: recoverability
triggers: [plan, merge]
tags: [risk, planning, rollback]
sources:
  - { kind: lesson, ref: example-lesson-2, task: example-task-1 }
  - { kind: notebook, ref: example-shelf-2, task: example-task-2 }
  - { kind: correction, ref: example-review-2, task: example-task-3 }
status: active
created: 2026-01-10
updated: 2026-01-10
---
Reversibility is a value, not a rule: weigh it against the cost of carrying two paths.
