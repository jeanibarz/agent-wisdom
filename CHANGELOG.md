# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Version headings are bracketed and linked once a release is tagged; untagged
versions are listed plainly.

## [Unreleased]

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
