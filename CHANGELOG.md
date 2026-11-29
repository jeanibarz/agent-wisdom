# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Version headings are bracketed and linked once a release is tagged; untagged
versions are listed plainly.

## [Unreleased]

### Fixed

- **A log is never written through a symlink on a platform without `O_NOFOLLOW` (Windows)** ([FR-APPLY-002](docs/requirements.md#fr-apply-002), [FR-LOG-003](docs/requirements.md#fr-log-003)). There, the open follows a symlink, so a `lookups.jsonl` that was a symlink to a core entry would have had the lookup line appended to that entry. Now the path is checked before the open, and after the open the path must still name the opened file. Linux and macOS already refused an existing symlink, through `O_NOFOLLOW`. A new log is created so that not even a dangling symlink planted between the check and the create gets its target created: with `O_CREAT | O_EXCL` where there is `O_NOFOLLOW`, and, on Windows, by a hard link (next entry).
- **`apply` rolls a failed write back through the open approval log** ([FR-APPLY-006](docs/requirements.md#fr-apply-006)). It takes the log's size from, and truncates through, the descriptor it appended through, instead of by path, so the rollback can only touch the file that got the line. Where that handle cannot be truncated (Windows opens append-only files without write-data access), it truncated by path, and only while the path still named the same file; the next entry replaces that.

- **`apply` no longer truncates the approval log by path, on any platform** ([FR-APPLY-006](docs/requirements.md#fr-apply-006)). Where the append handle cannot be truncated (Windows), the rollback used to check that the path still named the log and then truncate by path, which left a small race window between the check and the call. Now `apply` also opens a second descriptor on the log, for writing without `O_APPEND`, under the same symlink, hard-link and same-file checks (it must be the file the first descriptor opened, or the apply is refused with nothing written), and the rollback truncates through it. One code path on every platform. The removal of a log that the failed apply itself created is still by path, and only while the path still names it: no platform can unlink through a descriptor.

- **A new log is no longer created through a dangling symlink on Windows** ([FR-APPLY-002](docs/requirements.md#fr-apply-002), [FR-LOG-003](docs/requirements.md#fr-log-003)). The Windows CI leg showed that an exclusive create there goes through a dangling symlink planted at the log's name between the check and the create, and creates its target (an empty file, say in `core/`; nothing was written to it, and the log was then refused). A new log on a platform without `O_NOFOLLOW` is now created under a random temp name and published with a hard link, which fails when the name exists, a link included. A filesystem without hard links leaves such a log unwritten: the apply is refused, a lookup says it was not logged. The example hook's `WISDOM_BIN` may now name a `.js` script, which it runs with Node (Windows cannot execute one directly).

### Changed

- **CI runs the full suite on Windows** ([NFR-PORT-001](docs/requirements.md#nfr-port-001)): `windows-latest` on Node 22, in `ci.yml` and in the release `verify` job, beside the eight Linux and macOS legs. `npm run build` makes `dist/cli.js` executable with Node instead of `chmod`, so it also builds there. The tests that cannot hold on Windows are changed, not dropped: file names with a double quote are skipped there (the character is not allowed), and the rest take a path separator, an `npm.cmd` and LF checkouts (`.gitattributes`) into account.

## [0.3.0] - 2026-11-29

The store gets one approved, audited write path and a locked core. Reads still never change an entry ([DP-6](docs/requirements.md#dp-6)); the only writer is the new `wisdom apply`, which needs an approval record and logs it, and never writes `core/`. A pinned fingerprint of the core makes a hand edit to it visible: every command refuses the store until the pin is updated ([DP-11](docs/requirements.md#dp-11)). There is still no server, no model call and no network call.

### Added

- **`wisdom fingerprint [--layer L] [--json]`** ([FR-FP-001..002](docs/requirements.md#fr-fp-001)): the sha256 of a layer, `core/` by default. It hashes exactly the `.md` files the store reads, sorted by name, with a byte order mark removed and CRLF read as LF, so the same core gives the same value on every OS. The exact input format is documented, and a test reimplements it.
- **The core pin, `WISDOM_CORE_FINGERPRINT` or `--core-fingerprint <hex>`** ([FR-FP-003..005](docs/requirements.md#fr-fp-003)). When it is set and the core differs, the store is refused:
  - `lookup` returns no entry (printing what an empty result prints), writes the error on stderr, still exits 0 so a hook never breaks, and logs its line with `refused: "core-fingerprint"`;
  - `list`, `show`, `validate` and `graph` exit 1, and `apply` is refused.
  A malformed pin, a core that cannot be read and a missing store are refused too. When the pin is unset nothing changes.
- **`wisdom apply <entry-file> --approval <approval.json> [--json]`** ([FR-APPLY-001..009](docs/requirements.md#fr-apply-001)), the only command that writes an entry:
  - **What it writes:** one value or technique entry, new or replacing the same id. The layer comes from the kind and the bytes are written verbatim.
  - **What it refuses** (exit 1, nothing changed):
    - anything aimed at the core: `kind: core`, a core id, a `supersedes` naming a core entry, a layer directory that resolves into `core/`, or an `approvals.jsonl` that is a symlink or hard link;
    - an entry that would add any error or warning to the store under `validate --strict` rules, including the source rules;
    - an invalid approval record;
    - a store the core pin refuses.
  - **The approval record:** `{ approved_by, method: panel|operator|rule, at, evidence: [≥1], probes?, dissent? }`. Unknown keys are refused, and a value entry needs `probes.passed: true`.
  - **How it writes:** under a lock with stale-lock recovery, ported from agent-notebook. The write is atomic and is never done without its line in the new `<store>/approvals.jsonl`. Each line holds the id, layer, file, the sha256 of the new and previous content, the approval and the time.
  - **Git:** when the store is a git repository, it commits exactly those two files as `wisdom apply <id>`. The commit fails open: a git error is reported and the write stays.
  - **No delete:** to retire an entry, apply it with `status: retired`; to replace it, apply a new entry with `supersedes`.
- **The library exports** `applyEntry`, `approvalErrors`, `fingerprintLayer`, `canonicalBytes` and `coreRefusal`, with their types. `loadStore` takes an optional overlay, used to validate a store before a write.

### Changed

- **The lookup log is never written through a link.** A `lookups.jsonl` that is a symlink or has another hard link is skipped, with a stderr note, because the append would land in the linked file (a core entry, say). The lookup still answers ([FR-LOG-003](docs/requirements.md#fr-log-003)).
- **DP-6** now reads "Reads never change entries; the only writer is `wisdom apply`, which is audited". **NG-009** now forbids a write without an approval record and any write to the core. NFR-SAFE-001 allows exactly one child process: `git`, run by `apply` without a shell.
- **[AGENTS.md](AGENTS.md):** agents never edit store files directly; they use `wisdom apply` with an approval they did not write themselves. The `agent-wisdom-write-entry` skill explains how to produce an approval record. [harness-setup.md](docs/harness-setup.md) explains how to pin the core.

## [0.2.0] - 2026-11-29

Entries can now link to each other by id, `validate` checks those links, and `wisdom graph` draws them. The links live in the files' frontmatter and the graph is built in memory on each call: there is no graph database and no index ([NG-005](docs/requirements.md#ng-005)).

### Added

- **Typed links** ([FR-LINK-001..011](docs/requirements.md#fr-link-001)), all optional:
  - `supersedes: [w-id, ...]` on a core, value or technique entry: this entry replaces the older ones.
  - `promotes: <string>` on a value entry: the name of the value it serves.
  - `distinguishes: <p-id>` on a precedent: it narrows an earlier `draw` or `open` precedent by its own cue.
  - `dissent: [{ by, claim, ref? }]` on a precedent: a recorded disagreement with the ruling. `by` is a role or reviewer label, not a person.
- **New `validate` errors:** a dangling or wrong-kind id in `supersedes` or `distinguishes`; a link that names its own file (including `opposite.entry`), and a precedent whose `winner` is its `loser`; a cycle in `supersedes` or in `distinguishes`, reported on every file of the cycle; a superseded entry that is not `retired`, reported on the old entry so `lookup` skips it and keeps serving the new one (and `lookup` also stops serving a superseded core entry, which core status alone would not do); distinguishing a `win` precedent; a malformed `dissent` item; and a link field on the wrong kind of file (`promotes` off a value entry, `supersedes` on a precedent, `distinguishes` or `dissent` on an entry).
- **A new `validate` warning:** the two sides of an opposite pair disagree (A names B as its opposite while B names a third entry). A one-sided link is fine.
- **`wisdom graph [--around <id>] [--hops N] [--format mermaid|json] [--json]`** ([FR-GRAPH-001..006](docs/requirements.md#fr-graph-001)). Nodes are entries and precedents (plus one leaf per dissent); edges are `opposes`, `decides` (role `winner` or `loser`), `supersedes`, `distinguishes` and `dissent`. `--around` walks links in both directions; `--hops` defaults to 1 and is capped at 3. The output is sorted and deterministic, and the Mermaid diagram uses synthetic node ids and escaped, shortened labels, so text in an entry cannot change the diagram. Exit 1 for an unknown `--around` id, 2 for a usage error, 0 with an empty graph on an empty store. It writes nothing, not even the lookup log.
- **`show` prints the typed links** of an entry or precedent.
- **The example store demonstrates the links:** `w-prefer-reversible-steps` has `promotes: recoverability`, and the precedent has a `dissent`, beside the existing opposite pair. It still passes `validate --strict`.
- **The library exports** `buildGraph`, `renderMermaid`, `mermaidText` and `cycleGroups`, with their types.

### Changed

- An entry with one of the new link errors is skipped by `lookup`, like any entry that fails validation ([FR-LOOKUP-001](docs/requirements.md#fr-lookup-001)). The new fields are optional, so a store that passed `validate` in 0.1 still passes unless it has one of the three new checks on old fields: an `opposite.entry` that names its own entry (error), a precedent whose `winner` equals its `loser` (error), or an opposite pair that disagrees (a warning, so an error under `--strict`).

## [0.1.1] - 2026-11-29

### Fixed

- **The example Claude Code hook reads unusual file names as themselves.** It now lists staged paths with `git diff --cached --name-only -z`. Before, git quoted names with non-ASCII characters or quotes, so they were queried and logged as escaped text (`"r\303\251sum\303\251.md"`, stray quotes and backslashes), and a non-ASCII word such as `résumé` could not match as a whole word. Quote characters are also dropped when a name is split into words.
- **A large staged set no longer empties the query.** The hook gives git a 16 MiB output buffer. Before, more than 1 MiB of names killed git and the query fell back to the fixed words only.
- **The hook always exits 0.** Reading the hook input now sits inside the same error guard as everything else, so a broken input stream can never fail the hook.

### Changed

- This is the first release published from CI through npm Trusted Publishing, with provenance. No change to the `wisdom` command.

## [0.1.0] - 2026-11-29

First release. `wisdom` is a read-only command over a directory of conditional entries; it started as a read-path prototype inside a larger agent orchestrator and is now a standalone package.

### Added

- **The `wisdom` CLI.** `wisdom validate [--strict] [--json]`, `wisdom list [--layer L] [--status S] [--json]`, `wisdom show <id> [--json]` and `wisdom lookup "<situation>" [--point P] [--limit N] [--role R] [--task T] [--repo R] [--json] [--no-log]`. Exit codes: `0` success (including "no match"), `1` a validation error or an unknown id, `2` a usage error. See [FR-CLI-001](docs/requirements.md#fr-cli-001).
- **The store and entry format.** A directory of Markdown files with YAML frontmatter in four layers (`core/`, `values/`, `techniques/`, `precedents/`). Every entry states a claim, `applies_when`, `fails_when`, and an opposite with the cue that picks between the two, plus triggers, tags, sources and a status. Ids are chosen, stable, and equal to the filename. See [entry-format.md](docs/entry-format.md).
- **A deterministic, offline lookup.** Keyword match over `claim`, `applies_when` and tags, at most 3 results, possibly none; no model, no embeddings, no network ([DP-3](docs/requirements.md#dp-3), [DP-4](docs/requirements.md#dp-4)).
- **A lookup log.** Each lookup appends one JSON line to `<store>/lookups.jsonl`, labelled with `task` (`--task` or `$WISDOM_TASK`), `repo` (`--repo` or `$WISDOM_REPO`) and `role` (`--role`). It fails open and `--no-log` turns it off.
- **Source independence.** `validate` warns when an active technique or value has fewer than 3 sources or sources from fewer than 2 tasks; `--strict` makes that an error ([DP-9](docs/requirements.md#dp-9)).
- **`WISDOM_DIR` pointing at a regular file** is a `validate` error (exit 1) and a stderr note for `list` and `lookup`, which still answer with no entry and exit 0 ([FR-STORE-006](docs/requirements.md#fr-store-006)).
- **A library entry point** (`import { loadStore, lookupEntries, resolveStoreDir, runWisdomCli, ... } from 'agent-wisdom'`) with types.
- **Documentation and examples:** a requirements document, a getting-started guide, the entry format, harness setup for Claude Code and Codex (with an example `PreToolUse` hook that never blocks and never sends text from the command: its query is the decision point's fixed words plus words from git state, namely staged file paths for a commit and the branch name for a pull request), a rationale, a synthetic example store passing `validate --strict`, and three Claude Code skills (`agent-wisdom-explain`, `agent-wisdom-setup`, `agent-wisdom-write-entry`).

### Changed (relative to the prototype this package was extracted from)

- **One runtime dependency, `yaml`, now in `dependencies`.** The prototype listed it as a dev dependency, so an install without dev dependencies could not start. Recorded as a design principle with its rationale ([DP-7](docs/requirements.md#dp-7)); nothing else may be added without changing it.
- **Generic names.** The store is `$WISDOM_DIR`, else `~/.agent-wisdom` (trimmed, a leading `~` expanded against the `HOME` of the environment passed in). The log labels come from `$WISDOM_TASK` and `$WISDOM_REPO`. No harness-specific variable is read.
- **`lookup` skips entries that fail validation** and prints one stderr note with the count, pointing to `wisdom validate`. `validate` still reports them ([FR-LOOKUP-001](docs/requirements.md#fr-lookup-001)).
- **Tags match case-insensitively, and a hyphenated tag matches when all of its parts are among the query words**, so `code-review` matches "code review". Tag parts follow the query's 3-character minimum. `validate` warns on a tag that can never match ([FR-LOOKUP-004](docs/requirements.md#fr-lookup-004), [FR-VALIDATE-005](docs/requirements.md#fr-validate-005)).
- **Sources are de-duplicated by (kind, ref, task)** before counting; all `wisdom-kb` sources together still count as one source with at most one task ([FR-VALIDATE-004](docs/requirements.md#fr-validate-004)).
- **A layer path that is not a directory is a `validate` error** and is skipped by the other commands, instead of crashing with `ENOTDIR` ([FR-STORE-004](docs/requirements.md#fr-store-004)).
- **A UTF-8 byte order mark before the frontmatter is tolerated** ([FR-STORE-002](docs/requirements.md#fr-store-002)).
- **YAML warnings never print during lookup**; `validate` reports them ([FR-STORE-005](docs/requirements.md#fr-store-005)).
- **The "N file(s) checked" count includes files that failed to parse** ([FR-VALIDATE-002](docs/requirements.md#fr-validate-002)).
- **In `show --json`, the computed `layer` and `body` win over frontmatter keys of the same name** ([FR-SHOW-002](docs/requirements.md#fr-show-002)).
- **The documentation states that `list` cuts claims to 100 characters** ([FR-LIST-002](docs/requirements.md#fr-list-002)).
