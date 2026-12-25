import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';
import { clearTemp, cmdQuote, expandWinVars, findProgramFile, pathFromReg, folderSizeMB, isWin, killTree, linkDir, alive, markDownloaded, programFile, realPath, shellLine, spawnProgram, spawnShell, startLine, unlinkDir, winSpellings } from '../src/server/platform';
import { argsViaFiles } from '../src/server/cli-engine';
import { splitCommand } from '../src/server/mcp';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-platform-'));

/** Everything a child printed, and its exit code. */
function output(child: ReturnType<typeof spawnProgram>): Promise<{ out: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    let out = '';
    child.stdout!.on('data', (b) => (out += b));
    child.stderr?.on('data', (b) => (out += b));
    child.on('error', reject);
    child.on('close', (code) => resolve({ out, code }));
  });
}

/** A stand-in program that prints its arguments as JSON: a Node script, started the way each system starts one. */
function echoProgram(dir: string): string {
  const script = path.join(dir, 'echo-args.mjs');
  fs.writeFileSync(script, '#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n', { mode: 0o755 });
  return script;
}

describe('the pieces that differ on Windows (platform.ts)', () => {
  it('quotes arguments for cmd.exe so they arrive unchanged', () => {
    expect(cmdQuote('plain')).toBe('^"plain^"');
    expect(cmdQuote('two words')).toBe('^"two^ words^"');
    expect(cmdQuote('say "hi"')).toBe('^"say^ \\^"hi\\^"^"');
    expect(cmdQuote('C:\\dir\\')).toBe('^"C:\\dir\\\\^"');
    expect(cmdQuote('a&b|c')).toBe('^"a^&b^|c^"');
  });

  it('writes a Windows path the other ways it shows up in commands', () => {
    expect(winSpellings('C:\\Users\\me\\repo').sort()).toEqual(['/c/Users/me/repo', 'C:/Users/me/repo']);
    expect(winSpellings('D:/work').sort()).toEqual(['/d/work', 'D:\\work']);
    expect(winSpellings('/Users/me/repo')).toEqual([]);
  });

  it('keeps backslashes in a Windows command line, and escapes with them elsewhere', () => {
    expect(splitCommand('C:\\tools\\server.exe --dir "C:\\My Files" x', true)).toEqual(['C:\\tools\\server.exe', '--dir', 'C:\\My Files', 'x']);
    expect(splitCommand('npx -y pkg "a \\"b\\""', true)).toEqual(['npx', '-y', 'pkg', 'a "b"']);
    expect(splitCommand('run my\\ file "a \\"b\\""', false)).toEqual(['run', 'my file', 'a "b"']);
  });

  it('moves the long command-line values into files', () => {
    const dir = tmp();
    const args = argsViaFiles(['-p', '--append-system-prompt', 'You are…', '--mcp-config', '{"mcpServers":{}}', '--strict-mcp-config', '--settings', '{"a":1}'], dir);
    expect(args).toEqual(['-p', '--append-system-prompt-file', path.join(dir, 'system.md'), '--mcp-config', path.join(dir, 'mcp.json'), '--strict-mcp-config', '--settings', path.join(dir, 'settings.json')]);
    expect(fs.readFileSync(path.join(dir, 'system.md'), 'utf8')).toBe('You are…');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'mcp.json'), 'utf8'))).toEqual({ mcpServers: {} });
    // Nothing to move: the same line back.
    expect(argsViaFiles(['-p', '--model', 'x'], dir)).toEqual(['-p', '--model', 'x']);
  });

  it('starts a program with arguments full of spaces, quotes and shell characters, unchanged', async () => {
    const dir = tmp();
    const tricky = ['two words', 'say "hi"', 'a&b|c>d', '%PATH%', 'back\\slash\\', '', 'it\'s', '^caret', '(x)'];
    const r = await output(spawnProgram(echoProgram(dir), tricky, { stdio: ['ignore', 'pipe', 'pipe'] }));
    expect(JSON.parse(r.out)).toEqual(tricky);
  });

  it.runIf(isWin)('starts a .cmd wrapper (what npm installs) through cmd.exe, arguments unchanged', async () => {
    const dir = tmp();
    const script = echoProgram(dir);
    fs.writeFileSync(path.join(dir, 'tool.cmd'), `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
    const found = programFile(path.join(dir, 'tool'));
    expect(found).toBe(path.join(dir, 'tool.cmd'));
    expect(startLine(found!, []).verbatim).toBe(true);
    const tricky = ['two words', 'a&b|c', 'say "hi"', '(x)', 'C:\\dir\\file.txt'];
    const r = await output(spawnProgram(found!, tricky, { stdio: ['ignore', 'pipe', 'pipe'] }));
    expect(JSON.parse(r.out)).toEqual(tricky);
    // A real program beats a wrapper of the same name.
    fs.copyFileSync(process.execPath, path.join(dir, 'tool.exe'));
    expect(programFile(path.join(dir, 'tool'))).toBe(path.join(dir, 'tool.exe'));
  });

  it('finds programs by name', () => {
    const git = findProgramFile('git');
    expect(git && path.basename(git).toLowerCase()).toBe(isWin ? 'git.exe' : 'git');
    expect(findProgramFile('surely-no-such-program-here')).toBeUndefined();
  });

  it('reads the PATH Windows saved, so a program installed while the app was open is found', () => {
    const env = { USERPROFILE: 'C:\\Users\\me', LocalAppData: 'C:\\Users\\me\\AppData\\Local' };
    expect(expandWinVars('%USERPROFILE%\\.grok\\bin', env)).toBe('C:\\Users\\me\\.grok\\bin');
    expect(expandWinVars('%localappdata%\\agy\\bin', env)).toBe('C:\\Users\\me\\AppData\\Local\\agy\\bin');
    expect(expandWinVars('%NOPE%\\x', env)).toBe('%NOPE%\\x');
    const out = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %LOCALAPPDATA%\\agy\\bin;"C:\\Program Files\\Tool";;%USERPROFILE%\\.local\\bin\r\n\r\n';
    expect(pathFromReg(out, env)).toEqual(['C:\\Users\\me\\AppData\\Local\\agy\\bin', 'C:\\Program Files\\Tool', 'C:\\Users\\me\\.local\\bin']);
    expect(pathFromReg('ERROR: The system was unable to find the specified registry key or value.', env)).toEqual([]);
  });

  it.skipIf(!isWin)('finds Antigravity CLI and Grok where their Windows installers put them, off PATH', async () => {
    const { findProgram } = await import('../src/server/agents');
    const dir = tmp();
    const keep = { LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: process.env.USERPROFILE };
    try {
      process.env.LOCALAPPDATA = path.join(dir, 'Local');
      process.env.USERPROFILE = path.join(dir, 'home');
      const agy = path.join(dir, 'Local', 'agy', 'bin', 'agy.exe');
      const grok = path.join(dir, 'home', '.grok', 'bin', 'grok.exe');
      for (const f of [agy, grok]) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.copyFileSync(process.execPath, f);
      }
      expect(await findProgram('agy')).toBe(agy);
      expect(findProgramFile('agy')).toBe(agy);
      expect(await findProgram('grok')).toBe(grok);
    } finally {
      Object.assign(process.env, keep);
    }
  });

  it('runs a command line through a shell that knows bash where there is one', async () => {
    const line = shellLine('echo hi');
    expect(path.basename(line.file).toLowerCase()).toMatch(isWin ? /^(bash|cmd)\.exe$/ : /sh$/);
    const r = await output(spawnShell('echo one && echo two', { login: false, stdio: ['ignore', 'pipe', 'pipe'] }));
    expect(r.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)).toEqual(['one', 'two']);
    expect(r.code).toBe(0);
  });

  it('stops a process together with what it started', async () => {
    const dir = tmp();
    const child = path.join(dir, 'child.mjs');
    const parent = path.join(dir, 'parent.mjs');
    fs.writeFileSync(child, 'setInterval(() => {}, 1000);\n');
    fs.writeFileSync(parent, `import { spawn } from 'node:child_process';\nconst c = spawn(process.execPath, [${JSON.stringify(child)}], { stdio: 'ignore' });\nconsole.log(c.pid);\nsetInterval(() => {}, 1000);\n`);
    const p = spawnProgram(process.execPath, [parent], { stdio: ['ignore', 'pipe', 'ignore'] });
    const childPid = await new Promise<number>((resolve) => p.stdout!.once('data', (b) => resolve(Number(String(b).trim()))));
    expect(alive(p.pid!)).toBe(true);
    expect(alive(childPid)).toBe(true);
    expect(killTree(p)).toBe(true);
    await new Promise((r) => p.once('close', r));
    expect(alive(p.pid!)).toBe(false);
    if (isWin) {
      // Windows: the tree goes as one. (On a Mac a plain signal reaches the process alone; agents shut their own children down.)
      for (let i = 0; i < 50 && alive(childPid); i++) await new Promise((r) => setTimeout(r, 100));
      expect(alive(childPid)).toBe(false);
    } else {
      process.kill(childPid, 'SIGKILL');
    }
  });

  it('links a folder to another without special rights, and unlinks it without touching what is behind', () => {
    const dir = realPath(tmp());
    const target = path.join(dir, 'target');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'a.txt'), 'hello');
    const link = path.join(dir, 'link');
    linkDir(target, link);
    expect(fs.readFileSync(path.join(link, 'a.txt'), 'utf8')).toBe('hello');
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(realPath(link)).toBe(target);
    unlinkDir(link);
    expect(fs.existsSync(link)).toBe(false);
    expect(fs.readFileSync(path.join(target, 'a.txt'), 'utf8')).toBe('hello');
    // Removing the folder that holds a link leaves the target alone too.
    const holder = path.join(dir, 'holder');
    fs.mkdirSync(holder);
    linkDir(target, path.join(holder, 'link'));
    fs.rmSync(holder, { recursive: true, force: true });
    expect(fs.readFileSync(path.join(target, 'a.txt'), 'utf8')).toBe('hello');
  });

  it('clears a throwaway folder without failing, even while a program is still letting go of it', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'x.txt'), 'x');
    // A program whose working folder it is: Windows keeps the folder locked until it has gone.
    const child = spawnProgram(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: dir, stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 300));
    expect(() => clearTemp(dir, [100, 200, 400, 800])).not.toThrow();
    killTree(child);
    for (let i = 0; i < 100 && fs.existsSync(dir); i++) await new Promise((r) => setTimeout(r, 100));
    // Still there: say what holds it.
    let why = '';
    if (fs.existsSync(dir)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        why = `only a direct removal cleared it (child alive: ${child.pid ? alive(child.pid) : 'no pid'})`;
      } catch (e) {
        why = `${(e as Error).message} (child alive: ${child.pid ? alive(child.pid) : 'no pid'}, left: ${fs.readdirSync(dir).join(',')})`;
      }
    }
    expect(why).toBe('');
    expect(() => clearTemp(path.join(dir, 'never-there'))).not.toThrow();
  });

  it('marks a file from the internet the way a browser does', async () => {
    const file = path.join(tmp(), 'Setup (1).zip');
    fs.writeFileSync(file, 'x');
    await markDownloaded(file);
    if (process.platform === 'darwin') expect(execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', file], { encoding: 'utf8' })).toMatch(/^0081;[\da-f]{8};Surfers;\n$/);
    if (isWin) expect(fs.readFileSync(file + ':Zone.Identifier', 'utf8')).toContain('ZoneId=3');
    expect(fs.readFileSync(file, 'utf8')).toBe('x');
    // A file that's gone, or a disk that can't hold the mark: nothing breaks.
    await expect(markDownloaded(file + '-gone')).resolves.toBeUndefined();
  });

  it('adds up a folder’s size', async () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'big'), Buffer.alloc(3 * 1024 * 1024));
    expect(await folderSizeMB(dir)).toBe(3);
    expect(await folderSizeMB(dir, Date.now() - 1)).toBeUndefined();
  });
});
