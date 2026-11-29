// End-to-end tests: spawn the built `dist/cli.js` (`npm test` builds first) the
// way a user or a harness hook does, and check exit codes, stdout and stderr.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'dist', 'cli.js');
const exampleStore = join(root, 'examples', 'store');

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-wisdom-e2e-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function wisdom(args: string[], env: Record<string, string | undefined> = {}) {
  const r = spawnSync(process.execPath, [cli, ...args], {
    env: { ...process.env, WISDOM_DIR: dir, WISDOM_TASK: undefined, WISDOM_REPO: undefined, WISDOM_CORE_FINGERPRINT: undefined, ...env },
    encoding: 'utf-8',
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const fm = (over: Record<string, unknown> = {}) => ({
  id: 'w-alpha', kind: 'technique', claim: 'Run the narrow test before the full suite',
  applies_when: 'a change touches one module', fails_when: 'the change alters shared fixtures',
  opposite: { text: 'Run everything first', cue: 'shared fixtures changed' },
  triggers: ['commit'], tags: ['testing'],
  sources: [{ kind: 'lesson', ref: 'a', task: 't1' }, { kind: 'notebook', ref: 'b', task: 't2' }, { kind: 'correction', ref: 'c', task: 't3' }],
  status: 'active', created: '2026-01-01', updated: '2026-01-02', ...over,
});
function put(layer: string, id: string, data: Record<string, unknown>): void {
  mkdirSync(join(dir, layer), { recursive: true });
  writeFileSync(join(dir, layer, `${id}.md`), `---\n${JSON.stringify(data)}\n---\n`);
}

describe('dist/cli.js (spawned process)', () => {
  it('is an executable file with a node shebang', () => {
    expect(readFileSync(cli, 'utf-8').startsWith('#!/usr/bin/env node\n')).toBe(true);
    if (process.platform !== 'win32') expect(statSync(cli).mode & 0o111).not.toBe(0);
  });

  it('runs validate, lookup and show end to end with exit codes', () => {
    put('techniques', 'w-alpha', fm());
    expect(wisdom(['validate']).code).toBe(0);
    const l = wisdom(['lookup', 'narrow test', '--point', 'commit', '--no-log']);
    expect(l.code).toBe(0);
    expect(l.out).toContain('w-alpha [technique');
    expect(l.err).toBe('');
    expect(wisdom(['show', 'w-missing']).code).toBe(1);
    put('techniques', 'w-broken', fm({ id: 'w-broken', claim: undefined }));
    expect(wisdom(['validate']).code).toBe(1);
  });

  it('prints help, and exits 2 with no command', () => {
    const h = wisdom(['--help']);
    expect(h.code).toBe(0);
    expect(h.out).toContain('wisdom lookup');
    expect(wisdom([]).code).toBe(2);
  });

  it('writes errors to stderr and keeps stdout clean', () => {
    const r = wisdom(['lookup']);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toContain('lookup needs');
  });

  it('expands a leading ~ in $WISDOM_DIR against HOME', () => {
    mkdirSync(join(dir, 'store', 'techniques'), { recursive: true });
    writeFileSync(join(dir, 'store', 'techniques', 'w-alpha.md'), `---\n${JSON.stringify(fm())}\n---\n`);
    const r = wisdom(['list'], { WISDOM_DIR: ' ~/store ', HOME: dir });
    expect(r.code).toBe(0);
    expect(r.out).toContain('w-alpha');
  });

  it('defaults to ~/.agent-wisdom when WISDOM_DIR is unset', () => {
    mkdirSync(join(dir, '.agent-wisdom', 'techniques'), { recursive: true });
    writeFileSync(join(dir, '.agent-wisdom', 'techniques', 'w-alpha.md'), `---\n${JSON.stringify(fm())}\n---\n`);
    const r = wisdom(['list'], { WISDOM_DIR: undefined, HOME: dir });
    expect(r.out).toContain('w-alpha');
  });

  it('logs a lookup with the task and repo from the environment', () => {
    put('techniques', 'w-alpha', fm());
    wisdom(['lookup', 'narrow test', '--role', 'hook'], { WISDOM_TASK: 'task-7', WISDOM_REPO: 'org/repo' });
    const line = JSON.parse(readFileSync(join(dir, 'lookups.jsonl'), 'utf-8').trim());
    expect(line).toMatchObject({ task: 'task-7', repo: 'org/repo', role: 'hook', returned: [{ id: 'w-alpha' }] });
  });

  it('runs graph end to end: Mermaid on stdout, exit 1 for an unknown id, exit 2 for a usage error', () => {
    put('techniques', 'w-alpha', fm({ opposite: { text: 't', cue: 'c', entry: 'w-beta' } }));
    put('techniques', 'w-beta', fm({ id: 'w-beta', opposite: { text: 't', cue: 'c', entry: 'w-alpha' } }));
    const g = wisdom(['graph']);
    expect(g.code).toBe(0);
    expect(g.err).toBe('');
    expect(g.out).toBe('flowchart LR\n  n0["w-alpha<br/>technique, active<br/>Run the narrow test before the full suite"]\n  n1["w-beta<br/>technique, active<br/>Run the narrow test before the full suite"]\n  n0 <-->|opposes| n1\n');
    const u = wisdom(['graph', '--around', 'w-ghost']);
    expect(u.code).toBe(1);
    expect(u.out).toBe('');
    expect(u.err).toContain('no entry or precedent with id');
    expect(wisdom(['graph', '--hops', '2']).code).toBe(2);
  });

  it('never creates a missing store directory on lookup', () => {
    const missing = join(dir, 'nope');
    const r = wisdom(['lookup', 'anything'], { WISDOM_DIR: missing });
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe('no matching entry');
    expect(existsSync(missing)).toBe(false);
  });
});

describe('wisdom apply (spawned processes)', () => {
  const APPROVAL = { approved_by: 'example-panel', method: 'panel', at: '2026-03-01T10:00:00Z', evidence: ['example-review-1'] };
  const work = () => { const w = join(dir, '..', `${dir.split(/[\\/]/).pop()}-work`); mkdirSync(w, { recursive: true }); return w; };
  afterEach(() => { rmSync(work(), { recursive: true, force: true }); });
  const entryText = (over: Record<string, unknown>) => `---\n${JSON.stringify(fm(over))}\n---\n`;

  it('applies end to end, pins the core, and refuses a core entry with exit 1', () => {
    put('core', 'w-core', fm({ id: 'w-core', kind: 'core', opposite: undefined, sources: [] }));
    const w = work();
    writeFileSync(join(w, 'approval.json'), JSON.stringify(APPROVAL));
    writeFileSync(join(w, 'entry.md'), entryText({ id: 'w-gamma' }));
    const pin = wisdom(['fingerprint']).out.trim();
    expect(pin).toMatch(/^[0-9a-f]{64}$/);
    const a = wisdom(['apply', join(w, 'entry.md'), '--approval', join(w, 'approval.json')], { WISDOM_CORE_FINGERPRINT: pin });
    expect(a.code).toBe(0);
    expect(a.out).toContain('applied w-gamma: techniques/w-gamma.md (new entry)');
    writeFileSync(join(w, 'core.md'), entryText({ id: 'w-core-2', kind: 'core', opposite: undefined }));
    const c = wisdom(['apply', join(w, 'core.md'), '--approval', join(w, 'approval.json')]);
    expect(c.code).toBe(1);
    expect(c.out).toBe('');
    expect(c.err).toContain('apply refused (core)');
    expect(existsSync(join(dir, 'core', 'w-core-2.md'))).toBe(false);
    const l = wisdom(['lookup', 'narrow test', '--no-log'], { WISDOM_CORE_FINGERPRINT: 'f'.repeat(64) });
    expect(l).toMatchObject({ code: 0, out: 'no matching entry\n' });
    expect(l.err).toContain('the store is refused');
  });

  it('serializes concurrent applies: every line in the log, a consistent hash chain, no lock or temp left', async () => {
    put('techniques', 'w-alpha', fm());
    const w = work();
    writeFileSync(join(w, 'approval.json'), JSON.stringify(APPROVAL));
    const N = 8;
    const files: string[] = [];
    for (let i = 0; i < N; i++) {
      const f = join(w, `e${i}.md`);
      writeFileSync(f, entryText({ updated: `2026-03-${String(i + 1).padStart(2, '0')}`, claim: `Run the narrow test before the full suite, variant ${i}` }));
      files.push(f);
    }
    const original = readFileSync(join(dir, 'techniques', 'w-alpha.md'));
    const env = { ...process.env, WISDOM_DIR: dir, WISDOM_CORE_FINGERPRINT: undefined };
    const codes = await Promise.all(files.map((f) => new Promise<number | null>((done) => {
      const p = spawn(process.execPath, [cli, 'apply', f, '--approval', join(w, 'approval.json')], { env, stdio: 'ignore' });
      p.on('close', done);
    })));
    expect(codes).toEqual(Array(N).fill(0));
    const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
    const lines = readFileSync(join(dir, 'approvals.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(N);
    // Each apply saw the store the previous one left: the chain of hashes has no fork and no gap.
    let prev = sha(original);
    for (const line of lines) { expect(line.previous_sha256).toBe(prev); prev = line.sha256; }
    expect(sha(readFileSync(join(dir, 'techniques', 'w-alpha.md')))).toBe(prev);
    expect(new Set(lines.map((l) => l.sha256)).size).toBe(N);
    expect(readdirSync(dir).sort()).toEqual(['approvals.jsonl', 'techniques']);
    expect(readdirSync(join(dir, 'techniques'))).toEqual(['w-alpha.md']);
    expect(wisdom(['validate', '--strict']).code).toBe(0);
  }, 30_000);
});

describe('the example store (examples/store)', () => {
  const ex = (args: string[]) => wisdom(args, { WISDOM_DIR: exampleStore });

  it('passes validate --strict with no errors and no warnings', () => {
    const r = ex(['validate', '--strict']);
    expect(r.out).toContain('8 file(s) checked: 0 error(s), 0 warning(s)');
    expect(r.code).toBe(0);
  });

  it('answers the quickstart lookup with the narrow-test technique and its opposite', () => {
    const r = ex(['lookup', 'about to commit a change to one module', '--point', 'commit', '--no-log']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('w-narrow-test-first [technique, score 5]');
    expect(r.out).toContain('opposite: Run the full suite first (w-full-suite-first)');
  });

  it('matches the hyphenated tag code-review against the query "code review"', () => {
    const hits = JSON.parse(ex(['lookup', 'please do a code review', '--json', '--no-log']).out);
    expect(hits.map((h: { id: string }) => h.id)).toContain('w-read-your-diff-before-pr');
  });

  it('returns nothing for an unrelated situation', () => {
    expect(ex(['lookup', 'quantum chromodynamics', '--no-log']).out.trim()).toBe('no matching entry');
  });

  it('demonstrates the typed links: an opposite pair, a promotes and a dissent', () => {
    const g = JSON.parse(ex(['graph', '--json']).out);
    expect(g.edges).toEqual(expect.arrayContaining([
      { from: 'w-full-suite-first', to: 'w-narrow-test-first', type: 'opposes' },
      { from: 'w-narrow-test-first', to: 'w-full-suite-first', type: 'opposes' },
      { from: 'p-narrow-vs-full-before-commit', to: 'w-narrow-test-first', type: 'decides', role: 'winner' },
      { from: 'p-narrow-vs-full-before-commit', to: 'w-full-suite-first', type: 'decides', role: 'loser' },
      { from: 'p-narrow-vs-full-before-commit', to: 'p-narrow-vs-full-before-commit#dissent-1', type: 'dissent' },
    ]));
    expect(g.nodes.find((n: { id: string }) => n.id === 'w-prefer-reversible-steps').promotes).toBe('recoverability');
    const around = ex(['graph', '--around', 'w-narrow-test-first']);
    expect(around.code).toBe(0);
    expect(around.out).toContain('<-->|opposes|');
  });

  it('is synthetic: it holds 7 entries and 1 precedent, and no log file', () => {
    const l = JSON.parse(ex(['list', '--json']).out);
    expect(l.filter((e: { layer: string }) => e.layer === 'precedents').length).toBe(1);
    expect(l.length).toBe(8);
    expect(existsSync(join(exampleStore, 'lookups.jsonl'))).toBe(false);
  });
});
