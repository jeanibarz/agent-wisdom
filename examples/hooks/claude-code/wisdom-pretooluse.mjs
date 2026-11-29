#!/usr/bin/env node
// Claude Code PreToolUse hook: when the agent is about to run `git commit`,
// `gh pr create` or `gh pr merge`, look up wisdom for that decision point and add
// the result to the agent's context. It NEVER blocks: it always exits 0, prints
// nothing when there is no match, and swallows every error.
//
// Settings (see docs/harness-setup.md):
//   { "hooks": { "PreToolUse": [ { "matcher": "Bash", "hooks": [
//     { "type": "command", "command": "node /ABSOLUTE/PATH/wisdom-pretooluse.mjs" } ] } ] } }
//
// Env: WISDOM_BIN (default `wisdom`), WISDOM_DIR, WISDOM_TASK, WISDOM_REPO as for the CLI.
// WISDOM_HOOK_OFF=1 turns the hook off.
import { spawnSync } from 'node:child_process';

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

/** The hook's stdout for one PreToolUse payload (an object), or '' to add nothing. */
export function contextFor(payload, env = process.env) {
  if (env.WISDOM_HOOK_OFF === '1') return '';
  const command = payload?.tool_input?.command;
  if (payload?.tool_name !== 'Bash' || typeof command !== 'string') return '';
  const point = pointFor(command);
  if (!point) return '';
  const r = spawnSync(env.WISDOM_BIN || 'wisdom', ['lookup', command, '--point', point, '--role', 'hook'], {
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

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await main();
