import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The shipped skills teach users to run `wisdom` subcommands and to read repo
// docs. Nothing else would notice a renamed command or a moved doc, so this
// guard checks every SKILL.md: frontmatter shape, real commands, real paths.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const skillsDir = join(root, '.claude', 'skills');
const COMMANDS = ['validate', 'list', 'show', 'lookup', 'graph', 'fingerprint', 'apply'];

function skillFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((e) => {
    const p = join(dir, e);
    return statSync(p).isDirectory() ? skillFiles(p) : e === 'SKILL.md' ? [p] : [];
  });
}
const files = skillFiles(skillsDir);

describe('shipped skills', () => {
  it('are exactly explain, setup and write-entry', () => {
    expect(readdirSync(skillsDir).sort()).toEqual(['agent-wisdom-explain', 'agent-wisdom-setup', 'agent-wisdom-write-entry']);
    expect(files.length).toBe(3);
  });

  it.each(files)('%s has name and description frontmatter, the name matching its directory', (f) => {
    const text = readFileSync(f, 'utf-8');
    const m = /^---\nname: (\S+)\ndescription: >-\n((?:  .+\n)+)---\n/.exec(text);
    expect(m, 'frontmatter shape').not.toBeNull();
    expect(m![1]).toBe(basename(dirname(f)));
    expect(m![2].length).toBeGreaterThan(150);
  });

  it.each(files)('%s refers only to real `wisdom` commands', (f) => {
    const text = readFileSync(f, 'utf-8');
    // A command is the word after `wisdom` when it opens a code span, a `$ ` prompt, an indented line or a table cell.
    const used = [...text.matchAll(/(?:`|\$ |\n\s{2,}|\| )wisdom ([a-z][\w-]*)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    for (const c of used) expect(COMMANDS, `wisdom ${c}`).toContain(c);
  });

  it.each(files)('%s links only to repo files that exist', (f) => {
    const text = readFileSync(f, 'utf-8');
    const paths = [...text.matchAll(/`((?:docs|examples|scripts)\/[\w./-]+?)(?:#[\w-]+)?`/g)].map((m) => m[1]);
    for (const p of paths) expect(existsSync(join(root, p)), p).toBe(true);
    if (/AGENTS\.md/.test(text)) expect(existsSync(join(root, 'AGENTS.md'))).toBe(true);
  });
});
