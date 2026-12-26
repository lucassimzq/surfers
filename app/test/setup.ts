// Runs before every test file. On Windows a folder can't be removed while a program is still running in it
// (EBUSY), so the tests' own clean-up (fs.rmSync of their temp folders) tries for a while, and when a folder is
// still held it says which programs this test run left behind and leaves the folder for the system to clear.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { afterAll, afterEach } from 'vitest';
import { blockRealApps, takeBlocked } from './no-real-apps';

// Everywhere: a git command the app started can still be writing for a moment after a test closes the app
// (ENOTEMPTY on slow machines), so removing a temp folder tries a few times.
if (process.platform !== 'win32') {
  const rm = fs.rmSync;
  fs.rmSync = ((p: fs.PathLike, o?: fs.RmOptions) => rm(p, o?.recursive ? { maxRetries: 5, retryDelay: 100, ...o } : o)) as typeof fs.rmSync;
}

if (process.platform === 'win32') {
  const rm = fs.rmSync;
  fs.rmSync = ((p: fs.PathLike, o?: fs.RmOptions) => {
    if (!o?.recursive) return rm(p, o);
    try {
      return rm(p, { maxRetries: 10, retryDelay: 100, ...o });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EBUSY') throw e;
      let left = '';
      try {
        const ask = `Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq ${process.pid} } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }`;
        left = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ask], { encoding: 'utf8', timeout: 15_000 }).trim();
      } catch {
        // No list: the warning below still names the folder.
      }
      console.warn(`[win] left ${String(p)} behind, still in use (${(e as Error).message}). cwd ${process.cwd()}. Started by this run and still going:\n${left || '(nothing)'}`);
    }
  }) as typeof fs.rmSync;
}

// Everywhere: a test never opens a page, Finder, Terminal or another app on the computer it runs on (no-real-apps.ts).
// The app may swallow the refusal, so the test fails here as well. afterAll catches one that came after its test.
blockRealApps();
const nothingOpened = () => {
  const tried = takeBlocked();
  if (tried.length) throw new Error(tried.join('\n'));
};
afterEach(nothingOpened);
afterAll(nothingOpened);
