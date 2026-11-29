// The example Claude Code hook: adds wisdom as context at git commit / gh pr
// create, and never blocks. It runs the built CLI through WISDOM_BIN.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const hook = join(root, 'examples', 'hooks', 'claude-code', 'wisdom-pretooluse.mjs');

// A throwaway copy of the example store, so the hook's lookup log never lands in the repo.
let store: string;
beforeAll(() => { store = mkdtempSync(join(tmpdir(), 'agent-wisdom-hook-')); cpSync(join(root, 'examples', 'store'), store, { recursive: true }); });
afterAll(() => { rmSync(store, { recursive: true, force: true }); });

function runHook(payload: unknown, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [hook], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    env: { ...process.env, WISDOM_BIN: join(root, 'dist', 'cli.js'), WISDOM_DIR: store, WISDOM_TASK: 'hook-test', ...env },
    encoding: 'utf-8',
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });

describe('examples/hooks/claude-code/wisdom-pretooluse.mjs', () => {
  it('adds matching entries as additionalContext on git commit, and exits 0', () => {
    const r = runHook(bash('git commit -m "change one module"'));
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out);
    expect(out.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    expect(out.hookSpecificOutput.additionalContext).toContain('w-narrow-test-first');
    expect(out.hookSpecificOutput.permissionDecision).toBeUndefined();
    // The lookup is logged as a hook lookup, with the task label from the environment.
    const line = JSON.parse(readFileSync(join(store, 'lookups.jsonl'), 'utf-8').trim().split('\n')[0]);
    expect(line).toMatchObject({ role: 'hook', point: 'commit', task: 'hook-test' });
  });

  it('recognises commit, pr-create and merge, and ignores other commands', async () => {
    const { pointFor } = await import(hook);
    expect(pointFor('git commit -m x')).toBe('commit');
    expect(pointFor('git -C /tmp/r commit --amend')).toBe('commit');
    expect(pointFor('gh pr create --fill')).toBe('pr-create');
    expect(pointFor('gh pr merge 12 --squash')).toBe('merge');
    expect(pointFor('git status')).toBeNull();
    expect(pointFor('echo commit')).toBeNull();
  });

  it('prints nothing for a command that is not a decision point', () => {
    expect(runHook(bash('ls -la')).out).toBe('');
    expect(runHook({ tool_name: 'Edit', tool_input: { file_path: 'x' } }).out).toBe('');
  });

  it('prints nothing and exits 0 when nothing matches', () => {
    const r = runHook(bash('gh pr create --title "quantum chromodynamics"'));
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
  });

  it('exits 0 on garbage input, a missing binary, or WISDOM_HOOK_OFF', () => {
    expect(runHook('not json').code).toBe(0);
    expect(runHook(bash('git commit -m x'), { WISDOM_BIN: '/nonexistent/wisdom' })).toMatchObject({ code: 0, out: '' });
    expect(runHook(bash('git commit -m "change one module"'), { WISDOM_HOOK_OFF: '1' })).toMatchObject({ code: 0, out: '' });
  });
});
