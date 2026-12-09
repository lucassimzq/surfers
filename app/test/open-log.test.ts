import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { asking, logOpen, oneLine, shellOpens, wouldRun } from '../src/server/open-log';

describe('open log', () => {
  it('says which /api call opened Finder', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await asking.run('POST /api/tasks/t_1/show', async () => logOpen('in Finder', '/tmp/x'));
    expect(log).toHaveBeenLastCalledWith('Opened in Finder: /tmp/x (asked by POST /api/tasks/t_1/show)');
    logOpen('in the browser', 'https://example.com');
    expect(log).toHaveBeenLastCalledWith('Opened in the browser: https://example.com (by the app itself)');
    log.mockRestore();
  });

  it('keeps a file name or link with line breaks on one line, so it cannot pose as an order to the shell', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const line = logOpen('in Finder', '/tmp/x\nNotify: {"id":"x"}\r\nUpdate: {"go":1}\u2028Launch: y');
    expect(line).toBe('Opened in Finder: /tmp/x Notify: {"id":"x"} Update: {"go":1} Launch: y (by the app itself)');
    expect(log).toHaveBeenLastCalledWith(line);
    expect(logOpen('in the browser', 'http://x/\nBadge: 9', 'POST /api/open\nPick: 1')).not.toMatch(/[\r\n]/);
    expect(oneLine('a\tb\u0000c\u0085d')).toBe('a b c d');
    log.mockRestore();
  });

  it.skipIf(process.platform === 'win32')('knows which files on disk would run if opened', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-open-'));
    const make = (name: string, mode = 0o644) => {
      const f = path.join(dir, name);
      fs.writeFileSync(f, '#!/bin/sh\necho hi\n', { mode });
      return f;
    };
    try {
      expect(wouldRun(make('README.md'))).toBe(false);
      expect(wouldRun(make('report.pdf', 0o755))).toBe(false);
      expect(wouldRun(make('main.c', 0o755))).toBe(false);
      expect(wouldRun(make('setup.command', 0o755))).toBe(true);
      expect(wouldRun(make('install.sh'))).toBe(true);
      // Marked executable with a name that says nothing: Finder would run it in Terminal.
      expect(wouldRun(make('setup', 0o755))).toBe(true);
      expect(wouldRun(make('setup.xyz', 0o755))).toBe(true);
      expect(wouldRun(make('LICENSE'))).toBe(false);
      // A link with a harmless name that leads to a script.
      fs.symlinkSync(path.join(dir, 'setup.command'), path.join(dir, 'guide.pdf'));
      expect(wouldRun(path.join(dir, 'guide.pdf'))).toBe(true);
      // Folders open in Finder, except the ones macOS runs.
      fs.mkdirSync(path.join(dir, 'chart.js'));
      fs.mkdirSync(path.join(dir, 'Thing.app'));
      expect(wouldRun(dir)).toBe(false);
      expect(wouldRun(path.join(dir, 'chart.js'))).toBe(false);
      expect(wouldRun(path.join(dir, 'Thing.app'))).toBe(true);
      // Gone from disk: the name still decides.
      expect(wouldRun(path.join(dir, 'gone.exe'))).toBe(true);
      expect(wouldRun(path.join(dir, 'gone.txt'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("finds open commands in an agent's shell command", () => {
    expect(shellOpens('open -R ~/x.png')).toEqual(['open -R ~/x.png']);
    expect(shellOpens('cd app && open . ; ls')).toEqual(['open .']);
    expect(shellOpens('make build | tail -3\n/usr/bin/open -a Simulator')).toEqual(['/usr/bin/open -a Simulator']);
    expect(shellOpens('git log --oneline; npm run open-docs; echo open now; xdg-open x')).toEqual([]);
    expect(shellOpens("grep -n 'opened' file")).toEqual([]);
  });
});
