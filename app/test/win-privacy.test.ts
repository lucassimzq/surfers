import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandHit, pathHit, toolHit, unixPath, windowsRules, type PrivacyScope } from '../src/server/mac-privacy';

// The ask-first rules read the Windows way here, on any computer, so a Mac checks them too.
describe('the ask-first rules on Windows', () => {
  let was = false;
  beforeAll(() => {
    was = windowsRules(true);
  });
  afterAll(() => void windowsRules(was));

  const scope: PrivacyScope = { cwd: 'C:\\Users\\me\\code\\app\\.surfers\\worktrees\\fix-it', allowed: ['C:\\Users\\me\\code\\app', 'C:\\Users\\me\\AppData\\Local\\Temp\\surfers\\tasks\\t_1'], home: 'C:\\Users\\me' };
  const hit = (command: string) => commandHit(command, scope);

  it('reads the three ways a Windows path is written as one', () => {
    expect(unixPath('C:\\Users\\me\\repo')).toBe('/c/Users/me/repo');
    expect(unixPath('C:/Users/me/repo/')).toBe('/c/Users/me/repo');
    expect(unixPath('/c/Users/me/repo')).toBe('/c/Users/me/repo');
    expect(unixPath('D:\\')).toBe('/d');
    expect(unixPath('src\\ui\\App.tsx')).toBe('src/ui/App.tsx');
    expect(unixPath('npm')).toBe('npm');
  });

  it('leaves everyday work in the task’s own folders alone, however the path is spelled', () => {
    for (const c of [
      'npm test',
      'npm ci && npm run build',
      'git status',
      'rm -rf node_modules dist',
      'echo hi > out.txt',
      'cat C:/Users/me/code/app/package.json',
      'rm -rf /c/Users/me/code/app/dist',
      'rm -rf "C:\\Users\\me\\code\\app\\dist"',
      'cp a.txt c:/users/ME/code/app/b.txt',
      'cd /c/Users/me/code/app && npm run lint',
      'node /c/Users/me/AppData/Local/Temp/surfers/tasks/t_1/script.mjs',
      'ls /c/Windows/System32',
      'cat /c/Users/me/.gitconfig',
      '"/c/Program Files/Git/cmd/git.exe" status',
      'powershell -Command "Get-ChildItem src"',
      'curl -s http://127.0.0.1:4317/api/state > /dev/null',
    ])
      expect(hit(c), c).toBeUndefined();
  });

  it('asks before going into Downloads, Desktop, Documents or OneDrive', () => {
    expect(hit('ls ~/Downloads')).toMatchObject({ kind: 'folder', label: 'Downloads folder', text: 'Go into your Downloads folder?' });
    expect(hit('cat C:\\Users\\me\\Desktop\\notes.txt')).toMatchObject({ kind: 'folder', label: 'Desktop' });
    expect(hit('cp /c/Users/me/Documents/cv.pdf .')).toMatchObject({ kind: 'folder', label: 'Documents folder' });
    expect(hit('ls "C:/Users/me/OneDrive/Photos"')).toMatchObject({ kind: 'folder', label: 'OneDrive' });
    expect(toolHit('Read', { file_path: 'C:\\Users\\me\\Downloads\\a.pdf' }, scope)).toMatchObject({ kind: 'folder' });
  });

  it('asks before searching the whole home folder or a whole drive', () => {
    expect(hit('find ~ -name "*.pdf"')).toMatchObject({ kind: 'home' });
    expect(hit('find /c -name "*.pdf"')).toMatchObject({ kind: 'home' });
    expect(hit('rg secret C:/Users')).toMatchObject({ kind: 'home' });
  });

  it('asks before changing or running anything outside the given folders, and shows the path the Windows way', () => {
    expect(hit('rm -rf C:/Users/me/code/other')).toMatchObject({ kind: 'outside', label: 'C:\\Users\\me\\code\\other' });
    expect(hit('rm -rf ~/.cache/foo')).toMatchObject({ kind: 'outside', label: 'C:\\Users\\me\\.cache\\foo' });
    expect(hit('cd /c/Users/me/code/other && npm install')).toMatchObject({ kind: 'outside' });
    expect(hit('echo x > /c/Users/me/code/other/a.txt')).toMatchObject({ kind: 'outside' });
    expect(hit('powershell -Command "Remove-Item -Recurse C:\\Users\\me\\code\\other"')).toMatchObject({ kind: 'outside' });
    expect(hit('cmd /c del C:\\Users\\me\\code\\other\\a.txt')).toMatchObject({ kind: 'outside' });
    expect(toolHit('Write', { file_path: 'C:\\Users\\me\\code\\other\\a.ts' }, scope)).toMatchObject({ kind: 'outside', label: 'C:\\Users\\me\\code\\other' });
    expect(toolHit('Edit', { file_path: 'C:\\Users\\me\\code\\app\\src\\a.ts' }, scope)).toBeUndefined();
  });

  it('asks before changing installed programs', () => {
    expect(hit('winget install Git.Git')).toMatchObject({ kind: 'apps', label: 'programs on your PC', text: 'Change programs installed on your PC?' });
    expect(hit('choco upgrade nodejs')).toMatchObject({ kind: 'apps' });
    expect(hit('rm -rf "/c/Program Files/SomeApp"')).toMatchObject({ kind: 'apps' });
    expect(pathHit('C:\\Program Files\\SomeApp\\a.dll', 'write', scope)).toMatchObject({ kind: 'apps' });
    expect(hit('winget list')).toBeUndefined();
  });
});
