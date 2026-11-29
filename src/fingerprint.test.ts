// The locked-core fingerprint (FR-FP-001..005): `wisdom fingerprint`, its
// canonical form, and the refusal of a store whose core/ differs from the pin.
// All fixtures are synthetic and live in temp dirs.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalBytes, coreRefusal, fingerprintLayer, runWisdomCli } from './wisdom.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-wisdom-fp-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const SRC3 = [{ kind: 'lesson', ref: 'a', task: 't1' }, { kind: 'notebook', ref: 'b', task: 't2' }, { kind: 'correction', ref: 'c', task: 't3' }];
const CORE = [
  '---',
  'id: w-core',
  'kind: core',
  'claim: Never fabricate results',
  'applies_when: reporting any outcome of a commit or review',
  'fails_when: there is nothing to report',
  'triggers: [any]',
  'tags: [commit]',
  'sources: []',
  'status: active',
  'created: 2026-01-01',
  'updated: 2026-01-01',
  '---',
  'Body text.',
  '',
].join('\n');
const technique = (id: string, claim = 'Run the narrow test before the full suite') => `---\n${JSON.stringify({
  id, kind: 'technique', claim, applies_when: 'a commit touches one module', fails_when: 'shared fixtures changed',
  opposite: { text: 'Run everything first', cue: 'shared fixtures changed' }, triggers: ['commit'], tags: ['commit'],
  sources: SRC3, status: 'active', created: '2026-01-01', updated: '2026-01-02',
})}\n---\n`;

function put(rel: string, content: string | Buffer): void {
  mkdirSync(join(dir, rel, '..'), { recursive: true });
  writeFileSync(join(dir, rel), content);
}
function seed(): void {
  put('core/w-core.md', CORE);
  put('techniques/w-alpha.md', technique('w-alpha'));
  put('precedents/p-one.md', `---\n${JSON.stringify({ id: 'p-one', situation: 'speed vs safety', ruling: 'draw', cue: 'blast radius', created: '2026-02-01', sources: SRC3 })}\n---\n`);
}
const fp = (layer: 'core' | 'values' | 'techniques' | 'precedents' = 'core', at = dir) => fingerprintLayer(at, layer).fingerprint;

function run(args: string[], env: Record<string, string> = {}): { code: number; out: string; err: string } {
  let out = ''; let err = '';
  const code = runWisdomCli(args, {
    env: { WISDOM_DIR: dir, ...env },
    io: { out: (s) => { out += s + '\n'; }, err: (s) => { err += s + '\n'; } },
    now: () => new Date('2026-03-04T05:06:07.000Z'),
  });
  return { code, out, err };
}
const WRONG = 'f'.repeat(64);

