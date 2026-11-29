// Tests for the typed links between entries (supersedes, promotes,
// distinguishes, dissent), the validate checks that read them, and the
// `wisdom graph` command (src/wisdom.ts). All fixtures are synthetic temp dirs.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildGraph, cycleGroups, loadStore, lookupEntries, mermaidText, renderMermaid, runWisdomCli } from './wisdom.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-wisdom-links-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const SRC3 = [
  { kind: 'lesson', ref: 'a', task: 't1' },
  { kind: 'notebook', ref: 'b', task: 't2' },
  { kind: 'correction', ref: 'c', task: 't3' },
];

function write(layer: string, id: string, fm: Record<string, unknown>, body = ''): void {
  mkdirSync(join(dir, layer), { recursive: true });
  writeFileSync(join(dir, layer, `${id}.md`), `---\n${JSON.stringify(fm)}\n---\n${body}\n`);
}

/** A valid technique entry (or value, with kind: 'value' and layer values/). */
function entry(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, kind: 'technique', claim: `Claim of ${id}`,
    applies_when: 'a change touches one module', fails_when: 'the change alters shared fixtures',
    opposite: { text: 'Do the other thing', cue: 'shared fixtures changed' },
    triggers: ['commit'], tags: ['testing'], sources: SRC3, status: 'active',
    created: '2026-01-01', updated: '2026-01-02', ...over,
  };
}
const tech = (id: string, over: Record<string, unknown> = {}) => write('techniques', id, entry(id, over));
function prec(id: string, over: Record<string, unknown> = {}): void {
  write('precedents', id, { id, situation: `situation of ${id}`, ruling: 'draw', cue: 'a cue', created: '2026-01-01', sources: [], ...over });
}

function run(args: string[], env: Record<string, string> = {}): { code: number; out: string; err: string } {
  let out = ''; let err = '';
  const code = runWisdomCli(args, {
    env: { WISDOM_DIR: dir, ...env },
    io: { out: (s) => { out += s + '\n'; }, err: (s) => { err += s + '\n'; } },
  });
  return { code, out, err };
}

function issues(): { code: number; errors: string[]; warnings: string[] } {
  const r = run(['validate', '--json']);
  const j = JSON.parse(r.out) as { errors: { file: string; message: string }[]; warnings: { file: string; message: string }[] };
  return { code: r.code, errors: j.errors.map((e) => `${e.file}: ${e.message}`), warnings: j.warnings.map((e) => `${e.file}: ${e.message}`) };
}

