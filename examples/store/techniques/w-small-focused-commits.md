---
id: w-small-focused-commits
kind: technique
claim: Keep each commit to one logical change
applies_when: you are about to commit a change that mixes a fix, a rename, and a formatting pass
fails_when: a refactor does not compile unless it lands in a single commit
opposite:
  text: Commit the whole working state at once
  cue: the branch is a throwaway that will be squashed before review
triggers: [commit]
tags: [commit, git-history, review]
sources:
  - { kind: lesson, ref: example-lesson-5, task: example-task-1 }
  - { kind: notebook, ref: example-shelf-5, task: example-task-2 }
  - { kind: correction, ref: example-review-5, task: example-task-3 }
status: active
created: 2026-01-10
updated: 2026-01-10
---
One concern per commit makes review, revert, and bisect cheap.
