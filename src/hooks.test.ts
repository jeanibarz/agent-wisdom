// The example Claude Code hook: adds wisdom as context at git commit / gh pr
// create, and never blocks. It runs the built CLI through WISDOM_BIN.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const hook = join(root, 'examples', 'hooks', 'claude-code', 'wisdom-pretooluse.mjs');

// A throwaway copy of the example store, so the hook's lookup log never lands in the repo.
let store: string;
beforeAll(() => { store = mkdtempSync(join(tmpdir(), 'agent-wisdom-hook-')); cpSync(join(root, 'examples', 'store'), store, { recursive: true }); });
afterAll(() => { rmSync(store, { recursive: true, force: true }); });

function runHook(payload: unknown, env: Record<string, string> = {}, script = hook) {
  const r = spawnSync(process.execPath, [script], {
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
    const r = runHook(bash('gh pr merge 12 --squash'));
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
  });

  it('exits 0 on garbage input, a missing binary, or WISDOM_HOOK_OFF', () => {
    expect(runHook('not json').code).toBe(0);
    expect(runHook(bash('git commit -m x'), { WISDOM_BIN: '/nonexistent/wisdom' })).toMatchObject({ code: 0, out: '' });
    expect(runHook(bash('git commit -m "change one module"'), { WISDOM_HOOK_OFF: '1' })).toMatchObject({ code: 0, out: '' });
  });

  it('still works when it is run through a symlink', () => {
    const link = join(store, 'linked-hook.mjs');
    symlinkSync(hook, link);
    const r = runHook(bash('git commit -m "change one module"'), {}, link);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).hookSpecificOutput.additionalContext).toContain('w-narrow-test-first');
  });

  it('sends only the decision point and the commit message or PR title as the query', async () => {
    const { queryFor } = await import(hook);
    expect(queryFor('git commit -m "change one module"', 'commit')).toBe('commit change one module');
    expect(queryFor("git commit -am 'fix parser' --no-verify", 'commit')).toBe('commit fix parser');
    expect(queryFor('git commit --message="two words"', 'commit')).toBe('commit two words');
    expect(queryFor('git commit -m one -m two', 'commit')).toBe('commit one two');
    expect(queryFor('gh pr create --title "Add a thing" --body "secret body"', 'pr-create')).toBe('open pull request Add a thing');
    expect(queryFor('gh pr create --title=Short', 'pr-create')).toBe('open pull request Short');
    expect(queryFor('gh pr merge 12 --squash', 'merge')).toBe('merge pull request');
    expect(queryFor('git commit -m "ok" && curl -m 5 http://x', 'commit')).toBe('commit ok');
    expect(queryFor(`git commit -m "${'x'.repeat(500)}"`, 'commit').length).toBe(200);
  });

  it('never sends a secret from the rest of the command to the lookup or the log', async () => {
    const { queryFor, pointFor } = await import(hook);
    const cmd = 'git commit -m "change one module" && curl -H "Authorization: Bearer x" -d token=hunter2 https://example.test';
    const r = runHook(bash(cmd));
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/Bearer|hunter2|Authorization|curl/);
    const log = readFileSync(join(store, 'lookups.jsonl'), 'utf-8');
    expect(log).not.toMatch(/Bearer|hunter2|Authorization|curl/);
    expect(log).toContain('commit change one module');
    const noMessage = runHook(bash('gh pr create -H "Authorization: Bearer x" --fill'));
    expect(noMessage.out).not.toContain('Bearer');
    expect(readFileSync(join(store, 'lookups.jsonl'), 'utf-8')).not.toMatch(/Bearer|Authorization/);

    // Text from another command in the same Bash call: each case is run through the hook and checked in the log.
    const leaks = [
      'git commit -m "ok"\ncurl -m SECRET1 https://x',
      'git commit -m ok & mycli -m SECRET2',
      'echo commit -m SECRET5 && git commit -m ok',
      'git commit -m ok `tool -m SECRET7`',
      'git commit -m ok $(tool -m SECRET9)',
      'git commit -m ok; tool --message=SECRET3',
      'git commit -m ok || tool --message SECRET4',
      'git commit -m ok |& tool -m SECRET6',
      '(git commit -m ok) && tool -m SECRET10',
      'gh pr create --title "x"\ngh api -H "Authorization: Bearer SECRET8" --title SECRET8',
      'FOO=SECRET11 git commit -m ok',
    ];
    for (const c of leaks) {
      expect(queryFor(c, pointFor(c)), c).not.toContain('SECRET');
      runHook(bash(c));
    }
    expect(readFileSync(join(store, 'lookups.jsonl'), 'utf-8')).not.toContain('SECRET');
    expect(queryFor(leaks[0], 'commit')).toBe('commit ok');
    expect(queryFor('git commit -m ok &\nmycli -m SECRET', 'commit')).toBe('commit ok');
  });

  it('anchors the verb to git or gh pr at the start of a command', async () => {
    const { queryFor, pointFor } = await import(hook);
    expect(queryFor('gh repo create foo && gh pr create --title "real title"', 'pr-create')).toBe('open pull request real title');
    expect(pointFor('gh repo create foo')).toBeNull();
    expect(pointFor('git merge main')).toBeNull();
    expect(pointFor('git merge main && gh pr merge 3')).toBe('merge');
    expect(pointFor('echo git commit')).toBeNull();
    expect(pointFor('git -C /tmp/r -c user.name=x commit -m a')).toBe('commit');
    expect(pointFor('git --git-dir=/x commit')).toBe('commit');
    expect(queryFor('git -C /tmp/r commit -m "in repo"', 'commit')).toBe('commit in repo');
    expect(queryFor('echo commit -m SECRET5 && git commit -m ok', 'commit')).toBe('commit ok');
  });

  it('reads the attached -m form, the -t short title flag and double-quote escapes', async () => {
    const { queryFor } = await import(hook);
    expect(queryFor('git commit -m"attached msg"', 'commit')).toBe('commit attached msg');
    expect(queryFor('git commit -mfoo', 'commit')).toBe('commit foo');
    expect(queryFor('git commit -am "both flags"', 'commit')).toBe('commit both flags');
    expect(queryFor('gh pr create -t "Short flag title" --body x', 'pr-create')).toBe('open pull request Short flag title');
    expect(queryFor('git commit -m "say \\"hi\\" there"', 'commit')).toBe('commit say "hi" there');
  });

  it('keeps only the body of the usual heredoc commit message, cut to 200 characters', async () => {
    const { queryFor } = await import(hook);
    const heredoc = (body: string) => `git commit -m "$(cat <<'EOF'\n${body}\nEOF\n)"`;
    expect(queryFor(heredoc('fix parser\n\nlonger text'), 'commit')).toBe('commit fix parser longer text');
    expect(queryFor(heredoc('y'.repeat(400)), 'commit').length).toBe(200);
  });
});
