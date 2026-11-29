#!/usr/bin/env node
// A Vitest-free runtime smoke for the declared minimum engine, Node 18. CI
// *compiles* the package on Node 18 but never runs the test suite there:
// Vitest 5 imports `styleText` from `node:util`, which needs Node 20.12+ (see
// scripts/check-node-for-tests.mjs). So a regression that breaks only on Node 18
// would otherwise sail through. This script runs the built `dist/cli.js` through
// every command on a tiny store, on whatever Node invokes it, and fails loudly if
// a command errors or drops its key output. It is wired into CI on the Node-18
// leg only.
//
// Because it loads the real built CLI (and so the `yaml` dependency), a
// Node-20-only runtime API in src/ throws at module load on Node 18 and fails
// even the first check here.
//
// Keep it dependency-free and fast: it is a floor-level smoke, not a second
// test tier. It intentionally does NOT import Vitest.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');

if (!existsSync(CLI)) {
  console.error(`smoke-node18: ${CLI} not found — run \`npm run build\` first.`);
  process.exit(1);
}

const WISDOM_DIR = mkdtempSync(join(tmpdir(), 'wisdom-smoke-'));
const WORK = mkdtempSync(join(tmpdir(), 'wisdom-smoke-work-'));
let failures = 0;

const ENTRY = `---
id: w-smoke-narrow-test
kind: technique
claim: Run the narrow test before the full suite
applies_when: a change touches one module
fails_when: the change alters shared fixtures
opposite:
  text: Run the full suite first
  cue: shared fixtures changed
triggers: [commit]
tags: [testing, code-review]
sources:
  - { kind: lesson, ref: smoke-1, task: smoke-task-1 }
  - { kind: notebook, ref: smoke-2, task: smoke-task-2 }
  - { kind: correction, ref: smoke-3, task: smoke-task-3 }
status: active
created: 2026-01-01
updated: 2026-01-01
---
`;

/** Run `wisdom <args>` against the temp store; return {status, out}, never throw. */
function wisdom(args) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      env: { ...process.env, WISDOM_DIR, WISDOM_CORE_FINGERPRINT: '' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, out: stdout };
  } catch (err) {
    return {
      status: typeof err.status === 'number' ? err.status : 1,
      out: `${err.stdout ?? ''}${err.stderr ?? ''}`,
    };
  }
}

function check(label, ok, detail) {
  if (ok) {
    console.log(`  ok   ${label}`);
  } else {
    failures++;
    console.error(`  FAIL ${label}`);
    if (detail) console.error(detail.split('\n').slice(0, 6).map((l) => `         ${l}`).join('\n'));
  }
}

/** Assert `wisdom <args>` exits `status` and its output contains every needle in `wants`. */
function expectRun(label, args, wants = [], status = 0) {
  const r = wisdom(args);
  const ok = r.status === status && wants.every((w) => r.out.includes(w));
  check(label, ok, ok ? '' : `\`wisdom ${args.join(' ')}\` exit=${r.status} (wanted ${status})\n${r.out}`);
  return r;
}

