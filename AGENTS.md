# AGENTS.md — the operating guide for `agent-wisdom`

This file is written for whoever is reading it:

- **If you are an AI agent** (Claude Code, Codex CLI, or any harness that wired a wisdom store into your context), §1–§3 and §5 are your *operating contract*: when to consult the store, how to read what it returns, and how to say what you used. A harness often injects this file verbatim, so it is short and imperative on purpose.
- **If you are a human** curating a store (writing or reviewing entries), read [§4](#4-how-to-write-a-good-entry-humans-and-curators).
- **If you are contributing to this repository**, skip to [§6](#6-if-you-are-working-on-this-repository).

New here? Start with the [plain-language guide](docs/getting-started.md). The full behavioural spec is [docs/requirements.md](docs/requirements.md).

---

## 1. What the store is (one paragraph)

A wisdom store is a directory of *conditional entries*: short pieces of general judgment. Each entry gives a **claim**, says when it **applies**, says when it **fails**, and names the **opposite** advice together with the **cue** that tells you which of the two to follow. The reading commands never change it; the one way to write an entry is `wisdom apply`, and it needs an approval record. `wisdom lookup "<situation>"` does a deterministic keyword match and returns at most 3 entries, or none. The store location is `$WISDOM_DIR`, else `~/.agent-wisdom`.

## 2. When to run `wisdom lookup`

Run it at a **decision point**, never at the start of a task. A decision point is a moment where you are about to commit to something and a piece of judgment could change what you do:

| Decision point | `--point` | Example |
|---|---|---|
| Choosing an approach, writing a plan | `plan` | `wisdom lookup "plan a fix for a flaky test" --point plan` |
| About to commit | `commit` | `wisdom lookup "commit a change that touches one module" --point commit` |
| About to open a pull request | `pr-create` | `wisdom lookup "open a pull request for a refactor" --point pr-create` |
| About to merge | `merge` | `wisdom lookup "merge a change to shared config" --point merge` |
| Reviewing someone else's change | `review` | `wisdom lookup "review a large diff" --point review` |
| Replying to a reviewer or a user | `reply` | `wisdom lookup "reply to a review comment I disagree with" --point reply` |
| Sorting incoming work | `triage` | `wisdom lookup "triage a bug report with no repro" --point triage` |

Describe the *situation* in a few plain words, as you would to a colleague. The match is on words, so name the thing you are doing ("commit", "merge", "review") and the thing it touches.

Do **not** look up at the start of a task: you do not yet know which decision you are about to face, and the entries you would pull in early will have scrolled out of your attention by the time you reach the point they were for. If your harness runs the lookup for you at `git commit` or `gh pr create` ([harness setup](docs/harness-setup.md)), that is the same rule done mechanically; you do not need to repeat it.

## 3. How to read what comes back

For each entry returned (at most 3):

1. **Check `applies`** against your actual situation. If it does not describe what you are doing, set the entry aside.
2. **Check `fails`.** If your situation matches the failure condition, the entry does not apply here.
3. **Use the `cue` to choose between the entry and its `opposite`.** The cue is a fact you can observe ("shared fixtures changed"). If it holds, follow the opposite; if not, follow the claim. If the opposite names an entry id, `wisdom show <id>` reads it, and `wisdom graph --around <id>` shows the precedents that ruled between the two.
4. **An empty result means proceed without it.** `no matching entry` is a valid answer, not a failure and not a reason to search again with different words until something appears. Never invent an entry, never paraphrase an advice into an id that does not exist, and never present your own opinion as something the store said.

**Say which entry you applied.** When an entry changes what you do, name its id in your commit message, PR description, plan or reply ("per w-narrow-test-first: ran the module tests before the full suite"). When you set one aside, one clause is enough ("w-full-suite-first did not apply: no shared fixture changed"). Naming the id makes the decision reviewable.

**Never edit store files directly.** Do not create, edit, rename or delete anything in the store directory, and do not write to `lookups.jsonl` or `approvals.jsonl` by hand, even when your permission checks would let you. The only way to change an entry is `wisdom apply <entry-file> --approval <approval.json>`: write the complete entry to a file *outside* the store, and apply it with an approval record that a review panel, the operator or a rule produced. Never write an approval for your own change. `apply` never writes `core/`; a core change is the operator's, by hand. If you have no approval, say in your final report what entry is wrong or which lesson deserves one, so it can be reviewed ([§4](#4-how-to-write-a-good-entry-humans-and-curators)). If `wisdom` prints `the store is refused`, the core no longer matches its pinned fingerprint: proceed without the store and report it.

## 4. How to write a good entry (humans and curators)

An entry is read by a future agent that has none of your current context, at a moment when it is about to act. Write for that reader. The test of a good entry is whether it can be *wrong*: a claim that is true everywhere says nothing.

| Field | Good | Not good |
|---|---|---|
| `claim` | `Run the narrow test before the full suite` | `Test carefully` (a platitude) |
| `applies_when` | `a change touches one module and its own tests are quick to run` | `you are testing` (always true) |
| `fails_when` | `the change alters shared fixtures, build configuration, or a public interface` | `it does not work` (says nothing) |
| `opposite.text` + `opposite.cue` | `Run the full suite first` / `shared fixtures changed` | `do the opposite` / `use judgment` |

Rules of thumb:

- **Find the opposite first.** If you cannot name credible advice that points the other way, the claim is probably a truism. The *cue* is the observable fact that picks between them.
- **One claim, at most 300 characters, one sentence.** If you need "and", write two entries.
- **Reject platitudes.** "Communicate clearly", "be careful" and "keep it simple" have no failure condition. Either find the condition or drop the entry.
- **Sources are required, and they must be independent.** An `active` technique or value wants at least 3 sources from at least 2 different tasks ([DP-9](docs/requirements.md#dp-9)). One incident cited three times is one source.
- **Tags are words someone would type.** Use words of 3+ letters; a hyphenated tag (`code-review`) matches when all its parts are in the situation text. `ci` can never match (`wisdom validate` warns).
- **Ids are chosen, not derived:** `w-<slug>` for entries, `p-<slug>` for precedents, equal to the filename. Never rename one: other entries point at it.
- **Replace, don't rewrite:** when an entry stops being true, write the new one with `supersedes: [<old id>]` and set the old one to `retired`. `validate` insists on both.
- **Start as `candidate`**, promote to `active` when the sources are in, and set `retired` rather than deleting when it stops being true.
- **Finish with `wisdom validate --strict`.** Zero errors and zero warnings.
- **Write it in with `wisdom apply`**, never by copying the file into the store: `wisdom apply my-entry.md --approval approval.json`. The approval says who approved it, how (`panel`, `operator` or `rule`), when, and on what evidence; a value also needs passing value probes. `apply` runs the same strict validation on the store as it would be, and refuses anything that touches `core/` ([entry-format](docs/entry-format.md#writing-an-entry-wisdom-apply)).

The skill `agent-wisdom-write-entry` walks through this interactively. The full schema is in [docs/entry-format.md](docs/entry-format.md).

## 5. The whole contract on one card

```
WHEN        at a decision point (plan, commit, pr-create, merge, review, reply, triage) — never at task start
LOOK UP     wisdom lookup "<situation in plain words>" --point <trigger>
READ        applies? -> fails? -> cue picks the entry or its opposite
EMPTY       "no matching entry" = proceed without it; never invent one
SAY         name the entry id you applied (or set aside) in the commit / PR / plan / reply
WRITE       never edit the store; only `wisdom apply <entry> --approval <record>`, never core, never self-approved
REFUSED     "the store is refused" = core/ changed; proceed without it and report it
LINKS       wisdom graph --around <id>  # what an entry opposes, supersedes, and which precedents rule on it
CHECK       wisdom validate --strict   # curators: 0 errors, 0 warnings
```

---

## 6. If you are working **on** this repository

This is the `agent-wisdom` source tree, not a store. Before changing behaviour, read **[docs/requirements.md](docs/requirements.md)** — it is the single source of truth, and the [Non-goals](docs/requirements.md#6-non-goals-shall-not) (no embeddings, no server, no network, no model calls, no graph database) are binding.

```sh
npm install        # a fresh checkout / worktree has no node_modules
npm run typecheck  # tsc --noEmit over src/ and over the tests + vitest configs
npm run build      # tsc, then make dist/cli.js executable
npm test           # build, then vitest run — needs Node 20.12+ (see CONTRIBUTING.md)
npm run test:fast  # in-process suites only; not the gate
```

- The end-to-end tests exec the built `dist/cli.js`, so a stale build gives misleading results — `npm test` and `npm run test:coverage` run the build first via `pre*` hooks. `npm run test:watch` and `npm run test:fast` do **not**: rebuild (`npm run build`) after editing `src/` if you run `src/cli.test.ts`.
- **One runtime dependency, `yaml`** ([DP-7](docs/requirements.md#dp-7)). Do not add another without changing the requirement first.
- The core in `src/` names no harness: no `KOOKR_*` or other product variable (a test enforces it).
- Keep `docs/requirements.md` and `CHANGELOG.md` in sync with any user-facing change. A requirement cites its proof by test title, and `src/requirements.test.ts` fails if the title no longer exists.
- **Every PR body is built from [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md)**, `<!-- kookr:check:… -->` markers kept verbatim. Check a box only if it is true of the diff, or strike it with a one-line reason (`- [ ] ~~<marker> row~~ — reason`). Write the body to a file and pass `gh pr create --body-file` — inline `--body` skips the template.
- Never run `wisdom apply` against `examples/store/` or a real store while developing: use a temp store (`WISDOM_DIR=$(mktemp -d)`), as the tests do. The `apply` git tests create their own repository with a local identity, so they pass on a CI runner that has none.
- `examples/store/` is synthetic. Keep it synthetic: generic software-engineering advice, neutral values, and `validate --strict` clean (a test enforces it). Never copy a real store into this repository.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full contributor workflow.
