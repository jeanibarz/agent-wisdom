// agent-wisdom: a deterministic store of conditional wisdom for AI agents. This
// module is the library: load a directory of Markdown entry files, validate
// them, list/show them, look entries up for a situation, fingerprint a layer,
// and apply an approved entry. It makes no model call and no network call. Reads
// never change entries: the lookup log is the one write a read makes, and it
// fails open. The only writer of entries is `wisdom apply`, which needs an
// approval record and logs it. See docs/requirements.md.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, constants as fsConstants, fstatSync, ftruncateSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync,
  realpathSync, rmdirSync, statSync, unlinkSync, utimesSync, writeFileSync, writeSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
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

/**
 * Shape checks on the typed link fields (FR-LINK-001..004). Each field is legal
 * on one kind of file only; a link written where it means nothing is an error,
 * so it is never silently ignored.
 */
function linkSchemaErrors(e: Entry, err: (m: string) => void): void {
  const fm = e.fm;
  const isPrecedent = e.layer === 'precedents';
  if (fm.supersedes !== undefined) {
    if (isPrecedent) err('supersedes is only allowed on a core, value or technique entry (a precedent narrows another with distinguishes)');
    else if (!Array.isArray(fm.supersedes)) err('supersedes must be a list of entry ids');
    else fm.supersedes.forEach((v: unknown, i: number) => { if (!isStr(v)) err(`supersedes[${i}] must be a string id`); });
  }
  if (fm.promotes !== undefined) {
    if (fm.kind !== 'value' || isPrecedent) err('promotes is only allowed on a value entry');
    else if (!isStr(fm.promotes)) err('promotes must be a non-blank string (the value this entry serves)');
  }
  if (fm.distinguishes !== undefined) {
    if (!isPrecedent) err('distinguishes is only allowed on a precedent');
    else if (!isStr(fm.distinguishes)) err('distinguishes must be a string precedent id');
  }
  if (fm.dissent !== undefined) {
    if (!isPrecedent) err('dissent is only allowed on a precedent');
    else if (!Array.isArray(fm.dissent)) err('dissent must be a list of { by, claim, ref? } objects');
    else fm.dissent.forEach((d: unknown, i: number) => {
      if (!isObj(d)) return err(`dissent[${i}] must be an object with by and claim`);
      if (!isStr(d.by)) err(`dissent[${i}].by is required (a non-blank string)`);
      if (!isStr(d.claim)) err(`dissent[${i}].claim is required (a non-blank string)`);
      if (d.ref !== undefined && !isStr(d.ref)) err(`dissent[${i}].ref must be a non-blank string`);
    });
  }
}

/** The ids a file links to through one field, keeping only well-formed string ids. */
function supersedesOf(e: Entry): string[] {
  return e.layer !== 'precedents' && Array.isArray(e.fm.supersedes) ? e.fm.supersedes.filter(isStr) : [];
}
function distinguishesOf(e: Entry): string | null {
  return e.layer === 'precedents' && isStr(e.fm.distinguishes) ? e.fm.distinguishes : null;
}

/**
 * The groups of ids that lie on a cycle of a directed graph given as
 * id -> successor ids: the strongly connected components with more than one
 * member (Tarjan's algorithm). Self-loops are ignored (they are reported as
 * self-references). Every member of a group can reach every other, so each one
 * is on some cycle. Each group is sorted, and the groups are sorted.
 */
export function cycleGroups(edges: Map<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const groups: string[][] = [];
  let next = 0;
  const start = (id: string) => { index.set(id, next); low.set(id, next); next++; stack.push(id); onStack.add(id); };
  // Iterative, so a long chain of links cannot overflow the call stack.
  for (const root of [...edges.keys()].sort(cmp)) {
    if (index.has(root)) continue;
    start(root);
    const work: [string, number][] = [[root, 0]]; // a node and the position of its next successor to visit
    while (work.length) {
      const top = work[work.length - 1];
      const id = top[0];
      const succ = edges.get(id) ?? [];
      if (top[1] < succ.length) {
        const to = succ[top[1]++];
        if (to === id || !edges.has(to)) continue;
        if (!index.has(to)) { start(to); work.push([to, 0]); } else if (onStack.has(to)) low.set(id, Math.min(low.get(id)!, index.get(to)!));
        continue;
      }
      work.pop();
      if (work.length) { const parent = work[work.length - 1][0]; low.set(parent, Math.min(low.get(parent)!, low.get(id)!)); }
      if (low.get(id) === index.get(id)) {
        const group: string[] = [];
        let m: string;
        do { m = stack.pop()!; onStack.delete(m); group.push(m); } while (m !== id);
        if (group.length > 1) groups.push(group.sort(cmp));
      }
    }
  }
  return groups.sort((x, y) => cmp(x[0], y[0]));
}

/** Code-unit order, the same on every platform (unlike localeCompare). */
function cmp(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }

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
  linkSchemaErrors(e, err);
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

/**
 * Load and validate a store. With `overlay`, the file `overlay.file` (a path
 * such as `techniques/w-x.md`) is read as `overlay.text` instead of from disk,
 * and is added if it does not exist yet: `wisdom apply` uses this to validate
 * the store as it would be after the write, before writing anything.
 */
export function loadStore(dir: string, overlay?: { file: string; text: string }): Store {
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
    const extra = overlay && overlay.file.startsWith(`${layer}/`) ? overlay.file.slice(layer.length + 1) : null;
    let names: string[];
    try {
      if (!statSync(ldir).isDirectory()) { add('error', `${layer}/`, `${layer} exists but is not a directory`); continue; }
      names = readdirSync(ldir).filter((n) => n.endsWith('.md')).sort();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') { add('error', `${layer}/`, `unreadable: ${(e as Error).message}`); continue; }
      if (extra === null) continue;
      names = [];
    }
    if (extra !== null && !names.includes(extra)) names = [...names, extra].sort();
    for (const name of names) {
      const file = `${layer}/${name}`;
      store.checked++;
      let text: string;
      try { text = name === extra ? overlay!.text : readFileSync(join(ldir, name), 'utf-8'); } catch (e) { add('error', file, `unreadable: ${(e as Error).message}`); continue; }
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
    if (isStr(p.fm.winner) && p.fm.winner === p.fm.loser) add('error', p.file, `winner and loser are the same entry "${p.fm.winner}"`);
  }
  linkChecks(store, ids, add);
  const bad = new Set(store.issues.filter((i) => i.level === 'error' && !i.file.startsWith('precedents/') && i.file.endsWith('.md')).map((i) => i.file));
  store.invalid = [...bad];
  return store;
}

/**
 * The checks that read more than one file: every link must name a file that
 * exists, never itself, and never form a cycle; a superseded entry must be
 * retired; only a draw or open precedent can be distinguished; and the two
 * sides of an opposite pair must not disagree (FR-LINK-005..010).
 */
