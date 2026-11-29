// agent-wisdom: a read-only, deterministic store of conditional wisdom for AI
// agents. This module is the library: load a directory of Markdown entry files,
// validate them, list/show them, and look entries up for a situation. It makes
// no model call and no network call. The only write it ever does is one append
// to the lookup log, and that write fails open. See docs/requirements.md.
import { appendFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseDocument } from 'yaml';

export const LAYERS = ['core', 'values', 'techniques', 'precedents'] as const;
export type Layer = (typeof LAYERS)[number];
const LAYER_KIND: Record<string, string> = { core: 'core', values: 'value', techniques: 'technique' };
export const TRIGGERS = ['commit', 'pr-create', 'merge', 'reply', 'plan', 'triage', 'review', 'any'];
export const SOURCE_KINDS = ['lesson', 'notebook', 'correction', 'wisdom-kb', 'citation', 'operator', 'research'];
const STATUSES = ['candidate', 'active', 'retired'];
export const ROLES = ['critic', 'debate', 'hook', 'human'];
export const MAX_LIMIT = 3;
const MIN_TOKEN = 3;
const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'has', 'have', 'had',
  'not', 'but', 'you', 'your', 'our', 'its', 'into', 'about', 'when', 'what', 'which', 'who', 'how',
  'why', 'can', 'will', 'should', 'would', 'could', 'then', 'than', 'there', 'their', 'them', 'they',
]);

export interface Entry {
  layer: Layer;
  file: string;
  id: string;
  fm: Record<string, any>;
  body: string;
}
export interface Issue { level: 'error' | 'warning'; file: string; message: string }
export interface Store {
  dir: string;
  exists: boolean;
  /** True when `dir` exists but is not a directory (for example `WISDOM_DIR` names a regular file). */
  notDirectory: boolean;
  /** Number of `.md` files read, including the ones that failed to parse. */
  checked: number;
  entries: Entry[];
  precedents: Entry[];
  issues: Issue[];
  /** Files of core/values/techniques entries that have at least one error. Lookup does not serve them. */
  invalid: string[];
}

/**
 * The store directory: `$WISDOM_DIR` (trimmed, a leading `~` expanded), else
 * `~/.agent-wisdom`. `~` resolves against the HOME of the env passed in, so a
 * caller (or a test) that injects an env never reads the real home directory.
 */
export function resolveStoreDir(env: NodeJS.ProcessEnv): string {
  const home = env.HOME || env.USERPROFILE || homedir();
  const raw = env.WISDOM_DIR?.trim();
  if (!raw) return join(home, '.agent-wisdom');
  if (raw === '~') return home;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(home, raw.slice(2));
  return raw;
}

function splitFrontmatter(text: string): { yaml: string; body: string } | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text);
  return m ? { yaml: m[1], body: (m[2] ?? '').trim() } : null;
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `YYYY-MM-DD`, optionally followed by a time, that names a real calendar day. */
function isIsoDate(v: unknown): boolean {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}(T[\w:.+-]+Z?)?$/.test(v)) return false;
  const day = v.slice(0, 10);
  return !Number.isNaN(Date.parse(v)) && new Date(day).toISOString().slice(0, 10) === day;
}

/** The words of a tag that can match a query: the same tokens a query is split into. */
export function tagTokens(tag: string): string[] {
  return tokenize(tag);
}

function validateSources(fm: Record<string, any>, err: (m: string) => void, required: boolean): void {
  if (fm.sources === undefined) { if (required) err('sources is required'); return; }
  if (!Array.isArray(fm.sources)) { err('sources must be a list'); return; }
  fm.sources.forEach((s: any, i: number) => {
    if (!isObj(s)) return err(`sources[${i}] must be an object`);
    if (!SOURCE_KINDS.includes(s.kind)) err(`sources[${i}].kind must be one of ${SOURCE_KINDS.join('|')}`);
    if (!isStr(s.ref)) err(`sources[${i}].ref is required`);
    if (s.task !== undefined && !isStr(s.task)) err(`sources[${i}].task must be a string`);
  });
}

