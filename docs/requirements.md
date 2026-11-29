# agent-wisdom — Requirements & Design Rationale

This is the canonical specification of what `agent-wisdom` is and why it is built the way it is. It exists so that a design choice settled once is not re-litigated or mistaken for a bug later (for example: "why does lookup return nothing for this obviously related query?" — because "no match" is a valid answer, see [DP-4](#dp-4)).

Requirements use RFC 2119 keywords (**SHALL**, **SHALL NOT**, **SHOULD**, **MAY**) and carry a MoSCoW priority (**Must**, **Should**, **Could**, **Won't**). Each load-bearing behavior names the test that proves it, by test title; if you change a behavior, change the requirement and its test together (see [Keeping this document honest](#keeping-this-document-honest)).

- **Source of truth for behavior:** `src/wisdom.ts` (the library, including the CLI runner `runWisdomCli`) and `src/cli.ts` (the thin executable entry).
- **Tests:** `src/wisdom.test.ts` (in-process), `src/links.test.ts` (typed links and `graph`, in-process), `src/cli.test.ts` (end to end through the built `dist/cli.js`), `src/package.test.ts` (package contract).
- **Rationale for the big choices:** [`rationale.md`](./rationale.md) — why not a vector database, why not agent-notebook's format, why links are ids in frontmatter and not a graph database.
- **Entry format with examples:** [`entry-format.md`](./entry-format.md).

---

## 1. Purpose & scope

`agent-wisdom` is a read-only, deterministic store of *conditional wisdom* for AI agents. Wisdom here means general judgment that holds under stated conditions: each entry says what to do, when that applies, when it fails, and what the opposite advice is together with the cue that chooses between the two. The store is a directory of Markdown files with YAML frontmatter. The `wisdom` command validates, lists, shows, and looks entries up for a situation.

It exists because agents record many concrete lessons ("this test needs a build step") but those lessons rarely become judgment an agent can apply to a *new* situation, and advice without conditions is a platitude that is sometimes wrong. A conditional entry lets the agent check whether the advice fits before using it.

The product is deliberately narrow. Section [6. Non-goals](#6-non-goals-shall-not) is as binding as the functional requirements — the non-goals are the product.

---

## 2. Glossary (ubiquitous language)

One definition per term, used identically in requirements, code, tests, and docs.

| Term | Definition |
|------|------------|
| **Entry** | One piece of conditional wisdom: one Markdown file `<layer>/<id>.md` whose YAML frontmatter holds the fields and whose optional body is prose. Core, value and technique entries share one schema; a precedent has its own (see Precedent below). |
| **Claim** | The advice itself, in one sentence of at most 300 characters. |
| **Applies when / fails when** | The two conditions every entry states: the situation in which the claim holds, and the situation in which it does not. An entry without a `fails_when` is a platitude and is invalid. |
| **Opposite** | The competing advice, with its own `text` and the `cue` that tells the reader when to follow it instead. Optionally it names the id of the entry that holds that opposite advice (`opposite.entry`). Required except for core entries. |
| **Cue** | A fact about the situation that can be observed and that decides between an entry and its opposite ("shared fixtures changed"). The same word names the deciding fact of a precedent. |
| **Layer** | The directory an entry lives in: `core/`, `values/`, `techniques/` or `precedents/`. The layer fixes the entry's kind (see [DP-8](#dp-8)). |
| **Kind** | `core`, `value` or `technique`. Must match the layer. |
| **Core** | An entry held fixed by the store's owner: it is served whatever its status until another served entry supersedes it, and it needs no opposite. |
| **Value** | A house preference that is weighed against others rather than tested ("prefer reversible steps"). |
| **Technique** | A testable how-to ("reproduce a bug with a failing test before changing code"). |
| **Precedent** | A ruling on a conflict between two entries: "in situation S, A beats B because of cue C". Stored in `precedents/` with an id starting `p-`. Rulings are `win`, `draw` or `open`. |
| **Trigger / decision point** | A moment in a task at which an entry is worth consulting: `commit`, `pr-create`, `merge`, `reply`, `plan`, `triage`, `review`, or `any`. An entry lists the triggers it applies at; `lookup --point` filters on one. |
| **Status** | `candidate` (proposed, not served), `active` (served) or `retired` (no longer served). |
| **Source** | A record of where an entry came from: `{ kind, ref, task? }`. An active technique or value needs at least 3 independent sources from at least 2 different tasks (see [DP-9](#dp-9)). |
| **Task** | An opaque label for one unit of agent work. Two sources with the same `task` are not independent. |
| **Store** | The directory holding the layers. `$WISDOM_DIR`, else `~/.agent-wisdom`. |
| **Lookup** | The deterministic keyword match of a situation against the store, returning at most 3 entries or none. |
| **Lookup log** | `<store>/lookups.jsonl`: one JSON line per lookup, append-only and fail-open. The only file the tool ever writes. |
| **Skipped entry** | An entry that fails validation. `lookup` does not serve it; `validate` reports it. |
| **Link** | A reference from one file to another, stored as an id in the frontmatter of the file it starts from: `opposite.entry`, a precedent's `winner` and `loser`, `supersedes` and `distinguishes`. The inverse of a link ("superseded by", "distinguished by") is derived when the graph is built and never stored. |
| **Supersedes** | `supersedes: [w-id, ...]` on a core, value or technique entry: this entry replaces the older ones, which must be `retired`. |
| **Promotes** | `promotes: <string>` on a value entry: the name of the value it serves ("recoverability"), as in value-based argumentation. A label, not an id. |
| **Distinguishes** | `distinguishes: <p-id>` on a precedent: this precedent narrows an earlier `draw` or `open` precedent by its own `cue`, as a court distinguishes an earlier case. |
| **Dissent** | `dissent: [{ by, claim, ref? }]` on a precedent: a recorded disagreement with its ruling. `by` names a role or reviewer label, never a person ([NG-008](#ng-008)). |
| **Graph** | The links of a store as nodes and edges, built in memory from the files by `wisdom graph` ([DP-2](#dp-2)). |

---

## 3. Design principles (the load-bearing choices + rationale)

These are the invariants the rest of the spec rests on. Each is a decision that is easy to "fix" into a bug, so the rationale is recorded here.

<a id="dp-1"></a>
### DP-1: Entries are conditional — **Must**
An entry SHALL state a claim, `applies_when`, `fails_when`, and (except for core entries) an opposite with the cue that chooses between the two. An entry missing any of these SHALL be invalid.
**Rationale:** "Test first" and "ship fast" are both good advice and they contradict each other. Unconditional advice is either a platitude or a trap; the agent reading it cannot tell which. Stating the conditions lets the reader check fit before acting, and the opposite plus its cue turns a contradiction into a decision the reader can make.

<a id="dp-2"></a>
### DP-2: Files are the source of truth; any index is derived — **Must**
The store SHALL be plain files a human can read, edit and `git diff`. Nothing the tool needs SHALL live outside those files. Any future index, cache or graph SHALL be rebuilt from the files and SHALL be safe to delete.
**Rationale:** A hidden database cannot be reviewed, diffed or repaired by hand, and it can silently drift from what the files say. With files as the truth, version control is the audit trail and a corrupt index is a deletion away from fixed.

<a id="dp-3"></a>
### DP-3: Lookup is deterministic, offline and model-free — **Must**
Lookup SHALL use only the store's files and the query string: no model call, no embedding, no network, no clock or randomness in the ranking. The same store and the same query SHALL give the same answer.
**Rationale:** The lookup runs inside an agent's hot path, often in a hook. It must cost nothing, work offline, and be explainable: when it returns an entry, a human can see which words matched. Reproducibility is what makes a bad result debuggable.

<a id="dp-4"></a>
### DP-4: "No match" is a valid answer, and at most 3 entries are returned — **Must**
Lookup SHALL return nothing when nothing matches, and SHALL return at most 3 entries however high `--limit` is set. An empty result SHALL exit 0.
**Rationale:** Context is scarce and wrong advice costs more than missing advice. A tool that always returns its best guess trains agents to follow weak matches. A hard cap of 3 keeps the injected text short and forces the ranking to earn its place.

<a id="dp-5"></a>
### DP-5: Ids are stable and independent of the text — **Must**
An entry's id SHALL be written in the entry (`w-<slug>` or `p-<slug>`), SHALL equal the filename stem, and SHALL NOT be derived from the claim or any other text.
**Rationale:** References (`opposite.entry`, `winner`, `loser`, sources in other entries, harness logs) point at ids. If an id were a hash of the text, fixing a typo would silently break every reference to it. A stable, human-chosen id lets the wording improve while the identity stays put.

<a id="dp-6"></a>
### DP-6: Reads never change entries — **Must**
Every command SHALL leave every entry file byte-identical. The only write the tool makes is one appended line to the lookup log, and that write SHALL fail open: if it fails, the command still succeeds.
**Rationale:** Agents run these commands constantly and unattended. A read path that can edit the store can corrupt it, and a logging failure must never block a task. Until the write path exists, the store is changed by humans and curators only (see the [Roadmap](#roadmap-not-yet-requirements) for the planned write path).

<a id="dp-7"></a>
### DP-7: One runtime dependency, `yaml` — **Must**
The published package SHALL have exactly one runtime dependency, `yaml`, listed under `dependencies` (not `devDependencies`). Nothing else SHALL be added without a change to this requirement.
**Rationale:** This departs deliberately from the zero-dependency rule of the sibling project [agent-notebook](https://github.com/jeanibarz/agent-notebook), whose entries are one line and need no parser. Wisdom entries are multi-field Markdown with YAML frontmatter, and a hand-rolled YAML parser is a correctness risk: quoting, multi-line values, flow lists and anchors all have edge cases that a small parser gets wrong silently. `yaml` is the maintained parser for exactly this job, it has zero dependencies of its own, and it adds no network or native code. Because it is needed at run time, it SHALL be in `dependencies`: a `dist/cli.js` installed without dev dependencies must still start.

<a id="dp-8"></a>
### DP-8: Layers and kinds — **Must**
The store SHALL have four layers (`core/`, `values/`, `techniques/`, `precedents/`). The layer SHALL fix the kind (`core`, `value`, `technique`); a mismatch SHALL be an error. Precedents SHALL have their own schema.
**Rationale:** The layers carry different trust. A core entry is held fixed, a value is a preference to weigh, a technique is testable, and a precedent records how a conflict between two of them was settled. Keeping them in separate directories lets a reader, a reviewer, and later a write-protection mechanism treat them differently without parsing the files first.

<a id="dp-9"></a>
### DP-9: Source independence — warnings by default, errors under strict — **Must**
An `active` technique or value SHOULD have at least 3 independent sources from at least 2 different tasks. `validate` SHALL warn when it does not and SHALL turn that warning into an error under `--strict`. Sources SHALL be de-duplicated by (kind, ref, task) before counting, and all `wisdom-kb` sources together SHALL count as **one** source contributing at most one task. This is the deliberately stricter reading: it is not "each `wisdom-kb` document counts once", it is "all of them together count once".
**Rationale:** One bad afternoon repeated three times in the same task is one data point, not three. Requiring several tasks guards against turning an incident into a rule. It is a warning by default so a curator can still draft an entry from thin evidence, and an error under `--strict` so a gate (CI, a promotion step) can insist on it. `wisdom-kb` documents are deterministic topic co-occurrence summaries ("X recurs across N knowledge bases"), derived from the same underlying material, so several of them are not independent evidence and counting each as a source would count the same evidence repeatedly. The stricter reading was chosen over the per-document one, which was left open in the design discussion.

<a id="dp-10"></a>
### DP-10: Never silently mislead the agent — **Must**
A problem in the store SHALL surface rather than quietly change what the agent sees. A lookup that skips an invalid entry SHALL say so on stderr and point to `wisdom validate`; a layer path, or a `WISDOM_DIR`, that is not a directory SHALL be reported, not crash or masquerade as an empty store; an unknown option SHALL be refused.
**Rationale:** An entry that disappears from lookups because of a typo in its frontmatter is invisible damage: the agent proceeds without advice it was meant to have. A one-line note costs nothing and lets the curator find the broken file.

---

## 4. Functional requirements

### 4.1 Store

<a id="fr-store-001"></a>
**FR-STORE-001 (Must).** The store directory SHALL be `$WISDOM_DIR` when that is set to a non-blank value, else `~/.agent-wisdom`. The value SHALL be trimmed, and a leading `~` (alone, or followed by `/` or `\`) SHALL be expanded to the home directory taken from the *environment passed in* (`HOME`, then `USERPROFILE`, then the operating system's home), not always the process's own. A blank value SHALL count as unset. A relative path SHALL be used as given.
*Proven by:* `wisdom.test.ts` → "defaults to ~/.agent-wisdom, resolved against the injected HOME"; "honours WISDOM_DIR, trimmed, and treats a blank value as unset"; "expands a leading ~ against the injected HOME"; `cli.test.ts` → "expands a leading ~ in $WISDOM_DIR against HOME"; "defaults to ~/.agent-wisdom when WISDOM_DIR is unset".

<a id="fr-store-002"></a>
**FR-STORE-002 (Must).** An entry SHALL be a file `<layer>/<id>.md` consisting of a `---` delimited YAML frontmatter block (which SHALL be a mapping) and an optional Markdown body. Only `.md` files directly inside a layer directory SHALL be read, in sorted filename order. A frontmatter block that is not a YAML mapping (a list, a scalar, or empty) SHALL be an error. A UTF-8 byte order mark before the opening `---` SHALL be tolerated.
*Proven by:* `wisdom.test.ts` → "tolerates a UTF-8 byte order mark before the frontmatter"; "reports unparseable YAML"; "ignores files that are not .md"; "rejects frontmatter that is not a YAML mapping"; `store-order.test.ts` → "reads the files of a layer in sorted filename order even when the filesystem returns them reversed" (the filesystem is stubbed to return names reversed, because many hosts return them sorted by luck).

<a id="fr-store-003"></a>
**FR-STORE-003 (Must).** A missing store directory SHALL NOT be an error: `validate` SHALL print a note on stderr and exit 0 (`--json` prints `{ ok: true, exists: false, checked: 0, errors: [], warnings: [] }` on stdout), `list` and `lookup` SHALL behave as an empty store, and no command SHALL create the directory.
*Proven by:* `wisdom.test.ts` → "treats a missing store directory as a note, exit 0"; "on a missing store: no match, exit 0, and creates nothing"; `cli.test.ts` → "never creates a missing store directory on lookup".

<a id="fr-store-004"></a>
**FR-STORE-004 (Must).** A layer path that exists but is not a directory SHALL be a `validate` error naming the layer (`<layer>/`), and every other command SHALL skip it. No command SHALL crash (for example with `ENOTDIR`).
*Proven by:* `wisdom.test.ts` → "is a validate error, not a crash"; "is skipped by list, show and lookup".

<a id="fr-store-005"></a>
**FR-STORE-005 (Must).** The YAML parser SHALL be run with `logLevel: 'error'`, so a YAML warning is never printed by any command. `validate` SHALL report each YAML warning as a `warning` on the file that produced it.
*Proven by:* `wisdom.test.ts` → "reports YAML warnings in validate but never prints them during lookup".

<a id="fr-store-006"></a>
**FR-STORE-006 (Must).** When the store path exists but is not a directory (for example `WISDOM_DIR` names a regular file), `validate` SHALL print `error: WISDOM_DIR <path> is not a directory` (JSON: `ok: false`, `checked: 0`, one error) and exit 1. `list` and `lookup` SHALL print `wisdom: note: WISDOM_DIR <path> is not a directory (nothing to read)` on stderr and otherwise behave as an empty store: `lookup` still prints `no matching entry` and exits 0 (so a hook never breaks), and writes no log. This is part of [DP-10](#dp-10).
*Proven by:* `wisdom.test.ts` → "is a validate error with exit 1"; "is a stderr note for list and lookup, and lookup still answers with no entry, exit 0, and logs nothing".

### 4.2 Entry schema

The full field list with examples is in [`entry-format.md`](./entry-format.md). The checks below are what `validate` enforces.

<a id="fr-entry-001"></a>
**FR-ENTRY-001 (Must).** A core, value or technique entry SHALL have: `id`, `kind`, `claim` (non-blank, at most 300 characters), `applies_when`, `fails_when` (both non-blank), `triggers` (non-empty list, each one of the allowed triggers), `tags` (a list of strings, possibly empty), `sources` (a list), `status`, `created` and `updated`. Any missing or malformed field SHALL be a `validate` error naming the field.
*Proven by:* `wisdom.test.ts` → "reports %s" (the table rows: schema violation, claim too long, empty triggers, bad trigger, bogus status, bad date, and others); "accepts a valid store".

<a id="fr-entry-002"></a>
**FR-ENTRY-002 (Must).** An id SHALL match `^w-[a-z0-9][a-z0-9-]*$` (`^p-…$` for a precedent), SHALL equal the filename stem, and SHALL be unique across the whole store. A violation SHALL be an error.
*Proven by:* `wisdom.test.ts` → "reports %s" (rows "bad id pattern" and "filename mismatch"); "reports duplicate ids across layers".

<a id="fr-entry-003"></a>
**FR-ENTRY-003 (Must).** The `kind` SHALL be `core`, `value` or `technique` and SHALL match the layer (`core/` holds `core`, `values/` holds `value`, `techniques/` holds `technique`). `opposite.text` and `opposite.cue` SHALL be required for a value or technique and optional for a core entry. When `opposite.entry` is present it SHALL be a string and SHALL name an existing entry.
*Proven by:* `wisdom.test.ts` → "reports %s" (rows "layer/kind mismatch", "missing opposite cue", "non-string opposite.entry", "dangling opposite.entry"); "allows a core entry without opposite text/cue".

<a id="fr-entry-004"></a>
**FR-ENTRY-004 (Must).** `sources` SHALL be a list of objects, each with a `kind` (one of `lesson`, `notebook`, `correction`, `wisdom-kb`, `citation`, `operator`, `research`), a non-blank `ref`, and an optional string `task`.
*Proven by:* `wisdom.test.ts` → "reports %s" (rows "bad source kind", "non-string source task").

<a id="fr-entry-005"></a>
**FR-ENTRY-005 (Must).** `created` and `updated` (and a precedent's `created`) SHALL be an ISO 8601 date `YYYY-MM-DD`, optionally followed by a time and offset, and SHALL name a real calendar day and a parseable date-time. `2026-02-30` and `2026-01-01Tfoo` SHALL be rejected; `2026-03-01T00:30:00+02:00` SHALL be accepted (the day is judged on the literal date part, not on its UTC conversion).
*Proven by:* `wisdom.test.ts` → "accepts %s"; "rejects a date that is not a real calendar day"; "reports %s" (rows "impossible date", "impossible updated date", "unparseable datetime").

<a id="fr-entry-006"></a>
**FR-ENTRY-006 (Must).** A precedent SHALL have `situation`, `cue`, a `ruling` of `win`, `draw` or `open`, `created`, and `sources`. When the ruling is `win` it SHALL also have `winner` and `loser`, and every `winner` and `loser` present SHALL name an existing entry.
*Proven by:* `wisdom.test.ts` → "requires winner/loser on a win precedent and checks they exist"; "reports %s" (row "bad precedent ruling").

### 4.3 `validate`

<a id="fr-validate-001"></a>
**FR-VALIDATE-001 (Must).** `wisdom validate [--strict] [--json]` SHALL check every file and exit 1 when there is at least one error, else 0. `--strict` SHALL turn every warning into an error. Human output SHALL be one `error:` or `warning:` line per issue, then `N file(s) checked: E error(s), W warning(s)`. `--json` SHALL print `{ ok, store, exists, checked, errors, warnings }`, including for a missing store (`checked: 0`).
*Proven by:* `wisdom.test.ts` → "warns on fewer than 3 sources, exit 0; --strict makes it exit 1"; "prints human output with counts".

<a id="fr-validate-002"></a>
**FR-VALIDATE-002 (Must).** The file count SHALL include files that failed to parse or failed to load.
*Proven by:* `wisdom.test.ts` → "counts files that failed to parse in the \"checked\" total".

<a id="fr-validate-003"></a>
**FR-VALIDATE-003 (Must).** For an `active` technique or value, `validate` SHALL warn when it has fewer than 3 effective sources and, separately, when its sources come from fewer than 2 distinct tasks. It SHALL NOT warn for a `candidate` or `retired` entry, nor for a core entry.
*Proven by:* `wisdom.test.ts` → "warns on fewer than 3 sources, exit 0; --strict makes it exit 1"; "warns when sources come from fewer than 2 distinct tasks"; "does not warn for candidate entries"; "never warns for an active core entry with few sources".

<a id="fr-validate-004"></a>
**FR-VALIDATE-004 (Must).** Before counting, sources SHALL be de-duplicated by (kind, ref, task): a source repeated with the same three values counts once, and two that differ in any of them count separately. Then all `wisdom-kb` sources together SHALL count as one source and SHALL contribute at most one task.
*Proven by:* `wisdom.test.ts` → "counts a source repeated with the same (kind, ref, task) once"; "keeps sources that differ in kind, ref or task"; "de-duplicates wisdom-kb sources before collapsing them to one"; "counts all wisdom-kb sources as one in total"; "adds at most one task from wisdom-kb sources (kb adds exactly one)".

<a id="fr-validate-005"></a>
**FR-VALIDATE-005 (Must).** `validate` SHALL warn on a tag that can never match any query: a tag with no word of at least 3 letters or digits that is not a stopword (the same words a query is split into; see [FR-LOOKUP-003](#fr-lookup-003)). Examples: `ci`, `a-b`, `how`.
*Proven by:* `wisdom.test.ts` → "warns in validate on a tag that can never match, and --strict fails on it"; "does not warn on tags that can match".

<a id="fr-validate-006"></a>
**FR-VALIDATE-006 (Must).** `validate` SHALL report YAML warnings ([FR-STORE-005](#fr-store-005)) and unparseable YAML (an error, with the parser's first message line).
*Proven by:* `wisdom.test.ts` → "reports YAML warnings in validate but never prints them during lookup"; "reports unparseable YAML".

### 4.4 `list`

<a id="fr-list-001"></a>
**FR-LIST-001 (Must).** `wisdom list [--layer L] [--status S] [--json]` SHALL print one tab-separated line per entry and precedent: id, layer, kind, status, claim (a precedent shows its `situation` as the claim). `--layer` SHALL be one of the four layers, else exit 2.
*Proven by:* `wisdom.test.ts` → "lists with layer and status filters"; "prints list rows tab-separated: id, layer, kind, status, claim".

<a id="fr-list-002"></a>
**FR-LIST-002 (Must).** The human `list` output SHALL cut each claim to its first 100 characters (after collapsing whitespace). `list --json` SHALL NOT truncate.
*Proven by:* `wisdom.test.ts` → "truncates the claim to 100 characters in list, but not in --json".

### 4.5 `show`

<a id="fr-show-001"></a>
**FR-SHOW-001 (Must).** `wisdom show <id> [--json]` SHALL print one entry or precedent in full and SHALL exit 1 when the id is unknown, and 2 when no id is given.
A precedent's body SHALL be printed once.
*Proven by:* `wisdom.test.ts` → "shows an entry in human and JSON form"; "prints the precedent body exactly once"; "exits 1 for an unknown id"; "exits 2 when show gets no id".

<a id="fr-show-002"></a>
**FR-SHOW-002 (Must).** In `show --json`, the computed `layer` and `body` SHALL win over any frontmatter keys of the same name.
*Proven by:* `wisdom.test.ts` → "lets the computed layer and body win over frontmatter keys of the same name".

### 4.6 `lookup`

`wisdom lookup "<situation>" [--point <trigger>] [--limit N] [--role critic|debate|hook|human] [--task <id>] [--repo <name>] [--json] [--no-log]` finds the entries relevant to a situation described in a few words.

<a id="fr-lookup-001"></a>
**FR-LOOKUP-001 (Must).** Lookup SHALL consider only entries with `status: active`, plus every core entry whatever its status, less the replaced entries described below. It SHALL skip every entry that fails validation (any error on its file, including a duplicate id, a dangling `opposite.entry` or `supersedes`, a link cycle, or being superseded without being retired; see [4.10](#410-typed-links)) and SHALL print one stderr note stating the number skipped and pointing to `wisdom validate`. It SHALL print no note when nothing was skipped. Separately, it SHALL leave out an entry, core entries included, that has been replaced ([FR-LINK-008](#fr-link-008)); that is not a validation problem, so it prints no note and is not counted. Skipped entries SHALL still appear in `list`, `show` and `validate`. Lookup SHALL NOT search or return precedents, so an invalid precedent is neither skipped nor counted.
*Proven by:* `links.test.ts` → "does not serve a superseded core entry, even a retired one, unless its replacement is not served"; "does not serve a core entry replaced through a chain of retired replacements"; `wisdom.test.ts` → "considers only active entries plus every core entry"; "skips them, prints one stderr note with the count and a pointer to validate, and validate still reports them"; "prints no note when every entry is valid, and ignores invalid precedents"; "never returns a precedent, even when its situation matches"; "still lists and shows an invalid entry"; "skips an entry whose opposite.entry points nowhere".

<a id="fr-lookup-002"></a>
**FR-LOOKUP-002 (Must).** With `--point P`, an entry SHALL be considered only if its `triggers` include `P` or `any`. An unknown point SHALL exit 2.
*Proven by:* `wisdom.test.ts` → "filters by --point, keeping entries with that trigger or any".

<a id="fr-lookup-003"></a>
**FR-LOOKUP-003 (Must).** The query SHALL be lowercased and split on every run of characters outside `a-z0-9`; tokens shorter than 3 characters and a small stopword list SHALL be dropped; duplicates SHALL collapse.
*Proven by:* `wisdom.test.ts` → "drops short tokens and stopwords, and counts each query token once".

<a id="fr-lookup-004"></a>
**FR-LOOKUP-004 (Must).** An entry's score SHALL be the number of query tokens found among the words of `claim` plus `applies_when`, plus 2 for each matching tag. Tags SHALL be lowercased and trimmed, and a repeated tag SHALL count once. A tag SHALL match when it has at least one word and every word of it is a query token, where a tag's words are produced by the same tokenization as the query (so a hyphenated tag matches when all its parts are among the query tokens, and a part shorter than 3 characters is ignored). An entry with score 0 SHALL NOT be returned.
*Proven by:* `wisdom.test.ts` → "scores claim/applies_when tokens plus 2x tag matches, sorted by score"; "lowercases tags before matching"; "matches a hyphenated tag when all of its parts are among the query tokens"; "ignores tag parts shorter than 3 characters, like query tokens"; "matches case-insensitively in both directions"; "adds 2 once per matching tag, and a repeated tag counts once"; `cli.test.ts` → "matches the hyphenated tag code-review against the query \"code review\"".

<a id="fr-lookup-005"></a>
**FR-LOOKUP-005 (Must).** Results SHALL be ordered by score, highest first, ties broken by id ascending.
*Proven by:* `wisdom.test.ts` → "ranks a higher score above a lower one even when the id sorts later"; "breaks ties by id"; "answers the same query identically on every call".

<a id="fr-lookup-006"></a>
**FR-LOOKUP-006 (Must).** `--limit N` SHALL default to 3 and SHALL be clamped to at most 3; a non-integer or a value below 1 SHALL exit 2.
*Proven by:* `wisdom.test.ts` → "defaults to 3 results and clamps --limit to 3".

<a id="fr-lookup-007"></a>
**FR-LOOKUP-007 (Must).** When nothing matches, lookup SHALL print `no matching entry` (JSON: `[]`) and exit 0.
*Proven by:* `wisdom.test.ts` → "prints a clear no-match line, and an empty list in JSON, exit 0"; `cli.test.ts` → "returns nothing for an unrelated situation".

<a id="fr-lookup-008"></a>
**FR-LOOKUP-008 (Must).** Human output SHALL show, per entry, the id, kind, score and claim, then `applies`, `fails`, `opposite` (with the opposite entry's id when given) and `cue` lines. `--json` SHALL print, per entry: `id`, `layer`, `kind`, `status`, `claim`, `score`, `applies_when`, `fails_when`, `opposite`.
*Proven by:* `wisdom.test.ts` → "renders compact human output with applies/fails/opposite/cue"; `cli.test.ts` → "answers the quickstart lookup with the narrow-test technique and its opposite".

<a id="fr-lookup-009"></a>
**FR-LOOKUP-009 (Must).** `lookup` with no situation string SHALL exit 2. `--role` SHALL be one of `critic`, `debate`, `hook`, `human`, else exit 2.
*Proven by:* `wisdom.test.ts` → "rejects a lookup with no situation, a bad --point, a bad --role or a bad --limit"; `cli.test.ts` → "writes errors to stderr and keeps stdout clean".

### 4.7 The lookup log

<a id="fr-log-001"></a>
**FR-LOG-001 (Must).** Unless `--no-log` is given and when the store exists, each lookup SHALL append one JSON line to `<store>/lookups.jsonl` with the fields `ts` (ISO 8601), `task`, `repo`, `role`, `point`, `query` (the first 400 characters) and `returned` (a list of `{ id, score }`). Absent labels SHALL be `null`.
*Proven by:* `wisdom.test.ts` → "appends one JSON line with the documented fields"; "does not log with --no-log".

<a id="fr-log-002"></a>
**FR-LOG-002 (Must).** `task` SHALL come from `--task`, else `$WISDOM_TASK`; `repo` from `--repo`, else `$WISDOM_REPO`; `role` from `--role`. A blank value SHALL count as absent. No other environment variable SHALL be read for these labels.
*Proven by:* `wisdom.test.ts` → "takes task and repo from --task and --repo, which win over the environment"; "falls back to WISDOM_TASK and WISDOM_REPO, and to null when they are blank"; "rejects a --task flag with no value"; `cli.test.ts` → "logs a lookup with the task and repo from the environment".

<a id="fr-log-003"></a>
**FR-LOG-003 (Must).** Logging SHALL fail open: a write error SHALL NOT change the lookup's output or exit code.
*Proven by:* `wisdom.test.ts` → "fails open when the log cannot be written".

<a id="fr-log-004"></a>
**FR-LOG-004 (Must).** Apart from the append of [FR-LOG-001](#fr-log-001), no command SHALL write anything: every entry file stays byte-identical. `graph` writes no log line.
*Proven by:* `wisdom.test.ts` → "leaves every entry file byte-identical after every command; only lookups.jsonl is written"; `links.test.ts` → "writes nothing: no lookup log and every file byte-identical".

### 4.8 CLI contract

<a id="fr-cli-001"></a>
**FR-CLI-001 (Must).** Exit codes SHALL be: `0` success (including "no match" and "missing store"); `1` a `validate` error, an unknown `show` id, or an unknown `graph --around` id; `2` a usage error (unknown command or option, a missing argument, an invalid flag value, or no command at all).
*Proven by:* `cli.test.ts` → "runs validate, lookup and show end to end with exit codes"; "prints help, and exits 2 with no command"; `wisdom.test.ts` → "rejects unknown commands and options".

<a id="fr-cli-002"></a>
**FR-CLI-002 (Must).** `wisdom --help` (also `-h`, `help`, or `--help` after a command) SHALL list every command and flag and exit 0.
*Proven by:* `wisdom.test.ts` → "documents all commands in --help"; `cli.test.ts` → "prints help, and exits 2 with no command".

<a id="fr-cli-003"></a>
**FR-CLI-003 (Must).** Results SHALL go to stdout and errors and notes (including the missing-store note of [FR-STORE-003](#fr-store-003)) to stderr, so a hook can capture stdout as context. The one exception is `validate`, whose findings are its result and go to stdout.
*Proven by:* `cli.test.ts` → "writes errors to stderr and keeps stdout clean"; `wisdom.test.ts` → "treats a missing store directory as a note, exit 0".

<a id="fr-cli-004"></a>
**FR-CLI-004 (Must).** `dist/cli.js` SHALL be an executable file starting with `#!/usr/bin/env node`, a thin wrapper that calls `runWisdomCli` and sets the exit code; the build SHALL set its executable bit.
*Proven by:* `cli.test.ts` → "is an executable file with a node shebang".

### 4.9 The example Claude Code hook

[`examples/hooks/claude-code/wisdom-pretooluse.mjs`](../examples/hooks/claude-code/wisdom-pretooluse.mjs) is an example, shipped in the package, not part of the core. These requirements pin its safety properties.

<a id="fr-hook-001"></a>
**FR-HOOK-001 (Must).** The hook SHALL act only on a Bash command that is a `git commit` (point `commit`), `gh pr create` (`pr-create`) or `gh pr merge` (`merge`), and SHALL add nothing for any other command or tool, nor when the lookup returns no entry. Detection SHALL be anchored and over-splitting: every unquoted newline, `;`, `|`, `&`, `(`, `)` and backtick separates commands; `commit` is the subcommand of a `git` at the start of a segment (after git's global options); `pr create` and `pr merge` follow `gh`; `git merge` is not a decision point. A backslash outside quotes makes the next character literal, a `#` that starts a word begins a comment, and heredoc bodies are not commands. Detection SHALL fail closed: when unsure (an unterminated quote) the hook does nothing.
*Proven by:* `hooks.test.ts` → "recognises commit, pr-create and merge, and ignores other commands"; "prints nothing for a command that is not a decision point"; "prints nothing and exits 0 when nothing matches"; "anchors the verb to git or gh pr at the start of a command"; "does not count comments or heredoc bodies, and still sees commands after them"; "treats a backslash outside quotes as literal and fails closed on an unterminated quote".

<a id="fr-hook-002"></a>
**FR-HOOK-002 (Must).** The hook SHALL never block: it SHALL always exit 0 and never emit a permission decision, whatever its input, even when `wisdom` is missing or fails. `WISDOM_HOOK_OFF=1` SHALL switch it off; `WISDOM_BIN` SHALL name the `wisdom` executable to run (default `wisdom`). It SHALL work when run through a symlink.
*Proven by:* `hooks.test.ts` → "adds matching entries as additionalContext on git commit, and exits 0"; "exits 0 on garbage input, a missing binary, or WISDOM_HOOK_OFF"; "still works when it is run through a symlink".

<a id="fr-hook-003"></a>
**FR-HOOK-003 (Must).** The hook SHALL NOT send any text taken from the command string to `wisdom` or to the lookup log, because a command can carry secrets and cannot be parsed safely enough to pick a safe part of it. The command SHALL be used only to decide whether and which decision point it is ([FR-HOOK-001](#fr-hook-001)). The lookup query SHALL be built only from (1) the decision point's fixed words (`commit`, `open pull request`, `merge pull request`) and (2) facts read from git state in the hook's working directory (`cwd` of the hook input, else the process's), with git run without a shell, a 2 s timeout, and a fallback to the fixed words alone: for a commit, the staged file paths (`git diff --cached --name-only -z`, read unquoted, at most 20), and for `pr-create` and `merge`, the current branch name (`git rev-parse --abbrev-ref HEAD`), each split into words on `/`, `.`, `-`, `_`, whitespace and quote characters, and de-duplicated. The query SHALL be at most 200 characters. The trade-off is deliberate: entries match on what the change touches (files, branch), not on the commit message.
*Proven by:* `hooks.test.ts` → "contains the staged path words for a commit"; "contains the branch words for pr-create and merge"; "caps the staged paths at 20 and the query at 200 characters"; "reads unusual staged file names as themselves, not git-quoted"; "keeps the path words when the staged names exceed 1 MiB of git output"; "adds no branch words on a detached HEAD"; "falls back to just the fixed words outside a git repository"; "never contains the commit message or any other text from the command"; "never sends a secret from the command to the lookup or the log".

### 4.10 Typed links

Links are ids written in the frontmatter of the file they start from. The existing ones stay as they are: `opposite.entry` ([FR-ENTRY-003](#fr-entry-003)), a precedent's `winner` and `loser` ([FR-ENTRY-006](#fr-entry-006)), and `sources` (pointers out of the store, not links between files). The fields below are all optional. Every check is a `validate` error unless it says warning, and, like every error on an entry's file, it makes `lookup` skip that entry ([FR-LOOKUP-001](#fr-lookup-001)). Inverse links are never stored ([DP-2](#dp-2)).

<a id="fr-link-001"></a>
**FR-LINK-001 (Must).** `supersedes` SHALL be allowed only on a core, value or technique entry, and SHALL be a list of string ids. Anything else (a single string, a non-string item, the field on a precedent) SHALL be an error.
*Proven by:* `links.test.ts` → "rejects %s" (rows "supersedes that is not a list", "supersedes item that is not a string", "supersedes on a precedent"); "accepts every link field where it belongs".

<a id="fr-link-002"></a>
**FR-LINK-002 (Must).** `promotes` SHALL be allowed only on a value entry and SHALL be a non-blank string: the name of the value the entry serves. It is a label, not an id, so it is never checked against other files. On a core entry, a technique or a precedent it SHALL be an error.
*Proven by:* `links.test.ts` → "rejects %s" (rows "promotes on a technique", "promotes on a precedent", "blank promotes on a value"); "accepts every link field where it belongs".

<a id="fr-link-003"></a>
**FR-LINK-003 (Must).** `distinguishes` SHALL be allowed only on a precedent and SHALL be one string precedent id.
*Proven by:* `links.test.ts` → "rejects %s" (rows "distinguishes on an entry", "distinguishes that is not a string"); "accepts every link field where it belongs".

<a id="fr-link-004"></a>
**FR-LINK-004 (Must).** `dissent` SHALL be allowed only on a precedent and SHALL be a list of objects, each with a non-blank string `by` and `claim` and an optional non-blank string `ref`. A malformed item SHALL be an error naming its index and key.
*Proven by:* `links.test.ts` → "rejects %s" (rows "dissent on an entry", "dissent that is not a list", "dissent item that is not an object", "dissent item without by", "dissent item without claim", "dissent item with a non-string ref"); "accepts every link field where it belongs".

<a id="fr-link-005"></a>
**FR-LINK-005 (Must).** Every id in `supersedes` SHALL name an existing core, value or technique entry, and `distinguishes` SHALL name an existing precedent. A dangling id, or an id of the wrong kind of file, SHALL be an error on the file that holds the link.
*Proven by:* `links.test.ts` → "reports a dangling id in supersedes, including an id that names a precedent"; "reports a dangling id in distinguishes, including an id that names an entry".

<a id="fr-link-006"></a>
**FR-LINK-006 (Must).** No link SHALL name the file it is in: `supersedes`, `distinguishes` and `opposite.entry` naming their own id SHALL each be one error (not also a cycle), and a precedent whose `winner` equals its `loser` SHALL be an error.
*Proven by:* `links.test.ts` → "reports a self-reference in supersedes, distinguishes and opposite.entry once each, not also as a cycle"; "reports a precedent whose winner and loser are the same entry".

<a id="fr-link-007"></a>
**FR-LINK-007 (Must).** `supersedes` links SHALL NOT form a cycle, and neither SHALL `distinguishes` links. Every file on a cycle SHALL get the error, naming the files of the cycle in sorted order. A diamond (two entries superseding the same one) SHALL NOT count as a cycle. Cycles SHALL be found as strongly connected components, so a file that is on a cycle only through a file already visited is still reported.
*Proven by:* `links.test.ts` → "reports a cycle in supersedes on every member of it"; "does not count a diamond in supersedes as a cycle"; "reports a cycle in distinguishes on every member of it"; "finds every member of a cycle, even one reached only through a finished node"; "ignores self-loops, edges to unknown ids, and acyclic chains"; "handles a chain of 20,000 links without overflowing the stack".

<a id="fr-link-008"></a>
**FR-LINK-008 (Must).** An entry named in another entry's `supersedes` SHALL have `status: retired`. Otherwise it SHALL be an error **on the superseded entry's file**, naming the superseding entry (by its filename stem when its own `id` is missing), so that `lookup` skips the old entry and keeps serving the new one. Because a core entry is served whatever its status, `lookup` SHALL also leave out every entry that a valid entry it serves (an active entry or a core entry) replaces, directly or through a chain of valid entries' `supersedes` (A supersedes B, B supersedes C: both B and C are replaced), so a retired core entry stops being served once it is replaced. A candidate replacement, which is not served, SHALL NOT hide the old entry. This leaves no stderr note.
*Proven by:* `links.test.ts` → "reports a superseded entry that is not retired, on the superseded file"; "names a superseding file that has no id by its filename"; "keeps serving the superseding entry and skips the unretired superseded one"; "does not serve a superseded core entry, even a retired one, unless its replacement is not served"; "does not serve a core entry replaced through a chain of retired replacements".

<a id="fr-link-009"></a>
**FR-LINK-009 (Must).** A precedent named by `distinguishes` SHALL have the ruling `draw` or `open`: only an unsettled or tied ruling gets narrowed. Distinguishing a `win` precedent SHALL be an error on the distinguishing precedent.
*Proven by:* `links.test.ts` → "rejects distinguishing a precedent whose ruling is win, and allows draw and open".

<a id="fr-link-010"></a>
**FR-LINK-010 (Must).** When entry A names B as its `opposite.entry` and B names a third entry C as its own, `validate` SHALL warn on A (an error under `--strict`). A one-sided link, where B names no opposite entry, SHALL NOT warn.
*Proven by:* `links.test.ts` → "warns when the two sides of an opposite pair disagree, and accepts a one-sided link".

<a id="fr-link-011"></a>
**FR-LINK-011 (Must).** `show` SHALL print the typed links of an entry or precedent, one line each (`supersedes:`, `promotes:`, `distinguishes:`, `dissent:`). Link checks SHALL NOT throw on malformed fields.
*Proven by:* `links.test.ts` → "prints supersedes, promotes, distinguishes and dissent lines"; "does not crash on malformed link fields when checking across files".

### 4.11 `graph`

`wisdom graph [--around <id>] [--hops N] [--format mermaid|json] [--json]` prints the links of the store as a graph.

<a id="fr-graph-001"></a>
**FR-GRAPH-001 (Must).** The graph SHALL be built in memory from the files on every call, with no index or cache ([DP-2](#dp-2), [NG-005](#ng-005)). Its nodes SHALL be the entries and precedents, plus one leaf node per well-formed dissent, with the id `<precedent id>#dissent-<n>` (1-based). Its edges SHALL be the stored links, each from the file that holds it: `opposes` (`opposite.entry`), `decides` with the role `winner` or `loser`, `supersedes`, `distinguishes`, and `dissent` (from a precedent to its dissent). A link repeated in one file SHALL be one edge; a link to its own file SHALL get no edge; of two files with the same id, the first one read SHALL be the node. A link whose target is missing, or is the wrong kind of file, SHALL get no edge, and when the store has validation errors `graph` SHALL say so on stderr and point to `wisdom validate`. JSON nodes carry `id`, `kind` and `text` (claim, situation or dissent claim), plus `status` for entries, `promotes` for values, `ruling` for precedents, and `by` and `ref` for dissents.
*Proven by:* `links.test.ts` → "builds nodes for entries and precedents and one edge per stored link, sorted"; "draws one edge for a repeated link, none for a self-link, and one node for a duplicate id"; "leaves out links whose target is missing or of the wrong kind, and notes the store errors"; `cli.test.ts` → "demonstrates the typed links: an opposite pair, a promotes and a dissent".

<a id="fr-graph-002"></a>
**FR-GRAPH-002 (Must).** `--around <id>` SHALL keep only the nodes within `--hops` links of that entry or precedent, walking links in both directions (so the derived inverse links count), with the dissents of every kept precedent, which are not a hop. `--hops` SHALL default to 1 and SHALL be clamped to at most 3. The JSON output SHALL carry `around` and `hops` (`null` without `--around`).
*Proven by:* `links.test.ts` → "walks links in both directions with --around, one hop by default"; "caps --hops at 3".

<a id="fr-graph-003"></a>
**FR-GRAPH-003 (Must).** The default output SHALL be a Mermaid `flowchart LR`, one line per node, then one line per edge; a pair of entries that name each other as opposites SHALL be one two-headed edge. `--format json` SHALL print `{ around, hops, nodes, edges }`, and `--json` SHALL mean `--format json`.
*Proven by:* `links.test.ts` → "prints Mermaid by default, the same graph for --format mermaid, and JSON for --format json"; `cli.test.ts` → "runs graph end to end: Mermaid on stdout, exit 1 for an unknown id, exit 2 for a usage error".

<a id="fr-graph-004"></a>
**FR-GRAPH-004 (Must).** The output SHALL be deterministic: nodes sorted by id and edges by (from, type, role, to), in code-unit order, whatever order the files are read in. `graph` SHALL be read-only, write no log line, and make no model or network call.
*Proven by:* `links.test.ts` → "gives the same output on every call, whatever order the files were written in"; "writes nothing: no lookup log and every file byte-identical".

<a id="fr-graph-005"></a>
**FR-GRAPH-005 (Must).** An empty or missing store SHALL print an empty graph (`flowchart LR` alone, or `{ around: null, hops: null, nodes: [], edges: [] }`) and exit 0, with the missing-store note on stderr. An `--around` id that is not an entry or precedent SHALL exit 1. A usage error SHALL exit 2 and SHALL be checked before the id: a bad `--format`, `--json` with `--format mermaid`, `--hops` without `--around`, a `--hops` that is not written in decimal digits as an integer of at least 1, a positional argument, or an unknown option.
*Proven by:* `links.test.ts` → "prints an empty graph and exits 0 on an empty or missing store"; "exits 1 for an unknown --around id, including a dissent id and on a missing store"; "exits 2 for %s, before looking up the id".

<a id="fr-graph-006"></a>
**FR-GRAPH-006 (Must).** No text from a file SHALL be able to change the structure of the Mermaid diagram. Diagram node ids SHALL be synthetic (`n0`, `n1`, ... in sorted order), never an id from a file, because a file's id is as untrusted as its text when it fails validation. Every label SHALL be quoted and SHALL contain only letters, digits, spaces, `.,:!?'()/+=_-`, Mermaid entity codes (`#34;`) for every other character, and the `<br/>` line breaks the renderer adds. Text longer than 60 characters SHALL be cut with an ellipsis, counting code points so a cut never splits a character. Edge labels SHALL be fixed words.
*Proven by:* `links.test.ts` → "escapes hostile text in claims, situations, dissents, promotes and ids so every line stays in the grammar"; "keeps letters, digits and plain punctuation, encodes the rest, and shortens long text"; "never uses a file id as a diagram id".

---

## 5. Non-functional requirements

<a id="nfr-perf-001"></a>
**NFR-PERF-001 (Should).** A `lookup` over a store of up to about 1,000 entries SHOULD complete in well under a second on a developer machine. The tool reads the whole store on every call (plain `fs`, no cache), which is what keeps it stateless. The test uses a 2 s bound so that a slow CI runner does not flake; it guards against order-of-magnitude regressions, not against a few hundred milliseconds.
*Proven by:* `wisdom.test.ts` → "looks up in a 1,000-entry store in well under 2 seconds".

<a id="nfr-port-001"></a>
**NFR-PORT-001 (Must).** The tool SHALL run on Node.js ≥ 18 as an ESM package. CI exercises Linux and macOS on Node 18, 20, 22 and 24. Because the test runner (Vitest) needs Node 20.12+ ([the guard](../scripts/check-node-for-tests.mjs)), the Node-18 leg runs a Vitest-free smoke of the built CLI ([`scripts/smoke-node18.mjs`](../scripts/smoke-node18.mjs)) instead of the suite, so the minimum engine is executed and not merely compiled.
*Proven by:* `smoke-node18.test.ts` → "the smoke script runs the built CLI and passes"; "CI runs the smoke on the Node-18 leg only"; "the release workflow gates publish on a Node-18 smoke leg"; `check-node-for-tests.test.ts` → "engines stays >=18 (the guard does not raise the minimum runtime)".

<a id="nfr-dep-001"></a>
**NFR-DEP-001 (Must).** The published package SHALL have exactly one runtime dependency, `yaml` ([DP-7](#dp-7)).
*Proven by:* `package.test.ts` → "has exactly one runtime dependency, yaml, and no peer or optional dependencies".

<a id="nfr-safe-001"></a>
**NFR-SAFE-001 (Must).** The tool SHALL NOT read or write outside the store directory, except for reading its own code and its dependency. It SHALL NOT execute anything found in an entry; entry text is data and is printed, never interpreted.
*Checked by:* the write side by `wisdom.test.ts` → "leaves every entry file byte-identical after every command; only lookups.jsonl is written". The read side has no test: it holds because every filesystem path in `src/wisdom.ts` is built from the resolved store directory, and it is checked by code review. No code path calls `eval`, `Function`, or a child process.

<a id="nfr-maint-001"></a>
**NFR-MAINT-001 (Should).** The whole mechanism SHALL stay in `src/wisdom.ts`, with `src/cli.ts` a thin wrapper, and the core SHALL name no harness: no `KOOKR_*` or other product-specific variable, command or path appears in `src/`.
*Proven by:* `package.test.ts` → "names no harness-specific variable or product anywhere in src/ (the core is harness-neutral)".

<a id="nfr-pack-001"></a>
**NFR-PACK-001 (Must).** `npm pack` SHALL ship only `dist/`, `examples/`, `README.md`, `CHANGELOG.md`, `LICENSE` and `package.json`: no tests, no sourcemaps, no private store.
*Proven by:* `package.test.ts` → "ships only dist, examples, README, CHANGELOG, LICENSE and package.json, with no tests or private data".

<a id="nfr-docs-001"></a>
**NFR-DOCS-001 (Should).** Every test title cited as proof in this document SHALL exist in the named test file, so a renamed test cannot leave a stale claim.
*Proven by:* `requirements.test.ts` → "every test title cited in the requirements exists in the named test file".

---

## 6. Non-goals (SHALL NOT)

These are as binding as the functional requirements. A PR that adds any of these is changing the product, not extending it, and SHALL make that case explicitly.

<a id="ng-001"></a>
**NG-001.** The tool SHALL NOT use embeddings, semantic or vector search, or a learned ranker. Matching is lexical and deterministic ([DP-3](#dp-3)).

<a id="ng-002"></a>
**NG-002.** The tool SHALL NOT run a server or a daemon.

<a id="ng-003"></a>
**NG-003.** The tool SHALL NOT make network calls, including for telemetry, updates or sync.

<a id="ng-004"></a>
**NG-004.** The tool SHALL NOT call a model, for matching, summarizing, or writing entries.

<a id="ng-005"></a>
**NG-005.** The tool SHALL NOT use a graph database, an ontology tool, or any database engine. Links between entries are ids in frontmatter ([4.10](#410-typed-links)), and the graph view is derived in memory from the files on each call ([FR-GRAPH-001](#fr-graph-001), [DP-2](#dp-2)). [rationale.md](./rationale.md) records when a derived index would be worth having.

<a id="ng-006"></a>
**NG-006.** The tool SHALL NOT load entries into an agent's context at task start. When to look up is the harness's decision and the agent's: at decision points, not at the start ([AGENTS.md](../AGENTS.md), [harness-setup.md](./harness-setup.md)).

<a id="ng-007"></a>
**NG-007.** The tool SHALL NOT use votes or approval counts as a quality signal for an entry. Quality is argued through conditions, opposites, precedents and independent sources, not popularity.

<a id="ng-008"></a>
**NG-008.** The tool and its store SHALL NOT scrape or profile people: no collection of what named individuals said or did, no per-person profiles or prediction ledgers.

<a id="ng-009"></a>
**NG-009.** Until the write path in the [Roadmap](#roadmap-not-yet-requirements) exists, the tool SHALL NOT write, edit, approve, or retire entries. The store is changed by editing files.

---

## 7. Configuration

All are read at call time. A blank value counts as unset.

| Variable | Default | Effect |
|---|---|---|
| `WISDOM_DIR` | `~/.agent-wisdom` | The store directory. Trimmed; a leading `~` expands against the `HOME` of the environment ([FR-STORE-001](#fr-store-001)). |
| `WISDOM_TASK` | _(unset → `null`)_ | The `task` label written to the lookup log; `--task` overrides it ([FR-LOG-002](#fr-log-002)). |
| `WISDOM_REPO` | _(unset → `null`)_ | The `repo` label written to the lookup log; `--repo` overrides it. |

There is no config file. The scoring weights, the limit of 3, the 300-character claim cap, the 100-character list truncation, the `graph --hops` cap of 3 and the 60-character Mermaid label cut are fixed in code.

---

## Roadmap (not yet requirements)

Nothing in this section is built, promised, or testable. It records where the design is heading so that today's choices do not block it. Items move into the numbered sections above only together with their tests.

- **A write path.** `wisdom propose` and `wisdom apply`, which require an approval record, plus a locked-core fingerprint: a pinned hash of the `core/` layer that the store checks before serving, so a silent edit to core is refused. This is the only planned change to [DP-6](#dp-6) and [NG-009](#ng-009).
- **Distillation and review tooling** that turn recorded lessons into candidate entries for a human to review. It would live outside the core and use the same file format.

---

## Keeping this document honest

This document rots the moment code changes without it. To prevent that:

1. The pull-request template (`.github/PULL_REQUEST_TEMPLATE.md`) carries a checklist item requiring that this document be updated, or confirmed still accurate, whenever a PR changes behavior, a default, the CLI surface, or a non-goal.
2. Each load-bearing requirement names the test that proves it, by title. When you change the behavior, change the requirement and the test in the same PR. `requirements.test.ts` fails when a cited title no longer exists.
3. A new feature SHALL be justified against [DP-1](#dp-1) (the conditional-entry model) and [6. Non-goals](#6-non-goals-shall-not) here before it is implemented.
4. A new runtime dependency needs a change to [DP-7](#dp-7) first, with its rationale.
