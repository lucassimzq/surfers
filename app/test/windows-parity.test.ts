import { describe, expect, it } from 'vitest';
import { grafanaBuildUrl } from '../src/server/grafana-mcp';
import { winCommand } from '../src/server/mcp';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanName } from '../src/server/attachments';
import { agentGitEnv, fileNameAnywhere, launchApart, renameOver, shellNote } from '../src/server/platform';
import { shortPath } from '../src/shared/pr-status';
import { appUpdateMode, type AppSettings } from '../src/shared/types';
import { homeExample, shortHome } from '../src/ui/platform';

const WIN = process.platform === 'win32';

describe('the same features on Windows as on a Mac', () => {
  it('starts npx-style servers through cmd.exe on Windows, and leaves a Mac alone', () => {
    const find = (name: string) => ({ npx: 'C:\\Program Files\\nodejs\\npx.cmd', uvx: 'C:\\Users\\me\\.local\\bin\\uvx.exe' })[name];
    expect(winCommand('npx', ['-y', 'some-server'], find, false)).toEqual({ command: 'npx', args: ['-y', 'some-server'] });
    // npx is a thin wrapper around a Node script: started as Node itself, with nothing for cmd.exe to misread.
    const node = winCommand('npx', ['-y', 'some-server', 'C:\\Users\\John Doe\\notes'], find, true, () => true);
    expect(node).toEqual({ command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js', '-y', 'some-server', 'C:\\Users\\John Doe\\notes'] });
    // A wrapper without Node next to it still goes through cmd.exe.
    const npx = winCommand('npx', ['-y', 'some-server'], find, true, () => false);
    expect(npx.args).toEqual(['/d', '/c', 'C:\\Program Files\\nodejs\\npx.cmd', '-y', 'some-server']);
    expect(npx.command.toLowerCase()).toMatch(/cmd(\.exe)?$/);
    // A real program is named in full; one nobody can find is left for the agent's program to report.
    expect(winCommand('uvx', ['x'], find, true)).toEqual({ command: 'C:\\Users\\me\\.local\\bin\\uvx.exe', args: ['x'] });
    expect(winCommand('nope', [], find, true)).toEqual({ command: 'nope', args: [] });
    expect(winCommand('C:\\tools\\server.exe', ['a'], find, true)).toEqual({ command: 'C:\\tools\\server.exe', args: ['a'] });
  });

  it('gets Grafana’s Windows build on Windows', () => {
    expect(grafanaBuildUrl('x64', 'win32')?.url).toMatch(/mcp-grafana_Windows_x86_64\.zip$/);
    expect(grafanaBuildUrl('arm64', 'win32')?.url).toMatch(/mcp-grafana_Windows_arm64\.zip$/);
    expect(grafanaBuildUrl('arm64', 'darwin')?.url).toMatch(/mcp-grafana_Darwin_arm64\.tar\.gz$/);
    expect(grafanaBuildUrl('x64', 'sunos')).toBeUndefined();
  });

  it('never leaves Windows on an update setting that can’t install: Auto there is Download first', () => {
    const auto = { appUpdates: 'auto' } as AppSettings;
    expect(appUpdateMode(auto)).toBe('auto');
    expect(appUpdateMode(auto, true)).toBe('download');
    expect(appUpdateMode({ appUpdates: 'ask' } as AppSettings, true)).toBe('ask');
    expect(appUpdateMode(undefined, true)).toBe('download');
  });

  it('asks the app’s window to start what should outlive the app, only on Windows inside the app', () => {
    const keep = { pipe: process.env.SURFERS_PARENT_PIPE, key: process.env.SURFERS_SHELL_KEY };
    const said: string[] = [];
    try {
      process.env.SURFERS_PARENT_PIPE = '1';
      process.env.SURFERS_SHELL_KEY = 'k1';
      const asked = launchApart({ console: true, dir: 'C:\\code', line: 'docker exec -it x bash' }, (l) => said.push(l));
      expect(asked).toBe(WIN);
      if (WIN) expect(said).toEqual(['Launch: {"key":"k1","console":true,"dir":"C:\\\\code","line":"docker exec -it x bash"}']);
      // No key from the window (the browser version): start it yourself.
      delete process.env.SURFERS_SHELL_KEY;
      expect(launchApart({ file: 'x.exe' }, (l) => said.push(l))).toBe(false);
    } finally {
      for (const [name, v] of [['SURFERS_PARENT_PIPE', keep.pipe], ['SURFERS_SHELL_KEY', keep.key]] as const) {
        if (v === undefined) delete process.env[name];
        else process.env[name] = v;
      }
    }
  });

  it('never names a file after a Windows device, whatever a sandbox or an upload calls it', () => {
    expect(fileNameAnywhere('report.pdf')).toBe('report.pdf');
    expect(fileNameAnywhere('CON')).toBe('_CON');
    expect(fileNameAnywhere('nul.txt')).toBe('_nul.txt');
    expect(fileNameAnywhere('com1.log')).toBe('_com1.log');
    expect(fileNameAnywhere('console.log')).toBe('console.log');
    expect(fileNameAnywhere('notes. ')).toBe('notes');
    expect(cleanName('aux.txt')).toBe('_aux.txt');
    expect(cleanName('what: is "this"?.md')).toBe('what_ is _this__.md');
  });

  it('saves over a file that is there, and says so when it really can’t', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-parity-'));
    try {
      fs.writeFileSync(path.join(dir, 'state.json'), 'old');
      fs.writeFileSync(path.join(dir, 'state.json.tmp'), 'new');
      renameOver(path.join(dir, 'state.json.tmp'), path.join(dir, 'state.json'));
      expect(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).toBe('new');
      expect(fs.existsSync(path.join(dir, 'state.json.tmp'))).toBe(false);
      expect(() => renameOver(path.join(dir, 'never-there'), path.join(dir, 'x'))).toThrow(/ENOENT/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives agents on Windows long paths in git and says which shell their commands run in', () => {
    if (WIN) {
      expect(agentGitEnv()).toEqual({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.longpaths', GIT_CONFIG_VALUE_0: 'true' });
      expect(shellNote()).toMatch(/Git Bash|cmd\.exe/);
    } else {
      expect(agentGitEnv()).toEqual({});
      expect(shellNote()).toBe('');
    }
  });

  it('shortens the home folder in Windows paths too', () => {
    expect(shortHome('/Users/lu/code/app')).toBe('~/code/app');
    expect(shortHome('C:\\Users\\lu\\code\\app')).toBe('~\\code\\app');
    expect(shortHome('C:\\Users\\lu')).toBe('~');
    expect(shortHome('D:\\work\\app')).toBe('D:\\work\\app');
    expect(homeExample('code/my-repo', true)).toBe('~/code/my-repo');
    expect(homeExample('code/my-repo', false)).toBe('~\\code\\my-repo');
    expect(shortPath('C:\\Users\\lu\\code\\app\\.surfers\\worktrees\\fix-login-button')).toBe('~/…/worktrees/fix-login-button');
    expect(shortPath('/Users/lu/code/slowjar')).toBe('~/code/slowjar');
  });
});