try {
  console.log(`smoke-node18: Node ${process.versions.node}, WISDOM_DIR=${WISDOM_DIR}`);
  mkdirSync(join(WISDOM_DIR, 'techniques'));
  writeFileSync(join(WISDOM_DIR, 'techniques', 'w-smoke-narrow-test.md'), ENTRY);

  expectRun('--help prints usage', ['--help'], ['wisdom lookup']);
  expectRun('validate --strict passes on the tiny store', ['validate', '--strict'], ['1 file(s) checked: 0 error(s), 0 warning(s)']);
  expectRun('list shows the entry', ['list'], ['w-smoke-narrow-test']);
  expectRun('show prints the entry', ['show', 'w-smoke-narrow-test'], ['opposite: Run the full suite first']);
  expectRun('lookup finds it by a hyphenated tag', ['lookup', 'please review the code', '--no-log'], ['w-smoke-narrow-test']);
  expectRun('lookup with no match says so', ['lookup', 'quantum chromodynamics', '--no-log'], ['no matching entry']);
  expectRun('show of an unknown id exits 1', ['show', 'w-nope'], ['no entry'], 1);
  expectRun('an unknown command exits 2', ['frobnicate'], ['unknown command'], 2);
  writeFileSync(join(WISDOM_DIR, 'techniques', 'w-smoke-old.md'), ENTRY.replace('id: w-smoke-narrow-test', 'id: w-smoke-old').replace('status: active', 'status: retired'));
  writeFileSync(join(WISDOM_DIR, 'techniques', 'w-smoke-narrow-test.md'), ENTRY.replace('triggers: [commit]', 'supersedes: [w-smoke-old]\ntriggers: [commit]'));
  expectRun('validate --strict passes with a supersedes link', ['validate', '--strict'], ['2 file(s) checked: 0 error(s), 0 warning(s)']);
  expectRun('graph prints a Mermaid flowchart with the link', ['graph'], ['flowchart LR', '-->|supersedes|']);
  const graph = wisdom(['graph', '--json', '--around', 'w-smoke-old', '--hops', '2']);
  check('graph --json walks the link backwards', graph.status === 0 && JSON.parse(graph.out).nodes.length === 2, graph.out);
  expectRun('graph --around an unknown id exits 1', ['graph', '--around', 'w-nope'], ['no entry or precedent'], 1);
  const logged = wisdom(['lookup', 'narrow test', '--json', '--task', 'smoke']);
  check('lookup --json returns one hit', logged.status === 0 && JSON.parse(logged.out).length === 1, logged.out);
  check('lookup wrote the lookup log', existsSync(join(WISDOM_DIR, 'lookups.jsonl')));

  // The write path and the core pin: the lock waits with Atomics.wait and the hashes use node:crypto.
  mkdirSync(join(WISDOM_DIR, 'core'));
  writeFileSync(join(WISDOM_DIR, 'core', 'w-smoke-core.md'), ENTRY.replace('id: w-smoke-narrow-test', 'id: w-smoke-core').replace('kind: technique', 'kind: core').replace('tags: [testing, code-review]', 'tags: [smoke]'));
  const fp = wisdom(['fingerprint']);
  const pin = fp.out.trim();
  check('fingerprint prints a sha256 of core/', fp.status === 0 && /^[0-9a-f]{64}$/.test(pin), fp.out);
  expectRun('a mismatched pin refuses list', ['list', '--core-fingerprint', 'f'.repeat(64)], ['the store is refused'], 1);
  expectRun('a mismatched pin makes lookup answer nothing, exit 0', ['lookup', 'narrow test', '--no-log', '--core-fingerprint', 'f'.repeat(64)], ['no matching entry']);
  writeFileSync(join(WORK, 'entry.md'), ENTRY.replace('id: w-smoke-narrow-test', 'id: w-smoke-applied').replace('tags: [testing, code-review]', 'tags: [applied]'));
  writeFileSync(join(WORK, 'approval.json'), JSON.stringify({ approved_by: 'smoke-panel', method: 'panel', at: '2026-01-02T03:04:05Z', evidence: ['smoke-review'] }));
  expectRun('apply writes an approved technique', ['apply', join(WORK, 'entry.md'), '--approval', join(WORK, 'approval.json'), '--core-fingerprint', pin], ['applied w-smoke-applied']);
  check('apply logged the approval and left no lock', existsSync(join(WISDOM_DIR, 'approvals.jsonl')) && !existsSync(join(WISDOM_DIR, '.wisdom.lock')));
  writeFileSync(join(WORK, 'core.md'), ENTRY.replace('id: w-smoke-narrow-test', 'id: w-smoke-core-2').replace('kind: technique', 'kind: core'));
  expectRun('apply refuses a core entry', ['apply', join(WORK, 'core.md'), '--approval', join(WORK, 'approval.json')], ['apply refused (core)'], 1);
} finally {
  rmSync(WISDOM_DIR, { recursive: true, force: true });
  rmSync(WORK, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`smoke-node18: ${failures} check(s) FAILED`);
  process.exit(1);
}
console.log('smoke-node18: PASS');
