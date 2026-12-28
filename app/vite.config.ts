import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// An agent's shell has TMPDIR set to its task's scratch folder (scratch.ts). Tests that make their own temp folders
// must not land inside that (the app would treat them as another task's scratch), so they use the system's /tmp then.
const inScratch = /[\\/](surfers|surfers-dev|agent-orchestrator)[\\/]tasks[\\/]/.test(os.tmpdir());
const tmp: Record<string, string> = inScratch ? { TMPDIR: '/tmp' } : {};
if (inScratch) process.env.TMPDIR = '/tmp';
// Windows can hand out the temp folder under a short name (C:\Users\RUNNER~1\…) while git and everything else print
// the long one. Tests compare paths as text, so they get the long one from the start.
if (process.platform === 'win32') {
  const long = fs.realpathSync.native(os.tmpdir());
  for (const k of ['TEMP', 'TMP']) process.env[k] = tmp[k] = long;
}
// An agent's shell also carries the app's commit identity (GIT_AUTHOR_*, GIT_COMMITTER_*) and Claude Code's compaction
// window. Tests check that the app picks these itself, so they run as on a plain shell.
for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'SURFERS_CHANNEL', 'SURFERS_LOG_DIR', 'SURFERS_HOME_APP']) delete process.env[k];

// The UI is served by the sidecar in production. In dev, Vite proxies /api to it.
export default defineConfig({
  root: 'src/ui',
  plugins: [react()],
  // The Mac app shows the UI in the system's WebKit, so an older macOS has an older Safari. This is the target Vite 5
  // built for; Vite 7's default (Safari 16) would quietly drop older Macs.
  build: { outDir: '../../dist/ui', emptyOutDir: true, target: ['es2020', 'edge88', 'firefox78', 'chrome87', 'safari14'] },
  // `make dev` passes SURFERS_TOKEN, so Vite opens the browser once, already signed in.
  server: { port: 5173, strictPort: true, open: process.env.SURFERS_TOKEN ? '/?t=' + process.env.SURFERS_TOKEN : false, proxy: { '/api/': `http://127.0.0.1:${process.env.SURFERS_PORT || 4327}` } },
  // Tasks' scratch folders (scratch.ts) go in a folder of the tests' own, never next to the app's. SURFERS_GH=off: tests
  // never call the real gh CLI (gh-cli.ts); the ones about it pass their own. The tests that do real git work go past
  // vitest's 5 s on GitHub's runners and on a Mac where other tasks are working, so each test gets 20 s and one retry (a
  // timing slip on a busy machine shouldn't cost anyone a search; a real break fails twice). SURFERS_RELAY_POLL_MS: the
  // relay tests wait for real polls, so they poll 25 times a second instead of every 2 s.
  test: { root: '.', include: ['test/**/*.test.ts'], setupFiles: ['test/setup.ts'], testTimeout: 20_000, retry: 1, env: { ...tmp, SURFERS_GH: 'off', SURFERS_RELAY_POLL_MS: '40', SURFERS_SCRATCH_DIR: path.join(os.tmpdir(), 'surfers-tests', 'tasks') } },
} as never);