/** Schema checks that need no other entry. Returns error messages. */
function schemaErrors(e: Entry): string[] {
  const out: string[] = [];
  const err = (m: string) => out.push(m);
  const fm = e.fm;
  const idRe = e.layer === 'precedents' ? /^p-[a-z0-9][a-z0-9-]*$/ : /^w-[a-z0-9][a-z0-9-]*$/;
  if (!isStr(fm.id)) err('id is required');
  else {
    if (!idRe.test(fm.id)) err(`id "${fm.id}" must match ${idRe.source}`);
    if (fm.id !== e.id) err(`id "${fm.id}" does not match filename stem "${e.id}"`);
  }
  if (!isIsoDate(fm.created)) err('created must be an ISO date');
  if (e.layer === 'precedents') {
    if (!isStr(fm.situation)) err('situation is required');
    if (!['win', 'draw', 'open'].includes(fm.ruling)) err('ruling must be one of win|draw|open');
    if (fm.ruling === 'win') {
      if (!isStr(fm.winner)) err('winner is required when ruling is win');
      if (!isStr(fm.loser)) err('loser is required when ruling is win');
    }
    if (!isStr(fm.cue)) err('cue is required');
    validateSources(fm, err, true);
    return out;
  }
  if (!isStr(fm.kind) || !['core', 'value', 'technique'].includes(fm.kind)) err('kind must be one of core|value|technique');
  else if (fm.kind !== LAYER_KIND[e.layer]) err(`kind "${fm.kind}" does not match layer ${e.layer}/ (expected "${LAYER_KIND[e.layer]}")`);
  if (!isStr(fm.claim)) err('claim is required');
  else if (fm.claim.length > 300) err(`claim is ${fm.claim.length} characters (max 300)`);
  if (!isStr(fm.applies_when)) err('applies_when is required');
  if (!isStr(fm.fails_when)) err('fails_when is required');
  const needOpp = fm.kind !== 'core';
  if (fm.opposite === undefined) { if (needOpp) err('opposite is required'); }
  else if (!isObj(fm.opposite)) err('opposite must be an object');
  else {
    if (needOpp && !isStr(fm.opposite.text)) err('opposite.text is required');
    if (needOpp && !isStr(fm.opposite.cue)) err('opposite.cue is required');
    if (fm.opposite.entry !== undefined && !isStr(fm.opposite.entry)) err('opposite.entry must be a string id');
  }
  if (!Array.isArray(fm.triggers) || fm.triggers.length === 0) err('triggers must be a non-empty list');
  else for (const t of fm.triggers) if (!TRIGGERS.includes(t)) err(`trigger "${t}" must be one of ${TRIGGERS.join('|')}`);
  if (!Array.isArray(fm.tags) || !fm.tags.every((t: unknown) => typeof t === 'string')) err('tags must be a list of strings');
  validateSources(fm, err, true);
  if (!STATUSES.includes(fm.status)) err('status must be one of candidate|active|retired');
  if (!isIsoDate(fm.updated)) err('updated must be an ISO date');
  return out;
}

/** Warnings about an entry that is valid but probably not doing what its author hopes. */
function tagWarnings(fm: Record<string, any>): string[] {
  if (!Array.isArray(fm.tags)) return [];
  return fm.tags
    .filter((t: unknown): t is string => typeof t === 'string' && tagTokens(t).length === 0)
    .map((t: string) => `tag "${t}" can never match a query: it has no word of ${MIN_TOKEN}+ letters or digits (other than a stopword)`);
}

/**
 * Effective source count. Sources are de-duplicated by (kind, ref, task) first;
 * then all `wisdom-kb` sources together count as one source and add at most one task.
 */