function linkChecks(store: Store, entryIds: Set<string>, add: (level: Issue['level'], file: string, message: string) => void): void {
  const byId = new Map<string, Entry>();
  for (const e of store.entries) if (isStr(e.fm.id) && !byId.has(e.fm.id)) byId.set(e.fm.id, e);
  const precById = new Map<string, Entry>();
  for (const p of store.precedents) if (isStr(p.fm.id) && !precById.has(p.fm.id)) precById.set(p.fm.id, p);

  for (const e of store.entries) {
    // The filename stem stands in for a missing or non-string id (an error of its own), so messages never say "undefined".
    const self = isStr(e.fm.id) ? e.fm.id : e.id;
    if (e.fm.opposite?.entry === self) add('error', e.file, 'opposite.entry names the entry itself');
    for (const ref of new Set(supersedesOf(e))) {
      if (ref === self) { add('error', e.file, 'supersedes names the entry itself'); continue; }
      const target = byId.get(ref);
      if (!entryIds.has(ref) || !target) { add('error', e.file, `supersedes "${ref}" does not exist`); continue; }
      if (target.fm.status !== 'retired') {
        add('error', target.file, `superseded by "${self}" but its status is ${isStr(target.fm.status) ? target.fm.status : 'not set'} (a superseded entry must be retired)`);
      }
    }
    // Disagreeing opposite pair: A names B, B names C, and C is not A. One-sided is fine.
    const opp = e.fm.opposite?.entry;
    const other = isStr(opp) && opp !== self ? byId.get(opp) : undefined;
    const back = other?.fm.opposite?.entry;
    if (other && isStr(back) && back !== self) {
      add('warning', e.file, `opposite.entry "${opp}" names "${back}" as its own opposite, not this entry (make the pair agree, or drop one side)`);
    }
  }
  for (const p of store.precedents) {
    const ref = distinguishesOf(p);
    if (ref === null) continue;
    if (ref === p.fm.id) { add('error', p.file, 'distinguishes names the precedent itself'); continue; }
    const target = precById.get(ref);
    if (!target) { add('error', p.file, `distinguishes "${ref}" does not exist (it must name a precedent)`); continue; }
    if (target.fm.ruling === 'win') add('error', p.file, `distinguishes "${ref}", whose ruling is win (only a draw or open precedent can be narrowed)`);
  }

  const report = (groups: string[][], files: Map<string, Entry>, field: string) => {
    for (const g of groups) {
      for (const id of g) add('error', files.get(id)!.file, `${field} forms a cycle among ${g.join(', ')}`);
    }
  };
  const sup = new Map<string, string[]>();
  for (const [id, e] of byId) sup.set(id, supersedesOf(e).filter((r) => byId.has(r)));
  report(cycleGroups(sup), byId, 'supersedes');
  const dis = new Map<string, string[]>();
  for (const [id, p] of precById) { const r = distinguishesOf(p); dis.set(id, r !== null && precById.has(r) ? [r] : []); }
  report(cycleGroups(dis), precById, 'distinguishes');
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

/**
 * The ids lookup leaves out because they are replaced: an entry replaced,
 * directly or through a chain of valid entries, by a valid served entry, even a
 * core entry (served whatever its status). A candidate replacement hides nothing.
 */
export function supersededIds(store: Store): Set<string> {
  const invalid = new Set(store.invalid);
  const valid = new Map<string, Entry>();
  for (const e of store.entries) if (!invalid.has(e.file) && isStr(e.fm.id)) valid.set(e.fm.id, e);
  const superseded = new Set<string>();
  const queue: string[] = [];
  for (const e of valid.values()) if (e.fm.status === 'active' || e.layer === 'core') queue.push(...supersedesOf(e));
  while (queue.length) {
    const id = queue.pop()!;
    if (superseded.has(id)) continue;
    superseded.add(id);
    const replaced = valid.get(id);
    if (replaced) queue.push(...supersedesOf(replaced));
  }
  return superseded;
}

export function lookupEntries(store: Store, query: string, point?: string): Scored[] {
  const qt = tokenize(query);
  const qset = new Set(qt);
  const invalid = new Set(store.invalid);
  const superseded = supersededIds(store);
  const out: Scored[] = [];
  for (const e of store.entries) {
    const fm = e.fm;
    if (invalid.has(e.file) || superseded.has(fm.id)) continue;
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

export const MAX_HOPS = 3;
export const EDGE_TYPES = ['opposes', 'decides', 'supersedes', 'distinguishes', 'dissent'] as const;
export type EdgeType = (typeof EDGE_TYPES)[number];
export interface GraphNode {
  /** The entry or precedent id; for a dissent, `<precedent id>#dissent-<n>` (1-based). */
  id: string;
  kind: 'core' | 'value' | 'technique' | 'precedent' | 'dissent';
  /** The claim, the situation, or the dissent's claim, whitespace collapsed. */
  text: string;
  status?: string | null;
  promotes?: string | null;
  ruling?: string | null;
  by?: string;
  ref?: string | null;
}
export interface GraphEdge { from: string; to: string; type: EdgeType; role?: 'winner' | 'loser' }
export interface Graph { around: string | null; hops: number | null; nodes: GraphNode[]; edges: GraphEdge[] }

const KIND_OF_LAYER: Record<Layer, GraphNode['kind']> = { core: 'core', values: 'value', techniques: 'technique', precedents: 'precedent' };

/**
 * The link graph of a store, built in memory from the files (DP-2, FR-GRAPH-001).
 * Nodes are the entries and precedents, plus one leaf per dissent on a
 * precedent. Every edge is a link stored in the file it starts from: inverse
 * links are never stored, they are what walking an edge backwards gives. A link
 * whose target does not exist gets no edge (`validate` reports it). With
 * `around`, only the nodes within `hops` links of it, in either direction, are
 * kept, with the dissents of every kept precedent. Output is sorted by id.
 */
export function buildGraph(store: Store, around?: string, hops = 1): Graph {
  const nodes = new Map<string, GraphNode>();
  const owner = new Map<string, string>(); // dissent leaf -> its precedent
  for (const e of [...store.entries, ...store.precedents]) {
    const id = isStr(e.fm.id) ? e.fm.id : e.id;
    if (nodes.has(id)) continue; // a duplicate id is a validate error; the first file read wins
    const fm = e.fm;
    if (e.layer === 'precedents') {
      nodes.set(id, { id, kind: 'precedent', text: oneLine(fm.situation), ruling: isStr(fm.ruling) ? fm.ruling : null });
      if (Array.isArray(fm.dissent)) fm.dissent.forEach((d: unknown, i: number) => {
        if (!isObj(d) || !isStr(d.by) || !isStr(d.claim)) return;
        const did = `${id}#dissent-${i + 1}`;
        nodes.set(did, { id: did, kind: 'dissent', text: oneLine(d.claim), by: oneLine(d.by), ref: isStr(d.ref) ? d.ref : null });
        owner.set(did, id);
      });
    } else {
      const node: GraphNode = { id, kind: KIND_OF_LAYER[e.layer], text: oneLine(fm.claim), status: isStr(fm.status) ? fm.status : null };
      if (e.layer === 'values') node.promotes = isStr(fm.promotes) ? fm.promotes : null;
      nodes.set(id, node);
    }
  }
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  // An edge needs a target of the right kind: a precedent's `distinguishes` names a precedent, every other link an entry.
  const link = (from: string, to: unknown, type: EdgeType, role?: 'winner' | 'loser') => {
    const target = isStr(to) ? nodes.get(to) : undefined;
    if (!target || to === from || target.kind === 'dissent') return;
    if ((target.kind === 'precedent') !== (type === 'distinguishes')) return;
    const key = JSON.stringify([from, to, type, role ?? null]);
    if (seen.has(key)) return;
    seen.add(key);
    edges.push(role ? { from, to: target.id, type, role } : { from, to: target.id, type });
  };
  for (const e of store.entries) {
    const id = isStr(e.fm.id) ? e.fm.id : e.id;
    if (isObj(e.fm.opposite)) link(id, e.fm.opposite.entry, 'opposes');
    for (const to of supersedesOf(e)) link(id, to, 'supersedes');
  }
  for (const p of store.precedents) {
    const id = isStr(p.fm.id) ? p.fm.id : p.id;
    link(id, p.fm.winner, 'decides', 'winner');
    link(id, p.fm.loser, 'decides', 'loser');
    link(id, distinguishesOf(p), 'distinguishes');
  }
  for (const [did, pid] of owner) edges.push({ from: pid, to: did, type: 'dissent' });

  let keep: Set<string> | null = null;
  if (around !== undefined) {
    const adj = new Map<string, string[]>();
    for (const { from, to } of edges) {
      if (owner.has(to)) continue; // dissent leaves ride along with their precedent, they are not a hop
      adj.set(from, [...(adj.get(from) ?? []), to]);
      adj.set(to, [...(adj.get(to) ?? []), from]);
    }
    keep = new Set([around]);
    let frontier = [around];
    for (let h = 0; h < hops && frontier.length; h++) {
      const nextFrontier: string[] = [];
      for (const id of frontier) for (const n of adj.get(id) ?? []) if (!keep.has(n)) { keep.add(n); nextFrontier.push(n); }
      frontier = nextFrontier;
    }
    for (const [did, pid] of owner) if (keep.has(pid)) keep.add(did);
  }
  const kept = (id: string) => keep === null || keep.has(id);
  const edgeKey = (x: GraphEdge) => [x.from, x.type, x.role ?? '', x.to];
  return {
    around: around ?? null,
    hops: around !== undefined ? hops : null,
    nodes: [...nodes.values()].filter((n) => kept(n.id)).sort((a, b) => cmp(a.id, b.id)),
    edges: edges.filter((x) => kept(x.from) && kept(x.to)).sort((a, b) => {
      const ka = edgeKey(a); const kb = edgeKey(b);
      for (let i = 0; i < ka.length; i++) { const c = cmp(ka[i], kb[i]); if (c) return c; }
      return 0;
    }),
  };
}

/** The longest text a Mermaid label shows before it is cut with an ellipsis. */
export const MERMAID_LABEL_MAX = 60;

/**
 * Text made safe for a quoted Mermaid label. Only letters, digits, spaces and
 * a few punctuation marks pass through; every other character, including
 * quotes, brackets, pipes, `<`, `>`, `#`, `%`, `;`, backticks and newlines,
 * becomes a Mermaid entity code (`#34;`), so entry text can never close the
 * label or start new diagram syntax.
 */
export function mermaidText(raw: string, max = MERMAID_LABEL_MAX): string {
  let t = oneLine(raw);
  const chars = [...t]; // code points, so a cut never splits a surrogate pair
  if (chars.length > max) t = `${chars.slice(0, max - 1).join('').trimEnd()}…`;
  let out = '';
  for (const ch of t) out += /^[A-Za-z0-9 .,:!?'()\/+=_-]$/.test(ch) ? ch : `#${ch.codePointAt(0)};`;
  return out;
}

/**
 * The graph as a Mermaid flowchart. Node ids in the diagram are synthetic
 * (`n0`, `n1`, ... in the graph's sorted order) and never come from a file; the
 * real id is the first line of each escaped label. A pair of entries that name
 * each other as opposites is drawn as one two-headed edge.
 */
export function renderMermaid(g: Graph): string {
  const ref = new Map<string, string>();
  g.nodes.forEach((n, i) => ref.set(n.id, `n${i}`));
  const lines = ['flowchart LR'];
  for (const n of g.nodes) {
    const meta = n.kind === 'precedent' ? `precedent, ${n.ruling ?? '?'}`
      : n.kind === 'dissent' ? `dissent by ${n.by}`
      : [n.kind, n.status, n.promotes ? `promotes ${n.promotes}` : null].filter(Boolean).join(', ');
    const label = `"${mermaidText(n.id, 80)}<br/>${mermaidText(meta, 80)}<br/>${mermaidText(n.text)}"`;
    const id = ref.get(n.id)!;
    lines.push(n.kind === 'precedent' ? `  ${id}{{${label}}}` : n.kind === 'dissent' ? `  ${id}>${label}]` : `  ${id}[${label}]`);
  }
  const has = new Set(g.edges.map((x) => `${x.type} ${x.from} ${x.to}`));
  for (const x of g.edges) {
    const from = ref.get(x.from)!; const to = ref.get(x.to)!;
    if (x.type === 'opposes' && has.has(`opposes ${x.to} ${x.from}`)) {
      if (cmp(x.from, x.to) < 0) lines.push(`  ${from} <-->|opposes| ${to}`);
      continue;
    }
    const label = x.role ? `${x.type} ${x.role}` : x.type;
    lines.push(`  ${from} ${x.type === 'dissent' ? '-.->' : '-->'}|${label}| ${to}`);
  }
  return lines.join('\n');
}

/**
 * An open log file: its append descriptor, its size when opened, and whether this open created it.
 * With `rollback` asked for, also `undoFd`: a second descriptor on the same file, for writing and not
 * for appending, that the rollback truncates through (an append-only handle cannot be truncated on Windows).
 */
interface OpenLog { fd: number; size: number; created: boolean; undoFd?: number }

const linked = (path: string) => Object.assign(new Error(`${path} is not a regular file with a single name (it is linked elsewhere)`), { code: 'ELINKED' });

/**
 * Open the log file `path` (`lookups.jsonl` or `approvals.jsonl`) for append,
 * creating it if needed, but only when it is a regular file with no other name.
 * A symlink or a file with another hard link is refused (code `ELINKED`, or
 * `ELOOP` from the open), since an append through it could land in a core
 * entry or outside the store. Where the platform has `O_NOFOLLOW` the open
 * itself refuses a symlink. Where it has none (Windows), the path is checked
 * with lstat before the open, and after it the path must still name the opened
 * file and not be a link, so a symlink put in place between the check and the
 * open is refused too. The checks run before anything is written.
 * With `rollback`, a second descriptor is opened on the file (write-only, no
 * `O_APPEND`, no `O_CREAT`, `O_NOFOLLOW` where there is one) and must be the
 * same file as the first (device and inode), so the caller can undo its append
 * through a handle that is the log itself, never through the path.
 */
function openLog(path: string, rollback = false): OpenLog {
  const noFollow = fsConstants.O_NOFOLLOW;
  const flags = fsConstants.O_WRONLY | fsConstants.O_APPEND | (noFollow ?? 0);
  let exists = true;
  try {
    // Without O_NOFOLLOW the open would follow a symlink.
    if (lstatSync(path).isSymbolicLink() && noFollow === undefined) throw linked(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    exists = false;
  }
  // A new log never gets its target created through a link planted after the check. Where there is O_NOFOLLOW,
  // O_EXCL is enough. On Windows an exclusive create goes through a dangling symlink and creates its target
  // (measured on NTFS), so there the file is created under a random name beside the log and published with a
  // hard link, which fails if the name exists, a link included, and never follows one. Every other open is
  // without O_CREAT: it can never create a file.
  let fd: number | undefined;
  let created = false;
  if (!exists) {
    try {
      if (noFollow !== undefined) fd = openSync(path, flags | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o644);
      else {
        const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
        const held = openSync(tmp, flags | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o644);
        try { linkSync(tmp, path); fd = held; } catch (e) { closeSync(held); throw e; } finally { try { unlinkSync(tmp); } catch { /* gone */ } }
      }
      created = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; // it appeared meanwhile: open it as it is, below
    }
  }
  if (fd === undefined) fd = openSync(path, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw linked(path);
    if (noFollow === undefined) {
      const now = lstatSync(path); // the path must still name the file that was opened, and not through a link
      if (now.isSymbolicLink() || now.dev !== st.dev || now.ino !== st.ino) throw linked(path);
    }
    if (!rollback) return { fd, size: st.size, created };
    // Whatever the path names now, the second handle must be the file the first one is: else it is refused.
    const undoFd = openSync(path, fsConstants.O_WRONLY | (noFollow ?? 0));
    try {
      const again = fstatSync(undoFd);
      if (!again.isFile() || again.dev !== st.dev || again.ino !== st.ino) throw linked(path);
    } catch (e) { closeSync(undoFd); throw e; }
    return { fd, size: st.size, created, undoFd };
  } catch (e) { closeSync(fd); throw e; }
}

/** Append `text` to the log `path` through openLog's checks; `flush` fsyncs. Throws on a refusal or any I/O error. */
function appendLog(path: string, text: string, flush = false): void {
  const { fd } = openLog(path);
  try { writeSync(fd, text); if (flush) fsyncSync(fd); } finally { closeSync(fd); }
}

// ---------------------------------------------------------------------------
// Fingerprint of a layer (FR-FP-001..002)
// ---------------------------------------------------------------------------

/** The first bytes hashed into every fingerprint: names the canonical form, so a future change of it cannot collide. */
export const FINGERPRINT_FORMAT = 'agent-wisdom fingerprint v1';
export interface Fingerprint {
  layer: Layer;
  /** Lowercase hex sha256 of the canonical input. */
  fingerprint: string;
  /** The files hashed, as `<layer>/<name>`, in the order they were hashed. */
  files: string[];
}

/**
 * The bytes of a file as the fingerprint sees them: a leading UTF-8 byte order
 * mark removed, and every CRLF pair turned into LF. Nothing else changes, not
 * even a lone CR, so any other byte change changes the fingerprint. It works on
 * bytes, never on decoded text, so two different invalid UTF-8 sequences can
 * never hash the same.
 */
export function canonicalBytes(buf: Buffer): Buffer {
  const start = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? 3 : 0;
  const out = Buffer.alloc(buf.length - start);
  let n = 0;
  for (let i = start; i < buf.length; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a) continue; // drop the CR of a CRLF pair
    out[n++] = buf[i];
  }
  return out.subarray(0, n);
}

/**
 * The sha256 fingerprint of one layer: exactly the files the store reads (the
 * `.md` files directly inside `<store>/<layer>/`), sorted by name in code-unit
 * order after Unicode NFC normalization (so a macOS and a Linux checkout agree).
 * The hash input is the line `agent-wisdom fingerprint v1`, then for each file
 * `<layer>/<name>`, a NUL byte, the decimal byte length of its canonical
 * content, a NUL byte, and that content. A missing layer (or store) hashes as no
 * files. A layer path that is not a directory, or a file that cannot be read,
 * throws: a partial fingerprint is never returned.
 */
export function fingerprintLayer(dir: string, layer: Layer): Fingerprint {
  const ldir = join(dir, layer);
  let names: string[] = [];
  try {
    if (!statSync(ldir).isDirectory()) throw new Error(`${layer}/ exists but is not a directory`);
    names = readdirSync(ldir).filter((n) => n.endsWith('.md'));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
  }
  const files = names.map((name) => ({ name, key: `${layer}/${name.normalize('NFC')}` })).sort((a, b) => cmp(a.key, b.key));
  const h = createHash('sha256');
  h.update(`${FINGERPRINT_FORMAT}\n`);
  for (const f of files) {
    const content = canonicalBytes(readFileSync(join(ldir, f.name)));
    h.update(Buffer.from(`${f.key}\0${content.length}\0`, 'utf-8'));
    h.update(content);
  }
  return { layer, fingerprint: h.digest('hex'), files: files.map((f) => f.key) };
}

/**
 * The trust check of FR-FP-003: `null` when the store may be used, else the
 * reason it is refused. `pin` is the pinned core fingerprint (`--core-fingerprint`,
 * else `WISDOM_CORE_FINGERPRINT`); `null` (unset or blank) means no check at all.
 * A malformed pin, or a core layer that cannot be fingerprinted, refuses the
 * store: the check fails closed.
 */
export function coreRefusal(dir: string, pin: string | null): string | null {
  if (pin === null) return null;
  if (!/^[0-9a-f]{64}$/i.test(pin)) {
    return `the pinned core fingerprint "${pin.slice(0, 80)}" is not a sha256 hex digest (64 hex characters); the store is refused`;
  }
  let actual: string;
  try { actual = fingerprintLayer(dir, 'core').fingerprint; } catch (e) {
    return `core/ cannot be fingerprinted (${(e as Error).message}); the store is refused`;
  }
  if (actual === pin.toLowerCase()) return null;
  return `the core/ fingerprint ${actual} does not match the pinned ${pin.toLowerCase()}; the store is refused. If core/ was changed on purpose, pin the new value printed by \`wisdom fingerprint\``;
}

/** The pin: the `--core-fingerprint` flag, else `WISDOM_CORE_FINGERPRINT`, trimmed; blank counts as unset. */
function pinOf(flags: Record<string, string | true>, env: NodeJS.ProcessEnv): string | null {
  return nonEmpty(flags['core-fingerprint']) ?? nonEmpty(env.WISDOM_CORE_FINGERPRINT);
}

// ---------------------------------------------------------------------------
// The approval record (FR-APPLY-004)
// ---------------------------------------------------------------------------

export const APPROVAL_METHODS = ['panel', 'operator', 'rule'];
export interface Approval {
  approved_by: string;
  method: 'panel' | 'operator' | 'rule';
  at: string;
  evidence: string[];
  probes?: { passed: boolean; ref?: string };
  dissent?: { by: string; claim: string; ref?: string }[];
}

/** An ISO 8601 date-time with a time and a zone (`Z` or `+hh:mm`), naming a real day. */
function isIsoDateTime(v: unknown): boolean {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v) && isIsoDate(v);
}

/**
 * Schema errors of an approval record; empty when it is valid. Unknown keys are
 * errors (a misspelt key is never silently ignored). For a `value` entry,
 * `probes.passed` must be exactly `true`.
 */
export function approvalErrors(a: unknown, kind?: string): string[] {
  const out: string[] = [];
  if (!isObj(a)) return ['the approval must be a JSON object'];
  const unknown = (o: Record<string, any>, allowed: string[], where: string) => {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) out.push(`${where}${k} is not a field of an approval`);
  };
  unknown(a, ['approved_by', 'method', 'at', 'evidence', 'probes', 'dissent'], 'approval.');
  if (!isStr(a.approved_by)) out.push('approval.approved_by is required (a non-blank string)');
  if (!APPROVAL_METHODS.includes(a.method)) out.push(`approval.method must be one of ${APPROVAL_METHODS.join('|')}`);
  if (!isIsoDateTime(a.at)) out.push('approval.at must be an ISO date-time with a time and a zone (2026-01-02T03:04:05Z)');
  if (!Array.isArray(a.evidence) || a.evidence.length === 0) out.push('approval.evidence must be a non-empty list of strings');
  else a.evidence.forEach((v: unknown, i: number) => { if (!isStr(v)) out.push(`approval.evidence[${i}] must be a non-blank string`); });
  if (a.probes !== undefined) {
    if (!isObj(a.probes)) out.push('approval.probes must be an object { passed, ref? }');
    else {
      unknown(a.probes, ['passed', 'ref'], 'approval.probes.');
      if (typeof a.probes.passed !== 'boolean') out.push('approval.probes.passed must be true or false');
      if (a.probes.ref !== undefined && !isStr(a.probes.ref)) out.push('approval.probes.ref must be a non-blank string');
    }
  }
  if (a.dissent !== undefined) {
    if (!Array.isArray(a.dissent)) out.push('approval.dissent must be a list of { by, claim, ref? } objects');
    else a.dissent.forEach((d: unknown, i: number) => {
      if (!isObj(d)) { out.push(`approval.dissent[${i}] must be an object with by and claim`); return; }
      unknown(d, ['by', 'claim', 'ref'], `approval.dissent[${i}].`);
      if (!isStr(d.by)) out.push(`approval.dissent[${i}].by is required (a non-blank string)`);
      if (!isStr(d.claim)) out.push(`approval.dissent[${i}].claim is required (a non-blank string)`);
      if (d.ref !== undefined && !isStr(d.ref)) out.push(`approval.dissent[${i}].ref must be a non-blank string`);
    });
  }
  if (kind === 'value' && !(isObj(a.probes) && a.probes.passed === true)) out.push('a value entry needs approval.probes.passed: true (the value probes passed)');
  return out;
}

// ---------------------------------------------------------------------------
// The store lock (FR-APPLY-006). A mkdir spinlock with an owner token and
// stale-lock recovery, ported from agent-notebook's withLock and made
// synchronous: the CLI runs one apply per process, with no await inside.
// ---------------------------------------------------------------------------

export const LOCK_NAME = '.wisdom.lock';
const OWNER_FILE = 'owner';
const REAP_DIR = 'reap';
export interface LockTiming {
  /** A lock whose holder has not touched it for this long is stale and may be stolen. */
  staleMs: number;
  /** How long past `staleMs` a waiter keeps trying before it gives up. */
  graceMs: number;
}
export const DEFAULT_LOCK_TIMING: LockTiming = { staleMs: 10_000, graceMs: 2_000 };

function sleepMs(ms: number): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

function readOwner(lock: string): string | null {
  try { return readFileSync(join(lock, OWNER_FILE), 'utf-8').trim() || null; } catch { return null; }
}

function removeLockDir(lock: string): void {
  try { unlinkSync(join(lock, OWNER_FILE)); } catch { /* none */ }
  try { rmdirSync(join(lock, REAP_DIR)); } catch { /* no stealer mid-flight */ }
  rmdirSync(lock);
}

/**
 * Remove `lock` only if it still carries our token, under the `reap` mutex that
 * stealers also take, so a holder that outlived the stale threshold never frees
 * the live lock of the process that stole it. `token === null` (the owner file
 * could not be written) falls back to an unconditional release.
 */
function releaseOwned(lock: string, token: string | null): void {
  if (token === null) { try { removeLockDir(lock); } catch { /* gone */ } return; }
  const reap = join(lock, REAP_DIR);
  let haveMutex = false;
  for (let i = 0; i < 20 && !haveMutex; i++) {
    try { mkdirSync(reap); haveMutex = true; } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      if (code !== 'EEXIST') break;
      sleepMs(5);
    }
  }
  try {
    if (readOwner(lock) !== token) { if (haveMutex) { try { rmdirSync(reap); } catch { /* gone */ } } return; }
    removeLockDir(lock);
  } catch { if (haveMutex) { try { rmdirSync(reap); } catch { /* gone */ } } }
}

/**
 * Steal a stale lock without racing other stealers: stealers serialize on a
 * `reap` directory inside the lock, and re-check under it that the owner token
 * is the one observed and its file is still stale. True only when this call
 * removed the lock.
 */
function stealStale(lock: string, observed: string | null, staleMs: number): boolean {
  const reap = join(lock, REAP_DIR);
  try { mkdirSync(reap); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
      try { if (readOwner(lock) !== observed) return false; removeLockDir(lock); return true; } catch { return false; }
    }
    // Another stealer is mid-flight, unless it died holding `reap`: an aged `reap` is debris.
    try { if (Date.now() - statSync(reap).mtimeMs > staleMs) rmdirSync(reap); } catch { /* raced */ }
    return false;
  }
  try {
    let stale = true;
    if (observed !== null) {
      try { stale = Date.now() - statSync(join(lock, OWNER_FILE)).mtimeMs > staleMs; } catch { stale = false; }
    }
    if (readOwner(lock) !== observed || !stale) { try { rmdirSync(reap); } catch { /* gone */ } return false; }
    removeLockDir(lock);
    return true;
  } catch { try { rmdirSync(reap); } catch { /* gone */ } return false; }
}

