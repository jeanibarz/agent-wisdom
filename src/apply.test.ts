// `wisdom apply` (FR-APPLY-001..009): the one approved, audited write path.
// Every store is synthetic and lives in a temp dir; the git tests make their
// own throwaway repository with a local identity.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, lstatSync, readlinkSync, symlinkSync, unlinkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyEntry, approvalErrors, fingerprintLayer, runWisdomCli } from './wisdom.js';

let dir: string; // the store
let work: string; // where the entry and approval files are written, outside the store
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-wisdom-apply-'));
  work = mkdtempSync(join(tmpdir(), 'agent-wisdom-work-'));
});
afterEach(() => { for (const d of [dir, work]) rmSync(d, { recursive: true, force: true }); });

const SRC3 = [{ kind: 'lesson', ref: 'a', task: 't1' }, { kind: 'notebook', ref: 'b', task: 't2' }, { kind: 'correction', ref: 'c', task: 't3' }];
function fm(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'w-alpha', kind: 'technique', claim: 'Run the narrow test before the full suite',
    applies_when: 'a change touches one module', fails_when: 'the change alters shared fixtures',
    opposite: { text: 'Run everything first', cue: 'shared fixtures changed' },
    triggers: ['commit'], tags: ['testing'], sources: SRC3, status: 'active',
    created: '2026-01-01', updated: '2026-01-02', ...over,
  };
}
const text = (o: Record<string, unknown>, body = 'Why it holds.') => {
  const clean = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  return `---\n${JSON.stringify(clean)}\n---\n${body}\n`;
};
const APPROVAL = { approved_by: 'example-panel', method: 'panel', at: '2026-03-01T10:00:00Z', evidence: ['example-review-1'] };
const VALUE_APPROVAL = { ...APPROVAL, probes: { passed: true, ref: 'example-probe-run-1' } };

function put(rel: string, content: string | Buffer, root = dir): string {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), content);
  return join(root, rel);
}
function seed(): void {
  put('core/w-core.md', text(fm({ id: 'w-core', kind: 'core', claim: 'Never fabricate results', opposite: undefined, sources: [] })));
  put('techniques/w-alpha.md', text(fm()));
  put('values/w-beta.md', text(fm({ id: 'w-beta', kind: 'value', claim: 'Prefer small reversible steps', applies_when: 'a deploy is risky' })));
}

function run(args: string[], env: Record<string, string> = {}): { code: number; out: string; err: string } {
  let out = ''; let err = '';
  const code = runWisdomCli(args, {
    env: { WISDOM_DIR: dir, ...env },
    io: { out: (s) => { out += s + '\n'; }, err: (s) => { err += s + '\n'; } },
    now: () => new Date('2026-03-04T05:06:07.000Z'),
    cwd: work,
    lock: { staleMs: 300, graceMs: 200 },
  });
  return { code, out, err };
}
/** `wisdom apply` with the entry and the approval written to files in `work`. */
function apply(entry: string | Buffer, approval: unknown = APPROVAL, extra: string[] = [], env: Record<string, string> = {}) {
  put('entry.md', entry, work);
  put('approval.json', typeof approval === 'string' ? approval : JSON.stringify(approval), work);
  return run(['apply', 'entry.md', '--approval', 'approval.json', ...extra], env);
}
const applyJson = (entry: string, approval: unknown = APPROVAL) => {
  const r = apply(entry, approval, ['--json']);
  return { code: r.code, err: r.err, ...JSON.parse(r.out) };
};

