# Getting started — `agent-wisdom` explained simply

*For anyone — no AI background needed. If you are comfortable in a terminal and want the wiring, jump to the [harness setup](harness-setup.md). Just want to try it? → [Try it in two minutes](#try-it-in-two-minutes).*

---

## The one-sentence idea

> **Give your AI assistant a small shelf of well-labelled advice, where every piece says when it applies and when it does not, so that at the moment it must decide something it can check the advice against the situation instead of guessing.**

---

## The problem it solves

Advice is cheap and it contradicts itself. "Run the whole test suite before you commit" and "run only the test for the part you changed" are both sound, and both are wrong sometimes. A person with experience knows which to use because they know the *conditions*: if you touched shared setup, run everything; if you touched one corner, the quick test is enough.

An AI assistant that has only read the sentence "run the narrow test first" does not know the conditions. It will apply the advice when it should not, and it will have no way to notice. Notes that agents write for themselves ("this repo needs a build step first") are useful, but they are about one situation. They rarely grow into advice that carries over to the next one.

`agent-wisdom` keeps advice together with its conditions, so the reader can tell.

## What one entry looks like

An entry is one small text file with five parts:

| Part | In plain words | Example |
|---|---|---|
| **Claim** | The advice. | Run the narrow test before the full suite. |
| **Applies when** | The situation the advice is for. | A change touches one module and its own tests are quick. |
| **Fails when** | The situation where it backfires. | The change alters shared test setup or a public interface. |
| **Opposite** | The competing advice. | Run the full suite first. |
| **Cue** | The fact that picks between the two. | Shared setup changed. |

It also records *when to consult it* (at a commit, a pull request, a merge...), a few search words (tags), and *where it came from* (sources). The point of the sources is trust: advice that rests on three separate experiences is worth more than advice that rests on one bad afternoon told three times.

## How an agent uses it

At the moment of a decision (not at the start of a task) the agent describes its situation in a few words:

```sh
wisdom lookup "about to commit a change to one module" --point commit
```

It gets back at most three entries. For each one it asks: does "applies when" describe my situation? Does "fails when" describe it instead? If the cue is true, follow the opposite. If nothing comes back, that is fine: it carries on without. The tool never guesses to fill the gap, and the agent is told never to invent an entry.

There is no artificial intelligence inside the lookup. It compares words, so the same question always gets the same answer and you can see why an entry was chosen.

## Try it in two minutes

You need Node.js 18 or newer.

```sh
npm install -g agent-wisdom
git clone https://github.com/jeanibarz/agent-wisdom && cd agent-wisdom
export WISDOM_DIR=examples/store         # a small synthetic store
wisdom validate --strict                 # checks every entry: 0 errors, 0 warnings
wisdom list                              # one line per entry
wisdom show w-narrow-test-first          # one entry in full
wisdom lookup "about to commit a change to one module" --point commit --no-log
wisdom lookup "quantum chromodynamics" --no-log     # prints: no matching entry
```

## Write your first entry

Your own store lives in `~/.agent-wisdom` (or wherever `WISDOM_DIR` points). Make a file `~/.agent-wisdom/techniques/w-reproduce-before-fix.md`:

```markdown
---
id: w-reproduce-before-fix
kind: technique
claim: Reproduce a bug with a failing test before you change any code
applies_when: a bug report describes behaviour you have not yet seen fail yourself
fails_when: the failure appears only under production conditions you cannot script locally
opposite:
  text: Start from the code and form a hypothesis first
  cue: the report already includes a stack trace that points at one line
triggers: [plan, triage]
tags: [debugging, bug-fix]
sources:
  - { kind: lesson, ref: where-you-learned-it-1, task: task-a }
  - { kind: lesson, ref: where-you-learned-it-2, task: task-b }
  - { kind: operator, ref: a-review-comment, task: task-c }
status: candidate
created: 2026-01-10
updated: 2026-01-10
---
Optional: the reasoning behind it.
```

Then run `wisdom validate`. It tells you exactly what is missing. (Writing the file yourself is how a person starts a store. Once agents work with it, changes go through `wisdom apply` with an approval record instead; see [entry-format.md](entry-format.md#writing-an-entry-wisdom-apply).) Start the entry as `candidate` (not served by `lookup`), and change it to `active` once the sources are in. The harder test of a draft is the opposite: if you cannot think of credible advice that points the other way, you have probably written a platitude. The [`agent-wisdom-write-entry`](../.claude/skills/agent-wisdom-write-entry/SKILL.md) skill walks you through it, and [entry-format.md](entry-format.md) lists every field.

## What it deliberately does not do

- It does not search by meaning, call a model, or touch the network.
- It does not load advice at the start of a task. Advice is looked up at decision points.
- It does not let anything change the store without an approval. The one write is `wisdom apply`, which needs an approval record (who approved, how, when, on what evidence) and logs it. The core layer is never written by any command; pin its fingerprint (`wisdom fingerprint`) and a hand edit to it makes every command refuse the store ([entry-format.md](entry-format.md#writing-an-entry-wisdom-apply)).
- It does not rank advice by votes. An entry earns trust through its conditions and its independent sources.

The reasons are in [rationale.md](rationale.md) and the binding list is in [requirements.md](requirements.md#6-non-goals-shall-not).

## Next steps

- Wire the lookup into your agent: [harness-setup.md](harness-setup.md).
- Read the contract the agent follows: [AGENTS.md](../AGENTS.md).
- Compare with the sibling project, a notebook of voted one-line lessons: [agent-notebook](https://github.com/jeanibarz/agent-notebook).