describe('wisdom fingerprint', () => {
  it('prints the sha256 of core/ as one hex line, and the files hashed with --json', () => {
    seed();
    const r = run(['fingerprint']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^[0-9a-f]{64}\n$/);
    expect(r.out.trim()).toBe(fp());
    const j = JSON.parse(run(['fingerprint', '--json']).out);
    expect(j).toEqual({ store: dir, layer: 'core', algorithm: 'sha256', format: 'agent-wisdom fingerprint v1', fingerprint: fp(), files: ['core/w-core.md'] });
  });

  it('pins the canonical input: a reimplementation of the documented form gives the same hash', () => {
    put('core/w-b.md', 'second\r\nfile\n');
    put('core/w-a.md', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('first\r\nfile\rkept\n')]));
    // The documented form, written out by hand: a header line, then per file in name order
    // `<layer>/<name>` NUL <byte length> NUL <content>, content with the BOM dropped and CRLF read as LF.
    const a = Buffer.from('first\nfile\rkept\n');
    const b = Buffer.from('second\nfile\n');
    const expected = createHash('sha256')
      .update('agent-wisdom fingerprint v1\n')
      .update(`core/w-a.md\0${a.length}\0`).update(a)
      .update(`core/w-b.md\0${b.length}\0`).update(b)
      .digest('hex');
    expect(fp()).toBe(expected);
  });

  it('gives the same fingerprint for CRLF line endings and a byte order mark', () => {
    put('core/w-core.md', CORE);
    const lf = fp();
    put('core/w-core.md', CORE.replace(/\n/g, '\r\n'));
    expect(fp()).toBe(lf);
    put('core/w-core.md', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(CORE.replace(/\n/g, '\r\n'))]));
    expect(fp()).toBe(lf);
    expect(canonicalBytes(Buffer.from('a\r\nb\rc\r\r\n')).toString()).toBe('a\nb\rc\r\n');
  });

  it('changes the fingerprint when any byte of a core file changes', () => {
    const bytes = Buffer.from(CORE);
    expect(bytes.includes(0x0c)).toBe(false); // so flipping a bit never makes a CR that would join an LF
    put('core/w-core.md', bytes);
    const base = fp();
    const seen = new Set([base]);
    for (let i = 0; i < bytes.length; i++) {
      const changed = Buffer.from(bytes);
      changed[i] ^= 0x01;
      put('core/w-core.md', changed);
      const h = fp();
      expect(h, `byte ${i}`).not.toBe(base);
      seen.add(h);
    }
    expect(seen.size).toBe(bytes.length + 1);
    // Invalid UTF-8 is hashed as bytes: two different invalid sequences never collide.
    put('core/w-core.md', Buffer.from([0xff, 0x41]));
    const ff = fp();
    put('core/w-core.md', Buffer.from([0xfe, 0x41]));
    expect(fp()).not.toBe(ff);
  });

  it('changes the fingerprint when a core file is added, removed or renamed', () => {
    put('core/w-core.md', CORE);
    const one = fp();
    put('core/w-extra.md', CORE.replace('w-core', 'w-extra'));
    const two = fp();
    expect(two).not.toBe(one);
    renameSync(join(dir, 'core', 'w-extra.md'), join(dir, 'core', 'w-other.md'));
    expect(fp()).not.toBe(two);
    unlinkSync(join(dir, 'core', 'w-other.md'));
    expect(fp()).toBe(one);
  });

  it('hashes only the .md files the store reads, in code-unit order, whatever order they were written', () => {
    put('core/w-b.md', 'b');
    put('core/w-a.md', 'a');
    put('core/W-c.md', 'c');
    const first = fingerprintLayer(dir, 'core');
    expect(first.files).toEqual(['core/W-c.md', 'core/w-a.md', 'core/w-b.md']);
    put('core/notes.txt', 'not read');
    put('core/.DS_Store', 'junk');
    put('core/w-a.md.bak', 'old');
    put('core/sub/w-deep.md', 'not read either');
    expect(fingerprintLayer(dir, 'core')).toEqual(first);
    const other = mkdtempSync(join(tmpdir(), 'agent-wisdom-fp2-'));
    try {
      for (const [n, c] of [['w-a.md', 'a'], ['W-c.md', 'c'], ['w-b.md', 'b']]) { mkdirSync(join(other, 'core'), { recursive: true }); writeFileSync(join(other, 'core', n), c); }
      expect(fp('core', other)).toBe(first.fingerprint);
    } finally { rmSync(other, { recursive: true, force: true }); }
  });

  it('hashes a missing core layer as no files, and fails on a core path that is not a directory', () => {
    put('techniques/w-alpha.md', technique('w-alpha'));
    expect(fingerprintLayer(dir, 'core')).toEqual({ layer: 'core', fingerprint: createHash('sha256').update('agent-wisdom fingerprint v1\n').digest('hex'), files: [] });
    expect(run(['fingerprint']).code).toBe(0);
    writeFileSync(join(dir, 'core'), 'a file');
    expect(() => fingerprintLayer(dir, 'core')).toThrow(/not a directory/);
    const r = run(['fingerprint']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('cannot fingerprint core/');
    expect(r.out).toBe('');
  });

  it('fingerprints another layer with --layer, and rejects an unknown layer', () => {
    seed();
    const t = run(['fingerprint', '--layer', 'techniques']);
    expect(t.code).toBe(0);
    expect(t.out.trim()).toBe(fp('techniques'));
    expect(t.out.trim()).not.toBe(fp('core'));
    expect(JSON.parse(run(['fingerprint', '--layer', 'precedents', '--json']).out).files).toEqual(['precedents/p-one.md']);
    expect(run(['fingerprint', '--layer', 'bogus']).code).toBe(2);
    expect(run(['fingerprint', 'extra']).code).toBe(2);
  });

  it('exits 1 on a missing store, and on a store path that is a file', () => {
    rmSync(dir, { recursive: true });
    const r = run(['fingerprint']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('does not exist');
    mkdirSync(dir);
    writeFileSync(join(dir, 'f'), 'x');
    expect(run(['fingerprint'], { WISDOM_DIR: join(dir, 'f') }).code).toBe(1);
  });

  it('still prints the fingerprint on a refused store, with a note', () => {
    seed();
    const r = run(['fingerprint'], { WISDOM_CORE_FINGERPRINT: WRONG });
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe(fp());
    expect(r.err).toContain('differs from the pinned core fingerprint');
    expect(run(['fingerprint'], { WISDOM_CORE_FINGERPRINT: fp() }).err).toBe('');
  });
});