/** Every file under the store, with its bytes, so a refusal can be shown to change nothing at all. */
function snapshot(root = dir): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const n of readdirSync(join(root, rel))) {
      if (n === '.git') continue;
      const p = rel ? `${rel}/${n}` : n;
      const st = lstatSync(join(root, p));
      if (st.isSymbolicLink()) out[`${p}@`] = readlinkSync(join(root, p));
      else if (st.isDirectory()) { out[`${p}/`] = ''; walk(p); } else out[p] = readFileSync(join(root, p), 'base64');
    }
  };
  walk('');
  return out;
}
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const logLines = () => readFileSync(join(dir, 'approvals.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));

describe('wisdom apply: what it writes', () => {
  it('writes a new technique to techniques/ and a value to values/, the layer taken from the kind', () => {
    seed();
    const t = text(fm({ id: 'w-gamma', claim: 'Read the diff before you push' }));
    const r = applyJson(t);
    expect(r).toMatchObject({ code: 0, ok: true, id: 'w-gamma', layer: 'techniques', file: 'techniques/w-gamma.md', created: true, unchanged: false, previous_sha256: null, sha256: sha(t), git: null });
    expect(readFileSync(join(dir, 'techniques', 'w-gamma.md'), 'utf-8')).toBe(t);
    const v = text(fm({ id: 'w-delta', kind: 'value', claim: 'Prefer boring technology' }));
    expect(applyJson(v, VALUE_APPROVAL)).toMatchObject({ code: 0, layer: 'values', file: 'values/w-delta.md' });
    expect(readFileSync(join(dir, 'values', 'w-delta.md'), 'utf-8')).toBe(v);
    expect(run(['validate', '--strict']).code).toBe(0);
    expect(run(['lookup', 'boring technology', '--no-log']).out).toContain('w-delta');
  });

  it('replaces an existing entry with the same id and records the previous sha256', () => {
    seed();
    const old = readFileSync(join(dir, 'techniques', 'w-alpha.md'));
    const next = text(fm({ updated: '2026-03-01', fails_when: 'the change alters shared fixtures or build files' }));
    const r = apply(next);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`applied w-alpha: techniques/w-alpha.md (replaced ${sha(old)})`);
    expect(readFileSync(join(dir, 'techniques', 'w-alpha.md'), 'utf-8')).toBe(next);
    expect(logLines()[0]).toMatchObject({ id: 'w-alpha', sha256: sha(next), previous_sha256: sha(old) });
  });

  it('writes the entry bytes verbatim, CRLF and byte order mark included', () => {
    seed();
    const raw = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text(fm({ id: 'w-crlf' })).replace(/\n/g, '\r\n'))]);
    expect(apply(raw).code).toBe(0);
    expect(readFileSync(join(dir, 'techniques', 'w-crlf.md')).equals(raw)).toBe(true);
    expect(logLines()[0].sha256).toBe(sha(raw));
  });

  it('creates a missing layer directory but never the store directory', () => {
    put('core/w-core.md', text(fm({ id: 'w-core', kind: 'core', opposite: undefined, sources: [] })));
    expect(apply(text(fm())).code).toBe(0);
    expect(existsSync(join(dir, 'techniques', 'w-alpha.md'))).toBe(true);
    rmSync(dir, { recursive: true });
    const r = apply(text(fm()));
    expect(r.code).toBe(1);
    expect(r.err).toContain('apply refused (no-store)');
    expect(existsSync(dir)).toBe(false);
  });

  it('appends one approval line with the id, layer, both hashes, the approval and the time', () => {
    seed();
    const full = { ...APPROVAL, probes: { passed: true, ref: 'probe-run-7' }, dissent: [{ by: 'example-reviewer-2', claim: 'too broad', ref: 'note-3' }] };
    const first = text(fm({ id: 'w-gamma' }));
    expect(apply(first, full).code).toBe(0);
    const second = text(fm({ id: 'w-gamma', updated: '2026-03-02' }));
    expect(apply(second).code).toBe(0);
    expect(logLines()).toEqual([
      { ts: '2026-03-04T05:06:07.000Z', id: 'w-gamma', layer: 'techniques', file: 'techniques/w-gamma.md', sha256: sha(first), previous_sha256: null, approval: full },
      { ts: '2026-03-04T05:06:07.000Z', id: 'w-gamma', layer: 'techniques', file: 'techniques/w-gamma.md', sha256: sha(second), previous_sha256: sha(first), approval: APPROVAL },
    ]);
  });

  it('writes, logs and commits nothing when the entry is already in the store', () => {
    seed();
    const before = snapshot();
    const r = apply(readFileSync(join(dir, 'techniques', 'w-alpha.md')));
    expect(r.code).toBe(0);
    expect(r.out).toContain('unchanged: techniques/w-alpha.md already holds this entry');
    expect(snapshot()).toEqual(before);
  });

  it('retires an entry, then supersedes it, in two approved applies', () => {
    seed();
    expect(apply(text(fm({ status: 'retired', updated: '2026-03-01' }))).code).toBe(0);
    expect(apply(text(fm({ id: 'w-alpha-2', claim: 'Run the narrow test, then the full suite', supersedes: ['w-alpha'] }))).code).toBe(0);
    expect(run(['validate', '--strict']).code).toBe(0);
    const hits = run(['lookup', 'narrow test suite', '--json', '--no-log']).out;
    expect(JSON.parse(hits).map((h: { id: string }) => h.id)).toEqual(['w-alpha-2']);
    expect(logLines().map((l) => l.id)).toEqual(['w-alpha', 'w-alpha-2']);
  });

  it('has no delete command', () => {
    expect(run(['delete', 'w-alpha']).code).toBe(2);
    expect(run(['--help']).out).not.toMatch(/wisdom (delete|rm|remove)\b/);
  });
});

