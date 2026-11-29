// Windows has no O_NOFOLLOW, so there an open follows a symlink. This file runs
// the log appends with O_NOFOLLOW removed from the fs constants, as on Windows,
// and checks that a log that is a symlink is still never written through.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hooks = vi.hoisted(() => ({ linked: [] as string[], held: new Set<number>(), beforeOpen: null as null | ((path: string) => void), beforeSecondOpen: null as null | ((path: string) => void), opens: 0 }));
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  const { O_NOFOLLOW: _dropped, ...constants } = real.constants;
  // A hook just before each open, so a test can swap the path between the check and the open.
  const openSync = ((path: string, ...rest: unknown[]) => {
    if (String(path).endsWith('.jsonl')) {
      // The first open of a log runs `beforeOpen`; the next open of it (the rollback handle) runs `beforeSecondOpen`.
      const hook = hooks.opens++ === 0 ? hooks.beforeOpen : hooks.beforeSecondOpen;
      if (hook) { hooks.beforeOpen = null; hooks.beforeSecondOpen = null; hook(String(path)); }
    }
    const fd = (real.openSync as (...a: unknown[]) => number)(path, ...rest);
    if (String(path).endsWith('.tmp')) hooks.held.add(fd); // a temp name opened for a new log: it must be closed again
    return fd;
  }) as typeof real.openSync;
  const closeSync = ((fd: number) => { hooks.held.delete(fd); return real.closeSync(fd); }) as typeof real.closeSync;
  // A new log is published with a hard link (see openLog): the same swap hook runs just before it.
  const linkSync = ((existing: string, to: string) => {
    hooks.linked.push(String(to));
    const hook = hooks.beforeOpen;
    if (hook && String(to).endsWith('.jsonl')) { hooks.beforeOpen = null; hook(String(to)); }
    return real.linkSync(existing, to);
  }) as typeof real.linkSync;
  return { ...real, constants, openSync, linkSync, closeSync };
});

import { applyEntry, runWisdomCli } from './wisdom.js';
import { constants } from 'node:fs';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-wisdom-nofollow-')); hooks.beforeOpen = null; hooks.beforeSecondOpen = null; hooks.opens = 0; hooks.linked = []; hooks.held.clear(); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const SRC3 = [{ kind: 'lesson', ref: 'a', task: 't1' }, { kind: 'notebook', ref: 'b', task: 't2' }, { kind: 'correction', ref: 'c', task: 't3' }];
const fm = (over: Record<string, unknown> = {}) => ({
  id: 'w-alpha', kind: 'technique', claim: 'Run the narrow test before the full suite', applies_when: 'a change touches one module',
  fails_when: 'the change alters shared fixtures', opposite: { text: 'Run everything first', cue: 'shared fixtures changed' },
  triggers: ['commit'], tags: ['testing'], sources: SRC3, status: 'active', created: '2026-01-01', updated: '2026-01-02', ...over,
});
const text = (o: Record<string, unknown>) => `---\n${JSON.stringify(Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)))}\n---\n`;
const APPROVAL = { approved_by: 'example-panel', method: 'panel', at: '2026-03-01T10:00:00Z', evidence: ['example-review-1'] };
function seed(): void {
  for (const [layer, id, o] of [['core', 'w-core', fm({ id: 'w-core', kind: 'core', opposite: undefined, sources: [] })], ['techniques', 'w-alpha', fm()]] as const) {
    mkdirSync(join(dir, layer), { recursive: true });
    writeFileSync(join(dir, layer, `${id}.md`), text(o));
  }
}
function lookup(): { code: number; out: string; err: string } {
  let out = ''; let err = '';
  const code = runWisdomCli(['lookup', 'narrow test'], { env: { WISDOM_DIR: dir }, io: { out: (s) => { out += s + '\n'; }, err: (s) => { err += s + '\n'; } } });
  return { code, out, err };
}

