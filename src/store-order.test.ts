// The order a filesystem returns directory entries in is not under our control
// (on many hosts readdir happens to return sorted names, which hides a missing
// sort). So this file replaces readdirSync with one that returns names in
// reverse order, and checks that the store still reads them sorted.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  const readdirSync = (path: string) => real.readdirSync(path).slice().sort().reverse();
  return { ...real, readdirSync };
});

import { loadStore } from './wisdom.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-wisdom-order-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('store read order', () => {
  it('reads the files of a layer in sorted filename order even when the filesystem returns them reversed', () => {
    mkdirSync(join(dir, 'techniques'));
    for (const n of ['w-b', 'w-c', 'w-a']) {
      writeFileSync(join(dir, 'techniques', `${n}.md`), `---\nid: ${n}\n---\n`);
    }
    expect(loadStore(dir).entries.map((e) => e.id)).toEqual(['w-a', 'w-b', 'w-c']);
  });
});
