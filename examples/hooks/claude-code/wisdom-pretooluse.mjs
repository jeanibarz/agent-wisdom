#!/usr/bin/env node
// Claude Code PreToolUse hook: when the agent is about to run `git commit`,
// `gh pr create` or `gh pr merge`, look up wisdom for that decision point and add
// the result to the agent's context. It NEVER blocks: it always exits 0, prints
// nothing when there is no match, and swallows every error.
//
// PRIVACY RULE: no text taken from the Bash command ever reaches `wisdom` or the
// lookup log. A shell command can carry secrets and cannot be parsed safely
// enough to pick a "safe" part of it, so the command is scanned only to decide
// WHETHER and WHICH decision point this is. The lookup query is built from:
//   1. the decision point's fixed words ("commit", "open pull request",
//      "merge pull request"), and
//   2. facts read from git state in the hook's working directory, with git run
//      without a shell: for a commit, the staged file paths (at most 20); for
//      a pull request, the current branch name. Both are split into words.
// The query is at most 200 characters. If git is unavailable, slow (2 s) or this
// is not a repository, the query is just the fixed words.
//
// Settings (see docs/harness-setup.md):
//   { "hooks": { "PreToolUse": [ { "matcher": "Bash", "hooks": [
//     { "type": "command", "command": "node /ABSOLUTE/PATH/wisdom-pretooluse.mjs" } ] } ] } }
//
// Env: WISDOM_BIN (default `wisdom`), WISDOM_DIR, WISDOM_TASK, WISDOM_REPO as for the CLI.
// WISDOM_HOOK_OFF=1 turns the hook off.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MAX_QUERY = 200;
const MAX_PATHS = 20;
const PREFIX = { commit: 'commit', 'pr-create': 'open pull request', merge: 'merge pull request' };
const SEP = '\0';

/**
 * Split a shell command into words for DETECTION only. Every unquoted newline,
 * `;`, `|`, `&`, `(`, `)` and backtick separates commands (over-splitting only
 * makes detection stricter). A backslash outside quotes makes the next
 * character literal, `$'...'` is an escaped quote, a `#` that starts a word
 * begins a comment, and heredoc bodies are skipped. Returns null when unsure
 * (an unterminated quote), and the caller then does nothing.
 */
