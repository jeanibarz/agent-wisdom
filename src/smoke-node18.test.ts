import { describe, test, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// The Node-18 runtime smoke runs the built CLI on the declared minimum engine
// and is wired into CI on that leg only. These tests run under Vitest (so on
// Node 20.12+) but exercise the same script CI runs on 18 and check the wiring.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'scripts', 'smoke-node18.mjs');
const read = (p: string) => readFileSync(join(root, p), 'utf-8');

describe('Node-18 runtime smoke', () => {
  test('the smoke script runs the built CLI and passes', () => {
    // `pretest` builds dist/ before the suite, so dist/cli.js exists here.
    const out = execFileSync(process.execPath, [script], { encoding: 'utf8' });
    expect(out).toContain('smoke-node18: PASS');
    for (const needle of ['--help', 'validate', 'list', 'show', 'lookup', 'graph', 'fingerprint', 'apply']) expect(out).toContain(needle);
  }, 30_000); // 21 CLI spawns: about 3.5 s alone, more on a loaded runner

  test('CI runs the smoke on the Node-18 leg only', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toMatch(/node scripts\/smoke-node18\.mjs/);
    const block = ci.slice(ci.indexOf('smoke-node18.mjs'));
    expect(block).toMatch(/if:\s*matrix\.node-version == 18/);
    expect(ci).toMatch(/npm test[\s\S]*?if:\s*matrix\.node-version != 18/);
  });

  test('the release workflow gates publish on a Node-18 smoke leg', () => {
    const rel = read('.github/workflows/release.yml');
    const publishAt = rel.indexOf('\n  publish:');
    const verify = rel.slice(rel.indexOf('\n  verify:'), publishAt);
    expect(verify).toMatch(/node-version:\s*\[[^\]]*\b18\b[^\]]*\]/);
    expect(verify).toMatch(/node scripts\/smoke-node18\.mjs\s*\n\s*if:\s*matrix\.node-version == 18/);
    const publish = rel.slice(publishAt);
    expect(publish).toMatch(/^\s+needs:\s*(verify|\[[^\]]*\bverify\b[^\]]*\])\s*$/m);
    expect(publish).toContain('npm publish');
  });

  test('CI and the release verify both run the full suite on a Windows leg', () => {
    for (const f of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
      const w = read(f);
      const matrix = w.slice(w.indexOf('matrix:'), w.indexOf('steps:'));
      expect(matrix, f).toMatch(/os:\s*\[ubuntu-latest, macos-latest\]/); // the eight Linux and macOS legs stay
      expect(matrix, f).toMatch(/node-version:\s*\[18, 20, 22, 24\]/);
      expect(matrix, f).toMatch(/include:\s*\n(\s*#.*\n)*\s*- os: windows-latest\s*\n\s*node-version: 22\b/);
      expect(w, f).toMatch(/npm test\s*\n\s*if:\s*matrix\.node-version != 18/); // a Node-22 leg runs the suite, not the smoke
    }
  });

  test('the smoke stays dependency-free (only node: builtins)', () => {
    const imports = [...read('scripts/smoke-node18.mjs').matchAll(/^import\s.*?from\s+'([^']+)'/gm)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(0);
    for (const spec of imports) expect(spec).toMatch(/^node:/);
  });
});
