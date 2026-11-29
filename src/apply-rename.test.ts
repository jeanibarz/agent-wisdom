// The last step of an apply is the atomic rename of the temp over the entry. A
// real filesystem rarely fails there, so this file replaces renameSync with one
// that fails on demand, and checks that the approval line appended just before
// is rolled back: never a log line for a write that did not happen.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const failing = vi.hoisted(() => ({
  rename: false, ftruncate: false, truncateByPath: 0,
  before: null as null | (() => void), beforeUndoOpen: null as null | (() => void),
  appendFds: new Set<number>(), undoFds: new Set<number>(), realRename: null as null | ((a: string, b: string) => void),
}));
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  failing.realRename = real.renameSync;
  const renameSync = (from: string, to: string) => {
    if (failing.rename) failing.before?.();
    if (failing.rename) throw Object.assign(new Error('EIO: simulated rename failure'), { code: 'EIO' });
    return real.renameSync(from, to);
  };
  // Record the append handles; with `ftruncate` on, they cannot be truncated, as Windows gives for O_APPEND.
  const openSync = ((path: string, flags?: number, ...rest: unknown[]) => {
    const isLog = String(path).endsWith('approvals.jsonl');
    const append = typeof flags === 'number' && (flags & real.constants.O_APPEND) !== 0;
    if (isLog && !append && typeof flags === 'number') { const hook = failing.beforeUndoOpen; failing.beforeUndoOpen = null; hook?.(); }
    const fd = (real.openSync as (...a: unknown[]) => number)(path, flags, ...rest);
    if (isLog && append) failing.appendFds.add(fd);
    if (isLog && !append) failing.undoFds.add(fd); // the second (rollback) handle: it must be closed again

    return fd;
  }) as typeof real.openSync;
  const ftruncateSync = (fd: number, len?: number) => {
    if (failing.ftruncate && failing.appendFds.has(fd)) throw Object.assign(new Error('EPERM: simulated append-only handle'), { code: 'EPERM' });
    return real.ftruncateSync(fd, len);
  };
  // Nothing may be truncated by path: count any call.
  const truncateSync = (...a: Parameters<typeof real.truncateSync>) => { failing.truncateByPath++; return real.truncateSync(...a); };
  const closeSync = ((fd: number) => { failing.undoFds.delete(fd); return real.closeSync(fd); }) as typeof real.closeSync;
  return { ...real, renameSync, ftruncateSync, openSync, truncateSync, closeSync };
});