function tokenize(command) {
  const tokens = [];
  const heredocs = []; // pending { delim, strip } to consume after the current line
  let cur = null;
  let quote = '';
  const push = () => { if (cur !== null) tokens.push(cur); cur = null; };
  const n = command.length;
  for (let i = 0; i < n; i++) {
    const c = command[i];
    if (quote) {
      if (c === (quote === "$'" ? "'" : quote)) quote = '';
      else if (c === '\\' && (quote === '"' || quote === "$'") && i + 1 < n) cur += command[++i];
      else cur += c;
      continue;
    }
    if (c === '\\') { if (i + 1 < n) { cur = (cur ?? '') + command[++i]; } continue; }
    if (c === '"') { quote = '"'; cur ??= ''; continue; }
    if (c === "'") { quote = "'"; cur ??= ''; continue; }
    if (c === '$' && command[i + 1] === "'") { quote = "$'"; cur ??= ''; i++; continue; }
    if (c === '#' && cur === null) { while (i + 1 < n && command[i + 1] !== '\n') i++; continue; }
    if (c === '<' && command[i + 1] === '<' && command[i + 2] !== '<') {
      let j = i + 2;
      const strip = command[j] === '-';
      if (strip) j++;
      while (command[j] === ' ' || command[j] === '\t') j++;
      let delim = '';
      let q = '';
      for (; j < n; j++) {
        const d = command[j];
        if (q) { if (d === q) q = ''; else delim += d; }
        else if (d === '"' || d === "'") q = d;
        else if (d === '\\') { if (j + 1 < n) delim += command[++j]; }
        else if (/[\s;|&()<>`]/.test(d)) break;
        else delim += d;
      }
      if (delim) heredocs.push({ delim, strip });
      push();
      tokens.push(SEP);
      i = j - 1;
      continue;
    }
    if (c === '\n') {
      push();
      tokens.push(SEP);
      // Skip the body of every heredoc opened on the line that just ended.
      let pos = i + 1;
      for (const h of heredocs.splice(0)) {
        while (pos < n) {
          let end = command.indexOf('\n', pos);
          if (end < 0) end = n;
          const line = command.slice(pos, end);
          pos = end + 1;
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break;
        }
      }
      i = pos - 1;
      continue;
    }
    if (/\s/.test(c)) { push(); continue; }
    if (c === ';' || c === '|' || c === '&' || c === '(' || c === ')' || c === '`') { push(); tokens.push(SEP); continue; }
    cur = (cur ?? '') + c;
  }
  if (quote) return null;
  push();
  return tokens;
}

const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

/** The decision point of one command segment, or null. */
function decisionOf(seg) {
  let i = 0;
  while (i < seg.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(seg[i])) i++; // leading VAR=value
  if (seg[i] === 'git') {
    i++;
    while (i < seg.length && seg[i].startsWith('-')) i += GIT_VALUE_OPTS.has(seg[i]) ? 2 : 1;
    if (seg[i] === 'commit') return 'commit';
  } else if (seg[i] === 'gh' && seg[i + 1] === 'pr') {
    if (seg[i + 2] === 'create') return 'pr-create';
    if (seg[i + 2] === 'merge') return 'merge';
  }
  return null;
}

/**
 * The decision point a shell command is at (`commit`, `pr-create`, `merge`), or
 * null. Used only to decide whether and which; nothing from the command is
 * ever used afterwards. `echo git commit` and `git merge` are not decision points.
 */
export function pointFor(command) {
  const tokens = tokenize(command);
  if (!tokens) return null;
  const seg = [];
  for (const t of [...tokens, SEP]) {
    if (t !== SEP) { seg.push(t); continue; }
    const point = decisionOf(seg);
    seg.length = 0;
    if (point) return point;
  }
  return null;
}

/** Run git without a shell; returns raw stdout (callers trim or split it), or '' on any failure. */
function git(args, cwd, env) {
  try {
    // maxBuffer: a large staged set must not kill git and drop every path word.
    const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout: 2000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    return r.status === 0 ? (r.stdout ?? '') : '';
  } catch {
    return '';
  }
}

/** Words of a path or branch name: split on `/`, `.`, `-`, `_`, whitespace and quote characters. */
function wordsOf(text) {
  return text.split(/[\/._\-\s"'`]+/).filter(Boolean);
}

/**
 * The lookup query for a decision point: its fixed words plus words from git
 * state in `cwd` (staged paths for a commit, the branch for a pull request),
 * at most 200 characters. It never contains any text from the command.
 */
export function queryFor(point, cwd = process.cwd(), env = process.env) {
  const words = [];
  if (point === 'commit') {
    // -z: NUL-separated, unquoted names, so unusual characters arrive as themselves.
    const paths = git(['diff', '--cached', '--name-only', '-z'], cwd, env).split('\0').filter(Boolean).slice(0, MAX_PATHS);
    for (const p of paths) words.push(...wordsOf(p));
  } else {
    const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd, env).trim();
    if (branch && branch !== 'HEAD') words.push(...wordsOf(branch));
  }
  const unique = [...new Set(words)];
  return `${PREFIX[point]} ${unique.join(' ')}`.trim().slice(0, MAX_QUERY);
}

/** The hook's stdout for one PreToolUse payload (an object), or '' to add nothing. */
export function contextFor(payload, env = process.env) {
  if (env.WISDOM_HOOK_OFF === '1') return '';
  const command = payload?.tool_input?.command;
  if (payload?.tool_name !== 'Bash' || typeof command !== 'string') return '';
  const point = pointFor(command);
  if (!point) return '';
  const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
  // A script path is run by node, as Windows cannot execute one directly; any other value is spawned as it is.
  const bin = env.WISDOM_BIN || 'wisdom';
  const script = /\.[cm]?js$/.test(bin);
  const r = spawnSync(script ? process.execPath : bin, [...(script ? [bin] : []), 'lookup', queryFor(point, cwd, env), '--point', point, '--role', 'hook'], {
    env, encoding: 'utf8', timeout: 5000,
  });
  const text = (r.stdout ?? '').trim();
  if (r.status !== 0 || !text || text === 'no matching entry') return '';
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext:
        `Wisdom for this ${point} (check applies/fails, use the cue to choose between an entry and its opposite; name the id you applied):\n${text}`,
    },
  });
}

async function main() {
  try {
    let raw = '';
    for await (const chunk of process.stdin) raw += chunk;
    const out = contextFor(JSON.parse(raw));
    if (out) process.stdout.write(out + '\n');
  } catch { /* fail open: a hook must never break the agent */ }
}

// Run only as the entry point. Compare real paths: when the script is reached
// through a symlink, argv[1] keeps the link path while import.meta.url is real.
function isMainModule() {
  try {
    return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMainModule()) await main();
