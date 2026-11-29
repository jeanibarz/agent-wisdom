// Tests for the wisdom library and its CLI runner (src/wisdom.ts). All fixtures
// are synthetic and live in temp dirs; no real store is ever read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { effectiveSources, loadStore, lookupEntries, resolveStoreDir, runWisdomCli, tagTokens } from './wisdom.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-wisdom-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const SRC3 = [
  { kind: 'lesson', ref: 'a', task: 't1' },
  { kind: 'notebook', ref: 'b', task: 't2' },
  { kind: 'correction', ref: 'c', task: 't3' },
];

function yamlOf(o: Record<string, unknown>): string { return JSON.stringify(o); } // JSON is valid YAML

function write(layer: string, id: string, fm: Record<string, unknown>, body = ''): void {
  mkdirSync(join(dir, layer), { recursive: true });
  writeFileSync(join(dir, layer, `${id}.md`), `---\n${yamlOf(fm)}\n---\n${body}\n`);
}

function entry(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'w-alpha', kind: 'technique', claim: 'Run the narrow test before the full suite',
    applies_when: 'a change touches one module', fails_when: 'the change alters shared fixtures',
    opposite: { text: 'Run everything first', cue: 'shared fixtures changed' },
    triggers: ['commit'], tags: ['testing'], sources: SRC3, status: 'active',
    created: '2026-01-01', updated: '2026-01-02', ...over,
  };
}

function run(args: string[], env: Record<string, string> = {}): { code: number; out: string; err: string } {
  let out = ''; let err = '';
  const code = runWisdomCli(args, {
    env: { WISDOM_DIR: dir, ...env },
    io: { out: (s) => { out += s + '\n'; }, err: (s) => { err += s + '\n'; } },
    now: () => new Date('2026-03-04T05:06:07.000Z'),
  });
  return { code, out, err };
}

function validateJson(extra: string[] = []) {
  const r = run(['validate', '--json', ...extra]);
  return { code: r.code, ...JSON.parse(r.out) as { errors: { file: string; message: string }[]; warnings: { file: string; message: string }[] } };
}

function seed(): void {
  write('techniques', 'w-alpha', entry());
  write('values', 'w-beta', entry({ id: 'w-beta', kind: 'value', claim: 'Prefer small reversible steps', applies_when: 'a deploy is risky', triggers: ['merge', 'plan'], tags: ['deploy', 'testing'] }));
  write('core', 'w-core', entry({ id: 'w-core', kind: 'core', claim: 'Never fabricate results', applies_when: 'reporting any outcome', triggers: ['any'], tags: [], opposite: undefined, status: 'candidate' }));
  write('precedents', 'p-one', { id: 'p-one', situation: 'speed vs safety', ruling: 'win', winner: 'w-alpha', loser: 'w-beta', cue: 'blast radius', created: '2026-02-01', sources: SRC3 });
}

