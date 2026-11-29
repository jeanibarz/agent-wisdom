// The last step of an apply is the atomic rename of the temp over the entry. A
// real filesystem rarely fails there, so this file replaces renameSync with one
// that fails on demand, and checks that the approval line appended just before
// is rolled back: never a log line for a write that did not happen.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const failing = vi.hoisted(() => ({ rename: false }));
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  const renameSync = (from: string, to: string) => {
    if (failing.rename) throw Object.assign(new Error('EIO: simulated rename failure'), { code: 'EIO' });
    return real.renameSync(from, to);
  };
  return { ...real, renameSync };
});

import { applyEntry } from './wisdom.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-wisdom-rename-')); failing.rename = false; });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const entry = (id: string, updated = '2026-01-02') => Buffer.from(`---\n${JSON.stringify({
  id, kind: 'technique', claim: 'Run the narrow test before the full suite', applies_when: 'a change touches one module',
  fails_when: 'the change alters shared fixtures', opposite: { text: 'Run everything first', cue: 'shared fixtures changed' },
  triggers: ['commit'], tags: ['testing'], status: 'active', created: '2026-01-01', updated,
  sources: [{ kind: 'lesson', ref: 'a', task: 't1' }, { kind: 'notebook', ref: 'b', task: 't2' }, { kind: 'correction', ref: 'c', task: 't3' }],
})}\n---\n`);
const APPROVAL = { approved_by: 'example-panel', method: 'panel', at: '2026-03-01T10:00:00Z', evidence: ['example-review-1'] };

describe('wisdom apply: a failed rename', () => {
  it('rolls the approval line back when the final rename fails', () => {
    mkdirSync(join(dir, 'techniques'));
    expect(applyEntry(dir, entry('w-alpha'), APPROVAL)).toMatchObject({ ok: true });
    const log = readFileSync(join(dir, 'approvals.jsonl'));
    const file = readFileSync(join(dir, 'techniques', 'w-alpha.md'));
    failing.rename = true;
    const r = applyEntry(dir, entry('w-alpha', '2026-02-02'), APPROVAL);
    expect(r).toMatchObject({ ok: false, reason: 'io' });
    expect(r.ok === false && r.errors[0]).toContain('simulated rename failure');
    expect(readFileSync(join(dir, 'approvals.jsonl')).equals(log)).toBe(true);
    expect(readFileSync(join(dir, 'techniques', 'w-alpha.md')).equals(file)).toBe(true);
    expect(readdirSync(join(dir, 'techniques'))).toEqual(['w-alpha.md']);
    expect(existsSync(join(dir, '.wisdom.lock'))).toBe(false);
  });

  it('removes an approval log it created when the first write fails', () => {
    writeFileSync(join(dir, 'README'), 'a store with no layer yet');
    failing.rename = true;
    expect(applyEntry(dir, entry('w-alpha'), APPROVAL)).toMatchObject({ ok: false, reason: 'io' });
    expect(existsSync(join(dir, 'approvals.jsonl'))).toBe(false);
    expect(readdirSync(join(dir, 'techniques'))).toEqual([]);
  });
});