/** Thrown when the lock cannot be taken; the apply is refused and nothing is written. */
class LockError extends Error {}

/**
 * Run `fn` holding `<dir>/.wisdom.lock`. A lock left by a crashed holder is
 * stolen once it is older than `staleMs`; a live lock is waited for up to
 * `staleMs + graceMs`, then the call throws LockError. `fn` receives a `touch`
 * that refreshes the lock's age before a slow step.
 */
function withStoreLock<T>(dir: string, timing: LockTiming, fn: (touch: () => void) => T): T {
  const lock = join(dir, LOCK_NAME);
  const budget = timing.staleMs + timing.graceMs;
  const deadline = Date.now() + budget;
  const token = `${process.pid}.${randomBytes(8).toString('hex')}`;
  let owned: string | null = token;
  for (;;) {
    try {
      mkdirSync(lock); // atomic: succeeds only if it did not exist
      try { writeFileSync(join(lock, OWNER_FILE), token, 'utf-8'); } catch (werr) {
        if ((werr as NodeJS.ErrnoException).code === 'ENOENT') continue; // removed under us by a stealer: not ours
        owned = null;
      }
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw new LockError(`cannot take the store lock ${lock}: ${code ?? String(err)}`);
      try {
        const observed = readOwner(lock); // the token first, then the age: a stale age then belongs to this generation
        if (Date.now() - statSync(lock).mtimeMs > timing.staleMs && stealStale(lock, observed, timing.staleMs)) continue;
      } catch { /* the lock vanished: retry */ }
      if (Date.now() > deadline) throw new LockError(`the store is locked (${lock} was not released within ${budget}ms)`);
      sleepMs(20);
    }
  }
  const touch = () => {
    const now = new Date();
    try { utimesSync(lock, now, now); if (owned !== null) utimesSync(join(lock, OWNER_FILE), now, now); } catch { /* best effort */ }
  };
  try { return fn(touch); } finally { releaseOwned(lock, owned); }
}

