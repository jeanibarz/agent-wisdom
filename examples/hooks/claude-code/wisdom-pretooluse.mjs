#!/usr/bin/env node
// Claude Code PreToolUse hook: when the agent is about to run `git commit`,
// `gh pr create` or `gh pr merge`, look up wisdom for that decision point and add
// the result to the agent's context. It NEVER blocks: it always exits 0, prints
// nothing when there is no match, and swallows every error.
//
// The lookup query is deliberately narrow. A shell command can carry secrets
// (`curl -H "Authorization: ..."`) and the query is written to the lookup log,
// so the hook sends ONLY the decision point plus the commit message (-m /
// --message) or the pull request title (--title / -t) of the one command that
// is the decision point, cut to 200 characters. Every newline, ; | & ( ) and
// backtick separates commands, so text from another command is never sent.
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
const PREFIX = { commit: 'commit', 'pr-create': 'open pull request', merge: 'merge pull request' };
const SEP = '\0';

/**
 * Split a shell command into words, honouring quotes. Every unquoted newline,
 * `;`, `|`, `&`, `(`, `)` and backtick is a command separator (a `\0` token).
 * This deliberately OVER-splits (it also cuts `2>&1`): an extra separator only
 * shortens the query, while a missed one could let a later command's text in.
 */
function tokenize(command) {
  const tokens = [];
  let cur = null;
  let quote = '';
  const push = () => { if (cur !== null) tokens.push(cur); cur = null; };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = '';
      else if (c === '\\' && quote === '"' && i + 1 < command.length) cur += command[++i];
      else cur += c;
    } else if (c === '"' || c === "'") { quote = c; cur ??= ''; }
    else if (/\s/.test(c) && c !== '\n') push();
    else if (c === '\n' || c === ';' || c === '|' || c === '&' || c === '(' || c === ')' || c === '`') { push(); tokens.push(SEP); }
    else cur = (cur ?? '') + c;
  }
  push();
  return tokens;
}

const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

/** For one command segment: the decision point and the arguments after the verb, or null. */
function decisionOf(seg) {
  let i = 0;
  while (i < seg.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(seg[i])) i++; // leading VAR=value
  if (seg[i] === 'git') {
    i++;
    while (i < seg.length && seg[i].startsWith('-')) i += GIT_VALUE_OPTS.has(seg[i]) ? 2 : 1;
    if (seg[i] === 'commit') return { point: 'commit', args: seg.slice(i + 1) };
  } else if (seg[i] === 'gh' && seg[i + 1] === 'pr') {
    if (seg[i + 2] === 'create') return { point: 'pr-create', args: seg.slice(i + 3) };
    if (seg[i + 2] === 'merge') return { point: 'merge', args: seg.slice(i + 3) };
  }
  return null;
}

/** The first command segment that is a decision point (of `point`, when given). */
function findDecision(command, point) {
  const seg = [];
  const tokens = [...tokenize(command), SEP];
  for (const t of tokens) {
    if (t !== SEP) { seg.push(t); continue; }
    const d = decisionOf(seg);
    seg.length = 0;
    if (d && (!point || d.point === point)) return d;
  }
  return null;
}

/** The decision point a shell command is at, or null. `echo git commit` and `git merge` are not. */
export function pointFor(command) {
  return findDecision(command)?.point ?? null;
}

/** `$(cat <<'EOF' ... EOF)` (the usual way to pass a long message) reduced to its body. */
function unwrapHeredoc(v) {
  const m = /^\$\(\s*cat\s+<<-?\s*(['"]?)(\w+)\1[ \t]*\n([\s\S]*?)\n[ \t]*\2\s*\)$/.exec(v);
  return m ? m[3] : v;
}

/**
 * The narrow lookup query for a decision point: its fixed words plus the commit
 * message or PR title of that one command, at most 200 characters. Nothing
 * else from the command line is ever included.
 */
export function queryFor(command, point) {
  const d = findDecision(command, point);
  const words = [];
  if (d) {
    const short = point === 'commit' ? /^-[a-zA-Z]*m(.*)$/s : /^-t(.+)$/s;
    const flag = point === 'commit' ? '--message' : '--title';
    const shortAlone = point === 'commit' ? /^-[a-zA-Z]*m$/ : /^-t$/;
    for (let i = 0; i < d.args.length; i++) {
      const t = d.args[i];
      if (point === 'merge') break;
      let m;
      if (t === flag || shortAlone.test(t)) { if (i + 1 < d.args.length) words.push(d.args[++i]); }
      else if (t.startsWith(`${flag}=`)) words.push(t.slice(flag.length + 1));
      else if (!t.startsWith('--') && (m = short.exec(t))) words.push(m[1]);
    }
  }
  const text = words.map(unwrapHeredoc).join(' ');
  return `${PREFIX[point]} ${text}`.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY);
}

/** The hook's stdout for one PreToolUse payload (an object), or '' to add nothing. */
export function contextFor(payload, env = process.env) {
  if (env.WISDOM_HOOK_OFF === '1') return '';
  const command = payload?.tool_input?.command;
  if (payload?.tool_name !== 'Bash' || typeof command !== 'string') return '';
  const point = pointFor(command);
  if (!point) return '';
  const r = spawnSync(env.WISDOM_BIN || 'wisdom', ['lookup', queryFor(command, point), '--point', point, '--role', 'hook'], {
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
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  try {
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
