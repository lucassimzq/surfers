// A server on the fake engine for each test, shared by server.test.ts and server-work.test.ts (one file until 2026-12-28:
// two run side by side).
import { afterEach, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';

export function repo(dir: string, remote?: string) {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# ' + path.basename(dir) + '\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  if (remote) g('remote', 'add', 'origin', remote);
  return dir;
}

export let tmp: string;
export let app: Awaited<ReturnType<typeof startApp>>;
export let api: (method: string, p: string, body?: unknown) => Promise<any>;

/** For a test that starts the server again its own way: the shared `app` is this one from now on. */
export const setApp = (a: typeof app) => void (app = a);

/** Starts the server before each test of the file and stops it after. */
export function eachTest() {
  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok' });
    api = async (method, p, body) => {
      const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
      return j;
    };
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
}

export async function waitFor(fn: () => Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}