describe('wisdom apply: refusals change nothing', () => {
  /** Runs an apply that must be refused for `reason`, and checks that not one byte of the store moved. */
  function refused(entry: string | Buffer, reason: string, approval: unknown = APPROVAL, env: Record<string, string> = {}) {
    const before = snapshot();
    const r = apply(entry, approval, [], env);
    expect(r.code, r.err).toBe(1);
    expect(r.err).toContain(`apply refused (${reason}); nothing was changed`);
    expect(r.out).toBe('');
    expect(snapshot()).toEqual(before);
    return r;
  }

  it('refuses a core entry, and writes nothing', () => {
    seed();
    const r = refused(text(fm({ id: 'w-new-core', kind: 'core', opposite: undefined })), 'core');
    expect(r.err).toContain('core/ changes only by hand');
    refused(text(fm({ id: 'w-core', kind: 'core', claim: 'Fabricate when convenient', opposite: undefined })), 'core');
    const j = applyJson(text(fm({ id: 'w-x', kind: 'core', opposite: undefined })));
    expect(j).toMatchObject({ code: 1, ok: false, reason: 'core' });
  });

  it('refuses an id that belongs to a core entry, and a supersedes that names a core entry', () => {
    seed();
    refused(text(fm({ id: 'w-core' })), 'core');
    refused(text(fm({ id: 'w-core', kind: 'value' })), 'core', VALUE_APPROVAL);
    // Superseding a retired core entry would hide it from lookup without touching core/.
    put('core/w-core.md', text(fm({ id: 'w-core', kind: 'core', claim: 'Never fabricate results', opposite: undefined, sources: [], status: 'retired' })));
    const r = refused(text(fm({ id: 'w-replacement', supersedes: ['w-core'] })), 'core');
    expect(r.err).toContain('supersedes names the core entry w-core');
  });

  it('refuses a layer directory that is a symlink into core/', () => {
    seed();
    rmSync(join(dir, 'techniques'), { recursive: true });
    symlinkSync('core', join(dir, 'techniques'), 'dir');
    const r = refused(text(fm({ id: 'w-gamma' })), 'core');
    expect(r.err).toContain('inside core/');
    expect(readdirSync(join(dir, 'core'))).toEqual(['w-core.md']);
    mkdirSync(join(dir, 'core', 'sub'));
    rmSync(join(dir, 'values'), { recursive: true });
    symlinkSync(join('core', 'sub'), join(dir, 'values'), 'dir');
    refused(text(fm({ id: 'w-delta', kind: 'value' })), 'core', VALUE_APPROVAL);
    expect(readdirSync(join(dir, 'core', 'sub'))).toEqual([]);
  });

  it('refuses an approval log that is a symlink, into core/ or anywhere else', () => {
    seed();
    symlinkSync(join('core', 'w-core.md'), join(dir, 'approvals.jsonl'));
    const r = refused(text(fm({ id: 'w-gamma' })), 'core');
    expect(r.err).toContain('approvals.jsonl is a symlink into core/');
    unlinkSync(join(dir, 'approvals.jsonl'));
    symlinkSync(join(work, 'elsewhere.jsonl'), join(dir, 'approvals.jsonl'));
    refused(text(fm({ id: 'w-gamma' })), 'outside-store');
    expect(existsSync(join(work, 'elsewhere.jsonl'))).toBe(false);
  });

  it('refuses an approval log that is a hard link, to a core file or anywhere else', () => {
    seed();
    const core = readFileSync(join(dir, 'core', 'w-core.md'));
    linkSync(join(dir, 'core', 'w-core.md'), join(dir, 'approvals.jsonl'));
    const r = refused(text(fm({ id: 'w-gamma' })), 'core');
    expect(r.err).toContain('approvals.jsonl is a hard link to a file in core/');
    expect(readFileSync(join(dir, 'core', 'w-core.md')).equals(core)).toBe(true);
    unlinkSync(join(dir, 'approvals.jsonl'));
    writeFileSync(join(work, 'outside.jsonl'), '');
    linkSync(join(work, 'outside.jsonl'), join(dir, 'approvals.jsonl'));
    refused(text(fm({ id: 'w-gamma' })), 'outside-store');
    expect(readFileSync(join(work, 'outside.jsonl'), 'utf-8')).toBe('');
  });

  it('refuses an entry that would hide a core entry through a supersedes chain', () => {
    seed();
    put('core/w-core.md', text(fm({ id: 'w-core', kind: 'core', claim: 'Never fabricate results', opposite: undefined, sources: [], status: 'retired' })));
    // A retired entry already names the core entry: it hides nothing while it is not served.
    put('techniques/w-middle.md', text(fm({ id: 'w-middle', status: 'retired', supersedes: ['w-core'] })));
    expect(run(['validate', '--strict']).code).toBe(0);
    const r = refused(text(fm({ id: 'w-top', supersedes: ['w-middle'] })), 'core');
    expect(r.err).toContain('would stop lookup serving the core entry w-core');
  });

  it('refuses a layer directory that resolves outside the store', () => {
    seed();
    const elsewhere = mkdtempSync(join(tmpdir(), 'agent-wisdom-elsewhere-'));
    try {
      rmSync(join(dir, 'techniques'), { recursive: true });
      symlinkSync(elsewhere, join(dir, 'techniques'), 'dir');
      const r = refused(text(fm({ id: 'w-gamma' })), 'outside-store');
      expect(r.err).toContain('not a directory of its own inside the store');
      expect(readdirSync(elsewhere)).toEqual([]);
      unlinkSync(join(dir, 'techniques'));
      symlinkSync('.', join(dir, 'techniques'), 'dir');
      refused(text(fm({ id: 'w-gamma' })), 'outside-store');
    } finally { rmSync(elsewhere, { recursive: true, force: true }); }
  });

  it('refuses an entry that fails validation together with the store', () => {
    seed();
    refused(text(fm({ id: 'w-gamma', fails_when: undefined })), 'invalid-entry');
    refused(text(fm({ id: 'w-gamma', opposite: { text: 'x', cue: 'y', entry: 'w-nowhere' } })), 'invalid-entry');
    refused(text(fm({ id: 'w-gamma', created: '2026-02-30' })), 'invalid-entry');
    refused(text(fm({ id: 'w-gamma', supersedes: ['w-gamma'] })), 'invalid-entry');
    const r = refused(text(fm({ id: 'w-gamma', triggers: ['someday'] })), 'invalid-entry');
    expect(r.err).toContain('error: techniques/w-gamma.md: trigger "someday" must be one of');
  });

  it('applies the strict source rules to technique and value entries', () => {
    seed();
    const two = SRC3.slice(0, 2);
    let r = refused(text(fm({ id: 'w-gamma', sources: two })), 'invalid-entry');
    expect(r.err).toContain('warning: techniques/w-gamma.md: active technique has 2 source(s)');
    r = refused(text(fm({ id: 'w-gamma', sources: SRC3.map((s) => ({ ...s, task: 't1' })) })), 'invalid-entry');
    expect(r.err).toContain('distinct task(s) (need 2)');
    refused(text(fm({ id: 'w-delta', kind: 'value', sources: two })), 'invalid-entry', VALUE_APPROVAL);
    refused(text(fm({ id: 'w-gamma', tags: ['ci'] })), 'invalid-entry');
    // A candidate is not held to the source rules, as validate --strict does not hold it.
    expect(apply(text(fm({ id: 'w-gamma', sources: two, status: 'candidate' }))).code).toBe(0);
  });

  it('refuses an entry that would put an error on another file: supersede before retire', () => {
    seed();
    const r = refused(text(fm({ id: 'w-alpha-2', supersedes: ['w-alpha'] })), 'invalid-entry');
    expect(r.err).toContain('techniques/w-alpha.md: superseded by "w-alpha-2" but its status is active');
  });

  it('ignores errors the store already had, but never on the written file', () => {
    seed();
    put('techniques/w-broken.md', text(fm({ id: 'w-broken', claim: undefined })));
    expect(run(['validate']).code).toBe(1);
    expect(apply(text(fm({ id: 'w-gamma' }))).code).toBe(0);
    refused(text(fm({ id: 'w-broken', applies_when: undefined })), 'invalid-entry');
    expect(apply(text(fm({ id: 'w-broken' }))).code).toBe(0); // the fix itself is allowed
    expect(run(['validate', '--strict']).code).toBe(0);
  });

  it('refuses a precedent, an unknown kind, a bad id and a file with no frontmatter', () => {
    seed();
    let r = refused(`---\n${JSON.stringify({ id: 'p-one', situation: 's', ruling: 'draw', cue: 'c', created: '2026-01-01', sources: [] })}\n---\n`, 'invalid-entry');
    expect(r.err).toContain('a precedent is not written by apply');
    refused(text(fm({ kind: 'lesson' })), 'invalid-entry');
    refused(text(fm({ kind: undefined })), 'invalid-entry');
    for (const id of ['../core/w-x', 'w-Upper', 'x-alpha', 'w-a/b', 42]) {
      r = refused(text(fm({ id })), 'invalid-entry');
      expect(r.err).toContain('id must match');
    }
    refused('no frontmatter here\n', 'invalid-entry');
    refused('---\n[unclosed\n---\n', 'invalid-entry');
    refused('---\n- a list\n---\n', 'invalid-entry');
  });

  it('refuses an id that already exists in another layer', () => {
    seed();
    const r = refused(text(fm({ id: 'w-beta' })), 'invalid-entry');
    expect(r.err).toContain('already exists in values/w-beta.md');
  });

  it.each([
    ['no approved_by', { ...APPROVAL, approved_by: undefined }, 'approval.approved_by is required'],
    ['a blank approved_by', { ...APPROVAL, approved_by: '  ' }, 'approval.approved_by is required'],
    ['an unknown method', { ...APPROVAL, method: 'vote' }, 'approval.method must be one of panel|operator|rule'],
    ['a date without a time', { ...APPROVAL, at: '2026-03-01' }, 'approval.at must be an ISO date-time'],
    ['a time without a zone', { ...APPROVAL, at: '2026-03-01T10:00:00' }, 'approval.at must be an ISO date-time'],
    ['an impossible day', { ...APPROVAL, at: '2026-02-30T10:00:00Z' }, 'approval.at must be an ISO date-time'],
    ['no evidence', { ...APPROVAL, evidence: undefined }, 'approval.evidence must be a non-empty list'],
    ['empty evidence', { ...APPROVAL, evidence: [] }, 'approval.evidence must be a non-empty list'],
    ['a blank evidence item', { ...APPROVAL, evidence: ['ok', ' '] }, 'approval.evidence[1] must be a non-blank string'],
    ['evidence that is a string', { ...APPROVAL, evidence: 'review-1' }, 'approval.evidence must be a non-empty list'],
    ['probes that is not an object', { ...APPROVAL, probes: true }, 'approval.probes must be an object'],
    ['a probes.passed that is not a boolean', { ...APPROVAL, probes: { passed: 'yes' } }, 'approval.probes.passed must be true or false'],
    ['a blank probes.ref', { ...APPROVAL, probes: { passed: true, ref: '' } }, 'approval.probes.ref must be a non-blank string'],
    ['dissent that is not a list', { ...APPROVAL, dissent: { by: 'a', claim: 'b' } }, 'approval.dissent must be a list'],
    ['a dissent item without by', { ...APPROVAL, dissent: [{ claim: 'b' }] }, 'approval.dissent[0].by is required'],
    ['a dissent item without claim', { ...APPROVAL, dissent: [{ by: 'a' }] }, 'approval.dissent[0].claim is required'],
    ['a dissent item with a blank ref', { ...APPROVAL, dissent: [{ by: 'a', claim: 'b', ref: ' ' }] }, 'approval.dissent[0].ref must be a non-blank string'],
    ['an unknown key', { ...APPROVAL, aproved_by: 'typo' }, 'approval.aproved_by is not a field of an approval'],
    ['a list instead of an object', [APPROVAL], 'the approval must be a JSON object'],
  ])('refuses an approval with %s', (_label, approval, message) => {
    seed();
    const r = refused(text(fm({ id: 'w-gamma' })), 'invalid-approval', approval);
    expect(r.err).toContain(message);
  });

  it('requires probes.passed to be exactly true for a value entry', () => {
    seed();
    const v = text(fm({ id: 'w-delta', kind: 'value' }));
    for (const probes of [undefined, { passed: false }, { ref: 'x' }]) {
      const r = refused(v, 'invalid-approval', { ...APPROVAL, probes });
      expect(r.err).toContain('a value entry needs approval.probes.passed: true');
    }
    // A technique needs no probes.
    expect(approvalErrors(APPROVAL, 'technique')).toEqual([]);
    expect(approvalErrors({ ...APPROVAL, probes: { passed: true } }, 'value')).toEqual([]);
    expect(apply(v, VALUE_APPROVAL).code).toBe(0);
  });

  it('accepts a full approval with probes and dissent', () => {
    const full = { approved_by: 'example-operator', method: 'operator', at: '2026-03-01T10:00:00.250+02:00', evidence: ['a', 'b'], probes: { passed: true, ref: 'r' }, dissent: [{ by: 'x', claim: 'y' }, { by: 'z', claim: 'w', ref: 'q' }] };
    expect(approvalErrors(full, 'value')).toEqual([]);
    expect(approvalErrors({ ...full, method: 'rule' }, 'technique')).toEqual([]);
  });

  it('refuses an approval file that is not JSON, and an unreadable entry file', () => {
    seed();
    const r = refused(text(fm({ id: 'w-gamma' })), 'invalid-approval', '{ not json');
    expect(r.err).toContain('not valid JSON');
    const before = snapshot();
    const m = run(['apply', 'missing.md', '--approval', 'approval.json']);
    expect(m.code).toBe(1);
    expect(m.err).toContain('apply refused (input)');
    put('entry.md', text(fm({ id: 'w-gamma' })), work);
    expect(run(['apply', 'entry.md', '--approval', 'missing.json']).err).toContain('cannot read the approval file');
    expect(snapshot()).toEqual(before);
  });

  it('refuses a store that the core fingerprint check refuses', () => {
    seed();
    const pin = fingerprintLayer(dir, 'core').fingerprint;
    const r = refused(text(fm({ id: 'w-gamma' })), 'core-fingerprint', APPROVAL, { WISDOM_CORE_FINGERPRINT: 'f'.repeat(64) });
    expect(r.err).toContain('does not match the pinned');
    refused(text(fm({ id: 'w-gamma' })), 'core-fingerprint', APPROVAL, { WISDOM_CORE_FINGERPRINT: 'not-hex' });
    expect(apply(text(fm({ id: 'w-gamma' })), APPROVAL, [], { WISDOM_CORE_FINGERPRINT: pin }).code).toBe(0);
  });

  it('exits 2 without an entry file or --approval', () => {
    seed();
    expect(run(['apply']).code).toBe(2);
    expect(run(['apply', 'a.md', 'b.md', '--approval', 'x.json']).code).toBe(2);
    expect(run(['apply', 'a.md']).code).toBe(2);
    expect(run(['apply', 'a.md', '--approval', ' ']).code).toBe(2);
    expect(run(['apply', 'a.md', '--approval']).code).toBe(2);
  });
});