describe('link fields: shape', () => {
  it.each([
    ['supersedes that is not a list', 'techniques', entry('w-a', { supersedes: 'w-b' }), 'supersedes must be a list of entry ids'],
    ['supersedes item that is not a string', 'techniques', entry('w-a', { supersedes: [5] }), 'supersedes[0] must be a string id'],
    ['supersedes on a precedent', 'precedents', { id: 'p-a', situation: 's', ruling: 'draw', cue: 'c', created: '2026-01-01', sources: [], supersedes: ['p-b'] }, 'supersedes is only allowed on a core, value or technique entry'],
    ['promotes on a technique', 'techniques', entry('w-a', { promotes: 'speed' }), 'promotes is only allowed on a value entry'],
    ['promotes on a core entry', 'core', entry('w-a', { kind: 'core', promotes: 'speed' }), 'promotes is only allowed on a value entry'],
    ['promotes on a precedent', 'precedents', { id: 'p-a', situation: 's', ruling: 'draw', cue: 'c', created: '2026-01-01', sources: [], promotes: 'speed' }, 'promotes is only allowed on a value entry'],
    ['blank promotes on a value', 'values', entry('w-a', { kind: 'value', promotes: ' ' }), 'promotes must be a non-blank string'],
    ['distinguishes on an entry', 'techniques', entry('w-a', { distinguishes: 'p-x' }), 'distinguishes is only allowed on a precedent'],
    ['distinguishes that is not a string', 'precedents', { id: 'p-a', situation: 's', ruling: 'draw', cue: 'c', created: '2026-01-01', sources: [], distinguishes: ['p-b'] }, 'distinguishes must be a string precedent id'],
    ['dissent on an entry', 'techniques', entry('w-a', { dissent: [{ by: 'x', claim: 'y' }] }), 'dissent is only allowed on a precedent'],
    ['dissent that is not a list', 'precedents', { id: 'p-a', situation: 's', ruling: 'draw', cue: 'c', created: '2026-01-01', sources: [], dissent: { by: 'x', claim: 'y' } }, 'dissent must be a list'],
    ['dissent item that is not an object', 'precedents', { id: 'p-a', situation: 's', ruling: 'draw', cue: 'c', created: '2026-01-01', sources: [], dissent: ['no'] }, 'dissent[0] must be an object'],
    ['dissent item without by', 'precedents', { id: 'p-a', situation: 's', ruling: 'draw', cue: 'c', created: '2026-01-01', sources: [], dissent: [{ claim: 'y' }] }, 'dissent[0].by is required'],
    ['dissent item without claim', 'precedents', { id: 'p-a', situation: 's', ruling: 'draw', cue: 'c', created: '2026-01-01', sources: [], dissent: [{ by: 'x', claim: '' }] }, 'dissent[0].claim is required'],
    ['dissent item with a non-string ref', 'precedents', { id: 'p-a', situation: 's', ruling: 'draw', cue: 'c', created: '2026-01-01', sources: [], dissent: [{ by: 'x', claim: 'y', ref: 3 }] }, 'dissent[0].ref must be a non-blank string'],
  ])('rejects %s', (_n, layer, fm, msg) => {
    write(layer, String(fm.id), fm);
    const r = issues();
    expect(r.code).toBe(1);
    expect(r.errors.join('\n')).toContain(msg);
  });

  it('accepts every link field where it belongs', () => {
    tech('w-old', { status: 'retired' });
    tech('w-new', { supersedes: ['w-old'] });
    write('values', 'w-val', entry('w-val', { kind: 'value', promotes: 'recoverability' }));
    prec('p-base');
    prec('p-narrow', { distinguishes: 'p-base', dissent: [{ by: 'reviewer-a', claim: 'the cue is too broad' }, { by: 'reviewer-b', claim: 'no', ref: 'r-1' }] });
    const r = issues();
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.code).toBe(0);
  });
});