describe('validate', () => {
  it('accepts a valid store', () => {
    seed();
    const r = validateJson();
    expect(r.code).toBe(0);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('treats a missing store directory as a note, exit 0', () => {
    rmSync(dir, { recursive: true });
    const r = run(['validate']);
    expect(r.code).toBe(0);
    expect(r.err).toContain('does not exist');
    expect(r.out).toBe('');
    expect(JSON.parse(run(['validate', '--json']).out)).toMatchObject({ ok: true, exists: false, checked: 0, errors: [], warnings: [] });
    const l = run(['list']);
    expect(l.err).toContain('does not exist');
    expect(l.out).toBe('');
  });

  it.each([
    ['schema violation', 'techniques', 'w-alpha', entry({ claim: undefined }), 'claim is required'],
    ['claim too long', 'techniques', 'w-alpha', entry({ claim: 'x'.repeat(301) }), 'max 300'],
    ['layer/kind mismatch', 'values', 'w-alpha', entry(), 'does not match layer'],
    ['filename mismatch', 'techniques', 'w-other', entry(), 'does not match filename'],
    ['bad id pattern', 'techniques', 'W_bad', entry({ id: 'W_bad' }), 'must match'],
    ['empty triggers', 'techniques', 'w-alpha', entry({ triggers: [] }), 'triggers'],
    ['bad trigger', 'techniques', 'w-alpha', entry({ triggers: ['nope'] }), 'trigger "nope"'],
    ['bad source kind', 'techniques', 'w-alpha', entry({ sources: [{ kind: 'x', ref: 'r' }] }), 'sources[0].kind'],
    ['bad date', 'techniques', 'w-alpha', entry({ created: 'yesterday' }), 'created'],
    ['missing opposite cue', 'techniques', 'w-alpha', entry({ opposite: { text: 't' } }), 'opposite.cue'],
    ['impossible date', 'techniques', 'w-alpha', entry({ created: '2026-02-30' }), 'created must be an ISO date'],
    ['impossible updated date', 'techniques', 'w-alpha', entry({ updated: '2026-13-01' }), 'updated must be an ISO date'],
    ['unparseable datetime', 'techniques', 'w-alpha', entry({ created: '2026-01-01Tfoo' }), 'created must be an ISO date'],
    ['bogus status', 'techniques', 'w-alpha', entry({ status: 'bogus' }), 'status must be one of'],
    ['non-string source task', 'techniques', 'w-alpha', entry({ sources: [{ kind: 'lesson', ref: 'r', task: 5 }] }), 'sources[0].task must be a string'],
    ['non-string opposite.entry', 'techniques', 'w-alpha', entry({ opposite: { text: 't', cue: 'c', entry: 5 } }), 'opposite.entry must be a string id'],
    ['bad precedent ruling', 'precedents', 'p-x', { id: 'p-x', situation: 's', ruling: 'bogus', cue: 'c', created: '2026-01-01', sources: [] }, 'ruling must be one of win|draw|open'],
    ['dangling opposite.entry', 'techniques', 'w-alpha', entry({ opposite: { text: 't', cue: 'c', entry: 'w-ghost' } }), 'does not exist'],
  ])('reports %s', (_n, layer, id, fm, msg) => {
    write(layer, id, fm);
    const r = validateJson();
    expect(r.code).toBe(1);
    expect(r.errors.map((e) => e.message).join('\n')).toContain(msg);
  });

  it('reports duplicate ids across layers', () => {
    write('techniques', 'w-alpha', entry());
    write('values', 'w-alpha', entry({ kind: 'value' }));
    const r = validateJson();
    expect(r.code).toBe(1);
    expect(r.errors.some((e) => e.message.includes('duplicate id'))).toBe(true);
  });

  it('reports unparseable YAML', () => {
    mkdirSync(join(dir, 'techniques'));
    writeFileSync(join(dir, 'techniques', 'w-bad.md'), '---\nid: [unclosed\n---\n');
    const r = validateJson();
    expect(r.code).toBe(1);
    expect(r.errors[0].message).toContain('unparseable YAML');
  });

  it('allows a core entry without opposite text/cue', () => {
    write('core', 'w-core', entry({ id: 'w-core', kind: 'core', opposite: undefined }));
    expect(validateJson().code).toBe(0);
  });

  it('requires winner/loser on a win precedent and checks they exist', () => {
    write('techniques', 'w-alpha', entry());
    write('precedents', 'p-a', { id: 'p-a', situation: 's', ruling: 'win', cue: 'c', created: '2026-01-01', sources: [] });
    write('precedents', 'p-b', { id: 'p-b', situation: 's', ruling: 'win', winner: 'w-alpha', loser: 'w-ghost', cue: 'c', created: '2026-01-01', sources: [] });
    write('precedents', 'p-c', { id: 'p-c', situation: 's', ruling: 'draw', cue: 'c', created: '2026-01-01', sources: [] });
    const msgs = validateJson().errors.map((e) => `${e.file}: ${e.message}`);
    expect(msgs.some((m) => m.startsWith('precedents/p-a.md') && m.includes('winner is required'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('precedents/p-b.md') && m.includes('loser "w-ghost" does not exist'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('precedents/p-c.md'))).toBe(false);
  });

  describe('source-count warnings', () => {
    it('warns on fewer than 3 sources, exit 0; --strict makes it exit 1', () => {
      write('techniques', 'w-alpha', entry({ sources: SRC3.slice(0, 2) }));
      const r = validateJson();
      expect(r.code).toBe(0);
      expect(r.warnings[0].message).toContain('2 source(s)');
      const s = validateJson(['--strict']);
      expect(s.code).toBe(1);
      expect(s.errors.length).toBe(1);
      expect(s.warnings).toEqual([]);
    });

    it('warns when sources come from fewer than 2 distinct tasks', () => {
      write('values', 'w-beta', entry({ id: 'w-beta', kind: 'value', sources: SRC3.map((s) => ({ ...s, task: 't1' })) }));
      const r = validateJson();
      expect(r.code).toBe(0);
      expect(r.warnings.map((w) => w.message).join()).toContain('1 distinct task');
    });

    it('counts all wisdom-kb sources as one in total', () => {
      const kb = [1, 2, 3].map((i) => ({ kind: 'wisdom-kb', ref: `k${i}`, task: `t${i}` }));
      write('techniques', 'w-alpha', entry({ sources: kb }));
      const r = validateJson();
      expect(r.warnings.map((w) => w.message).join()).toContain('1 source(s)');
      // two real sources + many kb sources = 3, no count warning
      write('techniques', 'w-alpha', entry({ sources: [...kb, { kind: 'lesson', ref: 'a', task: 'x' }, { kind: 'lesson', ref: 'b', task: 'y' }] }));
      expect(validateJson().warnings).toEqual([]);
    });

    it('adds at most one task from wisdom-kb sources (kb adds exactly one)', () => {
      const lessons = [1, 2, 3].map((i) => ({ kind: 'lesson', ref: `l${i}`, task: 't1' }));
      const kb = ['t2', 't3', 't4'].map((t) => ({ kind: 'wisdom-kb', ref: `k${t}`, task: t }));
      // t1 + one kb task (t2) = 2 distinct tasks: no task warning. Dropping the kb task would warn.
      write('techniques', 'w-alpha', entry({ sources: [...lessons, ...kb] }));
      expect(validateJson().warnings.map((w) => w.message).join()).not.toContain('distinct task');
      // No real task: kb contributes exactly one task, so 1 distinct task (warns). Adding all kb tasks would not.
      const untasked = [1, 2, 3].map((i) => ({ kind: 'lesson', ref: `u${i}` }));
      write('techniques', 'w-alpha', entry({ sources: [...untasked, ...kb] }));
      expect(validateJson().warnings.map((w) => w.message).join()).toContain('1 distinct task');
    });

    it('never warns for an active core entry with few sources', () => {
      write('core', 'w-core', entry({ id: 'w-core', kind: 'core', opposite: undefined, sources: [] }));
      expect(validateJson().warnings).toEqual([]);
    });

    it('does not warn for candidate entries', () => {
      write('techniques', 'w-alpha', entry({ status: 'candidate', sources: [] }));
      expect(validateJson().warnings).toEqual([]);
    });
  });

  it('prints human output with counts', () => {
    seed();
    const r = run(['validate']);
    expect(r.out).toContain('4 file(s) checked: 0 error(s), 0 warning(s)');
  });
});

describe('list and show', () => {
  it('lists with layer and status filters', () => {
    seed();
    const all = JSON.parse(run(['list', '--json']).out);
    expect(all.map((e: { id: string }) => e.id).sort()).toEqual(['p-one', 'w-alpha', 'w-beta', 'w-core']);
    expect(JSON.parse(run(['list', '--layer', 'values', '--json']).out).map((e: { id: string }) => e.id)).toEqual(['w-beta']);
    expect(JSON.parse(run(['list', '--status', 'candidate', '--json']).out).map((e: { id: string }) => e.id)).toEqual(['w-core']);
    expect(run(['list', '--layer', 'bogus']).code).toBe(2);
  });

  it('prints list rows tab-separated: id, layer, kind, status, claim', () => {
    seed();
    const lines = run(['list', '--layer', 'techniques']).out.trim().split('\n');
    expect(lines).toEqual(['w-alpha\ttechniques\ttechnique\tactive\tRun the narrow test before the full suite']);
  });

  it('shows an entry in human and JSON form', () => {
    seed();
    const h = run(['show', 'w-alpha']);
    expect(h.code).toBe(0);
    expect(h.out).toContain('w-alpha [technique]');
    expect(h.out).toContain('opposite: Run everything first');
    expect(JSON.parse(run(['show', 'w-alpha', '--json']).out).claim).toContain('narrow test');
    expect(run(['show', 'p-one']).out).toContain('w-alpha beats w-beta');
  });

  it('exits 1 for an unknown id', () => {
    seed();
    const r = run(['show', 'w-nope']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('no entry');
  });
});

describe('lookup', () => {
  function ids(args: string[]): { id: string; score: number }[] {
    return JSON.parse(run(['lookup', ...args, '--json', '--no-log']).out);
  }

  it('scores claim/applies_when tokens plus 2x tag matches, sorted by score', () => {
    write('techniques', 'w-a', entry({ id: 'w-a', claim: 'alpha bravo', applies_when: 'charlie', tags: [] }));
    write('techniques', 'w-b', entry({ id: 'w-b', claim: 'alpha', applies_when: 'x', tags: ['bravo'] }));
    // query tokens: alpha, bravo, charlie. w-a = 3. w-b = alpha(1) + bravo tag(2) = 3
    write('techniques', 'w-c', entry({ id: 'w-c', claim: 'alpha', applies_when: 'x', tags: [] }));
    const r = ids(['alpha bravo charlie']);
    expect(r.map((x) => [x.id, x.score])).toEqual([['w-a', 3], ['w-b', 3], ['w-c', 1]]);
  });

  it('ranks a higher score above a lower one even when the id sorts later', () => {
    write('techniques', 'w-0', entry({ id: 'w-0', claim: 'alpha', applies_when: 'x', tags: [] }));
    write('techniques', 'w-z', entry({ id: 'w-z', claim: 'alpha bravo charlie', applies_when: 'x', tags: [] }));
    expect(ids(['alpha bravo charlie']).map((x) => [x.id, x.score])).toEqual([['w-z', 3], ['w-0', 1]]);
  });

  it('lowercases tags before matching', () => {
    write('techniques', 'w-alpha', entry({ claim: 'unrelated words', applies_when: 'x', tags: ['Testing'] }));
    expect(ids(['testing']).map((x) => [x.id, x.score])).toEqual([['w-alpha', 2]]);
  });

  it('breaks ties by id', () => {
    write('techniques', 'w-z', entry({ id: 'w-z', claim: 'gamma', tags: [] }));
    write('techniques', 'w-m', entry({ id: 'w-m', claim: 'gamma', tags: [] }));
    expect(ids(['gamma']).map((x) => x.id)).toEqual(['w-m', 'w-z']);
  });

  it('drops short tokens and stopwords, and counts each query token once', () => {
    write('techniques', 'w-a', entry({ id: 'w-a', claim: 'with the testing testing', applies_when: 'zz', tags: [] }));
    expect(ids(['the with zz']).length).toBe(0);
    expect(ids(['testing testing testing'])[0].score).toBe(1);
  });

  it('considers only active entries plus every core entry', () => {
    write('techniques', 'w-cand', entry({ id: 'w-cand', claim: 'delta', status: 'candidate' }));
    write('techniques', 'w-ret', entry({ id: 'w-ret', claim: 'delta', status: 'retired' }));
    write('techniques', 'w-act', entry({ id: 'w-act', claim: 'delta' }));
    write('core', 'w-core', entry({ id: 'w-core', kind: 'core', claim: 'delta', status: 'candidate', opposite: undefined }));
    expect(ids(['delta']).map((x) => x.id)).toEqual(['w-act', 'w-core']);
  });

  it('filters by --point, keeping entries with that trigger or any', () => {
    write('techniques', 'w-c', entry({ id: 'w-c', claim: 'epsilon', triggers: ['commit'] }));
    write('techniques', 'w-m', entry({ id: 'w-m', claim: 'epsilon', triggers: ['merge'] }));
    write('techniques', 'w-any', entry({ id: 'w-any', claim: 'epsilon', triggers: ['any'] }));
    expect(ids(['epsilon']).length).toBe(3);
    expect(ids(['epsilon', '--point', 'commit']).map((x) => x.id)).toEqual(['w-any', 'w-c']);
    expect(run(['lookup', 'epsilon', '--point', 'bogus']).code).toBe(2);
  });

  it('defaults to 3 results and clamps --limit to 3', () => {
    for (const n of ['a', 'b', 'c', 'd', 'e']) write('techniques', `w-${n}`, entry({ id: `w-${n}`, claim: 'zeta' }));
    expect(ids(['zeta']).length).toBe(3);
    expect(ids(['zeta', '--limit', '10']).length).toBe(3);
    expect(ids(['zeta', '--limit', '2']).length).toBe(2);
    expect(run(['lookup', 'zeta', '--limit', '0']).code).toBe(2);
  });

  it('prints a clear no-match line, and an empty list in JSON, exit 0', () => {
    seed();
    const h = run(['lookup', 'quantum chromodynamics', '--no-log']);
    expect(h.code).toBe(0);
    expect(h.out.trim()).toBe('no matching entry');
    expect(JSON.parse(run(['lookup', 'quantum', '--json', '--no-log']).out)).toEqual([]);
  });

  it('renders compact human output with applies/fails/opposite/cue', () => {
    seed();
    const out = run(['lookup', 'narrow test', '--no-log']).out;
    expect(out).toContain('w-alpha [technique, score 2]');
    expect(out).toContain('applies: a change touches one module');
    expect(out).toContain('fails: the change alters shared fixtures');
    expect(out).toContain('opposite: Run everything first');
    expect(out).toContain('cue: shared fixtures changed');
  });

  describe('log', () => {
    const logPath = () => join(dir, 'lookups.jsonl');

    it('appends one JSON line with the documented fields', () => {
      seed();
      run(['lookup', 'x'.repeat(500) + ' narrow', '--role', 'hook', '--point', 'commit'], { WISDOM_TASK: 'task-9', WISDOM_REPO: 'o-r' });
      run(['lookup', 'narrow test']);
      const lines = readFileSync(logPath(), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
      expect(lines.length).toBe(2);
      expect(lines[0]).toEqual({
        ts: '2026-03-04T05:06:07.000Z', task: 'task-9', repo: 'o-r', role: 'hook', point: 'commit',
        query: ('x'.repeat(500) + ' narrow').slice(0, 400), returned: [{ id: 'w-alpha', score: 1 }],
      });
      expect(lines[1]).toMatchObject({ task: null, repo: null, role: null, point: null, returned: [{ id: 'w-alpha', score: 2 }] });
    });

    it('does not log with --no-log', () => {
      seed();
      run(['lookup', 'narrow', '--no-log']);
      expect(existsSync(logPath())).toBe(false);
    });

    it('never writes through a lookup log that is a symlink or a hard link, and still answers', () => {
      seed();
      const core = readFileSync(join(dir, 'core', 'w-core.md'));
      symlinkSync(join('core', 'w-core.md'), logPath());
      let r = run(['lookup', 'narrow test']);
      expect(r.code).toBe(0);
      expect(r.out).toContain('w-alpha');
      expect(r.err).toContain('lookups.jsonl is a symlink or has another hard link; the lookup was not logged');
      expect(readFileSync(join(dir, 'core', 'w-core.md')).equals(core)).toBe(true);
      rmSync(logPath());
      linkSync(join(dir, 'core', 'w-core.md'), logPath());
      r = run(['lookup', 'narrow test']);
      expect(r.code).toBe(0);
      expect(r.out).toContain('w-alpha');
      expect(r.err).toContain('the lookup was not logged');
      expect(readFileSync(join(dir, 'core', 'w-core.md')).equals(core)).toBe(true);
    });

    it('fails open when the log cannot be written', () => {
      seed();
      mkdirSync(logPath()); // appending to a directory throws EISDIR
      const r = run(['lookup', 'narrow test']);
      expect(r.code).toBe(0);
      expect(r.out).toContain('w-alpha');
    });
  });

  it('on a missing store: no match, exit 0, and creates nothing', () => {
    rmSync(dir, { recursive: true });
    const r = run(['lookup', 'anything']);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe('no matching entry');
    expect(existsSync(dir)).toBe(false);
  });
});

describe('resolveStoreDir', () => {
  it('defaults to ~/.agent-wisdom, resolved against the injected HOME', () => {
    expect(resolveStoreDir({ HOME: '/home/someone' })).toBe(join('/home/someone', '.agent-wisdom'));
    expect(resolveStoreDir({})).toBe(join(homedir(), '.agent-wisdom'));
  });
  it('honours WISDOM_DIR, trimmed, and treats a blank value as unset', () => {
    expect(resolveStoreDir({ WISDOM_DIR: '/x/y' })).toBe('/x/y');
    expect(resolveStoreDir({ WISDOM_DIR: '  /x/y \n', HOME: '/h' })).toBe('/x/y');
    expect(resolveStoreDir({ WISDOM_DIR: '   ', HOME: '/h' })).toBe(join('/h', '.agent-wisdom'));
  });
  it('expands a leading ~ against the injected HOME', () => {
    expect(resolveStoreDir({ WISDOM_DIR: '~', HOME: '/h' })).toBe('/h');
    expect(resolveStoreDir({ WISDOM_DIR: '~/notes/wisdom', HOME: '/h' })).toBe(join('/h', 'notes', 'wisdom'));
    expect(resolveStoreDir({ WISDOM_DIR: ' ~/w ', HOME: '/h' })).toBe(join('/h', 'w'));
    expect(resolveStoreDir({ WISDOM_DIR: '/a/~/b', HOME: '/h' })).toBe('/a/~/b');
    expect(resolveStoreDir({ WISDOM_DIR: '~other/w', HOME: '/h' })).toBe('~other/w');
  });
});

describe('cli misc', () => {
  it('documents all commands in --help', () => {
    const r = run(['--help']);
    for (const c of ['validate', 'list', 'show', 'lookup', 'graph', 'fingerprint', 'apply', '--approval', '--core-fingerprint', 'WISDOM_CORE_FINGERPRINT', '--strict', '--no-log', '--point', '--around', '--hops', '--format']) expect(r.out).toContain(c);
  });
  it('rejects unknown commands and options', () => {
    expect(run(['frobnicate']).code).toBe(2);
    expect(run(['list', '--wat']).code).toBe(2);
  });
});

describe('dates', () => {
  it.each(['2026-03-01T00:30:00+02:00', '2026-02-28T23:59:59Z', '2028-02-29', '2026-03-01T00:30:00.123Z'])('accepts %s', (d) => {
    write('techniques', 'w-alpha', entry({ created: d, updated: d }));
    expect(validateJson().errors).toEqual([]);
  });
  it('rejects a date that is not a real calendar day', () => {
    write('techniques', 'w-alpha', entry({ created: '2026-02-29' }));
    expect(validateJson().errors.map((e) => e.message)).toEqual(['created must be an ISO date']);
  });
});

describe('frontmatter parsing', () => {
  const raw = (name: string, text: string) => { mkdirSync(join(dir, 'techniques'), { recursive: true }); writeFileSync(join(dir, 'techniques', name), text); };

  it('tolerates a UTF-8 byte order mark before the frontmatter', () => {
    raw('w-alpha.md', `\uFEFF---\n${yamlOf(entry())}\n---\nbody\n`);
    expect(validateJson().errors).toEqual([]);
    expect(JSON.parse(run(['show', 'w-alpha', '--json']).out).body).toBe('body');
  });

  it('counts files that failed to parse in the "checked" total', () => {
    write('techniques', 'w-alpha', entry());
    raw('w-bad.md', '---\nid: [unclosed\n---\n');
    raw('w-nofm.md', 'no frontmatter here\n');
    const j = JSON.parse(run(['validate', '--json']).out);
    expect(j.checked).toBe(3);
    expect(run(['validate']).out).toContain('3 file(s) checked: 2 error(s), 0 warning(s)');
  });

  it('reports YAML warnings in validate but never prints them during lookup', () => {
    // An unknown tag is a YAML warning (not an error): the value is kept.
    raw('w-alpha.md', `---\n${Object.entries(entry()).map(([k, v]) => `${k}: ${k === 'id' ? '!custom ' : ''}${JSON.stringify(v)}`).join('\n')}\n---\n`);
    const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const v = validateJson();
      expect(v.errors).toEqual([]);
      expect(v.warnings.map((w) => w.message).join()).toContain('YAML warning: Unresolved tag: !custom');
      const l = run(['lookup', 'narrow test', '--no-log']);
      expect(l.code).toBe(0);
      expect(l.out).toContain('w-alpha');
      expect(l.err).toBe('');
      expect(warn).not.toHaveBeenCalled();
      expect(consoleWarn).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); consoleWarn.mockRestore(); }
  });
});

describe('a layer path that is not a directory', () => {
  beforeEach(() => {
    write('techniques', 'w-alpha', entry());
    writeFileSync(join(dir, 'values'), 'oops, a file');
  });

  it('is a validate error, not a crash', () => {
    const r = validateJson();
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([{ file: 'values/', message: 'values exists but is not a directory' }]);
  });

  it('is skipped by list, show and lookup', () => {
    expect(JSON.parse(run(['list', '--json']).out).map((e: { id: string }) => e.id)).toEqual(['w-alpha']);
    expect(run(['show', 'w-alpha']).code).toBe(0);
    const l = run(['lookup', 'narrow test', '--no-log']);
    expect(l.code).toBe(0);
    expect(l.out).toContain('w-alpha');
    expect(l.err).toBe('');
  });
});

describe('tags', () => {
  const idsFor = (q: string) => JSON.parse(run(['lookup', q, '--json', '--no-log']).out).map((x: { id: string; score: number }) => [x.id, x.score]);
  const tagged = (...tags: string[]) => write('techniques', 'w-alpha', entry({ claim: 'unrelated words', applies_when: 'x', tags }));

  it('matches a hyphenated tag when all of its parts are among the query tokens', () => {
    tagged('code-review');
    expect(idsFor('please review the code')).toEqual([['w-alpha', 2]]);
    expect(idsFor('code')).toEqual([]);
    expect(idsFor('review')).toEqual([]);
  });

  it('ignores tag parts shorter than 3 characters, like query tokens', () => {
    tagged('pr-create');
    expect(idsFor('create')).toEqual([['w-alpha', 2]]);
    expect(idsFor('pr')).toEqual([]);
  });

  it('matches case-insensitively in both directions', () => {
    tagged('Code-Review');
    expect(idsFor('CODE Review')).toEqual([['w-alpha', 2]]);
  });

  it('adds 2 once per matching tag, and a repeated tag counts once', () => {
    tagged('testing', 'Testing', 'code-review');
    expect(idsFor('testing code review')).toEqual([['w-alpha', 4]]);
  });

  it('exposes the same tokens through tagTokens', () => {
    expect(tagTokens('code-review')).toEqual(['code', 'review']);
    expect(tagTokens('ci')).toEqual([]);
  });

  it('warns in validate on a tag that can never match, and --strict fails on it', () => {
    tagged('ci', 'a-b', 'how', 'testing');
    const r = validateJson();
    expect(r.code).toBe(0);
    expect(r.warnings.map((w) => w.message)).toEqual([
      expect.stringContaining('tag "ci" can never match'),
      expect.stringContaining('tag "a-b" can never match'),
      expect.stringContaining('tag "how" can never match'),
    ]);
    expect(validateJson(['--strict']).code).toBe(1);
  });

  it('does not warn on tags that can match', () => {
    tagged('code-review', 'pr-create', 'testing');
    expect(validateJson().warnings).toEqual([]);
  });
});

describe('source de-duplication', () => {
  it('counts a source repeated with the same (kind, ref, task) once', () => {
    const dup = [{ kind: 'lesson', ref: 'a', task: 't1' }, { kind: 'lesson', ref: 'a', task: 't1' }, { kind: 'lesson', ref: 'a', task: 't1' }, { kind: 'notebook', ref: 'b', task: 't2' }];
    expect(effectiveSources(dup)).toEqual({ count: 2, tasks: 2 });
    write('techniques', 'w-alpha', entry({ sources: dup }));
    expect(validateJson().warnings.map((w) => w.message).join()).toContain('2 source(s)');
  });

  it('keeps sources that differ in kind, ref or task', () => {
    expect(effectiveSources([
      { kind: 'lesson', ref: 'a', task: 't1' }, { kind: 'lesson', ref: 'a', task: 't2' },
      { kind: 'lesson', ref: 'b', task: 't1' }, { kind: 'notebook', ref: 'a', task: 't1' }, { kind: 'lesson', ref: 'a' },
    ])).toEqual({ count: 5, tasks: 2 });
  });

  it('de-duplicates wisdom-kb sources before collapsing them to one', () => {
    const kb = [{ kind: 'wisdom-kb', ref: 'k', task: 't2' }, { kind: 'wisdom-kb', ref: 'k', task: 't2' }, { kind: 'wisdom-kb', ref: 'k2', task: 't3' }];
    expect(effectiveSources(kb)).toEqual({ count: 1, tasks: 1 });
  });
});

describe('lookup skips entries that fail validation', () => {
  it('skips them, prints one stderr note with the count and a pointer to validate, and validate still reports them', () => {
    write('techniques', 'w-alpha', entry({ claim: 'delta good' }));
    write('techniques', 'w-nofails', entry({ id: 'w-nofails', claim: 'delta missing', fails_when: undefined }));
    write('techniques', 'w-dup', entry({ id: 'w-alpha', claim: 'delta duplicate' }));
    writeFileSync(join(dir, 'techniques', 'w-bad.md'), '---\nid: [unclosed\n---\n');
    const l = run(['lookup', 'delta', '--json', '--no-log']);
    expect(l.code).toBe(0);
    expect(JSON.parse(l.out).map((x: { id: string }) => x.id)).toEqual(['w-alpha']);
    expect(l.err.trim().split('\n')).toEqual(['wisdom: note: 3 entries failed validation and were skipped; run `wisdom validate`']);
    const v = validateJson();
    expect(v.code).toBe(1);
    expect([...new Set(v.errors.map((e) => e.file))].sort()).toEqual(['techniques/w-bad.md', 'techniques/w-dup.md', 'techniques/w-nofails.md']);
  });

  it('says "entry ... was" for exactly one skipped entry', () => {
    write('techniques', 'w-alpha', entry({ fails_when: undefined }));
    expect(run(['lookup', 'narrow', '--no-log']).err).toContain('1 entry failed validation and was skipped');
  });

  it('prints no note when every entry is valid, and ignores invalid precedents', () => {
    seed();
    write('precedents', 'p-bad', { id: 'p-bad' });
    expect(run(['lookup', 'narrow test', '--no-log']).err).toBe('');
  });

  it('never returns a precedent, even when its situation matches', () => {
    seed();
    expect(run(['lookup', 'speed versus safety', '--json', '--no-log']).out.trim()).toBe('[]');
  });

  it('still lists and shows an invalid entry', () => {
    write('techniques', 'w-alpha', entry({ fails_when: undefined }));
    expect(run(['list']).out).toContain('w-alpha');
    expect(run(['show', 'w-alpha']).code).toBe(0);
  });

  it('skips an entry whose opposite.entry points nowhere', () => {
    write('techniques', 'w-alpha', entry({ opposite: { text: 't', cue: 'c', entry: 'w-ghost' } }));
    expect(lookupEntries(loadStore(dir), 'narrow test')).toEqual([]);
  });
});

describe('show --json and list', () => {
  it('lets the computed layer and body win over frontmatter keys of the same name', () => {
    write('techniques', 'w-alpha', entry({ layer: 'bogus', body: 'from frontmatter' }), 'real body');
    const j = JSON.parse(run(['show', 'w-alpha', '--json']).out);
    expect(j.layer).toBe('techniques');
    expect(j.body).toBe('real body');
    expect(j.claim).toContain('narrow test');
  });

  it('truncates the claim to 100 characters in list, but not in --json', () => {
    const claim = 'c'.repeat(150);
    write('techniques', 'w-alpha', entry({ claim }));
    expect(run(['list']).out.trim().split('\t')[4]).toBe('c'.repeat(100));
    expect(JSON.parse(run(['list', '--json']).out)[0].claim).toBe(claim);
  });
});

describe('lookup log labels', () => {
  const lastLog = () => JSON.parse(readFileSync(join(dir, 'lookups.jsonl'), 'utf-8').trim().split('\n').pop() as string);

  it('takes task and repo from --task and --repo, which win over the environment', () => {
    seed();
    run(['lookup', 'narrow', '--task', 'flag-task', '--repo=flag/repo'], { WISDOM_TASK: 'env-task', WISDOM_REPO: 'env/repo' });
    expect(lastLog()).toMatchObject({ task: 'flag-task', repo: 'flag/repo' });
  });

  it('falls back to WISDOM_TASK and WISDOM_REPO, and to null when they are blank', () => {
    seed();
    run(['lookup', 'narrow'], { WISDOM_TASK: 'env-task', WISDOM_REPO: 'env/repo' });
    expect(lastLog()).toMatchObject({ task: 'env-task', repo: 'env/repo' });
    run(['lookup', 'narrow'], { WISDOM_TASK: '  ', WISDOM_REPO: '' });
    expect(lastLog()).toMatchObject({ task: null, repo: null });
  });

  it('rejects a --task flag with no value', () => {
    expect(run(['lookup', 'x', '--task']).code).toBe(2);
  });
});

describe('reads never change entries', () => {
  it('leaves every entry file byte-identical after every command; only lookups.jsonl is written', () => {
    seed();
    const snapshot = () => {
      const out: Record<string, string> = {};
      for (const layer of ['core', 'values', 'techniques', 'precedents']) {
        for (const f of readdirSync(join(dir, layer))) out[`${layer}/${f}`] = readFileSync(join(dir, layer, f), 'utf-8');
      }
      return out;
    };
    const before = snapshot();
    for (const args of [['validate', '--strict'], ['list'], ['show', 'w-alpha'], ['lookup', 'narrow test'], ['lookup', 'deploy risk', '--point', 'merge'], ['graph'], ['graph', '--json', '--around', 'w-alpha', '--hops', '3'], ['fingerprint'], ['fingerprint', '--layer', 'techniques', '--json']]) run(args);
    // A refused store is read the same way: nothing but the lookup log line changes.
    for (const args of [['validate'], ['list'], ['lookup', 'narrow test'], ['graph']]) run([...args, '--core-fingerprint', 'f'.repeat(64)]);
    expect(snapshot()).toEqual(before);
    expect(readdirSync(dir).sort()).toEqual(['core', 'lookups.jsonl', 'precedents', 'techniques', 'values']);
  });

  it('answers the same query identically on every call', () => {
    seed();
    const a = run(['lookup', 'narrow test deploy testing', '--no-log']).out;
    for (let i = 0; i < 5; i++) expect(run(['lookup', 'narrow test deploy testing', '--no-log']).out).toBe(a);
  });
});

describe('usage errors', () => {
  it('exits 2 when show gets no id', () => {
    expect(run(['show']).code).toBe(2);
  });

  it('rejects a lookup with no situation, a bad --point, a bad --role or a bad --limit', () => {
    seed();
    expect(run(['lookup']).code).toBe(2);
    expect(run(['lookup', '   ']).code).toBe(2);
    expect(run(['lookup', 'narrow', '--point', 'bogus']).err).toContain('--point must be one of');
    expect(run(['lookup', 'narrow', '--role', 'bogus']).err).toContain('--role must be one of');
    expect(run(['lookup', 'narrow', '--limit', '1.5']).code).toBe(2);
    expect(run(['lookup', 'narrow', '--limit', 'abc']).code).toBe(2);
  });
});

describe('show on a precedent', () => {
  it('prints the precedent body exactly once', () => {
    seed();
    mkdirSync(join(dir, 'precedents'), { recursive: true });
    writeFileSync(join(dir, 'precedents', 'p-one.md'), `---\n${yamlOf({ id: 'p-one', situation: 'speed vs safety', ruling: 'win', winner: 'w-alpha', loser: 'w-beta', cue: 'blast radius', created: '2026-02-01', sources: SRC3 })}\n---\nUnique body sentence.\n`);
    const out = run(['show', 'p-one']).out;
    expect(out.match(/Unique body sentence\./g)?.length).toBe(1);
    expect(out).toContain('p-one [precedent, win] w-alpha beats w-beta');
    expect(out).toContain('situation: speed vs safety');
  });
});

describe('what the store reads', () => {
  const raw = (layer: string, name: string, text: string) => { mkdirSync(join(dir, layer), { recursive: true }); writeFileSync(join(dir, layer, name), text); };

  it('ignores files that are not .md', () => {
    write('techniques', 'w-alpha', entry());
    raw('techniques', 'notes.txt', 'not an entry');
    raw('techniques', '.DS_Store', 'junk');
    raw('techniques', 'w-alpha.md.bak', `---\n${yamlOf(entry())}\n---\n`);
    const r = JSON.parse(run(['validate', '--json']).out);
    expect(r.checked).toBe(1);
    expect(r.errors).toEqual([]);
  });

  it('rejects frontmatter that is not a YAML mapping', () => {
    raw('techniques', 'w-list.md', '---\n- a\n- b\n---\n');
    raw('techniques', 'w-scalar.md', '---\njust some text\n---\n');
    raw('techniques', 'w-empty.md', '---\n\n---\n');
    const r = validateJson();
    expect(r.code).toBe(1);
    expect(r.errors.map((e) => `${e.file}: ${e.message}`).sort()).toEqual([
      'techniques/w-empty.md: frontmatter must be a YAML mapping',
      'techniques/w-list.md: frontmatter must be a YAML mapping',
      'techniques/w-scalar.md: frontmatter must be a YAML mapping',
    ]);
  });

  it('reads the files of a layer in sorted filename order', () => {
    // 25 names in a shuffled, non-sorted creation order: a filesystem is very unlikely to hand them back sorted by luck.
    const names = Array.from({ length: 25 }, (_, i) => `w-n${String(i).padStart(2, '0')}`);
    const shuffled = names.map((_, i) => names[(i * 7 + 3) % 25]);
    expect(shuffled).not.toEqual(names);
    for (const n of shuffled) write('techniques', n, entry({ id: n }));
    expect(JSON.parse(run(['list', '--json']).out).map((e: { id: string }) => e.id)).toEqual(names);
  });
});

describe('WISDOM_DIR that is not a directory', () => {
  let file: string;
  beforeEach(() => { file = join(dir, 'plain-file'); writeFileSync(file, 'not a store'); });
  const runAt = (args: string[]) => run(args, { WISDOM_DIR: file });

  it('is a validate error with exit 1', () => {
    const r = runAt(['validate']);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`error: WISDOM_DIR ${file} is not a directory`);
    const j = JSON.parse(runAt(['validate', '--json']).out);
    expect(j).toMatchObject({ ok: false, exists: false, checked: 0 });
    expect(j.errors[0].message).toBe(`WISDOM_DIR ${file} is not a directory`);
  });

  it('is a stderr note for list and lookup, and lookup still answers with no entry, exit 0, and logs nothing', () => {
    const l = runAt(['list']);
    expect(l).toMatchObject({ code: 0, out: '' });
    expect(l.err).toContain('is not a directory');
    const k = runAt(['lookup', 'narrow test']);
    expect(k.code).toBe(0);
    expect(k.out.trim()).toBe('no matching entry');
    expect(k.err).toContain('is not a directory');
    expect(readFileSync(file, 'utf-8')).toBe('not a store');
  });
});

describe('performance', () => {
  it('looks up in a 1,000-entry store in well under 2 seconds', () => {
    for (let i = 0; i < 1000; i++) write('techniques', `w-e${i}`, entry({ id: `w-e${i}`, claim: `claim number ${i} about topic${i % 50}` }));
    const t0 = Date.now();
    const r = run(['lookup', 'topic7 claim', '--no-log']);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.out).toContain('topic7');
  });
});
