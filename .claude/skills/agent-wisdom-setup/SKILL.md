---
name: agent-wisdom-setup
description: >-
  Guide a user through installing agent-wisdom and wiring `wisdom lookup` into
  their AI harness (Claude Code or Codex CLI, on Linux/macOS/Windows) — the
  decision-point instruction that makes the agent use it, the optional
  PreToolUse hook at `git commit` / `gh pr create` that adds entries as context
  and never blocks, a critic-subagent prompt line, and task/repo labels for the
  lookup log. Use when the user says things like "set up / install / configure
  agent-wisdom", "wire wisdom into my harness", "add the wisdom hook", "how do I
  get my agent to consult the store", or asks about the lookup log.
---

# Guide the user through setting up agent-wisdom

You are walking a user through turning on `agent-wisdom`. Be concrete and hands-on: detect their situation, run or hand them the exact commands, verify each step worked. The full reference is `docs/harness-setup.md`; this skill is the interactive path through it.

## 1. Orient (ask only what you can't detect)

Determine, by asking or inspecting:
- **Harness:** Claude Code, Codex CLI, or both?
- **OS:** Linux, macOS, or Windows (WSL / Git Bash / native)?
- **Do they have a store yet?** (`ls ~/.agent-wisdom`, `echo $WISDOM_DIR`.) If not, step 3 creates one.
- **How far they want to go.** Offer the ladder and let them pick a stopping point: 1. install `wisdom`, 2. + a store, 3. + the instruction so the agent looks up at decision points (the core), 4. + the PreToolUse hook (Claude Code), 5. + task/repo labels in the lookup log.

Don't over-ask. If they're on the machine you can see, check `node --version`, `command -v wisdom`, and `wisdom validate` yourself first.

## 2. Install the base

```sh
node --version                 # need >= 18
npm install -g agent-wisdom
wisdom --help
```

## 3. A store

Either point at an existing store (`export WISDOM_DIR=/path/to/store`) or start one: `mkdir -p ~/.agent-wisdom/techniques` and write a first entry with the `agent-wisdom-write-entry` skill. To just try it, use the synthetic store that ships with the package: `WISDOM_DIR=<package>/examples/store wisdom validate --strict`. Confirm `wisdom validate` exits 0 on their store. Remind them that agents never edit the store directly: entries change through `wisdom apply` with an approval record, and the core only by hand. Offer to pin the core: `export WISDOM_CORE_FINGERPRINT=$(wisdom fingerprint)` in the agents' environment (see `docs/harness-setup.md`).

## 4. Give the agent the instruction (the core — this is what makes it get used)

The required step is putting the "look up at decision points, read applies/fails/cue, say which entry you applied" contract where the harness reads standing instructions. **Never at task start.**

- **Claude Code:** copy **only §1–§5** of this repo's `AGENTS.md` (§6 is the contributor guide for this repository): `sed '/^## 6\. /,$d' <repo>/AGENTS.md > ./AGENTS.md && ln -s AGENTS.md CLAUDE.md` (project), or the same in `~/.claude/`. If a `CLAUDE.md` already exists, append sections 2, 3 and 5 of this repo's `AGENTS.md`; do not replace theirs.
- **Codex CLI:** append the "Wisdom store" block from `docs/harness-setup.md` to `~/.codex/AGENTS.md`.
- **Both:** `ln -s AGENTS.md CLAUDE.md` lets one file serve both.
- **Critic / reviewer subagents:** add the one-line prompt from `docs/harness-setup.md#a-critic-or-reviewer-subagent` (run `wisdom lookup ... --point review --role critic`, cite the id that changed the verdict).

## 5. The hook (optional, Claude Code only)

Copy `examples/hooks/claude-code/wisdom-pretooluse.mjs` somewhere stable, merge the `PreToolUse` block from `docs/harness-setup.md` into `.claude/settings.json` (or `~/.claude/settings.json`) replacing `/ABSOLUTE/PATH`. Explain what it does: at `git commit`, `gh pr create` and `gh pr merge` it runs the lookup and adds any entries as context. It **never blocks** (always exits 0), says nothing when nothing matches, and never sends text from the command anywhere: the query is the decision point's fixed words plus words from git state (staged file paths for a commit, the branch name for a PR), at most 200 characters, so no command text reaches the lookup log (staged file paths and the branch name do). The trade-off to tell the user: entries match on what the change touches (files, branch), not on the commit message. `WISDOM_HOOK_OFF=1` switches it off. If `wisdom` is not on the hook's PATH, set `WISDOM_BIN`. Test it by hand:

```sh
echo '{"tool_name":"Bash","tool_input":{"command":"git commit -m \"change one module\""}}' | node /ABSOLUTE/PATH/wisdom-pretooluse.mjs
```

## 6. Labels for the lookup log (optional)

Export `WISDOM_TASK` and `WISDOM_REPO` in the environment the agent runs in (or pass `--task` / `--repo`). They are opaque strings. Then `tail -n 5 "${WISDOM_DIR:-$HOME/.agent-wisdom}/lookups.jsonl"` shows them. A first question to ask of the log: how often is `returned` empty? That tells them what to write next.

## 7. Verify and hand off

Run the checklist in `docs/harness-setup.md#verify-its-working`. Then tell them to start a fresh harness session, ask the agent to commit something small, and confirm it consults the store (or, with the hook, that the entries appear in its context before the commit).

## Rules

- Prefer running/verifying commands over pasting walls of text; adapt paths to their actual OS and harness. Never invent a step not in the docs.
- Never configure loading entries at session start. It is a non-goal, and it makes advice scroll away before the decision it was for.
- If `wisdom` is already set up, don't redo it — detect state and only fill gaps.
- Never create entries on the user's behalf without them reviewing each one; entries are advice agents will follow.