describe('link checks across files', () => {
  it('reports a dangling id in supersedes, including an id that names a precedent', () => {
    tech('w-a', { supersedes: ['w-ghost', 'p-x'] });
    prec('p-x');
    const r = issues();
    expect(r.errors).toContain('techniques/w-a.md: supersedes "w-ghost" does not exist');
    expect(r.errors).toContain('techniques/w-a.md: supersedes "p-x" does not exist');
  });

  it('reports a dangling id in distinguishes, including an id that names an entry', () => {
    tech('w-a');
    prec('p-a', { distinguishes: 'p-ghost' });
    prec('p-b', { distinguishes: 'w-a' });
    const r = issues();
    expect(r.errors).toContain('precedents/p-a.md: distinguishes "p-ghost" does not exist (it must name a precedent)');
    expect(r.errors).toContain('precedents/p-b.md: distinguishes "w-a" does not exist (it must name a precedent)');
  });

  it('reports a self-reference in supersedes, distinguishes and opposite.entry once each, not also as a cycle', () => {
    // Active on purpose: a self-reference must not also count as superseded-but-not-retired.
    tech('w-a', { supersedes: ['w-a'], opposite: { text: 't', cue: 'c', entry: 'w-a' } });
    prec('p-a', { distinguishes: 'p-a' });
    const r = issues();
    expect(r.errors.sort()).toEqual([
      'precedents/p-a.md: distinguishes names the precedent itself',
      'techniques/w-a.md: opposite.entry names the entry itself',
      'techniques/w-a.md: supersedes names the entry itself',
    ]);
  });

  it('reports a precedent whose winner and loser are the same entry', () => {
    tech('w-a');
    prec('p-a', { ruling: 'win', winner: 'w-a', loser: 'w-a' });
    expect(issues().errors).toContain('precedents/p-a.md: winner and loser are the same entry "w-a"');
  });

  it('reports a superseded entry that is not retired, on the superseded file', () => {
    tech('w-old');
    tech('w-cand', { status: 'candidate' });
    tech('w-new', { supersedes: ['w-old', 'w-cand', 'w-old'] });
    const r = issues();
    expect(r.errors.sort()).toEqual([
      'techniques/w-cand.md: superseded by "w-new" but its status is candidate (a superseded entry must be retired)',
      'techniques/w-old.md: superseded by "w-new" but its status is active (a superseded entry must be retired)',
    ]);
  });

  it('names a superseding file that has no id by its filename', () => {
    tech('w-old');
    write('techniques', 'w-noid', { ...entry('w-noid', { supersedes: ['w-old'] }), id: undefined });
    expect(issues().errors).toContain('techniques/w-old.md: superseded by "w-noid" but its status is active (a superseded entry must be retired)');
  });

  it('keeps serving the superseding entry and skips the unretired superseded one', () => {
    tech('w-old', { claim: 'Run the narrow test' });
    tech('w-new', { claim: 'Run the narrow test first', supersedes: ['w-old'] });
    expect(lookupEntries(loadStore(dir), 'narrow test').map((h) => h.entry.id)).toEqual(['w-new']);
  });

  it('does not serve a superseded core entry, even a retired one, unless its replacement is not served', () => {
    write('core', 'w-core-old', entry('w-core-old', { kind: 'core', claim: 'Report the checks you ran', status: 'retired' }));
    write('core', 'w-core-new', entry('w-core-new', { kind: 'core', claim: 'Report the checks you ran and skipped', supersedes: ['w-core-old'] }));
    expect(issues().errors).toEqual([]);
    expect(lookupEntries(loadStore(dir), 'report the checks').map((h) => h.entry.id)).toEqual(['w-core-new']);
    // A candidate replacement is not served, so the old core entry still is.
    write('core', 'w-core-new', entry('w-core-new', { kind: 'core', claim: 'Report the checks you ran and skipped', status: 'retired' }));
    tech('w-cand', { claim: 'Unrelated', status: 'candidate', supersedes: ['w-core-old'] });
    expect(lookupEntries(loadStore(dir), 'report the checks').map((h) => h.entry.id)).toEqual(['w-core-new', 'w-core-old']);
  });

  it('does not serve a core entry replaced through a chain of retired replacements', () => {
    write('core', 'w-a', entry('w-a', { kind: 'core', claim: 'Report the checks you ran', status: 'retired' }));
    tech('w-b', { claim: 'Report the checks', status: 'retired', supersedes: ['w-a'] });
    tech('w-c', { claim: 'Report the checks you ran and skipped', supersedes: ['w-b'] });
    expect(issues().errors).toEqual([]);
    const r = run(['lookup', 'report the checks', '--json', '--no-log']);
    expect(JSON.parse(r.out).map((h: { id: string }) => h.id)).toEqual(['w-c']);
    expect(r.err).toBe('');
  });

  it('reports a cycle in supersedes on every member of it', () => {
    tech('w-a', { status: 'retired', supersedes: ['w-b'] });
    tech('w-b', { status: 'retired', supersedes: ['w-c'] });
    tech('w-c', { status: 'retired', supersedes: ['w-a'] });
    tech('w-d', { supersedes: ['w-a'] });
    const r = issues();
    expect(r.errors).toEqual([
      'techniques/w-a.md: supersedes forms a cycle among w-a, w-b, w-c',
      'techniques/w-b.md: supersedes forms a cycle among w-a, w-b, w-c',
      'techniques/w-c.md: supersedes forms a cycle among w-a, w-b, w-c',
    ]);
  });

  it('does not count a diamond in supersedes as a cycle', () => {
    tech('w-a', { supersedes: ['w-b', 'w-c'] });
    tech('w-b', { status: 'retired', supersedes: ['w-d'] });
    tech('w-c', { status: 'retired', supersedes: ['w-d'] });
    tech('w-d', { status: 'retired' });
    expect(issues().errors).toEqual([]);
  });

  it('reports a cycle in distinguishes on every member of it', () => {
    prec('p-a', { distinguishes: 'p-b' });
    prec('p-b', { distinguishes: 'p-a' });
    prec('p-c', { distinguishes: 'p-a' });
    expect(issues().errors).toEqual([
      'precedents/p-a.md: distinguishes forms a cycle among p-a, p-b',
      'precedents/p-b.md: distinguishes forms a cycle among p-a, p-b',
    ]);
  });

  it('rejects distinguishing a precedent whose ruling is win, and allows draw and open', () => {
    tech('w-a'); tech('w-b');
    prec('p-win', { ruling: 'win', winner: 'w-a', loser: 'w-b' });
    prec('p-open', { ruling: 'open' });
    prec('p-draw');
    prec('p-x', { distinguishes: 'p-win' });
    prec('p-y', { distinguishes: 'p-open' });
    prec('p-z', { distinguishes: 'p-draw' });
    expect(issues().errors).toEqual(['precedents/p-x.md: distinguishes "p-win", whose ruling is win (only a draw or open precedent can be narrowed)']);
  });

  it('warns when the two sides of an opposite pair disagree, and accepts a one-sided link', () => {
    tech('w-a', { opposite: { text: 't', cue: 'c', entry: 'w-b' } });
    tech('w-b', { opposite: { text: 't', cue: 'c', entry: 'w-c' } });
    tech('w-c', { opposite: { text: 't', cue: 'c', entry: 'w-b' } });
    tech('w-d', { opposite: { text: 't', cue: 'c', entry: 'w-c' } });
    tech('w-e', { opposite: { text: 't', cue: 'c', entry: 'w-f' } });
    tech('w-f');
    const r = issues();
    expect(r.errors).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.warnings).toEqual([
      'techniques/w-a.md: opposite.entry "w-b" names "w-c" as its own opposite, not this entry (make the pair agree, or drop one side)',
      'techniques/w-d.md: opposite.entry "w-c" names "w-b" as its own opposite, not this entry (make the pair agree, or drop one side)',
    ]);
    expect(run(['validate', '--strict']).code).toBe(1);
  });

  it('does not crash on malformed link fields when checking across files', () => {
    tech('w-a', { supersedes: { not: 'a list' }, opposite: 'not an object' });
    prec('p-a', { distinguishes: 7, dissent: 'nope' });
    expect(() => loadStore(dir)).not.toThrow();
    expect(issues().code).toBe(1);
    expect(() => run(['graph'])).not.toThrow();
    expect(run(['graph']).code).toBe(0);
  });
});