export function effectiveSources(sources: any[]): { count: number; tasks: number } {
  const seen = new Set<string>();
  const unique = sources.filter((s) => {
    const key = JSON.stringify([s?.kind ?? null, s?.ref ?? null, s?.task ?? null]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const real = unique.filter((s) => s?.kind !== 'wisdom-kb');
  const kb = unique.filter((s) => s?.kind === 'wisdom-kb');
  const tasks = new Set<string>(real.map((s) => s?.task).filter(isStr));
  const kbTask = kb.map((s) => s?.task).find(isStr);
  if (kbTask) tasks.add(kbTask);
  return { count: real.length + (kb.length ? 1 : 0), tasks: tasks.size };
}

export function loadStore(dir: string): Store {
  const store: Store = { dir, exists: false, notDirectory: false, checked: 0, entries: [], precedents: [], issues: [], invalid: [] };
  try {
    const st = statSync(dir);
    store.exists = st.isDirectory();
    store.notDirectory = !st.isDirectory();
  } catch { store.exists = false; }
  if (!store.exists) return store;
  const add = (level: Issue['level'], file: string, message: string) => store.issues.push({ level, file, message });
  const seen = new Map<string, string>();
  for (const layer of LAYERS) {
    const ldir = join(dir, layer);
    let names: string[];
    try {
      if (!statSync(ldir).isDirectory()) { add('error', `${layer}/`, `${layer} exists but is not a directory`); continue; }
      names = readdirSync(ldir).filter((n) => n.endsWith('.md')).sort();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') add('error', `${layer}/`, `unreadable: ${(e as Error).message}`);
      continue;
    }
    for (const name of names) {
      const file = `${layer}/${name}`;
      store.checked++;
      let text: string;
      try { text = readFileSync(join(ldir, name), 'utf-8'); } catch (e) { add('error', file, `unreadable: ${(e as Error).message}`); continue; }
      const parts = splitFrontmatter(text.replace(/^\uFEFF/, ''));
      if (!parts) { add('error', file, 'missing YAML frontmatter (--- block)'); continue; }
      // logLevel 'error' keeps the yaml library from printing warnings; they are reported as issues instead.
      const doc = parseDocument(parts.yaml, { logLevel: 'error' });
      if (doc.errors.length) { add('error', file, `unparseable YAML: ${doc.errors[0].message.split('\n')[0]}`); continue; }
      for (const w of doc.warnings) add('warning', file, `YAML warning: ${w.message.split('\n')[0]}`);
      const fm: unknown = doc.toJS();
      if (!isObj(fm)) { add('error', file, 'frontmatter must be a YAML mapping'); continue; }
      const entry: Entry = { layer, file, id: name.slice(0, -3), fm, body: parts.body };
      for (const m of schemaErrors(entry)) add('error', file, m);
      if (layer !== 'precedents') for (const m of tagWarnings(fm)) add('warning', file, m);
      const key = isStr(fm.id) ? fm.id : entry.id;
      const prev = seen.get(key);
      if (prev) add('error', file, `duplicate id "${key}" (also in ${prev})`);
      else seen.set(key, file);
      (layer === 'precedents' ? store.precedents : store.entries).push(entry);
    }
  }
  const ids = new Set(store.entries.map((e) => e.fm.id));
  for (const e of store.entries) {
    const ref = e.fm.opposite?.entry;
    if (isStr(ref) && !ids.has(ref)) add('error', e.file, `opposite.entry "${ref}" does not exist`);
    if (e.fm.status === 'active' && (e.fm.kind === 'technique' || e.fm.kind === 'value') && Array.isArray(e.fm.sources)) {
      const eff = effectiveSources(e.fm.sources);
      if (eff.count < 3) add('warning', e.file, `active ${e.fm.kind} has ${eff.count} source(s) (need 3; wisdom-kb counts as one in total)`);
      if (eff.tasks < 2) add('warning', e.file, `active ${e.fm.kind} has sources from ${eff.tasks} distinct task(s) (need 2)`);
    }
  }
  for (const p of store.precedents) {
    for (const k of ['winner', 'loser']) {
      if (isStr(p.fm[k]) && !ids.has(p.fm[k])) add('error', p.file, `${k} "${p.fm[k]}" does not exist`);
    }
  }
  const bad = new Set(store.issues.filter((i) => i.level === 'error' && !i.file.startsWith('precedents/') && i.file.endsWith('.md')).map((i) => i.file));
  store.invalid = [...bad];
  return store;
}

export function tokenize(text: string): string[] {
  const out = new Set<string>();
  for (const t of text.toLowerCase().split(/[^a-z0-9]+/)) if (t.length >= MIN_TOKEN && !STOPWORDS.has(t)) out.add(t);
  return [...out];
}

export interface Scored { entry: Entry; score: number }

/** A tag matches when it has at least one word and every one of its words is a query token. */
function tagMatches(tag: string, queryTokens: Set<string>): boolean {
  const parts = tagTokens(tag);
  return parts.length > 0 && parts.every((p) => queryTokens.has(p));
}

export function lookupEntries(store: Store, query: string, point?: string): Scored[] {
  const qt = tokenize(query);
  const qset = new Set(qt);
  const invalid = new Set(store.invalid);
  const out: Scored[] = [];
  for (const e of store.entries) {
    const fm = e.fm;
    if (invalid.has(e.file)) continue;
    if (!(fm.status === 'active' || e.layer === 'core')) continue;
    if (point && !(Array.isArray(fm.triggers) && (fm.triggers.includes(point) || fm.triggers.includes('any')))) continue;
    const text = new Set(tokenize(`${fm.claim ?? ''} ${fm.applies_when ?? ''}`));
    const tags = new Set<string>((Array.isArray(fm.tags) ? fm.tags : []).filter((t: unknown): t is string => typeof t === 'string').map((t: string) => t.toLowerCase().trim()));
    let score = 0;
    for (const t of qt) if (text.has(t)) score += 1;
    for (const tag of tags) if (tagMatches(tag, qset)) score += 2;
    if (score >= 1) out.push({ entry: e, score });
  }
  return out.sort((a, b) => b.score - a.score || (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0));
}

const HELP = `wisdom - read-only CLI over a store of conditional wisdom entries

Store: $WISDOM_DIR (trimmed, a leading ~ expanded), else ~/.agent-wisdom.
Layout: <layer>/<id>.md with layers core/, values/, techniques/, precedents/.

Usage:
  wisdom validate [--strict] [--json]
      Check every entry. Exit 1 on errors. --strict turns warnings into errors.
      A missing store directory is a note, exit 0.
  wisdom list [--layer core|values|techniques|precedents] [--status S] [--json]
      One line per entry; the claim is cut to 100 characters.
  wisdom show <id> [--json]
      Print one entry or precedent. Exit 1 if the id is unknown.
  wisdom lookup "<situation>" [--point <trigger>] [--limit N] [--role critic|debate|hook|human]
                [--task <id>] [--repo <name>] [--json] [--no-log]
      Deterministic keyword match over active entries plus all core entries.
      Entries that fail validation are skipped (see wisdom validate).
      Returns at most 3 entries (--limit is clamped to 3), or none.
      --point: commit|pr-create|merge|reply|plan|triage|review|any
      Appends one JSON line to <store>/lookups.jsonl unless --no-log.
  wisdom --help

Env: WISDOM_DIR, WISDOM_TASK, WISDOM_REPO (the last two label the lookup log; --task and --repo override them).
`;

export interface Io { out: (s: string) => void; err: (s: string) => void }

interface Parsed { pos: string[]; flags: Record<string, string | true> }
const VALUE_FLAGS = new Set(['layer', 'status', 'point', 'limit', 'role', 'task', 'repo']);
const BOOL_FLAGS = new Set(['strict', 'json', 'no-log', 'help']);

function parseArgs(argv: string[]): Parsed | string {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const [name, inline] = a.slice(2).split(/=(.*)/s, 2);
    if (BOOL_FLAGS.has(name)) flags[name] = true;
    else if (VALUE_FLAGS.has(name)) {
      const v = inline !== undefined ? inline : argv[++i];
      if (v === undefined) return `--${name} needs a value`;
      flags[name] = v;
    } else return `unknown option --${name}`;
  }
  return { pos, flags };
}

function oneLine(s: unknown): string { return String(s ?? '').replace(/\s+/g, ' ').trim(); }

function summary(e: Entry): Record<string, unknown> {
  const fm = e.fm;
  return { id: fm.id ?? e.id, layer: e.layer, kind: fm.kind ?? null, status: fm.status ?? null, claim: fm.claim ?? fm.situation ?? null };
}

function renderEntry(e: Entry, score?: number): string {
  const fm = e.fm;
  if (e.layer === 'precedents') {
    const lines = [`${fm.id} [precedent, ${fm.ruling}]${fm.winner ? ` ${fm.winner} beats ${fm.loser}` : ''}`, `  situation: ${oneLine(fm.situation)}`, `  cue: ${oneLine(fm.cue)}`];
    return lines.join('\n');
  }
  const lines = [`${fm.id} [${fm.kind}${score !== undefined ? `, score ${score}` : ''}] ${oneLine(fm.claim)}`,
    `  applies: ${oneLine(fm.applies_when)}`, `  fails: ${oneLine(fm.fails_when)}`];
  if (fm.opposite?.text) lines.push(`  opposite: ${oneLine(fm.opposite.text)}${fm.opposite.entry ? ` (${fm.opposite.entry})` : ''}`);
  if (fm.opposite?.cue) lines.push(`  cue: ${oneLine(fm.opposite.cue)}`);
  return lines.join('\n');
}

const nonEmpty = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

export function runWisdomCli(argv: string[], opts: { env?: NodeJS.ProcessEnv; io?: Io; now?: () => Date } = {}): number {
  const env = opts.env ?? process.env;
  const io: Io = opts.io ?? { out: (s) => process.stdout.write(s + '\n'), err: (s) => process.stderr.write(s + '\n') };
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') { io.out(HELP.trimEnd()); return cmd ? 0 : 2; }
  const parsed = parseArgs(rest);
  if (typeof parsed === 'string') { io.err(`wisdom: ${parsed}`); return 2; }
  const { pos, flags } = parsed;
  if (flags.help) { io.out(HELP.trimEnd()); return 0; }
  const json = flags.json === true;
  const dir = resolveStoreDir(env);
  const store = loadStore(dir);
  const noStore = store.notDirectory
    ? `wisdom: note: WISDOM_DIR ${dir} is not a directory (nothing to read)`
    : `wisdom: note: store directory ${dir} does not exist (nothing to read)`;
  const printJson = (v: unknown) => io.out(JSON.stringify(v, null, 2));

  switch (cmd) {
    case 'validate': {
      if (store.notDirectory) {
        const message = `WISDOM_DIR ${dir} is not a directory`;
        if (json) printJson({ ok: false, store: dir, exists: false, checked: 0, errors: [{ file: '.', message }], warnings: [] });
        else io.out(`error: ${message}`);
        return 1;
      }
      if (!store.exists) {
        if (json) printJson({ ok: true, store: dir, exists: false, checked: 0, errors: [], warnings: [] }); else io.err(noStore);
        return 0;
      }
      const strict = flags.strict === true;
      const errors = store.issues.filter((i) => i.level === 'error' || strict);
      const warnings = store.issues.filter((i) => i.level === 'warning' && !strict);
      const fmt = (i: Issue) => ({ file: i.file, message: i.message });
      const n = store.checked;
      if (json) printJson({ ok: errors.length === 0, store: dir, exists: true, checked: n, errors: errors.map(fmt), warnings: warnings.map(fmt) });
      else {
        for (const i of errors) io.out(`error: ${i.file}: ${i.message}`);
        for (const i of warnings) io.out(`warning: ${i.file}: ${i.message}`);
        io.out(`${n} file(s) checked: ${errors.length} error(s), ${warnings.length} warning(s)`);
      }
      return errors.length ? 1 : 0;
    }
    case 'list': {
      const layer = flags.layer;
      if (layer !== undefined && !LAYERS.includes(layer as Layer)) { io.err(`wisdom: --layer must be one of ${LAYERS.join('|')}`); return 2; }
      if (!store.exists) { io.err(noStore); if (json) printJson([]); return 0; }
      let all = [...store.entries, ...store.precedents];
      if (layer) all = all.filter((e) => e.layer === layer);
      if (typeof flags.status === 'string') all = all.filter((e) => e.fm.status === flags.status);
      if (json) printJson(all.map(summary));
      else if (!all.length) io.out('no entries');
      else for (const e of all) { const s = summary(e); io.out(`${s.id}\t${e.layer}\t${s.kind ?? '-'}\t${s.status ?? '-'}\t${oneLine(s.claim).slice(0, 100)}`); }
      return 0;
    }
    case 'show': {
      const id = pos[0];
      if (!id) { io.err('wisdom: show needs an <id>'); return 2; }
      const e = [...store.entries, ...store.precedents].find((x) => x.fm.id === id);
      if (!e) { io.err(`wisdom: no entry with id "${id}"`); return 1; }
      if (json) printJson({ ...e.fm, layer: e.layer, body: e.body });
      else {
        io.out(renderEntry(e));
        if (e.layer !== 'precedents') io.out(`  triggers: ${(e.fm.triggers ?? []).join(', ')}\n  tags: ${(e.fm.tags ?? []).join(', ')}\n  status: ${e.fm.status}`);
        if (e.body) io.out(`\n${e.body}`);
      }
      return 0;
    }
    case 'lookup': {
      const query = pos.join(' ').trim();
      if (!query) { io.err('wisdom: lookup needs a "<situation>" string'); return 2; }
      const point = typeof flags.point === 'string' ? flags.point : undefined;
      if (point && !TRIGGERS.includes(point)) { io.err(`wisdom: --point must be one of ${TRIGGERS.join('|')}`); return 2; }
      const role = typeof flags.role === 'string' ? flags.role : undefined;
      if (role && !ROLES.includes(role)) { io.err(`wisdom: --role must be one of ${ROLES.join('|')}`); return 2; }
      let limit = MAX_LIMIT;
      if (flags.limit !== undefined) {
        limit = Number(flags.limit);
        if (!Number.isInteger(limit) || limit < 1) { io.err('wisdom: --limit must be a positive integer'); return 2; }
        limit = Math.min(limit, MAX_LIMIT);
      }
      if (store.invalid.length) {
        io.err(`wisdom: note: ${store.invalid.length} entr${store.invalid.length === 1 ? 'y' : 'ies'} failed validation and ${store.invalid.length === 1 ? 'was' : 'were'} skipped; run \`wisdom validate\``);
      }
      if (store.notDirectory) io.err(noStore);
      const hits = lookupEntries(store, query, point).slice(0, limit);
      if (flags['no-log'] !== true && store.exists) {
        try {
          const line = {
            ts: (opts.now ?? (() => new Date()))().toISOString(),
            task: nonEmpty(flags.task) ?? nonEmpty(env.WISDOM_TASK), repo: nonEmpty(flags.repo) ?? nonEmpty(env.WISDOM_REPO),
            role: role ?? null, point: point ?? null, query: query.slice(0, 400),
            returned: hits.map((h) => ({ id: h.entry.fm.id, score: h.score })),
          };
          appendFileSync(join(dir, 'lookups.jsonl'), JSON.stringify(line) + '\n');
        } catch { /* fail open: logging never fails the lookup */ }
      }
      if (json) printJson(hits.map((h) => ({ ...summary(h.entry), score: h.score, applies_when: h.entry.fm.applies_when, fails_when: h.entry.fm.fails_when, opposite: h.entry.fm.opposite ?? null })));
      else if (!hits.length) io.out('no matching entry');
      else io.out(hits.map((h) => renderEntry(h.entry, h.score)).join('\n\n'));
      return 0;
    }
    default:
      io.err(`wisdom: unknown command "${cmd}" (try wisdom --help)`);
      return 2;
  }
}
