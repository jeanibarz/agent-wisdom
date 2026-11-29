# Entry format

The full schema of a store entry. The authoritative checks are [FR-ENTRY-001..006](requirements.md#fr-entry-001) in the requirements; `wisdom validate` enforces them.

## Layout

```
<store>/                 $WISDOM_DIR, else ~/.agent-wisdom
  core/<id>.md           kind: core        held fixed, served whatever its status, no opposite needed
  values/<id>.md         kind: value       a house preference, weighed against others
  techniques/<id>.md     kind: technique   a testable how-to
  precedents/<id>.md     rulings           "in situation S, A beats B because of cue C"
  lookups.jsonl          written by `wisdom lookup` (append-only, fail-open)
```

One Markdown file per entry. The file starts with a `---` delimited YAML block, which must be a mapping, and may have a prose body after it. A UTF-8 byte order mark before the first `---` is tolerated. Only `.md` files directly inside a layer directory are read. A layer path that is a file instead of a directory is a `validate` error.

## Core, value and technique entries

```yaml
---
id: w-narrow-test-first          # required. ^w-[a-z0-9][a-z0-9-]*$ ; equals the filename stem; unique in the store; never derived from the text
kind: technique                  # required. core | value | technique ; must match the layer
claim: Run the narrow test before the full suite   # required. at most 300 characters
applies_when: a change touches one module           # required. when the claim holds
fails_when: the change alters shared fixtures       # required. when it does not
opposite:                        # required, except for kind: core
  text: Run the full suite first #   the competing advice
  cue: shared fixtures changed   #   the observable fact that picks between the two
  entry: w-full-suite-first      #   optional: the id of the entry holding that advice; must exist
triggers: [commit, review]       # required, non-empty. commit | pr-create | merge | reply | plan | triage | review | any
tags: [testing, code-review]     # required (may be []). a list of strings; see "Tags" below
sources:                         # required (may be []). see "Sources" below
  - { kind: lesson, ref: some-ref, task: task-1 }
status: active                   # required. candidate | active | retired
created: 2026-01-01              # required. ISO date, optionally with time and offset
updated: 2026-01-02              # required. same
---
Optional prose body: reasoning, an example, a counter-example.
```

| Field | Rule | `validate` says |
|---|---|---|
| `id` | `w-` plus lowercase letters, digits, hyphens. Equals the filename without `.md`. Unique across all layers. | error |
| `kind` | One of `core`, `value`, `technique`, matching the layer directory. | error |
| `claim` | Non-blank, at most 300 characters. One sentence. | error |
| `applies_when`, `fails_when` | Non-blank. An entry without a failure condition is a platitude. | error |
| `opposite.text`, `opposite.cue` | Required for value and technique; optional for core. | error |
| `opposite.entry` | A string id of an existing entry. | error |
| `triggers` | Non-empty list from the allowed set. `any` matches every `--point`. | error |
| `tags` | A list of strings. | error; a tag that can never match: warning |
| `sources` | A list of source objects. | error |
| `status` | `candidate`, `active` or `retired`. | error |
| `created`, `updated` | A real calendar day. `2026-02-30` and `2026-01-01Tfoo` are rejected; `2026-03-01T00:30:00+02:00` is accepted. | error |

### Status

Only `active` entries, plus every `core` entry whatever its status, are served by `lookup`. Use `candidate` for a draft and `retired` for an entry that stopped being true: keep the file and its id, so that references to it stay valid.

### Tags

A tag is matched against the query, not against the claim. Tags are lowercased and trimmed. A single-word tag matches when it is one of the query's words. A hyphenated tag matches when *all* of its parts are among the query's words, so `code-review` matches "please do a code review" but not "review" alone. A tag's parts follow the query's own rule: words shorter than 3 characters and a few stopwords (`the`, `and`, `how`...) are ignored. So `pr-create` behaves like `create`, and a tag such as `ci` or `a-b` can never match: `validate` warns, and `--strict` makes that an error. Each matching tag adds 2 to the score; a repeated tag counts once.

### Sources

Where the entry came from. Each source is an object:

```yaml
- { kind: lesson, ref: kb/lessons/2026-01-03, task: task-1 }
```

| Key | Rule |
|---|---|
| `kind` | `lesson`, `notebook`, `correction`, `wisdom-kb`, `citation`, `operator` or `research` |
| `ref` | Non-blank. A pointer a human can follow: a file, a URL, an id. |
| `task` | Optional string. The unit of work the source came from. Two sources from the same task are not independent. |

For an `active` technique or value, `validate` **warns** when the entry has fewer than 3 effective sources, and separately when its sources come from fewer than 2 distinct tasks. `--strict` turns both into errors. Before counting, a source repeated with the same (`kind`, `ref`, `task`) counts once. All `wisdom-kb` sources together count as one source and add at most one task, because they are summaries derived from other sources. Candidate, retired and core entries are never warned.

## Precedents

A precedent records how a conflict between two entries was settled.

```yaml
---
id: p-narrow-vs-full-before-commit   # required. ^p-[a-z0-9][a-z0-9-]*$ ; equals the filename stem
situation: choosing between the narrow test and the full suite before a commit   # required
ruling: win                          # required. win | draw | open
winner: w-narrow-test-first          # required when ruling is win; must be an existing entry id
loser: w-full-suite-first            # required when ruling is win; must be an existing entry id
cue: no shared fixture, build configuration or public interface changed   # required
created: 2026-01-10                  # required
sources:                             # required (may be [])
  - { kind: lesson, ref: example-ruling-1, task: example-task-1 }
---
Optional prose body.
```

`lookup` does not return precedents in 0.1; `list` and `show` do, and an agent can read the precedent named by an entry's opposite. A `draw` ruling means neither entry wins on the stated cue; `open` means the question is unsettled.

## A complete small store

See [`examples/store`](../examples/store): one core entry, one value, five techniques (two of them each other's opposite) and one precedent, all passing `wisdom validate --strict`.

## What `lookup` reads

`lookup` scores an entry from `claim`, `applies_when` and `tags` only. The body, `fails_when` and the opposite are shown to the reader but never matched, so write the words someone would use to describe the *situation* into `applies_when` and the tags.