describe('cycleGroups', () => {
  it('finds every member of a cycle, even one reached only through a finished node', () => {
    // a -> b -> a, a -> c -> b: c is on the cycle a -> c -> b -> a.
    const g = new Map([['a', ['b', 'c']], ['b', ['a']], ['c', ['b']], ['d', ['a']]]);
    expect(cycleGroups(g)).toEqual([['a', 'b', 'c']]);
  });

  it('ignores self-loops, edges to unknown ids, and acyclic chains', () => {
    expect(cycleGroups(new Map([['a', ['a', 'zz']], ['b', ['a']], ['c', ['b']]]))).toEqual([]);
  });

  it('handles a chain of 20,000 links without overflowing the stack', () => {
    const g = new Map<string, string[]>();
    for (let i = 0; i < 20000; i++) g.set(`w-${i}`, i ? [`w-${i - 1}`] : []);
    expect(cycleGroups(g)).toEqual([]);
    g.set('w-0', ['w-19999']);
    expect(cycleGroups(g)[0].length).toBe(20000);
  });

  it('returns separate cycles sorted', () => {
    const g = new Map([['y', ['x']], ['x', ['y']], ['b', ['a']], ['a', ['b']]]);
    expect(cycleGroups(g)).toEqual([['a', 'b'], ['x', 'y']]);
  });
});

