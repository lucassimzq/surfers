// User-facing words are the product's (M25): a task's working folder is its copy, and a crew member's chat is its
// Chat. Code, API and ids keep the old names; this only looks at UI text.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = join(__dirname, '../src/ui');
const files = readdirSync(dir).filter((f) => /\.tsx?$/.test(f));
const text = (f: string) => readFileSync(join(dir, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n');

describe('UI words', () => {
  it.each(['Lead chat', 'task worktrees', 'Task worktrees', 'leftover worktrees', 'Removed the worktree', 'own worktree', 'a worktree needs'])('no %s in UI text', (words) => {
    expect(files.filter((f) => text(f).includes(words))).toEqual([]);
  });
});
