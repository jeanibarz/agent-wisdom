# Examples

## `store/` — a synthetic example store

A small wisdom store you can point `wisdom` at:

```sh
export WISDOM_DIR=examples/store
wisdom validate --strict      # 8 files, 0 errors, 0 warnings
wisdom list
wisdom lookup "about to commit a change to one module" --point commit --no-log
wisdom show w-narrow-test-first
wisdom graph --around w-narrow-test-first   # Mermaid: the opposite pair and the precedent that rules on it
```

It holds seven entries (one core, one value, five techniques) and one precedent. Every entry is **synthetic**: generic software-engineering advice with neutral example values (`example-task-1`, `example-lesson-3`) in the `sources` lists. None of it comes from a real store, and it is not meant to be good advice for your team. Its job is to show the format and to give the quickstart something to answer.

The two entries `w-narrow-test-first` and `w-full-suite-first` are each other's opposite (`opposite.entry`), and `precedents/p-narrow-vs-full-before-commit.md` records which one wins, the cue that decides, and a `dissent` from a second reviewer. The value `w-prefer-reversible-steps` names the value it serves (`promotes: recoverability`). `wisdom graph` draws these links.

Use `--no-log` when you look up against this store, so no `lookups.jsonl` is written into the repository. To start your own store, copy the layout (not the content) to `~/.agent-wisdom` and write entries with the `agent-wisdom-write-entry` skill or by hand ([docs/entry-format.md](../docs/entry-format.md)).

A test (`src/cli.test.ts`) keeps this store passing `wisdom validate --strict`.