describe('show prints the typed links', () => {
  it('prints supersedes, promotes, distinguishes and dissent lines', () => {
    tech('w-old', { status: 'retired' });
    tech('w-new', { supersedes: ['w-old'] });
    write('values', 'w-val', entry('w-val', { kind: 'value', promotes: 'recoverability' }));
    prec('p-base');
    prec('p-narrow', { distinguishes: 'p-base', dissent: [{ by: 'reviewer-a', claim: 'the cue is too broad', ref: 'r-1' }] });
    expect(run(['show', 'w-new']).out).toContain('  supersedes: w-old\n');
    expect(run(['show', 'w-val']).out).toContain('  promotes: recoverability\n');
    const p = run(['show', 'p-narrow']).out;
    expect(p).toContain('  distinguishes: p-base\n');
    expect(p).toContain('  dissent: reviewer-a: the cue is too broad (r-1)\n');
  });
});

/** A store with one of every edge type. */
function linkedStore(): void {
  tech('w-a', { opposite: { text: 't', cue: 'c', entry: 'w-b' } });
  tech('w-b', { opposite: { text: 't', cue: 'c', entry: 'w-a' } });
  tech('w-c', { opposite: { text: 't', cue: 'c', entry: 'w-a' }, supersedes: ['w-old'] });
  tech('w-old', { status: 'retired' });
  write('values', 'w-val', entry('w-val', { kind: 'value', promotes: 'recoverability' }));
  prec('p-base', { ruling: 'win', winner: 'w-a', loser: 'w-b' });
  prec('p-draw', { dissent: [{ by: 'reviewer-a', claim: 'too broad' }] });
  prec('p-narrow', { distinguishes: 'p-draw' });
}

