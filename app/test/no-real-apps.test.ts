import cp, { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeEngine } from '../src/server/engine';
import { startApp } from '../src/server/main';
import { FileSecrets } from '../src/server/secrets';
import { opensApp, takeBlocked } from './no-real-apps';

let app: Awaited<ReturnType<typeof startApp>> | undefined;
let tmp = '';
afterEach(async () => {
  await app?.close();
  app = undefined;
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  tmp = '';
});

async function start(openUrl?: (u: string) => void) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-no-apps-'));
  app = await startApp({ dataDir: tmp, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(tmp), token: 'tok', noMcpCheck: true, openUrl });
  return (p: string, url: string) => fetch(`http://127.0.0.1:${app!.port}${p}`, { method: 'POST', headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
}

describe('tests never open a real app', () => {
  it('knows what opens something', () => {
    for (const f of ['open', '/usr/bin/open', 'xdg-open', 'osascript', 'explorer.exe', 'C:\\Windows\\explorer.exe']) expect(opensApp(f)).toBe(true);
    expect(opensApp('C:\\Windows\\System32\\cmd.exe', ['/d', '/c', 'start', '"Surfers"', 'cmd.exe'])).toBe(true);
    expect(opensApp('cmd.exe', ['/d', '/s', '/c', 'npm start'])).toBe(false);
    for (const f of ['git', process.execPath, '/tmp/stand-in/open']) expect(opensApp(f)).toBe(false);
  });

  // An option `open` doesn't know: should the guard ever break, this still opens nothing.
  it('refuses to start one, however it is imported', () => {
    expect(() => execFile('open', ['--surfers-guard-test'])).toThrow(/tried to open a real app/);
    expect(() => spawn('open', ['--surfers-guard-test'])).toThrow(/tried to open a real app/);
    expect(() => cp.execFileSync('open', ['--surfers-guard-test'])).toThrow(/tried to open a real app/);
    expect(takeBlocked()).toHaveLength(3);
  });

  it('gives web pages to the opener a test passes, and only web pages', async () => {
    const opened: string[] = [];
    const post = await start((u) => opened.push(u));
    expect((await post('/api/open', 'https://example.com/a')).status).toBe(200);
    expect((await post('/api/open-external', 'https://example.com/b')).status).toBe(200);
    expect((await post('/api/open', 'file:///etc/hosts')).status).toBe(400);
    expect((await post('/api/open-external', 'file:///etc/hosts')).status).toBe(400);
    expect(opened).toEqual(['https://example.com/a', 'https://example.com/b']);
  });

  it('hands the address to the system when no opener was swapped, which the guard stops here', async () => {
    const post = await start();
    for (const p of ['/api/open', '/api/open-external']) {
      expect((await post(p, 'https://example.com/')).status).toBe(500);
      const tried = takeBlocked();
      expect(tried).toHaveLength(1);
      expect(tried[0]).toMatch(/(open|explorer\.exe|xdg-open) https:\/\/example\.com\//);
    }
  });
});
