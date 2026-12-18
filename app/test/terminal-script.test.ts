import { describe, it, expect } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { macSignInScript, windowsSignInScript } from '../src/server/terminal-script';

describe('the sign-in window’s script', () => {
  const setUp = (body: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "surfers it's a-"));
    const prog = path.join(dir, 'prog');
    fs.writeFileSync(prog, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const file = path.join(dir, 'sign-in.command');
    const ended = path.join(dir, 'ended');
    fs.writeFileSync(file, macSignInScript(file, [prog, 'auth', 'login'], ended), { mode: 0o700 });
    return { dir, file, ended };
  };
  const read = (f: string) => fs.readFileSync(f, 'utf8').trim();
  const mac = it.skipIf(!fs.existsSync('/bin/zsh'));

  mac('says it ended, with the exit code, and deletes itself', () => {
    for (const [body, code] of [['test "$1 $2" = "auth login"', '0'], ['exit 3', '3']]) {
      const s = setUp(body);
      spawnSync('/bin/zsh', [s.file]);
      expect(read(s.ended)).toBe(code);
      expect(fs.existsSync(s.file)).toBe(false);
    }
  });

  mac('says it ended when the window is closed partway', async () => {
    const s = setUp('sleep 1');
    const child = spawn('/bin/zsh', [s.file]);
    const closed = new Promise((r) => child.on('close', r));
    await new Promise((r) => setTimeout(r, 400));
    expect(fs.existsSync(s.ended)).toBe(false);
    child.kill('SIGHUP');
    await closed;
    expect(read(s.ended)).toBe('1');
  });

  it('writes the exit code on Windows too', () => {
    const text = windowsSignInScript(['C:\\Users\\Sam Lee\\claude.exe', 'auth', 'login'], 'C:\\data\\tmp\\ended');
    expect(text).toContain('>"C:\\data\\tmp\\ended" echo %errorlevel%\r\n');
    expect(text.indexOf('login')).toBeLessThan(text.indexOf('%errorlevel%'));
  });
});
