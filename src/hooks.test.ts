// The example Claude Code hook: adds wisdom as context at git commit / gh pr
// create / gh pr merge, never blocks, and never sends text from the command to
// the lookup or the log. It runs the built CLI through WISDOM_BIN.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const win = process.platform === 'win32';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const hook = join(root, 'examples', 'hooks', 'claude-code', 'wisdom-pretooluse.mjs');

// Throwaway store (so the hook's lookup log never lands in the repo), a git repo, and a directory that is no repo.
let store: string;
let repo: string;
let plain: string;
const logLines = () => readFileSync(join(store, 'lookups.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
const git = (args: string[], cwd = repo) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf-8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  expect(r.status, r.stderr).toBe(0);
};

beforeAll(async () => {
  store = mkdtempSync(join(tmpdir(), 'agent-wisdom-hook-'));
  cpSync(join(root, 'examples', 'store'), store, { recursive: true });
  repo = mkdtempSync(join(tmpdir(), 'agent-wisdom-repo-'));
  plain = mkdtempSync(join(tmpdir(), 'agent-wisdom-plain-'));
  git(['init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'README.md'), 'x');
  git(['add', 'README.md']);
  git(['commit', '-q', '-m', 'init']);
  git(['checkout', '-q', '-b', 'feature/review-helper_v2']);
  mkdirSync(join(repo, 'src', 'parser'), { recursive: true });
  writeFileSync(join(repo, 'src', 'parser', 'lexer-core.ts'), 'x');
  writeFileSync(join(repo, 'docs.md'), 'x');
  git(['add', 'src/parser/lexer-core.ts', 'docs.md']);
});
afterAll(() => { for (const d of [store, repo, plain]) rmSync(d, { recursive: true, force: true }); });

function runHook(payload: unknown, env: Record<string, string | undefined> = {}, script = hook) {
  const r = spawnSync(process.execPath, [script], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    env: { ...process.env, WISDOM_BIN: join(root, 'dist', 'cli.js'), WISDOM_DIR: store, WISDOM_TASK: 'hook-test', WISDOM_CORE_FINGERPRINT: undefined, GIT_CEILING_DIRECTORIES: tmpdir(), ...env },
    encoding: 'utf-8',
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const bash = (command: string, cwd = plain) => ({ tool_name: 'Bash', tool_input: { command }, cwd });

describe('examples/hooks/claude-code/wisdom-pretooluse.mjs', () => {
  it('adds matching entries as additionalContext on git commit, and exits 0', () => {
    const r = runHook(bash('git commit -m "change one module"'));
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out);
    expect(out.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    expect(out.hookSpecificOutput.additionalContext).toContain('w-narrow-test-first');
    expect(out.hookSpecificOutput.permissionDecision).toBeUndefined();
    // The lookup is logged as a hook lookup, with the task label from the environment.
    expect(logLines().at(-1)).toMatchObject({ role: 'hook', point: 'commit', task: 'hook-test' });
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

  it('runs a WISDOM_BIN that is a script with node, so it needs no executable bit', () => {
    const script = join(store, 'fake-wisdom.js');
    writeFileSync(script, "process.stdout.write('FAKE-' + process.argv[2] + ' ' + process.argv[3].split(' ')[0]);\n", { mode: 0o644 });
    const r = runHook(bash('git commit -m "x"', repo), { WISDOM_BIN: script });
    expect(JSON.parse(r.out).hookSpecificOutput.additionalContext).toContain('FAKE-lookup commit');
    rmSync(script);
  });

  it('adds nothing, and still exits 0, when the core fingerprint pin refuses the store', () => {
    const r = runHook(bash('git commit -m "change one module"'), { WISDOM_CORE_FINGERPRINT: 'f'.repeat(64) });
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
    expect(logLines().at(-1)).toMatchObject({ role: 'hook', point: 'commit', returned: [], refused: 'core-fingerprint' });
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
});

describe('the hook query is built from git state, never from the command', () => {
  it('contains the staged path words for a commit', async () => {
    const { queryFor } = await import(hook);
    const q: string = queryFor('commit', repo);
    expect(q.split(' ')).toEqual(['commit', 'docs', 'md', 'src', 'parser', 'lexer', 'core', 'ts']);
    runHook(bash('git commit -m "x"', repo));
    expect(logLines().at(-1).query).toBe(q);
  });

  it('reads unusual staged file names as themselves, not git-quoted', async () => {
    const odd = mkdtempSync(join(tmpdir(), 'agent-wisdom-odd-'));
    try {
      git(['init', '-q', '-b', 'main'], odd);
      writeFileSync(join(odd, 'r\u00e9sum\u00e9-notes.md'), 'x');
      if (!win) writeFileSync(join(odd, 'say "hi".txt'), 'x'); // a double quote is not allowed in a Windows file name
      git(['add', '.'], odd);
      const { queryFor } = await import(hook);
      const q: string = queryFor('commit', odd);
      expect(q).toBe(win ? 'commit r\u00e9sum\u00e9 notes md' : 'commit r\u00e9sum\u00e9 notes md say hi txt');
    } finally { rmSync(odd, { recursive: true, force: true }); }
  });

  it('keeps the path words when the staged names exceed 1 MiB of git output', async () => {
    const big = mkdtempSync(join(tmpdir(), 'agent-wisdom-big-'));
    try {
      git(['init', '-q', '-b', 'main'], big);
      writeFileSync(join(big, 'blob'), 'x');
      const blob = spawnSync('git', ['hash-object', '-w', 'blob'], { cwd: big, encoding: 'utf-8' }).stdout.trim();
      // About 1.3 MB of -z output, staged straight into the index without creating 6,000 files.
      const lines = Array.from({ length: 6000 }, (_, i) => `100644 ${blob}\tlongdir${'x'.repeat(180)}/item${i}.txt`).join('\n') + '\n';
      const r = spawnSync('git', ['update-index', '--add', '--index-info'], { cwd: big, input: lines, encoding: 'utf-8' });
      expect(r.status, r.stderr).toBe(0);
      const { queryFor } = await import(hook);
      const q: string = queryFor('commit', big);
      expect(q).not.toBe('commit');
      expect(q).toContain('longdir');
    } finally { rmSync(big, { recursive: true, force: true }); }
  }, 30_000);

  it('adds no branch words on a detached HEAD', async () => {
    const detached = mkdtempSync(join(tmpdir(), 'agent-wisdom-detached-'));
    try {
      git(['init', '-q', '-b', 'main'], detached);
      writeFileSync(join(detached, 'a.txt'), 'x');
      git(['add', 'a.txt'], detached);
      git(['commit', '-q', '-m', 'init'], detached);
      git(['checkout', '-q', '--detach'], detached);
      const { queryFor } = await import(hook);
      expect(queryFor('pr-create', detached)).toBe('open pull request');
      expect(queryFor('merge', detached)).toBe('merge pull request');
    } finally { rmSync(detached, { recursive: true, force: true }); }
  });

  it('contains the branch words for pr-create and merge', async () => {
    const { queryFor } = await import(hook);
    expect(queryFor('pr-create', repo)).toBe('open pull request feature review helper v2');
    expect(queryFor('merge', repo)).toBe('merge pull request feature review helper v2');
  });

  it('caps the staged paths at 20 and the query at 200 characters', async () => {
    const many = mkdtempSync(join(tmpdir(), 'agent-wisdom-many-'));
    try {
      git(['init', '-q', '-b', 'main'], many);
      for (let i = 0; i < 30; i++) writeFileSync(join(many, `file${String(i).padStart(2, '0')}-${'x'.repeat(20)}.txt`), 'x');
      git(['add', '.'], many);
      const { queryFor } = await import(hook);
      const q: string = queryFor('commit', many);
      expect(q.length).toBeLessThanOrEqual(200);
      expect(q).toContain('file00');
      expect(q).not.toContain('file25');
    } finally { rmSync(many, { recursive: true, force: true }); }
  });

  it('falls back to just the fixed words outside a git repository', async () => {
    const { queryFor } = await import(hook);
    expect(queryFor('commit', plain, { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() })).toBe('commit');
    expect(queryFor('pr-create', plain, { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() })).toBe('open pull request');
    runHook(bash('gh pr create --fill', plain));
    expect(logLines().at(-1).query).toBe('open pull request');
  });

  it('never contains the commit message or any other text from the command', async () => {
    const { queryFor } = await import(hook);
    runHook(bash('git commit -m "UNIQUEWORD fix"', repo));
    expect(logLines().at(-1).query).not.toContain('UNIQUEWORD');
    expect(queryFor('commit', repo)).not.toContain('UNIQUEWORD');
  });

  it('never sends a secret from the command to the lookup or the log', () => {
    const cases = [
      'git commit -m "change one module" && curl -H "Authorization: Bearer SECRET0" -d token=SECRET0 https://example.test',
      'gh pr create -H "Authorization: Bearer SECRET0" --fill',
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
      // C1a: escaped quotes and ANSI-C quotes outside quotes
      "git commit -m ok \\' ; curl -m SECRET12 ; echo \\'",
      'git commit -m ok \\" ; curl -m SECRET13 ; echo \\"',
      "git commit -m $'it\\'s' ; curl -m SECRET14",
      // C1b: comments
      'git commit -m ok # curl -m SECRET15',
      "git commit -m ok\n# a comment with ' unbalanced\ncurl -m SECRET16",
      // C1c: heredoc bodies
      "cat <<EOF\ngit commit -m SECRET17\nEOF\ngit commit -m ok",
      "git commit -F - <<'EOF'\nSECRET18 body\nEOF",
      // C1d: after --, and grouped short options
      'git commit -- SECRET19 -m SECRET19',
      'git commit -Sm SECRET20',
      'git commit -SSECRET21m',
    ];
    for (const c of cases) runHook(bash(c, repo));
    const log = readFileSync(join(store, 'lookups.jsonl'), 'utf-8');
    expect(log).not.toMatch(/SECRET|Bearer|Authorization|curl|hunter/);
  }, 30_000); // spawns the hook ~24 times; slow CI runners need more than the 5 s default
});

describe('what counts as a decision point (detection only)', () => {
  it('anchors the verb to git or gh pr at the start of a command', async () => {
    const { pointFor } = await import(hook);
    expect(pointFor('gh repo create foo')).toBeNull();
    expect(pointFor('gh repo create foo && gh pr create --title t')).toBe('pr-create');
    expect(pointFor('git merge main')).toBeNull();
    expect(pointFor('git merge main && gh pr merge 3')).toBe('merge');
    expect(pointFor('echo git commit')).toBeNull();
    expect(pointFor('git -C /tmp/r -c user.name=x commit -m a')).toBe('commit');
    expect(pointFor('git --git-dir=/x commit')).toBe('commit');
    expect(pointFor('FOO=1 git commit')).toBe('commit');
  });

  it('does not count comments or heredoc bodies, and still sees commands after them', async () => {
    const { pointFor } = await import(hook);
    expect(pointFor('# git commit -m x')).toBeNull();
    expect(pointFor('echo hi # git commit')).toBeNull();
    expect(pointFor('echo a#b; git commit')).toBe('commit');
    expect(pointFor('cat <<EOF\ngit commit -m x\nEOF')).toBeNull();
    expect(pointFor("cat <<'EOF'\ngit commit\nEOF\ngit commit -m real")).toBe('commit');
    expect(pointFor('cat <<-EOF\n\tgit commit\n\tEOF\nls')).toBeNull();
  });

  it('treats a backslash outside quotes as literal and fails closed on an unterminated quote', async () => {
    const { pointFor } = await import(hook);
    expect(pointFor("echo \\' ; git commit -m x")).toBe('commit');
    expect(pointFor('echo \\" ; gh pr create')).toBe('pr-create');
    expect(pointFor("echo $'a\\'b' ; git commit")).toBe('commit');
    expect(pointFor('echo "git commit')).toBeNull();
    expect(pointFor("git commit -m 'unterminated")).toBeNull();
    expect(pointFor('echo "a ; git commit"')).toBeNull();
  });
});
