#!/usr/bin/env node
// Claude Code PreToolUse hook: when the agent is about to run `git commit`,
// `gh pr create` or `gh pr merge`, look up wisdom for that decision point and add
// the result to the agent's context. It NEVER blocks: it always exits 0, prints
// nothing when there is no match, and swallows every error.
//
// The lookup query is deliberately narrow. A shell command can carry secrets
// (`curl -H "Authorization: ..."`) and the query is written to the lookup log,
// so the hook sends ONLY the decision point plus the commit message (-m /
// --message) or the pull request title (--title), cut to 200 characters. It
// never sends the rest of the command.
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

const POINTS = [
  [/\bgit\s+(?:-\S+\s+(?:[^-\s]\S*\s+)?)*commit\b/, 'commit'],
  [/\bgh\s+pr\s+create\b/, 'pr-create'],
  [/\bgh\s+pr\s+merge\b/, 'merge'],
];

/** The decision point a shell command is at, or null. */
export function pointFor(command) {
  for (const [re, point] of POINTS) if (re.test(command)) return point;
  return null;
}

const MAX_QUERY = 200;
const PREFIX = { commit: 'commit', 'pr-create': 'open pull request', merge: 'merge pull request' };

/** Split a shell command into words, honouring quotes; unquoted `&&`, `||`, `;` and `|` become `\0` tokens. */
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
    else if (/\s/.test(c)) push();
    else if (c === ';' || c === '|' || c === '&') {
      push();
      if (c !== '&' || command[i + 1] === '&') { tokens.push('\0'); if (command[i + 1] === c) i++; }
    } else cur = (cur ?? '') + c;
  }
  push();
  return tokens;
}

/**
 * The narrow lookup query for a decision point: its fixed words plus the commit
 * message or PR title of the command, at most 200 characters. Nothing else
 * from the command is ever included.
 */
export function queryFor(command, point) {
  const tokens = tokenize(command);
  const verb = point === 'commit' ? 'commit' : point === 'pr-create' ? 'create' : 'merge';
  const start = tokens.indexOf(verb);
  const words = [];
  if (start >= 0) {
    for (let i = start + 1; i < tokens.length && tokens[i] !== '\0'; i++) {
      const t = tokens[i];
      const wantsValue = point === 'commit' ? /^-[a-zA-Z]*m$|^--message$/ : /^--title$|^-t$/;
      const inline = point === 'commit' ? /^--message=(.*)$/s : /^--title=(.*)$/s;
      if (wantsValue.test(t) && i + 1 < tokens.length && tokens[i + 1] !== '\0') words.push(tokens[++i]);
      else if (inline.test(t)) words.push(inline.exec(t)[1]);
    }
  }
  return `${PREFIX[point]} ${words.join(' ')}`.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY);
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
