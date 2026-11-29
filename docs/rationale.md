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

## Why not a knowledge graph yet

A graph of typed links (this entry supersedes that one; this precedent narrows a ruling on that cue) is plausible and is on the [roadmap](requirements.md#roadmap-not-yet-requirements). It is not built, for three reasons:

1. **The links that exist are few.** Today the only cross-references are `opposite.entry`, a precedent's `winner` and `loser`, and sources. A reader can follow them with `wisdom show`.
2. **A database would break the principle that files are the truth** ([DP-2](requirements.md#dp-2)). If a graph is built, it is built in memory from the files, with inverse links derived and never stored.
3. **Nobody has measured a miss that a graph would fix.**

### When that would change

Revisit a derived index (SQLite, say) or a graph view when any of these is true:

- the store grows past about **5,000 entries**, where reading every file per call stops being instant;
- routine questions need **4 or more hops** (entry, opposite, precedent, a precedent that narrows it, ...) that a person can no longer follow by hand;
- there are **measured misses**: logged lookups or reviews where the right entry existed but was reachable only through a chain of precedents that keyword lookup did not follow.

Until one of those is observed, a database would be machinery without a demonstrated need.

## Why `yaml` is the one dependency

The sibling project has none, deliberately: its entries are one line and nothing needs parsing. Here each entry is a YAML mapping with nested objects (`opposite`), lists of objects (`sources`), quoted strings and multi-line values. A hand-written parser for even a subset of that goes wrong in ways that surface only when a curator quotes a string a certain way, and a wrong parse silently changes what the agent is told. `yaml` is the maintained solution, has no dependencies of its own, and runs offline. The cost is small and the correctness risk it removes is real, so the rule is "one dependency, and nothing else without changing the requirement" ([DP-7](requirements.md#dp-7)).

## Why the store is read-only to agents

An agent that can edit its own advice can launder a one-off mistake into a standing rule. In 0.1 only people write entries, and `lookup` is the only thing an agent can do with them. A write path with an approval record and a pinned fingerprint of the core layer is planned ([roadmap](requirements.md#roadmap-not-yet-requirements)); until it exists, the answer to "should the agent add this entry?" is "report it and let a person decide".

## Why "no match" is valid, and why at most three

Context is the scarcest thing an agent has, and a weak match is worse than none: an agent that is always handed something learns to follow it. So lookup returns nothing when nothing matches, and at most three entries however many match. If three is too few for a situation, the store's words are not specific enough, and that is a curation problem to fix in the store.
