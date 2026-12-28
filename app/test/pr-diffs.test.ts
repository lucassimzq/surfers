import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { allDiffs, copyChanges, fileDiff } from '../src/server/git';
import { generatedFile } from '../src/shared/pr-view';

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });

function repo(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-ad-'));
  git(dir, 'init', '-q', '-b', 'main');
  put(dir, files);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return { dir, base: git(dir, 'rev-parse', 'HEAD').trim() };
}
function put(dir: string, files: Record<string, string | Buffer>) {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
}

describe('every diff of a pull request in one go', () => {
  it('gives each file the diff it gets on its own, whatever its name, and leaves out binary and generated ones', async () => {
    const { dir, base } = repo({ 'a.ts': 'one\ntwo\n', 'gone.ts': 'x\n', 'with space.ts': 'a\n', 'café.ts': 'a\n', 'src/plain.txt': 'a\nb\nc\n', 'yarn.lock': 'a\n' });
    put(dir, {
      'a.ts': 'one\n2\n',
      'with space.ts': 'b\n',
      'café.ts': 'b\n',
      // Text that looks like the start of another file's diff.
      'src/plain.txt': 'a\ndiff --git a/a.ts b/a.ts\nc\n',
      'yarn.lock': 'b\n',
      'logo.png': Buffer.from([0x89, 0, 1, 2]),
    });
    fs.rmSync(path.join(dir, 'gone.ts'));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'work');
    // And work that isn't committed: an edit and a file git doesn't know yet.
    put(dir, { 'a.ts': 'one\n2\nthree\n', 'new dir/later.ts': 'not committed\n', 'new.bin': Buffer.from([0, 1]) });

    const { files } = await copyChanges(dir, base);
    expect(files.filter((f) => f.binary).map((f) => f.path)).toEqual(['logo.png', 'new.bin']);
    expect(files.filter((f) => f.big).map((f) => f.path)).toEqual(['yarn.lock']);
    const all = await allDiffs(dir, base, files);
    expect(all.map((f) => f.path)).toEqual(files.filter((f) => !f.binary && !f.big).map((f) => f.path));
    const text = (s: string) => s.slice(s.indexOf('@@')).trimEnd();
    for (const f of all) expect(text(f.diff), f.path).toBe(text((await fileDiff(dir, base, f.path)).diff));
    expect(all.find((f) => f.path === 'new dir/later.ts')!.diff).toContain('+not committed');
    expect(all.find((f) => f.path === 'src/plain.txt')!.diff).toContain('+diff --git a/a.ts b/a.ts');

    // Between two commits (a copy that is gone), only what was committed.
    const head = git(dir, 'rev-parse', 'HEAD').trim();
    const range = await copyChanges(dir, base, head);
    const then = await allDiffs(dir, base, range.files, head);
    expect(then.map((f) => f.path)).not.toContain('new dir/later.ts');
    expect(then.find((f) => f.path === 'a.ts')!.diff).not.toContain('+three');
  });

  it('stops at the size asked for, so the rest come when they are opened', async () => {
    const { dir, base } = repo({ 'a.ts': 'a\n' });
    put(dir, { 'a.ts': 'b\n', 'b.ts': 'x'.repeat(5000) + '\n', 'c.ts': 'c\n' });
    const { files } = await copyChanges(dir, base);
    expect((await allDiffs(dir, base, files, undefined, 1000)).map((f) => f.path)).toEqual(['a.ts']);
    const long = await allDiffs(dir, base, [{ path: 'b.ts', added: 1, removed: 0 }], undefined);
    expect(long).toHaveLength(1);
  });

  it("changes a file's v when its diff may have changed, and only then", async () => {
    const { dir, base } = repo({ 'a.ts': 'a\n', 'b.ts': 'b\n' });
    put(dir, { 'a.ts': 'a2\n', 'b.ts': 'b2\n' });
    const v = async (h?: string) => Object.fromEntries((await copyChanges(dir, base, h)).files.map((f) => [f.path, f.v]));
    const first = await v();
    expect(await v()).toEqual(first);
    // Same number of lines, same size: only the time tells.
    put(dir, { 'a.ts': 'a3\n' });
    fs.utimesSync(path.join(dir, 'a.ts'), new Date(), new Date(Date.now() + 5000));
    const second = await v();
    expect(second['a.ts']).not.toBe(first['a.ts']);
    expect(second['b.ts']).toBe(first['b.ts']);
    // Committing it as it is changes nothing you see.
    git(dir, 'commit', '-qam', 'work');
    expect(await v()).toEqual(second);
    const head = git(dir, 'rev-parse', 'HEAD').trim();
    expect(await v(head)).toEqual(await v(head));
  });

  it('knows files a tool writes', () => {
    for (const f of ['app/package-lock.json', 'Cargo.lock', 'web/app.min.js', 'a/b.snap', 'dist/x.js.map']) expect(generatedFile(f), f).toBe(true);
    for (const f of ['package.json', 'src/lock.ts', 'map.ts', 'snapshots.md']) expect(generatedFile(f), f).toBe(false);
  });
});