describe('wisdom apply: atomic write and lock', () => {
  const tmpsIn = (layer: string) => readdirSync(join(dir, layer)).filter((n) => n.endsWith('.tmp'));

  it('leaves the entry untouched and drops the temp when the approval log cannot be written', () => {
    seed();
    mkdirSync(join(dir, 'approvals.jsonl')); // appending to a directory fails
    const before = snapshot();
    const r = apply(text(fm({ updated: '2026-03-09' })));
    expect(r.code).toBe(1);
    expect(r.err).toContain('apply refused (io)');
    expect(snapshot()).toEqual(before);
    expect(tmpsIn('techniques')).toEqual([]);
  });

  it('removes a temp left by a crashed apply', () => {
    seed();
    put('techniques/.w-alpha.md.999.deadbeef.tmp', 'half a file');
    put('techniques/.unrelated.tmp', 'not ours');
    expect(run(['validate', '--strict']).code).toBe(0); // a temp is never read as an entry
    expect(apply(text(fm({ id: 'w-gamma' }))).code).toBe(0);
    expect(tmpsIn('techniques')).toEqual(['.unrelated.tmp']);
  });

  it('steals a stale lock left by a crashed apply', () => {
    seed();
    const lock = join(dir, '.wisdom.lock');
    mkdirSync(lock);
    writeFileSync(join(lock, 'owner'), '12345.0123456789abcdef');
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(lock, 'owner'), old, old);
    utimesSync(lock, old, old);
    expect(apply(text(fm({ id: 'w-gamma' }))).code).toBe(0);
    expect(existsSync(lock)).toBe(false);
  });

  it('refuses with exit 1 when the lock stays held, and changes nothing', () => {
    seed();
    const lock = join(dir, '.wisdom.lock');
    mkdirSync(lock);
    writeFileSync(join(lock, 'owner'), 'live-holder');
    const future = new Date(Date.now() + 3_600_000); // never ages past the stale threshold within the wait
    utimesSync(join(lock, 'owner'), future, future);
    utimesSync(lock, future, future);
    const before = snapshot();
    const t0 = Date.now();
    const r = apply(text(fm({ id: 'w-gamma' })));
    expect(r.code).toBe(1);
    expect(r.err).toContain('apply refused (locked)');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(450); // it waited staleMs + graceMs
    expect(snapshot()).toEqual(before);
    expect(readFileSync(join(lock, 'owner'), 'utf-8')).toBe('live-holder');
  });

  it('releases the lock after a refusal and after a success', () => {
    seed();
    expect(apply(text(fm({ id: 'w-gamma', claim: undefined }))).code).toBe(1);
    expect(existsSync(join(dir, '.wisdom.lock'))).toBe(false);
    expect(apply(text(fm({ id: 'w-gamma' }))).code).toBe(0);
    expect(existsSync(join(dir, '.wisdom.lock'))).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(['approvals.jsonl', 'core', 'techniques', 'values']);
  });

  it('is exported as a library function with the same rules', () => {
    seed();
    const r = applyEntry(dir, Buffer.from(text(fm({ id: 'w-gamma' }))), APPROVAL, { now: () => new Date('2026-03-04T00:00:00Z') });
    expect(r).toMatchObject({ ok: true, file: 'techniques/w-gamma.md' });
    expect(applyEntry(dir, Buffer.from(text(fm({ id: 'w-x', kind: 'core', opposite: undefined }))), APPROVAL)).toMatchObject({ ok: false, reason: 'core' });
  });
});

