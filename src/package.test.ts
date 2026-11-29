// Guards the package contract: one runtime dependency, what ships, and that the
// core stays free of any harness-specific name.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));

describe('package.json', () => {
  it('has exactly one runtime dependency, yaml, and no peer or optional dependencies', () => {
    expect(Object.keys(pkg.dependencies)).toEqual(['yaml']);
    expect(pkg.peerDependencies).toBeUndefined();
    expect(pkg.optionalDependencies).toBeUndefined();
    expect(pkg.devDependencies.yaml).toBeUndefined();
  });

  it('exposes the wisdom bin and the library entry point', () => {
    expect(pkg.name).toBe('agent-wisdom');
    expect(pkg.bin).toEqual({ wisdom: 'dist/cli.js' });
    expect(pkg.main).toBe('dist/wisdom.js');
    expect(pkg.types).toBe('dist/wisdom.d.ts');
    expect(pkg.exports['.']).toEqual({ types: './dist/wisdom.d.ts', default: './dist/wisdom.js' });
    expect(pkg.engines.node).toBe('>=18');
  });
});

// The harness whose name must not appear in the core. Spelled in two halves so
// that this file does not itself contain the word it forbids.
const HARNESS = new RegExp(['koo', 'kr'].join(''), 'i');

describe('source tree', () => {
  it('names no harness-specific variable or product anywhere in src/ (the core is harness-neutral)', () => {
    const offenders: string[] = [];
    for (const f of readdirSync(join(root, 'src'))) {
      if (HARNESS.test(readFileSync(join(root, 'src', f), 'utf-8'))) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });
});

describe('npm pack', () => {
  it('ships only dist, examples, README, CHANGELOG, LICENSE and package.json, with no tests or private data', () => {
    const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf-8', shell: process.platform === 'win32' /* npm is npm.cmd there, which cannot be spawned without a shell */ });
    expect(r.status).toBe(0);
    const files: string[] = JSON.parse(r.stdout)[0].files.map((f: { path: string }) => f.path);
    for (const f of files) expect(f, f).toMatch(/^(dist\/|examples\/|README\.md$|CHANGELOG\.md$|LICENSE$|package\.json$)/);
    for (const f of files) expect(f, f).not.toMatch(/\.test\.|lookups\.jsonl|\.map$/);
    for (const must of ['dist/cli.js', 'dist/wisdom.js', 'dist/wisdom.d.ts', 'examples/store/techniques/w-narrow-test-first.md', 'README.md', 'LICENSE']) {
      expect(files).toContain(must);
    }
  }, 60_000); // npm pack is slow on a cold Windows runner
});
