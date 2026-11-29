---
name: agent-wisdom-write-entry
description: >-
  Help someone turn an experience, a lesson, a review comment or a rule of thumb
  into a good agent-wisdom conditional entry — find the opposite and the cue,
  reject platitudes, require independent sources, pick triggers and tags, write
  the file, and validate it with `wisdom validate --strict`. Use when the user
  says "write a wisdom entry", "add this to my wisdom store", "turn this lesson
  into an entry", "is this a good entry", or pastes an experience they want
  agents to benefit from next time.
---

# Write a good agent-wisdom entry

An entry is advice with its small print: a claim, when it applies, when it fails, and the opposite advice with the cue that picks between them. Your job is to draw those out of the user, refuse the ones that are not real, and leave a file that passes `wisdom validate --strict`. Do not write an entry the user has not approved; entries are advice agents will follow. Full schema: `docs/entry-format.md`. Contract and rules of thumb: `AGENTS.md` §4.

## 1. Get the raw material

Ask for the experience in the user's words: what happened, what they did, what they'd do next time. Ask for **where it came from** (a commit, a review comment, a notebook lesson, an incident write-up, a paper). If it is one incident, say so now: an active entry wants at least 3 sources from at least 2 different tasks, and until then it is a `candidate`.

## 2. Find the opposite and the cue (the step that matters)

Ask: "What credible advice points the *other way*? When would a sensible person do that instead?"

- If they name one, that is `opposite.text`. Then ask: "What can you *observe* about the situation that tells you which to follow?" That fact is `opposite.cue` ("shared fixtures changed", "the report includes a stack trace", "the branch will be squashed").
- If they cannot name any, it is probably a truism. Say so kindly and offer to drop it or sharpen it into something that *can* be wrong.
- If the opposite is itself worth an entry, write both and link them with `opposite.entry`, and note a `precedents/` ruling if the user has already decided which wins on which cue.

## 3. Reject platitudes

An entry fails the test if it has no failure condition. Reject, or push to sharpen:

- "Communicate clearly", "be careful", "keep it simple", "test thoroughly", "write good commit messages": true everywhere, so they say nothing.
- A claim that needs "and" (two entries) or runs past one sentence / 300 characters.
- `applies_when` that is always true ("you are working"), or `fails_when` that is empty in substance ("it does not work").
- Advice about one specific repo or task: that is a lesson (it belongs in a notebook), not wisdom. Ask what is true in *another* repo.

Show a before/after for any rewrite so the user sees why.

## 4. Fill in the rest

- **kind / layer:** `technique` (testable how-to) in `techniques/`; `value` (house preference to weigh) in `values/`; `core` only if the store's owner holds it fixed (`core/`).
- **id:** `w-<slug>`, lowercase letters, digits, hyphens, equal to the filename stem. Chosen, never derived, never renamed later.
- **triggers:** the moments it is worth consulting: `commit`, `pr-create`, `merge`, `reply`, `plan`, `triage`, `review`, or `any`.
- **tags:** the words someone would type to describe the *situation*. Words of 3+ letters; hyphenated tags (`code-review`) match when all parts are in the query. `ci` or `a-b` can never match.
- **applies_when:** include the words a person would use for the situation; lookup matches on them.
- **sources:** `{ kind, ref, task }`. `kind` is one of lesson, notebook, correction, wisdom-kb, citation, operator, research. Do not pad: the same incident three times is one source. Repeats are de-duplicated and `wisdom-kb` sources together count as one.
- **status:** `candidate` until the sources are in, then `active`. Never delete an entry that stopped being true: set `retired`.
- **dates:** today, ISO `YYYY-MM-DD`, for `created` and `updated`.

## 5. Write and validate

1. Write `<store>/<layer>/<id>.md` (store: `$WISDOM_DIR`, else `~/.agent-wisdom`). Show the user the file before saving if they have not seen the final wording.
2. Run `wisdom validate --strict`. Fix every error and warning, and report anything you chose not to fix (for example a `candidate` is quiet, but an `active` entry with two sources warns: say so rather than hiding it with a weaker status).
3. Run a lookup that should find it: `wisdom lookup "<the situation in plain words>" --point <trigger> --no-log`. If it does not appear, the `applies_when` words and tags do not match how people describe the situation: adjust them. Also try one that should not match.
4. If the user has a store under git, suggest a commit with the id in the message.

## Rules

- Never invent sources, tasks or experiences. If the user has fewer than 3 sources, write a `candidate` and say what is missing.
- Never copy text from a private store into a public repository or the `examples/` folder.
- One entry per claim. When in doubt, split.
- Agents do not write to the store on their own in this version; you are acting for a human who approves each entry.