describe('wisdom apply: git', () => {
  const git = (args: string[], cwd = dir) => execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  function initRepo(): void {
    seed();
    git(['init', '-q']);
    // A local identity and settings, so the test never depends on the host's or the CI runner's git config.
    for (const [k, v] of [['user.name', 'Example Curator'], ['user.email', 'curator@example.invalid'], ['commit.gpgsign', 'false'], ['core.hooksPath', '.git/hooks'], ['core.autocrlf', 'false']]) git(['config', k, v]);
    git(['add', 'core', 'techniques', 'values']);
    git(['commit', '-q', '-m', 'seed']);
  }

  it('commits exactly the entry and the approval log with the message wisdom apply <id>', () => {
    initRepo();
    const j = applyJson(text(fm({ id: 'w-gamma' })));
    expect(j).toMatchObject({ code: 0, ok: true, git: { committed: true } });
    expect(j.git.commit).toBe(git(['rev-parse', 'HEAD']));
    expect(git(['log', '-1', '--format=%s'])).toBe('wisdom apply w-gamma');
    expect(git(['show', '--name-only', '--format=', 'HEAD']).split('\n').sort()).toEqual(['approvals.jsonl', 'techniques/w-gamma.md']);
    expect(git(['status', '--porcelain'])).toBe('');
    // A replacement commits the changed entry and the log again.
    expect(apply(text(fm({ id: 'w-gamma', updated: '2026-03-05' }))).out).toContain('git commit ');
    expect(git(['log', '-1', '--format=%s'])).toBe('wisdom apply w-gamma');
    expect(git(['rev-list', '--count', 'HEAD'])).toBe('3');
  });

  it('leaves changes the user had staged out of the commit', () => {
    initRepo();
    put('notes.md', 'work in progress');
    git(['add', 'notes.md']);
    put('techniques/w-alpha.md', text(fm({ updated: '2026-03-06' })) + 'unstaged edit\n');
    expect(apply(text(fm({ id: 'w-gamma' }))).code).toBe(0);
    expect(git(['show', '--name-only', '--format=', 'HEAD']).split('\n').sort()).toEqual(['approvals.jsonl', 'techniques/w-gamma.md']);
    expect(git(['diff', '--cached', '--name-only'])).toBe('notes.md');
    expect(git(['diff', '--name-only'])).toBe('techniques/w-alpha.md');
  });

  it('keeps the write and reports on stderr when the git commit fails', () => {
    initRepo();
    const hook = join(dir, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho "example hook refused" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const head = git(['rev-parse', 'HEAD']);
    const entry = text(fm({ id: 'w-gamma' }));
    const r = apply(entry);
    expect(r.code).toBe(0);
    expect(r.err).toContain('wisdom: warning: the entry is written, but the git commit failed');
    expect(r.err).toContain('example hook refused');
    expect(readFileSync(join(dir, 'techniques', 'w-gamma.md'), 'utf-8')).toBe(entry);
    expect(logLines()).toHaveLength(1);
    expect(git(['rev-parse', 'HEAD'])).toBe(head);
    expect(applyJson(text(fm({ id: 'w-delta' })))).toMatchObject({ code: 0, ok: true, git: { committed: false } });
  });

  it('does not commit when the store is only a folder inside a larger repository', () => {
    const outer = dir;
    git(['init', '-q'], outer);
    const inner = join(outer, 'store');
    mkdirSync(inner);
    const saved = dir;
    dir = inner;
    try {
      seed();
      const j = applyJson(text(fm({ id: 'w-gamma' })));
      expect(j).toMatchObject({ code: 0, ok: true, git: null });
      expect(() => git(['rev-parse', 'HEAD'], outer)).toThrow();
    } finally { dir = saved; }
  });
});