/** `.<id>.md.<pid>.<hex>.tmp`: the temp name of an entry write. It starts with a dot and does not end in `.md`, so no read ever sees it. */
const ENTRY_TMP_RE = /^\.w-[a-z0-9][a-z0-9-]*\.md\.\d+\.[0-9a-f]+\.tmp$/;

/** Remove the temps a crashed apply left behind. Called under the lock, so no live write owns one. */
function reapEntryTemps(dir: string): void {
  for (const layer of ['values', 'techniques']) {
    let names: string[];
    try { names = readdirSync(join(dir, layer)); } catch { continue; }
    for (const n of names) if (ENTRY_TMP_RE.test(n)) { try { unlinkSync(join(dir, layer, n)); } catch { /* raced */ } }
  }
}

/** Best-effort fsync of a directory, so a rename in it survives a crash. Unsupported on some platforms. */
function fsyncDir(path: string): void {
  let fd: number | undefined;
  try { fd = openSync(path, 'r'); fsyncSync(fd); } catch { /* unsupported */ } finally { if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } } }
}

// ---------------------------------------------------------------------------
// `wisdom apply` (FR-APPLY-001..009)
// ---------------------------------------------------------------------------

export const APPROVAL_LOG = 'approvals.jsonl';
const KIND_LAYER: Record<string, Layer> = { value: 'values', technique: 'techniques' };

