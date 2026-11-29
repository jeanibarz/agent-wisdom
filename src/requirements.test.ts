// Keeps docs/requirements.md honest: every test title it cites as proof exists
// in the named test file, requirement ids are unique, every FR cites a proof,
// and every in-page link points at an anchor that exists.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const doc = readFileSync(join(root, 'docs', 'requirements.md'), 'utf-8');
const src = (file: string) => readFileSync(join(root, 'src', file), 'utf-8');

/** The titles of the tests in a file: `it('…'`, `test('…'`, `describe('…'` and `it.each(…)('…', (`. */
function titles(file: string): Set<string> {
  const out = new Set<string>();
  const re = /(?:\b(?:it|test|describe)|\))\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1\s*,/g;
  for (let m = re.exec(src(file)); m; m = re.exec(src(file))) out.add(m[2].replace(/\\(['"`])/g, '$1'));
  // Row labels of the validate table: `['label', 'layer', ...]`, cited as "reports %s" rows.
  for (const m of src(file).matchAll(/^\s*\['([^']+)', '(?:techniques|values|precedents)',/gm)) out.add(m[1]);
  return out;
}

/** The requirement blocks: from each `**ID (Priority).**` marker to the next anchor or heading. */
function blocks(): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = [];
  const re = /\*\*((?:FR|NFR)-[A-Z]+-\d{3}) \((?:Must|Should|Could|Won't)\)\.\*\*([\s\S]*?)(?=\n<a id=|\n#{2,3} |\n---|$)/g;
  for (let m = re.exec(doc); m; m = re.exec(doc)) out.push({ id: m[1], text: m[2] });
  return out;
}

describe('docs/requirements.md', () => {
  it('every test title cited in the requirements exists in the named test file', () => {
    const missing: string[] = [];
    let cited = 0;
    for (const { id, text } of blocks()) {
      const proof = /\*Proven by:\*([\s\S]*)$/.exec(text)?.[1];
      if (!proof) continue;
      const parts = proof.split(/`([\w.-]+\.test\.ts)`/); // [before, file, after, file, after...]
      for (let i = 1; i < parts.length; i += 2) {
        const file = parts[i];
        const known = titles(file);
        for (const t of parts[i + 1].matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
          const title = t[1].replace(/\\"/g, '"');
          cited++;
          if (!known.has(title)) missing.push(`${id}: ${file} has no test titled "${title}"`);
        }
      }
    }
    expect(cited).toBeGreaterThan(40);
    expect(missing).toEqual([]);
  });

  it('gives every FR a proof, and every requirement id exactly once', () => {
    const all = blocks();
    const ids = all.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(40);
    for (const b of all.filter((x) => x.id.startsWith('FR-'))) expect(b.text, b.id).toContain('*Proven by:*');
  });

  it('has an anchor for every requirement, design principle and non-goal it defines', () => {
    const anchors = new Set([...doc.matchAll(/<a id="([^"]+)"><\/a>/g)].map((m) => m[1]));
    for (const { id } of blocks()) expect(anchors.has(id.toLowerCase()), id).toBe(true);
    for (let n = 1; n <= 10; n++) expect(anchors.has(`dp-${n}`), `DP-${n}`).toBe(true);
    for (let n = 1; n <= 9; n++) expect(anchors.has(`ng-00${n}`), `NG-00${n}`).toBe(true);
  });

  it('resolves every in-page link', () => {
    const anchors = new Set([...doc.matchAll(/<a id="([^"]+)"><\/a>/g)].map((m) => m[1]));
    for (const h of doc.matchAll(/^#{1,3} (.+)$/gm)) {
      anchors.add(h[1].toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-'));
    }
    const dead = [...doc.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]).filter((a) => !anchors.has(a));
    expect(dead).toEqual([]);
  });

  it('names every command and flag that --help lists', () => {
    for (const w of ['wisdom validate', 'wisdom list', 'wisdom show', 'wisdom lookup', 'wisdom graph', '--around', '--hops', '--format', '--strict', '--no-log', '--point', '--limit', '--role', '--task', '--repo', 'WISDOM_DIR', 'WISDOM_TASK', 'WISDOM_REPO']) {
      expect(doc, w).toContain(w);
    }
  });
});
