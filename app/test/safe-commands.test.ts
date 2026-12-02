import { describe, expect, it } from 'vitest';
import { checkCommand, ruleFor, splitCommand } from '../src/server/safe-commands';

const safe = (c: string, rules: string[] = []) => checkCommand(c, rules).safe;

describe('safe commands', () => {
  it('runs read-only commands and pipelines on their own', () => {
    expect(safe('git ls-tree -r --name-only main | grep -i mega888 ; echo ---; git ls-tree -r --name-only HEAD | grep -i -E "mega888|tt365"')).toBe(true);
    expect(safe('git status && git log --oneline -5')).toBe(true);
    expect(safe('ls -la src | head -20')).toBe(true);
    expect(safe("rg -n 'foo(bar)' src 2>/dev/null")).toBe(true);
    expect(safe('find . -name "*.ts" | wc -l')).toBe(true);
    expect(safe('cd app && git diff HEAD~1 -- src/server')).toBe(true);
    expect(safe("sed -n '10,20p' src/a.ts")).toBe(true);
    expect(safe('node --version')).toBe(true);
    expect(safe('git -C ../other log -3 2>&1 | head')).toBe(true);
    expect(safe('git branch -a')).toBe(true);
  });

  it('asks for anything that writes, runs other code, or hides a command', () => {
    expect(safe('rm -rf build')).toBe(false);
    expect(safe('ls > files.txt')).toBe(false);
    expect(safe('echo hi >> notes.md')).toBe(false);
    expect(safe('cat $(echo /etc/passwd)')).toBe(false);
    expect(safe('echo `whoami`')).toBe(false);
    expect(safe('echo "$(rm -rf x)"')).toBe(false);
    expect(safe('find . -name x -delete')).toBe(false);
    expect(safe('find . -exec rm {} \\;')).toBe(false);
    expect(safe("sed -i 's/a/b/' f")).toBe(false);
    expect(safe('git push')).toBe(false);
    expect(safe('git branch new-thing')).toBe(false);
    expect(safe('git -c core.pager=evil log')).toBe(false);
    expect(safe('git diff --output=x')).toBe(false);
    expect(safe('git status; rm x')).toBe(false);
    expect(safe('(cd x && ls)')).toBe(false);
    expect(safe('cat <<EOF\nhi\nEOF')).toBe(false);
    expect(safe('diff <(ls a) <(ls b)')).toBe(false);
    expect(safe('FOO=1 ls')).toBe(false);
    expect(safe('npm test')).toBe(false);
    expect(safe('sort -o out.txt in.txt')).toBe(false);
    expect(safe('echo "unclosed')).toBe(false);
  });

  it('runs commands you always allowed, but only those', () => {
    expect(safe('npm test', ['npm test'])).toBe(true);
    expect(safe('npm test -- --watch=false | tail -5', ['npm test'])).toBe(true);
    expect(safe('npm testing', ['npm test'])).toBe(false);
    expect(safe('npm test && npm publish', ['npm test'])).toBe(false);
    expect(safe('npm test > out.txt', ['npm test'])).toBe(false);
  });

  it('asks for read-only commands too in Ask mode', () => {
    expect(checkCommand('ls', [], false).safe).toBe(false);
    expect(checkCommand('ls', ['ls'], false).safe).toBe(true);
  });

  it('offers a narrow "Always allow" rule', () => {
    expect(checkCommand('npm test').suggest).toBe('npm test');
    expect(checkCommand('git status && npm run build').suggest).toBe('npm run build');
    expect(checkCommand('make').suggest).toBe('make');
    expect(checkCommand('python3 -c "print(1)"').suggest).toBeUndefined();
    expect(checkCommand('rm -rf x').suggest).toBeUndefined();
    expect(checkCommand('npm test && npm publish').suggest).toBeUndefined();
    expect(checkCommand('ls > x').suggest).toBeUndefined();
    expect(ruleFor(['git', 'push', '--force'])).toBe('git push');
  });

  it('splits on separators but not inside quotes', () => {
    expect(splitCommand('a "b | c" | d')).toEqual([['a', 'b | c'], ['d']]);
    expect(splitCommand("a 'x;y' && b || c")).toEqual([['a', 'x;y'], ['b'], ['c']]);
  });
});
