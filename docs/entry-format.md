# Entry format

The full schema of a store entry. The authoritative checks are [FR-ENTRY-001..006](requirements.md#fr-entry-001) and, for links, [FR-LINK-001..011](requirements.md#fr-link-001) in the requirements; `wisdom validate` enforces them.

## Layout

```
<store>/                 $WISDOM_DIR, else ~/.agent-wisdom
  core/<id>.md           kind: core        held fixed, served whatever its status (until superseded), no opposite needed
  values/<id>.md         kind: value       a house preference, weighed against others
  techniques/<id>.md     kind: technique   a testable how-to
  precedents/<id>.md     rulings           "in situation S, A beats B because of cue C"
  lookups.jsonl          written by `wisdom lookup` (append-only, fail-open)
  approvals.jsonl        written by `wisdom apply`: one line per applied entry (append-only, never skipped)
  .wisdom.lock/          held by `wisdom apply` while it writes; a stale one is cleaned up by the next apply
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
supersedes: [w-run-tests-first]  # optional. ids of older entries this one replaces; each must exist and be retired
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
| `opposite.entry` | A string id of an existing entry, not the entry itself. If the entry it names names a third entry as *its* opposite, the pair disagrees. | error; a disagreeing pair: warning |
| `supersedes` | Optional. A list of ids of existing core, value or technique entries, never the entry itself, never forming a cycle. Every entry it names must have `status: retired`; if not, the error is on the old entry, so `lookup` skips it and keeps serving the new one. `lookup` also stops serving a superseded core entry (core entries are otherwise served whatever their status) once a replacement, direct or through a chain of `supersedes`, is active or core. | error |
| `promotes` | Optional, **value entries only**. A non-blank string: the name of the value the entry serves (`recoverability`). A label, not an id. | error |
| `triggers` | Non-empty list from the allowed set. `any` matches every `--point`. | error |
| `tags` | A list of strings. | error; a tag that can never match: warning |
| `sources` | A list of source objects. | error |
| `status` | `candidate`, `active` or `retired`. | error |
| `created`, `updated` | A real calendar day. `2026-02-30` and `2026-01-01Tfoo` are rejected; `2026-03-01T00:30:00+02:00` is accepted. | error |

### Status

Only `active` entries, plus every `core` entry whatever its status, are served by `lookup`, except an entry that a served entry `supersedes` (directly or through a chain). Use `candidate` for a draft and `retired` for an entry that stopped being true: keep the file and its id, so that references to it stay valid.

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

### A value that names what it serves

```yaml
---
id: w-prefer-reversible-steps
kind: value
claim: Prefer a small step that can be undone over a large step that cannot
# ... the usual fields ...
promotes: recoverability         # optional, value entries only: the value this preference serves
---
```

Two values that promote different things (`recoverability`, `delivery-speed`) are the usual source of a conflict worth a precedent.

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
distinguishes: p-some-earlier-draw   # optional. the id of a draw or open precedent this one narrows by its cue
dissent:                             # optional. recorded disagreements with this ruling
  - by: example-reviewer-2           #   required: a role or reviewer label, never a person's name
    claim: run the full suite whenever it takes under five minutes   #   required
    ref: example-ruling-3            #   optional: where the argument is written down
created: 2026-01-10                  # required
sources:                             # required (may be [])
  - { kind: lesson, ref: example-ruling-1, task: example-task-1 }
---
Optional prose body.
```

`lookup` does not return precedents; `list`, `show` and `graph` do, and an agent can read the precedent named by an entry's opposite. A `draw` ruling means neither entry wins on the stated cue; `open` means the question is unsettled.

| Field | Rule | `validate` says |
|---|---|---|
| `winner`, `loser` | Existing entry ids, and not the same one. | error |
| `distinguishes` | Optional. The id of an existing precedent, not this one, whose ruling is `draw` or `open` (a `win` is settled and is not narrowed). No cycles. | error |
| `dissent` | Optional. A list of `{ by, claim, ref? }`, `by` and `claim` non-blank strings, `ref` a non-blank string when present. | error |

`supersedes` and `promotes` are errors on a precedent, and `distinguishes` and `dissent` are errors on an entry: a link written where it means nothing is never silently ignored.

## Links and the graph

The links between files are ids stored in the file they start from: `opposite.entry`, `winner` and `loser`, `supersedes` and `distinguishes`. A link is never stored twice: "superseded by" or "distinguished by" is what `wisdom graph` finds by walking a link backwards. `wisdom graph` builds the whole picture in memory from the files on each call:

```sh
wisdom graph                                   # Mermaid flowchart of the store
wisdom graph --around w-narrow-test-first      # only what is one link away, in either direction
wisdom graph --around p-narrow-vs-full-before-commit --hops 2 --json
```

Edges are `opposes`, `decides` (role `winner` or `loser`), `supersedes`, `distinguishes` and `dissent`. A dissent is drawn as a leaf of its precedent, with the id `<precedent id>#dissent-<n>`. The full contract is [FR-GRAPH-001..006](requirements.md#fr-graph-001).

## Writing an entry: `wisdom apply`

Reading never changes an entry. To add or change a value or technique entry, write the complete file *outside* the store and apply it with an approval record:

```sh
wisdom apply ./w-read-the-diff.md --approval ./approval.json
# applied w-read-the-diff: techniques/w-read-the-diff.md (new entry)
#   sha256 3f0c...
#   approval recorded in approvals.jsonl
#   git commit 9a1b...            (when the store is a git repository)
```

The entry's `kind` picks the layer: `technique` goes to `techniques/`, `value` to `values/`. An existing id is replaced in place; an id in another layer is refused, since there is no move. `apply` validates the store as it would be after the write, with the rules of `validate --strict`, and refuses (exit 1, nothing changed) when the written file has any error or warning, or when another file gets one it did not have. For example, superseding an entry that is still active puts an error on the old file, so retire it first. Problems the store already had elsewhere do not block the apply.

**`apply` never writes the core.** It refuses `kind: core`, an id that belongs to a core entry, a `supersedes` that names a core entry, and a layer directory that resolves into `core/` (a symlink, say). The core is changed by hand, and then the pinned fingerprint is updated.

### The approval record

```json
{
  "approved_by": "example-panel",
  "method": "panel",
  "at": "2026-03-01T10:00:00Z",
  "evidence": ["example-review-1", "example-debate-2"],
  "probes": { "passed": true, "ref": "example-probe-run-4" },
  "dissent": [{ "by": "example-reviewer-2", "claim": "too broad for small repositories", "ref": "example-note-5" }]
}
```

| Field | Rule |
|---|---|
| `approved_by` | Required. A non-blank string: a role, panel or reviewer label, never a person's name. |
| `method` | Required. `panel`, `operator` or `rule`. |
| `at` | Required. An ISO date-time with a time and a zone (`Z` or `+02:00`). |
| `evidence` | Required. At least one non-blank string: where the case for the change is written down. |
| `probes` | Optional. `{ passed, ref? }`. **Required with `passed: true` for a value entry**: the value probes ran and passed. |
| `dissent` | Optional. A list of `{ by, claim, ref? }`: reviewers who disagreed. |

Any other key is refused, so a typo never passes silently. The record does not name the entry; the approval log ties the two together by the hash of the bytes written.

### The approval log

Each apply that writes appends one line to `<store>/approvals.jsonl`:

```json
{"ts":"2026-03-04T05:06:07.000Z","id":"w-read-the-diff","layer":"techniques","file":"techniques/w-read-the-diff.md","sha256":"3f0c...","previous_sha256":null,"approval":{"approved_by":"example-panel","method":"panel","at":"2026-03-01T10:00:00Z","evidence":["example-review-1"]}}
```

`previous_sha256` is the hash of the file it replaced (`null` for a new entry), so the lines for one id form a chain, and an edit made outside `apply` shows as a break in it. The write is atomic: the new file is written beside the target, the line is appended, and only then is the file renamed into place; if any step fails, nothing changes. Concurrent applies wait for each other on `.wisdom.lock`. When the store is a git repository, `apply` commits exactly the entry and `approvals.jsonl` with the message `wisdom apply <id>`; a git error is reported and the write stays.

**Retire or replace, never delete.** To retire an entry, apply it again with `status: retired`. To replace it, retire it, then apply the new entry with `supersedes: [<old id>]`.

## The core fingerprint

`wisdom fingerprint` prints a sha256 of `core/`; `--layer` picks another layer and `--json` lists the files hashed. It hashes exactly the `.md` files the store reads, sorted by name, with a byte order mark removed and CRLF read as LF, so the same core gives the same value on every OS (the exact form is [FR-FP-002](requirements.md#fr-fp-002)). Pin it as `WISDOM_CORE_FINGERPRINT` (or `--core-fingerprint <hex>`), and every command refuses a store whose core differs: `lookup` returns no entry and exits 0, the others exit 1.

## A complete small store

See [`examples/store`](../examples/store): one core entry, one value (with `promotes`), five techniques (two of them each other's opposite) and one precedent (with a `dissent`), all passing `wisdom validate --strict`.

## What `lookup` reads

`lookup` scores an entry from `claim`, `applies_when` and `tags` only. The body, `fails_when` and the opposite are shown to the reader but never matched, so write the words someone would use to describe the *situation* into `applies_when` and the tags.
