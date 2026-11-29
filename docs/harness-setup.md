# Harness setup guide

*How to make your AI coding agent consult `agent-wisdom` — for Claude Code and Codex CLI.*

New to the tool? Read the [plain-language intro](getting-started.md) first. The behaviour you are turning on is specified in [AGENTS.md](../AGENTS.md).

The whole setup is two ideas:

1. **Tell the agent to run `wisdom lookup` at decision points** (plan, commit, pull request, merge, review, reply) and how to read what comes back. That instruction is harness-agnostic.
2. **Optionally, run the lookup for the agent** from a hook at `git commit` and `gh pr create`, and add the result to its context. The hook never blocks anything.

There is no per-project wiring and no "which store is this agent?" logic: the store is `$WISDOM_DIR`, else `~/.agent-wisdom`. **Do not load entries at the start of a task**: that is a non-goal ([NG-006](requirements.md#ng-006)). An entry is useful at the moment of the decision it was written for.

---

## Install

| Need | How |
|---|---|
| **Node.js ≥ 18** | <https://nodejs.org> (`node --version`). |
| **`wisdom` on your PATH** | `npm install -g agent-wisdom`, then `wisdom --help`. |
| **A store** | Create `~/.agent-wisdom/` with entries ([getting started](getting-started.md)), or point `WISDOM_DIR` at a checked-out store repository. |

Verify: `wisdom validate --strict` prints `N file(s) checked: 0 error(s), 0 warning(s)`.

---

## Give the agent the instruction

### Claude Code

Put the contract where Claude Code auto-loads standing instructions. Copy **only §1–§5** of this repository's `AGENTS.md`: §6 is the contributor guide for this repository and does not belong in your project. Simplest, per project:

```sh
sed '/^## 6\. /,$d' <path-to-agent-wisdom>/AGENTS.md > ./AGENTS.md && ln -s AGENTS.md CLAUDE.md
```

(the `sed` drops everything from the `## 6.` heading on). For every project, do the same under `~/.claude/`. If the project already has a `CLAUDE.md`, append sections 2, 3 and 5 of `AGENTS.md` to it rather than replacing it.

### Codex CLI

Codex auto-loads `AGENTS.md`. Append this block to the global file `~/.codex/AGENTS.md` (or to a project's own):

```markdown
## Wisdom store

At a decision point (plan, commit, pr-create, merge, review, reply, triage) - never at task start - run
`wisdom lookup "<the situation in plain words>" --point <trigger>`. For each entry returned, check
`applies`, then `fails`; use the `cue` to choose between the entry and its `opposite`. "no matching entry"
means proceed without it; never invent an entry. Name the entry id you applied in the commit message, PR
description or reply. Never edit files in the store: the only way to change an entry is
`wisdom apply <entry-file> --approval <approval.json>` with an approval you did not write yourself.
```

That is the whole integration for Codex. If your Codex version supports tool-call hooks, the Claude Code hook below can be adapted; this guide documents the hook only on Claude Code, where it is tested.

### A critic or reviewer subagent

A subagent that reviews a change does not share your context. Give it one line in its prompt:

> Before you issue a verdict, run `wisdom lookup "<what this change does>" --point review --role critic`. Check each entry's `applies` and `fails`, use its `cue` to choose between it and its opposite, and cite the id of any entry that changed your verdict. If nothing matches, say nothing about it.

`--role critic` is recorded in the lookup log, so you can later tell reviewer lookups from hook lookups.

---

## Run the lookup from a hook (Claude Code, optional)

A `PreToolUse` hook on the Bash tool can run the lookup when the agent is about to `git commit`, `gh pr create` or `gh pr merge`, and hand the result back as extra context. The ready-made script is [`examples/hooks/claude-code/wisdom-pretooluse.mjs`](../examples/hooks/claude-code/wisdom-pretooluse.mjs). Its properties, all covered by `src/hooks.test.ts`:

- It **never blocks**: it always exits 0 and never returns a permission decision. On bad input, a missing `wisdom`, or a timeout (5 s) it prints nothing.
- It prints nothing when there is no match, so a quiet store costs the agent no context.
- **No text from the command ever reaches `wisdom` or the log.** A shell command can carry secrets (`curl -H "Authorization: ..."`) and cannot be parsed safely enough to pick a safe part of it. So the hook scans the command only to decide whether and which decision point it is, and builds the query from the decision point's fixed words plus facts read from git (without a shell, 2 s timeout, falling back to the fixed words): for a commit, the staged file paths (at most 20); for a pull request, the current branch name. Each is split into words and the query is cut to 200 characters. **The trade-off:** entries match on what the change touches (its files and branch), not on the commit message, so write `applies_when` and tags in those terms. No text from the command reaches the log through the hook. Staged file paths and the branch name do, so if a path or branch name is itself sensitive, keep the lookup log private or set `WISDOM_HOOK_OFF=1` in that repository.
- It logs through `wisdom lookup --role hook`, so `lookups.jsonl` shows what the hook looked up and returned (the query is only the fixed words and git-derived words).

Copy the script somewhere stable, then merge this into `.claude/settings.json` (project) or `~/.claude/settings.json` (all projects), replacing `/ABSOLUTE/PATH`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          { "type": "command", "command": "node /ABSOLUTE/PATH/wisdom-pretooluse.mjs" }
        ]
      }
    ]
  }
}
```

On a match the hook prints JSON of this shape:

```json
{ "hookSpecificOutput": { "hookEventName": "PreToolUse", "additionalContext": "Wisdom for this commit (...):\nw-narrow-test-first [technique, score 5] ..." } }
```

Environment the script reads: `WISDOM_BIN` (default `wisdom`; set it if `wisdom` is not on the hook's PATH), `WISDOM_DIR`, `WISDOM_TASK`, `WISDOM_REPO`, and `WISDOM_HOOK_OFF=1` to switch it off without editing settings.

---

## Locking the core: pin its fingerprint

Agents in a harness often run with their permission checks bypassed, so pin the core layer's fingerprint in the environment the agents run in. Every command then refuses a store whose `core/` has changed:

```sh
wisdom fingerprint                       # prints the sha256 of core/, e.g. e3f71c33...
export WISDOM_CORE_FINGERPRINT=<that value>
```

Keep the value where an agent cannot change it, such as the harness's own source or launch configuration, not the store. On a refused store `lookup` returns no entry, prints `wisdom: error: ... the store is refused` on stderr, still exits 0 (so the hook never breaks), and logs `refused: "core-fingerprint"`; `list`, `show`, `validate`, `graph` and `apply` exit 1. When you change `core/` on purpose, by hand, run `wisdom fingerprint` again and update the pin in the same change. The fingerprint is the same on Linux, macOS and Windows checkouts, whatever their line endings.

Changes to values and techniques go through `wisdom apply` with an approval record ([entry format](entry-format.md#writing-an-entry-wisdom-apply)). To make that the only way in, a harness can add its own hook that blocks direct writes to the store directory; that hook belongs to the harness, not to this package.

## Labelling lookups: task and repo

The lookup log can say which task and which repository each lookup came from. The labels are optional and cost nothing: export `WISDOM_TASK` and `WISDOM_REPO` in the environment the agent runs in (or pass `--task` and `--repo`). They are opaque strings: use whatever identifies a unit of work and a repository in your setup. Nothing else is read from the environment for this ([FR-LOG-002](requirements.md#fr-log-002)).

## Example: Kookr

[Kookr](https://github.com/kookr-ai/kookr) is an agent orchestrator, one harness among several that can drive this. A harness like it launches each task in its own environment and puts its own `bin/` on the agent's `PATH`. To use `agent-wisdom` there you would: install `wisdom` where the agents' `PATH` reaches it; export `WISDOM_DIR` (a private, git-tracked store directory); set `WISDOM_TASK` and `WISDOM_REPO` from the harness's own task id and repository name in the launch environment; then register the PreToolUse hook above. The core of `agent-wisdom` has no Kookr-specific code: this wiring lives entirely in the harness's configuration.

---

## Reading the lookup log

```sh
tail -n 5 "${WISDOM_DIR:-$HOME/.agent-wisdom}/lookups.jsonl"
```

Each line is `{"ts", "task", "repo", "role", "point", "query", "returned": [{"id", "score"}]}`. A useful first question is how often `returned` is empty: that is how often the store had nothing to say at a decision point, which tells you what to write next. The log is plain JSON Lines. If the store is under version control and you do not want the log committed, add `lookups.jsonl` to the store's `.gitignore`.

## Verify it's working

1. `wisdom validate --strict` is clean.
2. `wisdom lookup "about to commit a change" --point commit` returns something for your store, or `no matching entry` (both are fine).
3. Start a fresh session and ask the agent to commit something small. With the hook, the entry text appears in its context before the commit; without it, the agent runs `wisdom lookup` itself.
4. Check that `lookups.jsonl` has a new line with your `task` label.

## Troubleshooting

| Symptom | Cause |
|---|---|
| `wisdom: note: store directory ... does not exist` | `WISDOM_DIR` is unset and `~/.agent-wisdom` is missing, or it points at the wrong place. |
| `error: WISDOM_DIR ... is not a directory` (validate) or the same as a stderr note (list, lookup) | `WISDOM_DIR` names a file, not a directory. Lookup still answers "no matching entry" so hooks never break. |
| `wisdom: note: N entries failed validation and were skipped` | Run `wisdom validate`: those entries are invisible to lookup until fixed. |
| Lookup returns nothing for a situation you expected to match | Matching is on words of at least 3 letters in `claim`, `applies_when` and tags. Put the words people use for the situation in `applies_when` and `tags`. |
| The hook adds nothing | `wisdom` is not on the hook's PATH (set `WISDOM_BIN`), or `WISDOM_HOOK_OFF=1` is set, or the command is not a commit, `gh pr create` or `gh pr merge`, or the store is refused (below). |
| `wisdom: error: the core/ fingerprint ... does not match the pinned ...; the store is refused` | `core/` changed since `WISDOM_CORE_FINGERPRINT` was pinned. If the change is yours, update the pin with `wisdom fingerprint`; if not, find out who edited the core (`git log core/` in the store). |