describe('graph', () => {
  it('builds nodes for entries and precedents and one edge per stored link, sorted', () => {
    linkedStore();
    const r = run(['graph', '--json']);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    const g = JSON.parse(r.out);
    expect(g.around).toBeNull();
    expect(g.hops).toBeNull();
    expect(g.nodes.map((n: { id: string }) => n.id)).toEqual(['p-base', 'p-draw', 'p-draw#dissent-1', 'p-narrow', 'w-a', 'w-b', 'w-c', 'w-old', 'w-val']);
    expect(g.nodes.find((n: { id: string }) => n.id === 'w-val')).toEqual({ id: 'w-val', kind: 'value', text: 'Claim of w-val', status: 'active', promotes: 'recoverability' });
    expect(g.nodes.find((n: { id: string }) => n.id === 'p-draw#dissent-1')).toEqual({ id: 'p-draw#dissent-1', kind: 'dissent', text: 'too broad', by: 'reviewer-a', ref: null });
    expect(g.edges).toEqual([
      { from: 'p-base', to: 'w-b', type: 'decides', role: 'loser' },
      { from: 'p-base', to: 'w-a', type: 'decides', role: 'winner' },
      { from: 'p-draw', to: 'p-draw#dissent-1', type: 'dissent' },
      { from: 'p-narrow', to: 'p-draw', type: 'distinguishes' },
      { from: 'w-a', to: 'w-b', type: 'opposes' },
      { from: 'w-b', to: 'w-a', type: 'opposes' },
      { from: 'w-c', to: 'w-a', type: 'opposes' },
      { from: 'w-c', to: 'w-old', type: 'supersedes' },
    ]);
  });

  it('walks links in both directions with --around, one hop by default', () => {
    linkedStore();
    const ids = (args: string[]) => JSON.parse(run(['graph', '--json', ...args]).out).nodes.map((n: { id: string }) => n.id);
    // w-old is only a target (of w-c's supersedes): the derived inverse link reaches w-c.
    expect(ids(['--around', 'w-old'])).toEqual(['w-c', 'w-old']);
    expect(ids(['--around', 'w-old', '--hops', '2'])).toEqual(['w-a', 'w-c', 'w-old']);
    expect(ids(['--around', 'w-old', '--hops', '3'])).toEqual(['p-base', 'w-a', 'w-b', 'w-c', 'w-old']);
    // A dissent rides along with its precedent and is not a hop.
    expect(ids(['--around', 'p-narrow'])).toEqual(['p-draw', 'p-draw#dissent-1', 'p-narrow']);
    const g = JSON.parse(run(['graph', '--json', '--around', 'w-old']).out);
    expect(g).toMatchObject({ around: 'w-old', hops: 1 });
    expect(g.edges).toEqual([{ from: 'w-c', to: 'w-old', type: 'supersedes' }]);
  });

  it('caps --hops at 3', () => {
    for (let i = 0; i < 6; i++) tech(`w-${i}`, i ? { supersedes: [`w-${i - 1}`], ...(i < 5 ? { status: 'retired' } : {}) } : { status: 'retired' });
    const g = JSON.parse(run(['graph', '--json', '--around', 'w-0', '--hops', '9']).out);
    expect(g.hops).toBe(3);
    expect(g.nodes.map((n: { id: string }) => n.id)).toEqual(['w-0', 'w-1', 'w-2', 'w-3']);
  });

  it('prints Mermaid by default, the same graph for --format mermaid, and JSON for --format json', () => {
    linkedStore();
    const m = run(['graph']);
    expect(m.code).toBe(0);
    expect(m.out.split('\n')[0]).toBe('flowchart LR');
    expect(run(['graph', '--format', 'mermaid']).out).toBe(m.out);
    expect(run(['graph', '--format', 'json']).out).toBe(run(['graph', '--json']).out);
    expect(run(['graph', '--format', 'json', '--json']).code).toBe(0);
    // n4 = w-a, n5 = w-b: the mutual pair is one two-headed edge; w-c -> w-a is one-sided.
    expect(m.out).toContain('  n4 <-->|opposes| n5\n');
    expect(m.out).toContain('  n6 -->|opposes| n4\n');
    expect(m.out).toContain('  n0 -->|decides winner| n4\n');
    expect(m.out).toContain('  n6 -->|supersedes| n7\n');
    expect(m.out).toContain('  n3 -->|distinguishes| n1\n');
    expect(m.out).toContain('  n1 -.->|dissent| n2\n');
    expect(m.out).toContain('  n1{{"p-draw<br/>precedent, draw<br/>situation of p-draw"}}\n');
    expect(m.out).toContain('  n2>"p-draw#35;dissent-1<br/>dissent by reviewer-a<br/>too broad"]\n');
    expect(m.out).toContain('  n8["w-val<br/>value, active, promotes recoverability<br/>Claim of w-val"]\n');
  });

  it('gives the same output on every call, whatever order the files were written in', () => {
    linkedStore();
    const a = run(['graph']).out;
    const j = run(['graph', '--json']).out;
    for (let i = 0; i < 3; i++) { expect(run(['graph']).out).toBe(a); expect(run(['graph', '--json']).out).toBe(j); }
    const other = mkdtempSync(join(tmpdir(), 'agent-wisdom-links-'));
    try {
      const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.md')).reverse();
      for (const f of files) { mkdirSync(join(other, f, '..'), { recursive: true }); writeFileSync(join(other, f), readFileSync(join(dir, f))); }
      expect(run(['graph'], { WISDOM_DIR: other }).out).toBe(a);
    } finally { rmSync(other, { recursive: true, force: true }); }
  });

  it('prints an empty graph and exits 0 on an empty or missing store', () => {
    expect(run(['graph'])).toEqual({ code: 0, out: 'flowchart LR\n', err: '' });
    expect(JSON.parse(run(['graph', '--json']).out)).toEqual({ around: null, hops: null, nodes: [], edges: [] });
    const missing = run(['graph'], { WISDOM_DIR: join(dir, 'nope') });
    expect(missing.code).toBe(0);
    expect(missing.out).toBe('flowchart LR\n');
    expect(missing.err).toContain('does not exist');
  });

  it('exits 1 for an unknown --around id, including a dissent id and on a missing store', () => {
    linkedStore();
    for (const id of ['w-ghost', 'p-draw#dissent-1']) {
      const r = run(['graph', '--around', id]);
      expect(r.code).toBe(1);
      expect(r.out).toBe('');
      expect(r.err).toContain(`no entry or precedent with id "${id}"`);
    }
    expect(run(['graph', '--around', 'w-a'], { WISDOM_DIR: join(dir, 'nope') }).code).toBe(1);
  });

  it.each([
    ['a bad --format', ['--format', 'dot']],
    ['--json with --format mermaid', ['--json', '--format', 'mermaid']],
    ['--hops without --around', ['--hops', '2']],
    ['--hops 0', ['--around', 'w-a', '--hops', '0']],
    ['a negative --hops', ['--around', 'w-a', '--hops', '-1']],
    ['a non-integer --hops', ['--around', 'w-a', '--hops', '1.5']],
    ['a hexadecimal --hops', ['--around', 'w-a', '--hops', '0x2']],
    ['a --hops with spaces', ['--around', 'w-a', '--hops', ' 2']],
    ['--around with no value', ['--around']],
    ['a positional argument', ['w-a']],
    ['an unknown option', ['--depth', '2']],
  ])('exits 2 for %s, before looking up the id', (_n, args) => {
    // No store at all: a usage error still wins over the unknown --around id (exit 1).
    const r = run(['graph', ...args], { WISDOM_DIR: join(dir, 'nope') });
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toMatch(/^wisdom: /);
  });

  it('leaves out links whose target is missing or of the wrong kind, and notes the store errors', () => {
    tech('w-a', { supersedes: ['w-ghost', 'p-x'], opposite: { text: 't', cue: 'c', entry: 'p-x' } });
    prec('p-x', { ruling: 'win', winner: 'p-x', loser: 'w-ghost', distinguishes: 'w-a' });
    const r = run(['graph', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).edges).toEqual([]);
    expect(r.err).toContain('validation error(s)');
    expect(r.err).toContain('wisdom validate');
  });

  it('draws one edge for a repeated link, none for a self-link, and one node for a duplicate id', () => {
    tech('w-x', { status: 'retired' });
    tech('w-a', { supersedes: ['w-x', 'w-x', 'w-a'], opposite: { text: 't', cue: 'c', entry: 'w-a' } });
    write('values', 'w-x', entry('w-x', { kind: 'value' }));
    const g = JSON.parse(run(['graph', '--json']).out);
    expect(g.edges).toEqual([{ from: 'w-a', to: 'w-x', type: 'supersedes' }]);
    // values/ is read before techniques/, so the value file wins the duplicate id.
    expect(g.nodes.map((n: { id: string; kind: string }) => `${n.id}:${n.kind}`)).toEqual(['w-a:technique', 'w-x:value']);
  });

  it('writes nothing: no lookup log and every file byte-identical', () => {
    linkedStore();
    const before = readdirSync(dir, { recursive: true }).map(String).sort().map((f) => [f, f.endsWith('.md') ? readFileSync(join(dir, f), 'utf-8') : '']);
    run(['graph']); run(['graph', '--json', '--around', 'w-a', '--hops', '3']);
    const after = readdirSync(dir, { recursive: true }).map(String).sort().map((f) => [f, f.endsWith('.md') ? readFileSync(join(dir, f), 'utf-8') : '']);
    expect(after).toEqual(before);
  });
});