import { applyEntry } from './wisdom.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-wisdom-rename-')); failing.rename = false; failing.ftruncate = false; failing.truncateByPath = 0; failing.before = null; failing.beforeUndoOpen = null; failing.appendFds.clear(); failing.undoFds.clear(); });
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

  it('closes the rollback handle after a successful apply, a failed rename and a refused second handle', () => {
    mkdirSync(join(dir, 'techniques'));
    expect(applyEntry(dir, entry('w-alpha'), APPROVAL)).toMatchObject({ ok: true });
    expect(failing.undoFds.size).toBe(0);
    failing.rename = true;
    expect(applyEntry(dir, entry('w-alpha', '2026-02-02'), APPROVAL)).toMatchObject({ ok: false, reason: 'io' });
    expect(failing.undoFds.size).toBe(0);
    failing.rename = false;
    failing.beforeUndoOpen = () => { // the second handle opens on a file that is not the first one's: refused, and closed
      failing.realRename!(join(dir, 'approvals.jsonl'), join(dir, 'moved.jsonl'));
      writeFileSync(join(dir, 'approvals.jsonl'), 'another file\n');
    };
    expect(applyEntry(dir, entry('w-alpha', '2026-03-02'), APPROVAL)).toMatchObject({ ok: false, reason: 'io' });
    expect(failing.undoFds.size).toBe(0);
  });

  it('rolls back through the open log file, not through whatever the path names by then', () => {
    mkdirSync(join(dir, 'techniques'));
    expect(applyEntry(dir, entry('w-alpha'), APPROVAL)).toMatchObject({ ok: true });
    const log = readFileSync(join(dir, 'approvals.jsonl'));
    failing.rename = true;
    // Between the append and the failed rename, the log's path is moved away and another file put in its place.
    failing.before = () => {
      failing.realRename!(join(dir, 'approvals.jsonl'), join(dir, 'moved.jsonl'));
      writeFileSync(join(dir, 'approvals.jsonl'), 'another file\n');
    };
    expect(applyEntry(dir, entry('w-alpha', '2026-02-02'), APPROVAL)).toMatchObject({ ok: false, reason: 'io' });
    expect(readFileSync(join(dir, 'moved.jsonl')).equals(log)).toBe(true); // the file that got the line lost it again
    expect(readFileSync(join(dir, 'approvals.jsonl'), 'utf-8')).toBe('another file\n'); // the new file was not touched
  });

  it('rolls the approval line back through a second handle when the append handle cannot be truncated', () => {
    mkdirSync(join(dir, 'techniques'));
    expect(applyEntry(dir, entry('w-alpha'), APPROVAL)).toMatchObject({ ok: true });
    const log = readFileSync(join(dir, 'approvals.jsonl'));
    failing.rename = true;
    failing.ftruncate = true;
    expect(applyEntry(dir, entry('w-alpha', '2026-02-02'), APPROVAL)).toMatchObject({ ok: false, reason: 'io' });
    expect(readFileSync(join(dir, 'approvals.jsonl')).equals(log)).toBe(true);
    expect(failing.truncateByPath).toBe(0);
  });

  it('refuses the apply, writing nothing, when the second handle is not the log the first one opened', () => {
    mkdirSync(join(dir, 'techniques'));
    expect(applyEntry(dir, entry('w-alpha'), APPROVAL)).toMatchObject({ ok: true });
    const log = readFileSync(join(dir, 'approvals.jsonl'));
    const file = readFileSync(join(dir, 'techniques', 'w-alpha.md'));
    // Between the two opens, the log's path is moved away and another file put in its place.
    failing.beforeUndoOpen = () => {
      failing.realRename!(join(dir, 'approvals.jsonl'), join(dir, 'moved.jsonl'));
      writeFileSync(join(dir, 'approvals.jsonl'), 'another file\n');
    };
    expect(applyEntry(dir, entry('w-alpha', '2026-02-02'), APPROVAL)).toMatchObject({ ok: false, reason: 'io' });
    expect(readFileSync(join(dir, 'moved.jsonl')).equals(log)).toBe(true); // nothing was appended to the first file
    expect(readFileSync(join(dir, 'approvals.jsonl'), 'utf-8')).toBe('another file\n');
    expect(readFileSync(join(dir, 'techniques', 'w-alpha.md')).equals(file)).toBe(true);
  });

  it('never truncates a file that replaced the log, when the append handle cannot be truncated', () => {
    mkdirSync(join(dir, 'techniques'));
    expect(applyEntry(dir, entry('w-alpha'), APPROVAL)).toMatchObject({ ok: true });
    failing.rename = true;
    failing.ftruncate = true;
    failing.before = () => {
      failing.realRename!(join(dir, 'approvals.jsonl'), join(dir, 'moved.jsonl'));
      writeFileSync(join(dir, 'approvals.jsonl'), 'another file\n');
    };
    expect(applyEntry(dir, entry('w-alpha', '2026-02-02'), APPROVAL)).toMatchObject({ ok: false, reason: 'io' });
    expect(readFileSync(join(dir, 'approvals.jsonl'), 'utf-8')).toBe('another file\n');
    expect(failing.truncateByPath).toBe(0);
  });

  it('deletes an approval log it created only while the path still names it', () => {
    mkdirSync(join(dir, 'techniques'));
    failing.rename = true;
    failing.before = () => {
      failing.realRename!(join(dir, 'approvals.jsonl'), join(dir, 'moved.jsonl'));
      writeFileSync(join(dir, 'approvals.jsonl'), 'another file\n');
    };
    expect(applyEntry(dir, entry('w-alpha'), APPROVAL)).toMatchObject({ ok: false, reason: 'io' });
    expect(readFileSync(join(dir, 'moved.jsonl'), 'utf-8')).toBe(''); // the created log lost its line
    expect(readFileSync(join(dir, 'approvals.jsonl'), 'utf-8')).toBe('another file\n'); // the other file was not deleted
  });

  it('removes an approval log it created when the first write fails', () => {
    writeFileSync(join(dir, 'README'), 'a store with no layer yet');
    failing.rename = true;
    expect(applyEntry(dir, entry('w-alpha'), APPROVAL)).toMatchObject({ ok: false, reason: 'io' });
    expect(existsSync(join(dir, 'approvals.jsonl'))).toBe(false);
    expect(readdirSync(join(dir, 'techniques'))).toEqual([]);
  });
});