describe('log appends on a platform without O_NOFOLLOW', () => {
  it('runs with O_NOFOLLOW missing from the fs constants', () => {
    expect(constants.O_NOFOLLOW).toBeUndefined();
  });

  it('still never writes the lookup log through a symlink, and still answers', () => {
    seed();
    const core = readFileSync(join(dir, 'core', 'w-core.md'));
    symlinkSync(join('core', 'w-core.md'), join(dir, 'lookups.jsonl'));
    const r = lookup();
    expect(r.code).toBe(0);
    expect(r.out).toContain('w-alpha');
    expect(r.err).toContain('the lookup was not logged');
    expect(readFileSync(join(dir, 'core', 'w-core.md')).equals(core)).toBe(true);
  });

  it('never creates a file through a dangling symlink into core/', () => {
    seed();
    symlinkSync(join('core', 'w-planted.md'), join(dir, 'lookups.jsonl'));
    const r = lookup();
    expect(r.code).toBe(0);
    expect(r.err).toContain('the lookup was not logged');
    expect(existsSync(join(dir, 'core', 'w-planted.md'))).toBe(false);
    expect(readdirSync(join(dir, 'core'))).toEqual(['w-core.md']);
  });

  it('refuses a log swapped for a symlink between the check and the open', () => {
    seed();
    writeFileSync(join(dir, 'lookups.jsonl'), '');
    const core = readFileSync(join(dir, 'core', 'w-core.md'));
    hooks.beforeOpen = (path) => { unlinkSync(path); symlinkSync(join('core', 'w-core.md'), path); };
    const r = lookup();
    expect(r.code).toBe(0);
    expect(r.err).toContain('the lookup was not logged');
    expect(readFileSync(join(dir, 'core', 'w-core.md')).equals(core)).toBe(true);
  });

  it('refuses a symlink that appears, between the check and the open, where no log existed', () => {
    seed();
    const core = readFileSync(join(dir, 'core', 'w-core.md'));
    hooks.beforeOpen = (path) => { symlinkSync(join('core', 'w-core.md'), path); };
    const r = lookup();
    expect(r.code).toBe(0);
    expect(r.err).toContain('the lookup was not logged');
    expect(hooks.held.size).toBe(0); // the temp's handle was closed although the publish failed
    expect(readFileSync(join(dir, 'core', 'w-core.md')).equals(core)).toBe(true);
  });

  it('never creates the target of a dangling symlink planted between the check and the open', () => {
    seed();
    hooks.beforeOpen = (path) => { symlinkSync(join('core', 'w-planted.md'), path); };
    const r = lookup();
    expect(r.code).toBe(0);
    expect(r.out).toContain('w-alpha');
    expect(existsSync(join(dir, 'core', 'w-planted.md'))).toBe(false);
    expect(readdirSync(join(dir, 'core'))).toEqual(['w-core.md']);
  });

  it('creates a new log by publishing a hard link, never by an exclusive create at its name, and leaves no temp name', () => {
    seed();
    expect(lookup().err).toBe('');
    expect(hooks.linked).toEqual([join(dir, 'lookups.jsonl')]);
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    expect(lstatSync(join(dir, 'lookups.jsonl')).nlink).toBe(1);
  });

  it('still writes a plain lookup log and approval log', () => {
    seed();
    expect(lookup().err).toBe('');
    expect(readFileSync(join(dir, 'lookups.jsonl'), 'utf-8').trim().split('\n')).toHaveLength(1);
    expect(applyEntry(dir, Buffer.from(text(fm({ id: 'w-gamma' }))), APPROVAL)).toMatchObject({ ok: true });
    expect(readFileSync(join(dir, 'approvals.jsonl'), 'utf-8').trim().split('\n')).toHaveLength(1);
  });

  it('refuses an apply whose log is swapped for a symlink between the append handle and the rollback handle', () => {
    seed();
    writeFileSync(join(dir, 'approvals.jsonl'), '');
    const core = readFileSync(join(dir, 'core', 'w-core.md'));
    hooks.beforeSecondOpen = (path) => { unlinkSync(path); symlinkSync(join('core', 'w-core.md'), path); };
    expect(applyEntry(dir, Buffer.from(text(fm({ id: 'w-gamma' }))), APPROVAL)).toMatchObject({ ok: false, reason: 'io' });
    expect(readFileSync(join(dir, 'core', 'w-core.md')).equals(core)).toBe(true);
    expect(existsSync(join(dir, 'techniques', 'w-gamma.md'))).toBe(false);
  });

  it('still refuses an approval log that is a symlink into core/', () => {
    seed();
    const core = readFileSync(join(dir, 'core', 'w-core.md'));
    symlinkSync(join('core', 'w-core.md'), join(dir, 'approvals.jsonl'));
    expect(applyEntry(dir, Buffer.from(text(fm({ id: 'w-gamma' }))), APPROVAL)).toMatchObject({ ok: false, reason: 'core' });
    expect(readFileSync(join(dir, 'core', 'w-core.md')).equals(core)).toBe(true);
  });
});