describe('graph: Mermaid safety', () => {
  const HOSTILE = 'x"] --> evil[["pwn"]]\n%% comment\nclick n0 call alert(1)\n`md` <script>alert(1)</script> {a|b} ; #x; & end';
  // Every line is the header, a node with a synthetic id and one quoted label, or an edge between synthetic ids with a fixed label.
  const LINE = /^(?:flowchart LR|  n\d+(?:\["[^"]*"\]|\{\{"[^"]*"\}\}|>"[^"]*"\])|  n\d+ (?:-->|<-->|-\.->)\|(?:opposes|decides winner|decides loser|supersedes|distinguishes|dissent)\| n\d+)$/;

  it('escapes hostile text in claims, situations, dissents, promotes and ids so every line stays in the grammar', () => {
    write('values', 'w-a', entry('w-a', { kind: 'value', claim: HOSTILE, promotes: HOSTILE, applies_when: HOSTILE, opposite: { text: 't', cue: 'c', entry: 'w-b' } }));
    tech('w-b', { claim: HOSTILE, opposite: { text: 't', cue: 'c', entry: 'w-a' } });
    // An id that fails validation is still a node: it is as untrusted as the text.
    write('techniques', 'w-evil', entry('w-evil', { id: 'w-evil"]\nclick n0 href "javascript:alert(1)"', claim: HOSTILE }));
    prec('p-a', { situation: HOSTILE, ruling: HOSTILE, dissent: [{ by: HOSTILE, claim: HOSTILE, ref: HOSTILE }] });
    const out = run(['graph']).out.trimEnd();
    const lines = out.split('\n');
    expect(lines.length).toBeGreaterThan(5);
    for (const l of lines) expect(l, l).toMatch(LINE);
    // Inside a label, only the allowed characters, entity codes and the <br/> line breaks this renderer adds.
    const labels = [...out.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    expect(labels.length).toBe(lines.filter((l) => /^ {2}n\d+[[{>]/.test(l)).length);
    for (const l of labels) expect(l.replace(/<br\/>/g, ''), l).toMatch(/^(?:[A-Za-z0-9 .,:!?'()/+=_-]|#\d+;)*$/);
  });

  it('keeps letters, digits and plain punctuation, encodes the rest, and shortens long text', () => {
    expect(mermaidText('Run tests: fast, then full (all)!')).toBe('Run tests: fast, then full (all)!');
    expect(mermaidText('a"b<c>d#e;f|g`h[i]{j}%k&l')).toBe('a#34;b#60;c#62;d#35;e#59;f#124;g#96;h#91;i#93;#123;j#125;#37;k#38;l');
    expect(mermaidText('line one\n  line two')).toBe('line one line two');
    // The cut counts code points, so it never splits an emoji into a lone surrogate.
    expect(mermaidText(`${'a'.repeat(58)}\u{1F600}\u{1F600}\u{1F600}`)).toBe(`${'a'.repeat(58)}#128512;#8230;`);
    const long = mermaidText('word '.repeat(40));
    expect(long.endsWith('#8230;')).toBe(true);
    expect(long.replace('#8230;', '…').length).toBeLessThanOrEqual(60);
  });

  it('never uses a file id as a diagram id', () => {
    linkedStore();
    const g = buildGraph(loadStore(dir));
    const m = renderMermaid(g);
    expect(m).not.toMatch(/^ {2}[wp]-/m);
    expect(m.match(/^ {2}n\d+[[{>]/gm)?.length).toBe(g.nodes.length);
  });
});