export type ApplyRefusal = {
  ok: false;
  /** `core`, `invalid-entry`, `invalid-approval`, `core-fingerprint`, `no-store`, `outside-store`, `locked`, `input` or `io`. */
  reason: string;
  errors: string[];
};
export interface ApplySuccess {
  ok: true;
  id: string;
  layer: Layer;
  file: string;
  /** True when the entry did not exist before. */
  created: boolean;
  /** True when the store already held these exact bytes: nothing was written, logged or committed. */
  unchanged: boolean;
  sha256: string;
  previous_sha256: string | null;
  /** `null` when the store is not a git repository. */
  git: { committed: true; commit: string } | { committed: false; error: string } | null;
}
export type ApplyResult = ApplySuccess | ApplyRefusal;

export interface ApplyOptions {
  /** The pinned core fingerprint, or null for no check. */
  pin?: string | null;
  now?: () => Date;
  lock?: LockTiming;
}

/** Whether `child` is `parent` or lies inside it (both already real paths). */
function within(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Refuses a layer directory that does not resolve to a place of its own inside
 * the store: one that resolves to core/ or into it (reason `core`), or outside
 * the store (reason `outside-store`). A missing layer is fine: apply creates it
 * as a real directory.
 */
function placement(dir: string, layer: Layer): ApplyRefusal | null {
  let realLayer: string;
  try { realLayer = realpathSync(join(dir, layer)); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return refuse('io', `cannot resolve ${layer}/: ${(e as Error).message}`);
  }
  const realStore = realpathSync(dir);
  let realCore = join(realStore, 'core');
  try { realCore = realpathSync(join(dir, 'core')); } catch { /* no core/ yet */ }
  if (within(realCore, realLayer)) return refuse('core', `${layer}/ resolves to ${realLayer}, inside core/; apply never writes core`);
  if (!within(realStore, realLayer) || realLayer === realStore) return refuse('outside-store', `${layer}/ resolves to ${realLayer}, which is not a directory of its own inside the store`);
  return null;
}

/**
 * Refuses an approval log that is not a regular file of the store: appending
 * follows a symlink, so `approvals.jsonl -> core/w-x.md` would write into core.
 */
function logPlacement(dir: string): ApplyRefusal | null {
  const log = join(dir, APPROVAL_LOG);
  let st;
  try { st = lstatSync(log); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return refuse('io', `cannot inspect ${APPROVAL_LOG}: ${(e as Error).message}`);
  }
  if (st.isFile() && st.nlink > 1) {
    // A hard link shares the inode: appending to the log would append to the other name too.
    const coreDir = join(dir, 'core');
    let names: string[] = [];
    try { names = readdirSync(coreDir); } catch { /* no core/ */ }
    const inCore = names.some((n) => { try { const c = statSync(join(coreDir, n)); return c.ino === st.ino && c.dev === st.dev; } catch { return false; } });
    if (inCore) return refuse('core', `${APPROVAL_LOG} is a hard link to a file in core/; apply never writes core`);
    return refuse('outside-store', `${APPROVAL_LOG} has another hard link (${st.nlink} names); it must be a regular file of its own in the store`);
  }
  if (!st.isSymbolicLink()) return null; // a directory or other non-file fails the append, which refuses cleanly
  let real = '';
  try { real = realpathSync(log); } catch { /* dangling */ }
  let realCore = join(realpathSync(dir), 'core');
  try { realCore = realpathSync(join(dir, 'core')); } catch { /* no core/ yet */ }
  if (real && within(realCore, real)) return refuse('core', `${APPROVAL_LOG} is a symlink into core/; apply never writes core`);
  return refuse('outside-store', `${APPROVAL_LOG} is a symlink (to ${real || 'nothing'}); it must be a regular file in the store`);
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const refuse = (reason: string, ...errors: string[]): ApplyRefusal => ({ ok: false, reason, errors });

/** The environment git runs in: the process's, without the variables that would point it at another repository. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX']) delete env[k];
  return env;
}

/**
 * Commit exactly `files` (paths relative to the store) when the store directory
 * is the root of a git work tree. git runs through execFile, never a shell.
 * `git commit -- <files>` commits only those paths, so changes the user had
 * staged stay staged and uncommitted. Fails open: an error is returned, never
 * thrown, and the write it follows stays in place.
 */
function gitCommit(dir: string, files: string[], id: string): ApplySuccess['git'] {
  if (!existsSync(join(dir, '.git'))) return null;
  const opts = { cwd: dir, env: gitEnv(), encoding: 'utf-8' as const, stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'], timeout: 4000 };
  try {
    execFileSync('git', ['add', '--', ...files], opts);
    execFileSync('git', ['commit', '-q', '-m', `wisdom apply ${id}`, '--', ...files], opts);
    return { committed: true, commit: execFileSync('git', ['rev-parse', 'HEAD'], { ...opts, timeout: 1000 }).trim() };
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    const detail = (typeof err.stderr === 'string' && err.stderr.trim()) || err.message;
    return { committed: false, error: oneLine(detail).slice(0, 300) };
  }
}

/**
 * Apply one approved entry to the store: the only command that writes an entry.
 * `entry` is the complete file (frontmatter and body) and is written verbatim;
 * its kind picks the layer (`value` -> values/, `technique` -> techniques/).
 * Refused, with nothing changed: a core entry or anything aimed at core; an
 * entry that, written, would add an error or warning to the store (validate
 * --strict on the result); an invalid approval; a store the core fingerprint
 * check refuses. Under the store lock it writes the entry atomically and
 * appends one line to approvals.jsonl, then commits both when the store is a
 * git repository.
 */
export function applyEntry(dir: string, entry: Buffer, approval: unknown, opts: ApplyOptions = {}): ApplyResult {
  const parts = splitFrontmatter(entry.toString('utf-8').replace(/^\uFEFF/, ''));
  if (!parts) return refuse('invalid-entry', 'the entry file has no YAML frontmatter (--- block)');
  const doc = parseDocument(parts.yaml, { logLevel: 'error' });
  if (doc.errors.length) return refuse('invalid-entry', `unparseable YAML: ${doc.errors[0].message.split('\n')[0]}`);
  const fm: unknown = doc.toJS();
  if (!isObj(fm)) return refuse('invalid-entry', 'the frontmatter must be a YAML mapping');
  if (fm.kind === 'core') {
    return refuse('core', 'apply never writes a core entry: core/ changes only by hand, and then the pinned core fingerprint must be updated (`wisdom fingerprint`)');
  }
  const layer = KIND_LAYER[fm.kind];
  if (!layer) {
    if (fm.kind === undefined && (fm.ruling !== undefined || (typeof fm.id === 'string' && fm.id.startsWith('p-')))) {
      return refuse('invalid-entry', 'apply writes value and technique entries only; a precedent is not written by apply');
    }
    return refuse('invalid-entry', 'kind must be value or technique (it picks the layer: values/ or techniques/)');
  }
  const id = fm.id;
  if (typeof id !== 'string' || !/^w-[a-z0-9][a-z0-9-]*$/.test(id)) return refuse('invalid-entry', 'id must match ^w-[a-z0-9][a-z0-9-]*$');
  const approvalIssues = approvalErrors(approval, fm.kind);
  if (approvalIssues.length) return refuse('invalid-approval', ...approvalIssues);
  try { if (!statSync(dir).isDirectory()) return refuse('no-store', `the store ${dir} is not a directory`); } catch {
    return refuse('no-store', `the store directory ${dir} does not exist (apply never creates it)`);
  }
  const file = `${layer}/${id}.md`;
  try {
    return withStoreLock(dir, opts.lock ?? DEFAULT_LOCK_TIMING, (touch) => {
      const refusal = coreRefusal(dir, opts.pin ?? null);
      if (refusal) return refuse('core-fingerprint', refusal);
      reapEntryTemps(dir);
      const before = loadStore(dir);
      const coreIds = new Set<string>();
      for (const e of before.entries) if (e.layer === 'core') { coreIds.add(e.id); if (isStr(e.fm.id)) coreIds.add(e.fm.id); }
      if (coreIds.has(id)) return refuse('core', `the id ${id} belongs to a core entry; core/ changes only by hand`);
      const hitsCore = (Array.isArray(fm.supersedes) ? fm.supersedes : []).filter((r: unknown) => typeof r === 'string' && coreIds.has(r));
      if (hitsCore.length) return refuse('core', `supersedes names the core entr${hitsCore.length === 1 ? 'y' : 'ies'} ${hitsCore.join(', ')}; a core entry is replaced only by hand`);
      const elsewhere = [...before.entries, ...before.precedents].find((e) => e.file !== file && (e.id === id || e.fm.id === id));
      if (elsewhere) return refuse('invalid-entry', `the id ${id} already exists in ${elsewhere.file}; apply cannot move an entry to another layer`);
      // Validate the store as it would be after the write. Strict: a warning counts. Only what this
      // apply brings counts: any issue on the written file, or an issue elsewhere the store did not have.
      const after = loadStore(dir, { file, text: entry.toString('utf-8') });
      // A replacement chain can hide a core entry without naming it (A supersedes a retired B that supersedes core C).
      const hiddenBefore = supersededIds(before);
      const newlyHidden = [...supersededIds(after)].filter((h) => coreIds.has(h) && !hiddenBefore.has(h)).sort(cmp);
      if (newlyHidden.length) return refuse('core', `this entry would stop lookup serving the core entr${newlyHidden.length === 1 ? 'y' : 'ies'} ${newlyHidden.join(', ')} (through a supersedes chain); a core entry is replaced only by hand`);
      const key = (i: Issue) => `${i.file}\0${i.message}`;
      const had = new Set(before.issues.filter((i) => i.file !== file).map(key));
      const added = after.issues.filter((i) => i.file === file || !had.has(key(i)));
      if (added.length) return refuse('invalid-entry', ...added.map((i) => `${i.level}: ${i.file}: ${i.message}`));

      // The layer directory must really be the layer: a techniques/ or values/ that is a symlink into
      // core/ would land the entry in core, and one that points elsewhere would write outside the store.
      const placed = placement(dir, layer) ?? logPlacement(dir);
      if (placed) return placed;
      const target = join(dir, file);
      let previous: Buffer | null = null;
      try { previous = readFileSync(target); } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return refuse('io', `cannot read ${file}: ${(e as Error).message}`);
      }
      const result: ApplySuccess = {
        ok: true, id, layer, file, created: previous === null, unchanged: false,
        sha256: sha256(entry), previous_sha256: previous === null ? null : sha256(previous), git: null,
      };
      if (previous !== null && previous.equals(entry)) return { ...result, unchanged: true };

      // 1. The new bytes go to a temp file beside the target, flushed to disk.
      const tmp = join(dir, layer, `.${id}.md.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
      const log = join(dir, APPROVAL_LOG);
      let opened: OpenLog | null = null; // the approval log, held open from the append to the rename
      let appended = false;
      try {
        mkdirSync(join(dir, layer), { recursive: true });
        const fd = openSync(tmp, 'wx');
        try { writeSync(fd, entry); fsyncSync(fd); } finally { closeSync(fd); }
        // 2. The approval line, flushed. A write never happens without it: if it fails, the temp is dropped.
        const line = { ts: (opts.now ?? (() => new Date()))().toISOString(), id, layer, file, sha256: result.sha256, previous_sha256: result.previous_sha256, approval };
        opened = openLog(log, true);
        appended = true; // from here a failure must take the line back out
        writeSync(opened.fd, JSON.stringify(line) + '\n');
        fsyncSync(opened.fd);
        // 3. The atomic replace: a reader sees the old file or the new one, never a mix.
        renameSync(tmp, target);
        fsyncDir(join(dir, layer));
      } catch (e) {
        try { unlinkSync(tmp); } catch { /* not created */ }
        if (opened && appended) {
          // Undo on the file that got the line, never on something a link or a replaced path points at: through
          // the second descriptor, which is that file whatever the path names by now. Nothing is truncated by path.
          const fd = opened.undoFd!;
          const pathIsTheLog = () => { try { const st = fstatSync(fd); const now = lstatSync(log); return !now.isSymbolicLink() && now.dev === st.dev && now.ino === st.ino; } catch { return false; } };
          try { ftruncateSync(fd, opened.size); fsyncSync(fd); } catch { /* best effort */ }
          if (opened.created) { try { if (pathIsTheLog()) unlinkSync(log); } catch { /* best effort */ } }
        }
        return refuse('io', `the write failed and nothing was applied: ${(e as Error).message}`);
      } finally {
        if (opened) {
          for (const h of [opened.fd, opened.undoFd]) if (h !== undefined) { try { closeSync(h); } catch { /* already closed */ } }
        }
      }
      touch(); // git may be slow: restart the lock's age so no waiter steals it mid-commit
      return { ...result, git: gitCommit(dir, [file, APPROVAL_LOG], id) };
    });
  } catch (e) {
    if (e instanceof LockError) return refuse('locked', e.message);
    throw e;
  }
}

const HELP = `wisdom - CLI over a store of conditional wisdom entries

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
      Deterministic keyword match over active entries plus all core entries,
      less any entry that a served entry supersedes.
      Entries that fail validation are skipped (see wisdom validate).
      Returns at most 3 entries (--limit is clamped to 3), or none.
      --point: commit|pr-create|merge|reply|plan|triage|review|any
      Appends one JSON line to <store>/lookups.jsonl unless --no-log.
  wisdom graph [--around <id>] [--hops N] [--format mermaid|json] [--json]
      The links between entries and precedents (opposes, decides, supersedes,
      distinguishes, dissent), built in memory from the files. Mermaid by
      default; --json is --format json. --around keeps the nodes within N links
      of <id> in either direction (--hops defaults to 1 and is capped at 3).
      Exit 1 if the --around id is unknown.
  wisdom fingerprint [--layer core|values|techniques|precedents] [--json]
      The sha256 fingerprint of a layer (default core): its .md files sorted by
      name, BOM stripped and CRLF read as LF, so it is the same on every OS.
  wisdom apply <entry-file> --approval <approval.json> [--json]
      The only command that writes an entry. Writes one value or technique entry
      (new, or replacing the same id) after checking the approval record and
      validating the store as it would be (validate --strict). Never writes core.
      Appends the approval to <store>/approvals.jsonl, under a lock, and commits
      both files when the store is a git repository (a git error is reported, and
      the write stays). Exit 1 when refused; nothing is changed.
  wisdom --help

Core pin: with --core-fingerprint <hex> or WISDOM_CORE_FINGERPRINT set, a store
whose core/ fingerprint differs is refused: lookup returns no entry (exit 0),
list, show, validate, graph and apply exit 1.

Env: WISDOM_DIR, WISDOM_TASK, WISDOM_REPO (the last two label the lookup log; --task and --repo override them),
WISDOM_CORE_FINGERPRINT (--core-fingerprint overrides it).
`;

export interface Io { out: (s: string) => void; err: (s: string) => void }

interface Parsed { pos: string[]; flags: Record<string, string | true> }
const VALUE_FLAGS = new Set(['layer', 'status', 'point', 'limit', 'role', 'task', 'repo', 'around', 'hops', 'format', 'core-fingerprint', 'approval']);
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

/** The typed links of an entry or precedent, one line each, for `show`. */
function linkLines(e: Entry): string[] {
  const fm = e.fm;
  const out: string[] = [];
  if (supersedesOf(e).length) out.push(`supersedes: ${supersedesOf(e).join(', ')}`);
  if (isStr(fm.promotes)) out.push(`promotes: ${oneLine(fm.promotes)}`);
  const dis = distinguishesOf(e);
  if (dis) out.push(`distinguishes: ${dis}`);
  if (e.layer === 'precedents' && Array.isArray(fm.dissent)) {
    for (const d of fm.dissent) if (isObj(d) && isStr(d.by) && isStr(d.claim)) out.push(`dissent: ${oneLine(d.by)}: ${oneLine(d.claim)}${isStr(d.ref) ? ` (${oneLine(d.ref)})` : ''}`);
  }
  return out;
}

const nonEmpty = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

export function runWisdomCli(argv: string[], opts: { env?: NodeJS.ProcessEnv; io?: Io; now?: () => Date; cwd?: string; lock?: LockTiming } = {}): number {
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
  const pin = pinOf(flags, env);
  /** The core-fingerprint refusal (FR-FP-003), printed on stderr; null when the store may be used. */
  const refused = (): string | null => {
    const why = coreRefusal(dir, pin);
    if (why) io.err(`wisdom: error: ${why}`);
    return why;
  };

  switch (cmd) {
    case 'validate': {
      const why = coreRefusal(dir, pin);
      if (why) {
        const others = store.issues.filter((i) => i.level === 'error' || flags.strict === true).map((i) => ({ file: i.file, message: i.message }));
        if (json) printJson({ ok: false, store: dir, exists: store.exists, checked: store.checked, errors: [{ file: 'core/', message: why }, ...others], warnings: [] });
        else { io.out(`error: core/: ${why}`); for (const i of others) io.out(`error: ${i.file}: ${i.message}`); }
        return 1;
      }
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
      if (refused()) return 1;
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
      if (refused()) return 1;
      const e = [...store.entries, ...store.precedents].find((x) => x.fm.id === id);
      if (!e) { io.err(`wisdom: no entry with id "${id}"`); return 1; }
      if (json) printJson({ ...e.fm, layer: e.layer, body: e.body });
      else {
        io.out(renderEntry(e));
        if (e.layer !== 'precedents') io.out(`  triggers: ${(e.fm.triggers ?? []).join(', ')}\n  tags: ${(e.fm.tags ?? []).join(', ')}\n  status: ${e.fm.status}`);
        for (const l of linkLines(e)) io.out(`  ${l}`);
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
      // A refused store serves nothing, but the lookup still answers (exit 0) so a hook never breaks.
      const refusal = refused();
      if (store.invalid.length && !refusal) {
        io.err(`wisdom: note: ${store.invalid.length} entr${store.invalid.length === 1 ? 'y' : 'ies'} failed validation and ${store.invalid.length === 1 ? 'was' : 'were'} skipped; run \`wisdom validate\``);
      }
      if (store.notDirectory) io.err(noStore);
      const hits = refusal ? [] : lookupEntries(store, query, point).slice(0, limit);
      if (flags['no-log'] !== true && store.exists) {
        try {
          const line = {
            ts: (opts.now ?? (() => new Date()))().toISOString(),
            task: nonEmpty(flags.task) ?? nonEmpty(env.WISDOM_TASK), repo: nonEmpty(flags.repo) ?? nonEmpty(env.WISDOM_REPO),
            role: role ?? null, point: point ?? null, query: query.slice(0, 400),
            returned: hits.map((h) => ({ id: h.entry.fm.id, score: h.score })),
            ...(refusal ? { refused: 'core-fingerprint' } : {}),
          };
          appendLog(join(dir, 'lookups.jsonl'), JSON.stringify(line) + '\n');
        } catch (e) {
          // Fail open: logging never fails the lookup. A linked log is skipped, and said so, since writing it could change core.
          const code = (e as NodeJS.ErrnoException).code;
          if (code === 'ELINKED' || code === 'ELOOP') io.err('wisdom: note: lookups.jsonl is a symlink or has another hard link; the lookup was not logged');
        }
      }
      if (json) printJson(hits.map((h) => ({ ...summary(h.entry), score: h.score, applies_when: h.entry.fm.applies_when, fails_when: h.entry.fm.fails_when, opposite: h.entry.fm.opposite ?? null })));
      else if (!hits.length) io.out('no matching entry');
      else io.out(hits.map((h) => renderEntry(h.entry, h.score)).join('\n\n'));
      return 0;
    }
    case 'graph': {
      if (pos.length) { io.err(`wisdom: graph takes no positional argument (got "${pos[0]}"; use --around <id>)`); return 2; }
      let format = typeof flags.format === 'string' ? flags.format : json ? 'json' : 'mermaid';
      if (!['mermaid', 'json'].includes(format)) { io.err('wisdom: --format must be one of mermaid|json'); return 2; }
      if (json && format !== 'json') { io.err('wisdom: --json conflicts with --format mermaid'); return 2; }
      const around = typeof flags.around === 'string' ? flags.around : undefined;
      let hops = 1;
      if (flags.hops !== undefined) {
        if (around === undefined) { io.err('wisdom: --hops needs --around <id>'); return 2; }
        hops = /^\d+$/.test(flags.hops as string) ? Number(flags.hops) : NaN;
        if (!Number.isInteger(hops) || hops < 1) { io.err('wisdom: --hops must be a positive integer'); return 2; }
        hops = Math.min(hops, MAX_HOPS);
      }
      if (refused()) return 1;
      if (!store.exists) io.err(noStore);
      const errors = store.issues.filter((i) => i.level === 'error').length;
      if (errors) io.err(`wisdom: note: the store has ${errors} validation error(s); links to missing files are left out; run \`wisdom validate\``);
      const g = buildGraph(store, around, hops);
      if (around !== undefined && !g.nodes.some((n) => n.id === around && n.kind !== 'dissent')) {
        io.err(`wisdom: no entry or precedent with id "${around}"`);
        return 1;
      }
      if (format === 'json') printJson(g); else io.out(renderMermaid(g));
      return 0;
    }
    case 'fingerprint': {
      if (pos.length) { io.err(`wisdom: fingerprint takes no positional argument (got "${pos[0]}")`); return 2; }
      const layer = flags.layer === undefined ? 'core' : flags.layer;
      if (!LAYERS.includes(layer as Layer)) { io.err(`wisdom: --layer must be one of ${LAYERS.join('|')}`); return 2; }
      if (!store.exists) { io.err(store.notDirectory ? `wisdom: error: WISDOM_DIR ${dir} is not a directory` : `wisdom: error: store directory ${dir} does not exist`); return 1; }
      let fp: Fingerprint;
      try { fp = fingerprintLayer(dir, layer as Layer); } catch (e) { io.err(`wisdom: error: cannot fingerprint ${layer}/: ${(e as Error).message}`); return 1; }
      if (json) printJson({ store: dir, layer, algorithm: 'sha256', format: FINGERPRINT_FORMAT, fingerprint: fp.fingerprint, files: fp.files });
      else io.out(fp.fingerprint);
      if (layer === 'core' && pin !== null && coreRefusal(dir, pin)) io.err('wisdom: note: this differs from the pinned core fingerprint; the store is refused until the pin is updated');
      return 0;
    }
    case 'apply': {
      if (pos.length !== 1) { io.err('wisdom: apply needs exactly one <entry-file>'); return 2; }
      if (typeof flags.approval !== 'string' || !flags.approval.trim()) { io.err('wisdom: apply needs --approval <approval.json>'); return 2; }
      const cwd = opts.cwd ?? process.cwd();
      const at = (p: string) => resolve(cwd, p);
      let result: ApplyResult;
      let entryBytes: Buffer | null = null;
      let approval: unknown;
      try { entryBytes = readFileSync(at(pos[0])); } catch (e) { result = refuse('input', `cannot read the entry file ${pos[0]}: ${(e as Error).message}`); }
      if (entryBytes !== null) {
        let approvalText: string | null = null;
        try { approvalText = readFileSync(at(flags.approval), 'utf-8'); } catch (e) { result = refuse('input', `cannot read the approval file ${flags.approval}: ${(e as Error).message}`); }
        if (approvalText !== null) {
          try { approval = JSON.parse(approvalText.replace(/^\uFEFF/, '')); } catch (e) { result = refuse('invalid-approval', `the approval file is not valid JSON: ${(e as Error).message}`); }
          if (approval !== undefined) result = applyEntry(dir, entryBytes, approval, { pin, now: opts.now, lock: opts.lock });
        }
      }
      const r = result!;
      if (!r.ok) {
        if (json) printJson(r);
        io.err(`wisdom: apply refused (${r.reason}); nothing was changed`);
        for (const m of r.errors) io.err(`  ${m}`);
        return 1;
      }
      if (json) printJson(r);
      else if (r.unchanged) io.out(`unchanged: ${r.file} already holds this entry; nothing was written`);
      else {
        io.out(`applied ${r.id}: ${r.file} (${r.created ? 'new entry' : `replaced ${r.previous_sha256}`})`);
        io.out(`  sha256 ${r.sha256}`);
        io.out(`  approval recorded in ${APPROVAL_LOG}`);
        if (r.git?.committed) io.out(`  git commit ${r.git.commit}`);
      }
      if (r.git && !r.git.committed) io.err(`wisdom: warning: the entry is written, but the git commit failed: ${r.git.error}`);
      return 0;
    }
    default:
      io.err(`wisdom: unknown command "${cmd}" (try wisdom --help)`);
      return 2;
  }
}
