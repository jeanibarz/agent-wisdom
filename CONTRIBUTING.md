# Contributing to agent-wisdom

Thanks for your interest. The whole point of this project is that it stays small and honest about what it is, so the most useful thing you can do before writing code is read the spec.

## Read the requirements first

The essential features, the design choices, and the rationale behind them are specified in [docs/requirements.md](docs/requirements.md). **Read it before proposing a feature.** It is the single source of truth for behavior — this file does not restate it. In particular:

- The non-goals are binding. Embeddings, semantic search, a server, a network call, a model call, a graph database, loading entries at task start, votes as a quality signal, and scraping people are deliberately out of scope, not missing features.
- A PR that adds behavior should make the case for why the conditional-entry model (a claim with its conditions, an opposite, and a cue; looked up deterministically at a decision point) needs it — see DP-1 and the Non-goals, where "DP" is a numbered design principle in the requirements doc — not just that it would be nice to have. Bug fixes, docs, and test coverage are always welcome.

Keep `docs/requirements.md` in sync with any behavior change — the [pull-request template](.github/PULL_REQUEST_TEMPLATE.md) has a checklist for this.

## Build and test

```
npm install
npm run typecheck   # tsc --noEmit over src/ AND the tests + vitest configs — no build output
npm run build       # tsc, then make dist/cli.js executable
npm test            # the full gate: build, then vitest run (every suite)
npm run test:fast   # inner loop: the in-process suites only (no build, no spawned processes)
```

`npm run typecheck` is the quickest inner-loop check: it reports type errors without emitting `dist/`. It runs `tsc` twice: once over the shipped source (`tsconfig.json`, the same project `npm run build` compiles) and once over the test files and both vitest configs (`tsconfig.test.json`, which never emits). Vitest strips types without checking them, so the second pass is what catches a test fixture that has fallen behind an exported type. CI runs it on one matrix leg.

`npm run test:fast` skips the suites that spawn the built CLI, run `npm pack` or run the Node-18 smoke (`src/cli.test.ts`, `src/package.test.ts`, `src/smoke-node18.test.ts`), so it needs no build and finishes in about a second. **It is not the gate:** run the full `npm test` before pushing.

The end-to-end tests exec the built `dist/` output, so a stale build gives misleading results — `npm test` and `npm run test:coverage` run the build first via `pre*` hooks. `npm run test:watch` and `npm run test:fast` do **not**: rebuild (`npm run build`) yourself after editing `src/` if you run the end-to-end suites.

**`npm test` needs Node 20.12 or newer.** Although the package itself runs on Node ≥ 18 (see `engines` in `package.json`), the test runner (vitest 5) imports `styleText` from `node:util`, which only exists on Node 20.12+. On Node 18 the suite cannot start — CI builds on 18 and runs a dependency-free smoke of the built CLI there instead of `npm test`. If `npm test` crashes on import, check your Node version before anything else.

## One runtime dependency

The published package has exactly one runtime dependency, `yaml` (requirements **DP-7**). It is there because entries are multi-field YAML and a hand-rolled parser is a correctness risk. A PR that adds another runtime dependency must first change DP-7 and explain why it is unavoidable; expect it to be declined unless there is genuinely no alternative. A test (`src/package.test.ts`) enforces the rule.

## Keep the core harness-neutral and the example store synthetic

- Nothing in `src/` may name a specific harness: no `KOOKR_*` or other product-specific variable (a test enforces it). Harness wiring belongs in `docs/harness-setup.md` and `examples/`.
- `examples/store/` is synthetic: generic software-engineering advice with neutral example values. Never copy a real store into this repository. It must keep passing `wisdom validate --strict` (a test enforces it).

## Documentation map

- [docs/requirements.md](docs/requirements.md) — the behavioural spec (source of truth).
- [docs/rationale.md](docs/rationale.md) — why it is built this way, and what would change that.
- [docs/entry-format.md](docs/entry-format.md) — the full entry schema.
- [AGENTS.md](AGENTS.md) (= `CLAUDE.md`) — the agent operating contract.
- [docs/getting-started.md](docs/getting-started.md) · [docs/harness-setup.md](docs/harness-setup.md) — the user-facing guides.
- [examples/](examples/) — a synthetic store and an example hook.

## Changelog

Add a one-line entry under the `## [Unreleased]` section of [CHANGELOG.md](CHANGELOG.md) for any user-facing change.

## Releasing

Only the maintainer releases. The workflow `.github/workflows/release.yml` publishes with npm Trusted Publishing (OIDC, no stored token) from a version tag, so the first publish has to bootstrap the package.

1. **First publish, once, from a maintainer's machine.** The package does not exist on npm yet, so make the first release by hand: `npm login`, then `npm run build && npm test`, then `npm publish --access public`. Tag that same commit `v0.1.0` afterwards. Pushing that tag starts `release.yml`, and that run is expected to fail at `npm publish` because the version already exists (and, before step 2, no trusted publisher is configured); cancel it. Every later release bumps the version first.
2. **Configure Trusted Publishing.** On npmjs.com, open the package's settings and add a Trusted Publisher: provider GitHub Actions, repository `jeanibarz/agent-wisdom`, workflow `release.yml`, environment `release`. Also create the `release` environment in the GitHub repository settings (Settings, Environments), since the publish job names it.
3. **From then on, releases come only from CI.** Update `package.json` and `CHANGELOG.md` (move `[Unreleased]` under the new version), commit, then push a tag `vX.Y.Z` whose name equals `v` plus the `package.json` version. The workflow refuses a tag that does not match, runs the full Node/OS matrix, then publishes. Do not publish from a laptop again.

## Pull requests

Build the PR body from [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md), keeping the `<!-- kookr:check:… -->` markers verbatim. A checked box asserts that the evidence is in the diff; a struck box with a one-line reason is an explicit waiver.
