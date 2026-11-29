---
name: agent-wisdom-write-entry
description: >-
  Help someone turn an experience, a lesson, a review comment or a rule of thumb
  into a good agent-wisdom conditional entry — find the opposite and the cue,
  reject platitudes, require independent sources, pick triggers and tags, write
  the file outside the store, produce an approval record, and write it into the
  store with `wisdom apply` (never by editing the store). Use when the user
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

## 5. Write the file, get an approval, apply it

Never write into the store directly (store: `$WISDOM_DIR`, else `~/.agent-wisdom`). The store changes only through `wisdom apply`, which validates and logs every write.

1. **Write the entry outside the store**, for example `./w-<slug>.md`: the complete file, frontmatter and body. Show the user the file if they have not seen the final wording.
2. **Get an approval record.** `apply` needs one, and you never write one to approve your own entry. Ask the user who approves (they can approve it themselves as the operator), or use the record a review panel or a rule produced. Write it as `./approval.json`:

   ```json
   {
     "approved_by": "operator",
     "method": "operator",
     "at": "2026-03-01T10:00:00Z",
     "evidence": ["the review comment or note where the case for this entry is written down"]
   }
   ```

   - `approved_by`: a role or reviewer label, never a person's name.
   - `method`: `panel` (a review panel), `operator` (the store's owner) or `rule` (a deterministic rule).
   - `at`: an ISO date-time with a time and a zone.
   - `evidence`: at least one pointer a reader can follow.
   - **A value entry also needs `"probes": { "passed": true, "ref": "<where the probe run is recorded>" }`**: the value probes ran and passed. Without it `apply` refuses.
   - Optional: `"dissent": [{ "by": "<role>", "claim": "<the disagreement>", "ref": "<where>" }]` records a reviewer who disagreed.
   - No other key is allowed; a misspelt key is refused.
3. **Apply it:** `wisdom apply ./w-<slug>.md --approval ./approval.json`. The layer comes from `kind`. `apply` validates the whole store as it would be after the write, with `--strict` rules, and refuses (exit 1, nothing changed) when anything is wrong; fix what it lists and apply again. Report anything you chose not to fix rather than hiding it with a weaker status: a `candidate` is quiet, but an `active` entry with two sources is refused. When the store is a git repository, `apply` commits the entry and the approval log itself (`wisdom apply <id>`).
4. **Never for core.** `apply` refuses `kind: core`. A core entry is written by the store's owner by hand, who then updates the pinned fingerprint (`wisdom fingerprint`).
5. **Check it is found:** `wisdom lookup "<the situation in plain words>" --point <trigger> --no-log`. If it does not appear, the `applies_when` words and tags do not match how people describe the situation: change them and apply again (with an approval of the change). Also try one that should not match.
6. **To retire or replace an entry:** apply the old one again with `status: retired`, then apply the new one with `supersedes: [<old id>]`. There is no delete.

## Rules

- Never invent sources, tasks or experiences. If the user has fewer than 3 sources, write a `candidate` and say what is missing.
- Never copy text from a private store into a public repository or the `examples/` folder.
- One entry per claim. When in doubt, split.
- Never edit a store file directly, and never write an approval for your own entry: the approval comes from the user, a review panel or a rule, and `wisdom apply` is the only way in.
