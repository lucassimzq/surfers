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

  it('asks for "read-only" programs when a flag makes them run or write something', () => {
    // -v is not a version check for a shell or python: they run what is piped in.
    expect(safe("echo 'touch /tmp/x' | sh -v")).toBe(false);
    expect(safe("echo 'touch /tmp/x' | bash -v")).toBe(false);
    expect(safe("echo 'touch /tmp/x' | zsh -v")).toBe(false);
    expect(safe("echo 'import os' | python3 -v")).toBe(false);
    expect(safe('sh --version')).toBe(false);
    expect(safe('yarn version')).toBe(false);
    // uniq's second file is written.
    expect(safe('uniq in out')).toBe(false);
    expect(safe('uniq -c -f 2 in ~/.zshrc')).toBe(false);
    expect(safe('uniq -- in out')).toBe(false);
    // Every sed script must only print.
    expect(safe("sed -n -e p -e 'w /tmp/file' in")).toBe(false);
    expect(safe("sed -n 'w out' -e p")).toBe(false);
    expect(safe("sed -n '1p;w out' in")).toBe(false);
    expect(safe("sed -n '1e touch x' in")).toBe(false);
    expect(safe('sed -n -f script.sed in')).toBe(false);
    expect(safe("sed -n --in-place '1p' in")).toBe(false);
    expect(safe("sed -ni '1p' in")).toBe(false);
    expect(safe("sed '1p' in")).toBe(false);
    // Searches that start a program.
    expect(safe('rg --pre sh x script.sh')).toBe(false);
    expect(safe('rg --pre=sh x script.sh')).toBe(false);
    expect(safe('rg --hostname-bin ./x foo')).toBe(false);
    expect(safe("ag --pager 'touch x' foo")).toBe(false);
    expect(safe("ag --pag='touch x' foo")).toBe(false);
    expect(safe("git grep -O'touch x;' pat")).toBe(false);
    expect(safe("git grep --open-files-in-pager='touch x;' pat")).toBe(false);
    expect(safe("git grep --open-files-in-p='touch x;' pat")).toBe(false);
    expect(safe("git grep -nO'touch x;' pat")).toBe(false);
    expect(safe('git grep -O pat')).toBe(false);
    // Writes and deletes.
    expect(safe('tree -o /tmp/file')).toBe(false);
    expect(safe('tree -aR -H . -L 1')).toBe(false);
    expect(safe('sort --compress-program=./x big.txt')).toBe(false);
    expect(safe('sort --compress-prog ./x big.txt')).toBe(false);
    expect(safe('sort --out=x in')).toBe(false);
    expect(safe('git symbolic-ref -d HEAD')).toBe(false);
    expect(safe('git symbolic-ref --delete HEAD')).toBe(false);
    expect(safe('git symbolic-ref -m why HEAD refs/heads/x')).toBe(false);
    expect(safe('file -C -m magic')).toBe(false);
    // zsh runs code from a ( stuck to a word, and from a name after <.
    expect(safe("ls *(e:'touch x':)")).toBe(false);
    expect(safe('ls *(+fn)')).toBe(false);
    expect(safe('ls src/*(.e:"touch x":)')).toBe(false);
    expect(safe('cat =(touch x)')).toBe(false);
    expect(safe('cat < $(touch x)')).toBe(false);
    expect(safe("cat < *(e:'touch x':)")).toBe(false);
    expect(safe('cat < `touch x`')).toBe(false);
  });

  it('still runs the plain forms of those programs', () => {
    for (const c of ['node --version', 'node -v', 'npm -v', 'python3 --version', 'python3 -V', 'git --version', 'git version', 'go version']) expect(safe(c), c).toBe(true);
    expect(safe('sort names.txt | uniq -c | sort -rn | head')).toBe(true);
    expect(safe('uniq -f 1 names.txt')).toBe(true);
    expect(safe("sed -n '10,20p' src/a.ts")).toBe(true);
    expect(safe("sed -n -e 1p -e '$p' a.txt b.txt")).toBe(true);
    expect(safe("sed -ne '5,$p' a.txt")).toBe(true);
    expect(safe('cat a.txt | sed -n 3p')).toBe(true);
    expect(safe("rg -n --no-heading -g '*.ts' 'foo(bar)|baz' src")).toBe(true);
    expect(safe('ag -i foo src')).toBe(true);
    expect(safe('tree -L 2 -a -I node_modules')).toBe(true);
    expect(safe('file src/a.ts')).toBe(true);
    expect(safe('git grep -n -e foo -- src')).toBe(true);
    expect(safe('git symbolic-ref --short HEAD')).toBe(true);
    expect(safe('git symbolic-ref -q HEAD')).toBe(true);
    expect(safe('find . \\( -name a -o -name b \\) -print')).toBe(true);
    expect(safe('cat < notes.txt')).toBe(true);
    expect(safe('echo "(a)" \'(b)\' \\(c\\)')).toBe(true);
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