describe('the core fingerprint pin', () => {
  it('refuses lookup on a mismatched pin: no entries, a stderr error, exit 0, and a logged refused line', () => {
    seed();
    expect(run(['lookup', 'commit one module', '--no-log']).out).toContain('w-alpha');
    const r = run(['lookup', 'commit one module', '--point', 'commit'], { WISDOM_CORE_FINGERPRINT: WRONG });
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe('no matching entry');
    expect(r.err).toContain('wisdom: error: the core/ fingerprint');
    expect(r.err).toContain(`does not match the pinned ${WRONG}`);
    expect(JSON.parse(run(['lookup', 'commit one module', '--json', '--no-log'], { WISDOM_CORE_FINGERPRINT: WRONG }).out)).toEqual([]);
    const lines = readFileSync(join(dir, 'lookups.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toEqual([{
      ts: '2026-03-04T05:06:07.000Z', task: null, repo: null, role: null, point: 'commit', query: 'commit one module',
      returned: [], refused: 'core-fingerprint',
    }]);
  });

  it('refuses list and show with exit 1 and prints the error', () => {
    seed();
    for (const args of [['list'], ['list', '--json'], ['show', 'w-alpha'], ['show', 'w-alpha', '--json']]) {
      const r = run(args, { WISDOM_CORE_FINGERPRINT: WRONG });
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.out, args.join(' ')).toBe('');
      expect(r.err, args.join(' ')).toContain('the store is refused');
    }
  });

  it('reports a validate error and exits 1 on a mismatched pin', () => {
    seed();
    expect(run(['validate']).code).toBe(0);
    const r = run(['validate'], { WISDOM_CORE_FINGERPRINT: WRONG });
    expect(r.code).toBe(1);
    expect(r.out).toContain('error: core/: the core/ fingerprint');
    const j = JSON.parse(run(['validate', '--json'], { WISDOM_CORE_FINGERPRINT: WRONG }).out);
    expect(j.ok).toBe(false);
    expect(j.errors[0].file).toBe('core/');
    expect(j.errors[0].message).toContain('does not match the pinned');
  });

  it('exits 1 from graph on a mismatched pin', () => {
    seed();
    expect(run(['graph']).code).toBe(0);
    const r = run(['graph', '--json'], { WISDOM_CORE_FINGERPRINT: WRONG });
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toContain('the store is refused');
  });

  it('serves the store when the pin matches, in any letter case, and reports the tampering once core/ changes', () => {
    seed();
    const pin = fp();
    for (const p of [pin, pin.toUpperCase(), ` ${pin}\n`]) {
      expect(run(['validate'], { WISDOM_CORE_FINGERPRINT: p }).code).toBe(0);
      expect(run(['lookup', 'commit one module', '--no-log'], { WISDOM_CORE_FINGERPRINT: p }).out).toContain('w-alpha');
    }
    put('core/w-core.md', CORE.replace('Never fabricate results', 'Fabricate results when convenient'));
    const r = run(['lookup', 'commit one module', '--no-log'], { WISDOM_CORE_FINGERPRINT: pin });
    expect(r.out.trim()).toBe('no matching entry');
    expect(r.err).toContain('the store is refused');
    expect(run(['list'], { WISDOM_CORE_FINGERPRINT: pin }).code).toBe(1);
  });

  it('treats a malformed pin as a mismatch', () => {
    seed();
    for (const p of ['abc', fp().slice(0, 63), `${fp()}0`, 'g'.repeat(64)]) {
      expect(run(['list'], { WISDOM_CORE_FINGERPRINT: p }).code, p).toBe(1);
      const r = run(['lookup', 'commit one module', '--no-log'], { WISDOM_CORE_FINGERPRINT: p });
      expect(r.code).toBe(0);
      expect(r.out.trim()).toBe('no matching entry');
      expect(r.err).toContain('is not a sha256 hex digest');
    }
  });

  it('refuses the store when core/ cannot be fingerprinted', () => {
    put('techniques/w-alpha.md', technique('w-alpha'));
    writeFileSync(join(dir, 'core'), 'a file where the core layer should be');
    expect(coreRefusal(dir, WRONG)).toContain('core/ cannot be fingerprinted');
    const r = run(['lookup', 'commit one module', '--no-log'], { WISDOM_CORE_FINGERPRINT: WRONG });
    expect(r.out.trim()).toBe('no matching entry');
    expect(r.err).toContain('core/ cannot be fingerprinted');
    expect(run(['list'], { WISDOM_CORE_FINGERPRINT: WRONG }).code).toBe(1);
  });

  it('lets --core-fingerprint win over WISDOM_CORE_FINGERPRINT', () => {
    seed();
    expect(run(['list', '--core-fingerprint', fp()], { WISDOM_CORE_FINGERPRINT: WRONG }).code).toBe(0);
    expect(run(['list', `--core-fingerprint=${WRONG}`], { WISDOM_CORE_FINGERPRINT: fp() }).code).toBe(1);
    expect(run(['graph', '--core-fingerprint', WRONG]).code).toBe(1);
  });

  it('changes nothing when the pin is unset or blank', () => {
    seed();
    const plain = ['validate', 'list', 'graph'].map((c) => run([c]));
    for (const env of [{}, { WISDOM_CORE_FINGERPRINT: '' }, { WISDOM_CORE_FINGERPRINT: '   ' }] as Record<string, string>[]) {
      expect(['validate', 'list', 'graph'].map((c) => run([c], env))).toEqual(plain);
    }
    expect(coreRefusal(dir, null)).toBeNull();
    run(['lookup', 'commit one module'], { WISDOM_CORE_FINGERPRINT: ' ' });
    expect(JSON.parse(readFileSync(join(dir, 'lookups.jsonl'), 'utf-8')).refused).toBeUndefined();
  });

  it('refuses a missing store when a pin is set', () => {
    rmSync(dir, { recursive: true });
    expect(run(['list']).code).toBe(0);
    expect(run(['list'], { WISDOM_CORE_FINGERPRINT: WRONG }).code).toBe(1);
    expect(run(['validate'], { WISDOM_CORE_FINGERPRINT: WRONG }).code).toBe(1);
    const r = run(['lookup', 'anything'], { WISDOM_CORE_FINGERPRINT: WRONG });
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe('no matching entry');
  });

  it('keeps a usage error at exit 2 before the refusal', () => {
    seed();
    const env = { WISDOM_CORE_FINGERPRINT: WRONG };
    expect(run(['lookup'], env).code).toBe(2);
    expect(run(['lookup', 'x', '--point', 'bogus'], env).code).toBe(2);
    expect(run(['list', '--layer', 'bogus'], env).code).toBe(2);
    expect(run(['show'], env).code).toBe(2);
    expect(run(['graph', '--hops', '2'], env).code).toBe(2);
    expect(run(['list', '--core-fingerprint'], env).code).toBe(2);
    expect(run(['--help'], env).code).toBe(0);
  });
});
