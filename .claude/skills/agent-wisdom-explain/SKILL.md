---
name: agent-wisdom-explain
description: >-
  Explain what agent-wisdom is, why it exists, and how its conditional-entry
  model works (claim, applies when, fails when, opposite and cue, looked up at
  decision points) — pitched to the audience in front of you, from
  non-technical to engineer. Use when the user asks "what is agent-wisdom",
  "how does wisdom lookup work", "why not a vector database", "how is this
  different from agent-notebook", "what's an opposite / a cue / a precedent",
  or wants a walkthrough of the concept rather than installation steps.
---

# Explain agent-wisdom clearly

Teach the idea; don't dump the docs. Calibrate depth to the reader, build from the one-sentence idea, and offer to go deeper or to switch to setup.

## Start with the core idea (always)

> Give an AI assistant a small shelf of advice where every piece says when it applies and when it does not, so that at the moment it has to decide something it can check the advice against the situation instead of guessing.

Then the design in four facts — this *is* the whole mechanism:

1. **An entry is conditional.** A claim, *applies when*, *fails when*, and an **opposite** with the **cue** that picks between the two. "Run the narrow test first — unless shared fixtures changed, then run everything."
2. **It is looked up at a decision point, not loaded at the start.** Before a commit, a pull request, a merge, a review: `wisdom lookup "<situation>"`.
3. **The lookup is plain keyword matching.** No model, no embeddings, no network; the same question always gets the same answer, and you can see which words matched. It returns at most 3 entries, **or none** — and "no match" is a valid answer.
4. **The store is plain files, and agents never edit it directly.** Markdown with YAML frontmatter. Reads never change it; the one write is `wisdom apply`, which needs an approval record, logs it, and never touches the locked core, whose pinned `wisdom fingerprint` makes a hand edit visible.

Entries link to each other by id, and those links are part of the judgment: a precedent records which of two opposite entries won on which cue (and who dissented), a newer entry `supersedes` an older retired one, a precedent `distinguishes` an earlier tied ruling by a narrower cue, and a value names what it `promotes`. `wisdom graph --around <id>` draws the neighbourhood of one entry.

## The one insight worth landing

Advice without conditions is a trap: "test first" and "ship fast" are both good advice and they contradict each other. A person with experience knows which to use because they know the conditions. The entry carries the conditions, so a reader — human or agent — can tell when the advice is wrong. The test of a good entry is that it *can* be wrong: if you cannot name credible advice pointing the other way, it is probably a platitude.

Name the honest boundary too: this is not a knowledge base or a search engine. It is a few hundred curated pieces of judgment, consulted at the moment of a decision. For recall over thousands of documents, use real retrieval.

## Match the audience

- **Non-technical:** use the five-part table and the "narrow test vs full suite" example from `docs/getting-started.md`. Avoid jargon; an "entry" is "one small note of advice with its small print".
- **Engineer / evaluator:** go to the guarantees — typed links checked by `wisdom validate` (no dangling ids, no cycles, a superseded entry must be retired) and drawn by `wisdom graph` (Mermaid or JSON, sorted, safe labels), deterministic lexical scoring (claim + applies_when words, 2 per matching tag, hyphenated tags match when all parts are in the query), at most 3 results, stable chosen ids, reads that change nothing but the fail-open lookup log, one audited write path (`wisdom apply` with an approval record, never the core) and a pinned core fingerprint, one runtime dependency (`yaml`) and why. Source: `README.md`, `docs/requirements.md`, `docs/rationale.md`.
- **Someone who knows agent-notebook:** notebook = one-line lessons ranked by votes, surfaced by listing; wisdom = multi-field conditional entries with opposites, no votes, looked up at decision points. They are complementary: a notebook lesson is a good *source* for an entry. Details in `docs/rationale.md`.
- **Skeptic ("why not a vector DB / GraphRAG / knowledge graph?"):** similarity finds text that *sounds like* the query, not advice whose *conditions hold*; it cannot say "no"; and it costs a model call on the hot path. Links between entries are ids in frontmatter, and `wisdom graph` builds the graph in memory from the files on each call: no graph database, no ontology tool. A derived index waits for stated triggers (about 5,000 entries, routine 4+ hop questions, measured misses). `docs/rationale.md`.

## Offer the next step

Close by offering to (a) go deeper on any piece, (b) run a 2-minute hands-on with `examples/store` (`WISDOM_DIR=examples/store wisdom lookup "about to commit a change to one module" --point commit --no-log`), (c) help write an entry — use the `agent-wisdom-write-entry` skill, or (d) set it up in their harness — use the `agent-wisdom-setup` skill.

Keep it honest: never oversell. The tool's credibility is that it refuses to be more than it is, and that it will say "nothing matches".
