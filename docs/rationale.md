# Rationale

Why `agent-wisdom` is built the way it is, and what would make us change it. The binding rules are in [requirements.md](requirements.md); this page is the argument behind them.

## What problem the design answers

An agent facing a decision benefits from general judgment ("run the narrow test first"), but such judgment is only safe with its conditions ("unless shared fixtures changed"). Agents produce a steady stream of concrete lessons, yet turning them into conditional, reusable judgment is the step that rarely happens. The store is where that judgment lives once someone has written it, and the lookup is how an agent gets it back at the moment it matters.

Two constraints shape everything. The lookup runs in an agent's hot path, so it must be fast, free and offline. And a wrong piece of advice costs more than a missing one, so it must be willing to return nothing.

## Why not a vector database or semantic search

- **It answers a different question.** Embedding similarity finds text that *sounds like* the query. Wisdom needs advice whose *conditions hold*, which is a property of the situation and not of the wording. "Run the narrow test first" and "run the full suite first" are semantic near neighbours and give opposite advice; similarity cannot tell the agent which one fits.
- **It cannot say "no".** A nearest-neighbour search always returns its nearest neighbours. Returning nothing, which is the correct answer most of the time, needs a similarity threshold, and that threshold is a tuning problem that drifts with the embedding model.
- **It costs what the hot path cannot pay.** A model or an embedding call adds latency, money, a network dependency, and a nondeterminism that makes a bad result impossible to reproduce. A keyword match over a few hundred small files is instant, offline and explainable: you can see which words matched.
- **The scale does not call for it.** A curated store is tens to hundreds of entries, not millions of documents. Keyword matching over claim, applies-when and tags is enough at that size, and the curator controls recall by choosing those words.
- **Unconditional retrieval can hurt.** In an earlier experiment on a multi-agent fleet, injecting auto-generated topic summaries into agents' context lowered the judged quality. Retrieval that is not conditional adds noise.

## Why not GraphRAG

GraphRAG builds a graph from documents with a model and answers questions by walking it. It would put a model call in the build step and in the lookup path, and it would *derive* the knowledge instead of curating it. Here the curated entries and their stated opposites already are the structure; there is nothing to extract.

## Why not agent-notebook's format

[agent-notebook](https://github.com/jeanibarz/agent-notebook) stores one-line lessons (at most 200 characters) ranked by votes, in a bounded file per situation. That is right for its job: remembering what went wrong last time so it is not repeated. Its rules contradict what a conditional entry needs:

| agent-notebook | agent-wisdom | Why wisdom differs |
|---|---|---|
| One line, 200 characters | A multi-field entry | A condition, a failure condition and an opposite do not fit in a line. |
| Id is a hash of the text | Id is chosen and stable | Entries reference each other; fixing a typo must not break references. |
| Ranked by votes | Not voted | Votes on lessons are overwhelmingly positive and measure popularity, not truth. Trust here comes from conditions and independent sources. |
| Evicts the lowest-scored line | Nothing is evicted | A curated entry stays until a human retires it. |
| Surfaced by listing everything | Looked up at a decision point | A list of hundreds of conditional entries is too long to read; a lookup returns the three that fit. |
| Zero dependencies | One: `yaml` | Multi-field YAML frontmatter should not be parsed by hand. |

They are complementary. A notebook lesson that keeps earning votes across several tasks is a good *source* for a wisdom entry.

## Why links are ids in frontmatter, not a graph database

Entries do link to each other, and those links carry judgment: this entry supersedes that one; this precedent ruled between two opposites, and someone dissented; this precedent narrows an earlier tied ruling by a sharper cue (a court *distinguishing* a case); this value promotes recoverability (borrowed from value-based argumentation). Since 0.2 these are typed fields, checked by `wisdom validate` and drawn by `wisdom graph` ([requirements 4.10 and 4.11](requirements.md#410-typed-links)). They are not a graph database or an ontology tool, for three reasons:

1. **Files are the truth** ([DP-2](requirements.md#dp-2)). A link is an id written in the file it starts from, so it is reviewed and diffed with the entry. The inverse ("superseded by") is derived when the graph is built and never stored, so the two sides can never drift apart.
2. **The scale does not need one.** A curated store is 50 to 1,000 entries. Reading every file and building the graph in memory stays well under a second at that size ([NFR-PERF-001](requirements.md#nfr-perf-001)), so an index would be machinery that can go stale and must be rebuilt, for no gain.
3. **None of the tools fits.** A survey of graph databases and ontology tools found none that fits a deterministic, local store of 50 to 1,000 entries. An ontology language would also add a second schema to keep in sync with the entry format.

### When a derived index would be worth it

Revisit a derived index (SQLite, say), built from the files and safe to delete, when any of these is true:

- the store grows past about **5,000 entries**, where reading every file per call stops being instant;
- routine questions need **4 or more hops** (entry, opposite, precedent, a precedent that narrows it, ...) that a person can no longer follow by hand;
- there are **measured misses**: logged lookups or reviews where the right entry existed but was reachable only through a chain of precedents that keyword lookup did not follow.

Until one of those is observed, a database would be machinery without a demonstrated need.

## Why `yaml` is the one dependency

The sibling project has none, deliberately: its entries are one line and nothing needs parsing. Here each entry is a YAML mapping with nested objects (`opposite`), lists of objects (`sources`), quoted strings and multi-line values. A hand-written parser for even a subset of that goes wrong in ways that surface only when a curator quotes a string a certain way, and a wrong parse silently changes what the agent is told. `yaml` is the maintained solution, has no dependencies of its own, and runs offline. The cost is small and the correctness risk it removes is real, so the rule is "one dependency, and nothing else without changing the requirement" ([DP-7](requirements.md#dp-7)).

## Why agents write only through `wisdom apply`, and never the core

An agent that can edit its own advice can launder a one-off mistake into a standing rule. Agents also often run with their permission checks bypassed, so "please do not edit these files" is a request, not a guarantee. The design answers with three layers of trust and one door ([DP-6](requirements.md#dp-6), [DP-11](requirements.md#dp-11)):

- **The core never changes automatically.** No command writes it. A pinned sha256 of `core/` ([4.12](requirements.md#412-the-core-fingerprint)) makes every command refuse a store whose core has changed, so a silent edit becomes a visible refusal. Refusing is the safe failure: the agent proceeds without advice instead of with advice from a tampered core. `lookup` still exits 0 so a hook never breaks a task.
- **Values and techniques change only with an approval record**, through `wisdom apply` ([4.13](requirements.md#413-wisdom-apply)). The record says who approved, how, when and on what evidence, and a value also needs passing value probes. `apply` checks the record's shape but does not judge the entry; the judging happens outside the tool, by a panel, an operator or a rule, and needs no model call inside it.
- **Every write is audited.** `apply` validates the store as it would be after the write, writes atomically under a lock, and appends the approval with the hashes of the old and new file, then commits both when the store is a git repository. Because each line names the hash it replaced, an edit made outside `apply` shows as a break in that chain.

The approval record does not name the entry it approves; the log binds the two through the hash of the bytes written. Keeping the record format small and fixed is what lets a later reviewer, human or automated, produce it without depending on this package's internals.

## Why "no match" is valid, and why at most three

Context is the scarcest thing an agent has, and a weak match is worse than none: an agent that is always handed something learns to follow it. So lookup returns nothing when nothing matches, and at most three entries however many match. If three is too few for a situation, the store's words are not specific enough, and that is a curation problem to fix in the store.
