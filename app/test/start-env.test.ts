import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { blankKeys } from '../src/server/log-keys.js';
import { takeEnv } from '../src/server/take-env.js';

const APP = path.resolve(__dirname, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-start-env-'));
let server: ChildProcess | undefined;
afterEach(async () => {
  if (server && server.exitCode === null) {
    const gone = new Promise((r) => server!.once('exit', r));
    server.kill();
    await gone;
  }
  server = undefined;
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe('the window’s key', () => {
  it('is taken out of the environment as it is read, under its old name too', () => {
    const env: NodeJS.ProcessEnv = { SURFERS_TOKEN: 'k', AO_TOKEN: 'k', PATH: '/bin' };
    expect(takeEnv('SURFERS_TOKEN', env)).toBe('k');
    expect(env).toEqual({ PATH: '/bin' });
    expect(takeEnv('SURFERS_TOKEN', env)).toBe('');
  });

  it('is blanked in a log an older build wrote it to, in place, wherever it sits', async () => {
    fs.mkdirSync(root, { recursive: true });
    const log = path.join(root, 'sidecar.log');
    const key = 'a1b2c3'.repeat(8);
    // One link across the edge of the first megabyte, where a chunk ends.
    const start = `Surfers is running.\nOpen: http://127.0.0.1:4317/?t=${key}\n[turn] 1.2s ?tab=2\n`;
    const text = start.padEnd((1 << 20) + 500, '.') + `\nOpen: http://127.0.0.1:4317/?t=${key}\nlast line`;
    fs.writeFileSync(log, text, { mode: 0o644 });
    expect(await blankKeys(log)).toBe(2);
    const now = fs.readFileSync(log, 'utf8');
    expect(now).toBe(text.replaceAll(key, '*'.repeat(key.length)));
    if (process.platform !== 'win32') expect(fs.statSync(log).mode & 0o777).toBe(0o600);
    expect(await blankKeys(log)).toBe(0);
    expect(await blankKeys(path.join(root, 'no-such.log'))).toBe(0);
  });

  it('is new each time the background server starts, and reaches neither its log nor anything it runs', { timeout: 60_000 }, async () => {
    const [home, data, repo] = ['home', 'data', 'repo'].map((d) => path.join(root, d));
    for (const d of [home, data, repo]) fs.mkdirSync(d, { recursive: true });
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo });
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'README.md'), '# x\n');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
    const old = 'handed-over-by-an-older-build';
    // An older build's swap: it hands its key over in the environment.
    server = spawn(process.execPath, ['--import', 'tsx', 'src/server/main.ts'], {
      cwd: APP,
      env: { ...process.env, HOME: home, USERPROFILE: home, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: data, SURFERS_PORT: '0', SURFERS_FILE_SECRETS: '1', SURFERS_DAEMON: '1', SURFERS_PARENT_PIPE: '', SURFERS_TOKEN: old, AO_TOKEN: old },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    server.stdout!.on('data', (d) => (out += d));
    server.stderr!.on('data', (d) => (out += d));
    const until = async <T>(what: string, get: () => T | undefined | false): Promise<T> => {
      for (let i = 0; i < 400; i++) {
        const v = get();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`${what} never came. Output:\n${out}`);
    };
    const open = await until('The start line', () => /^Open: (\S+)$/m.exec(out)?.[1]);
    const { port, token } = JSON.parse(fs.readFileSync(path.join(data, 'runtime.json'), 'utf8')) as { port: number; token: string };
    expect(open).toBe(`http://127.0.0.1:${port}/`);
    expect(token).toMatch(/^[0-9a-f]{48}$/);
    const api = async (method: string, p: string, body?: object, key = token) => {
      const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'x-surfers-token': key, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as any };
    };
    expect((await api('GET', '/api/state', undefined, old)).status).toBe(401);

    // A repo's setup command stands for everything the app runs: they all get a copy of its environment.
    const seen = path.join(root, 'env.json');
    const project = (await api('POST', '/api/projects', { name: 'Env', folders: [repo] })).json;
    fs.writeFileSync(path.join(root, 'show-env.cjs'), `require('fs').writeFileSync(${JSON.stringify(seen + '.tmp')}, JSON.stringify(process.env)); require('fs').renameSync(${JSON.stringify(seen + '.tmp')}, ${JSON.stringify(seen)});`);
    const folder = project.folders[0].path;
    expect((await api('PATCH', `/api/projects/${project.id}`, { setup: { [folder]: `node "${path.join(root, 'show-env.cjs')}"` } })).status).toBe(200);
    await api('POST', `/api/projects/${project.id}/messages`, { text: 'start a task to fix the readme' });
    const env = await until('The setup command', () => fs.existsSync(seen) && (JSON.parse(fs.readFileSync(seen, 'utf8')) as Record<string, string>));
    expect(env.CI).toBe('1');
    expect(Object.entries(env).filter(([k, v]) => /TOKEN$/.test(k) && /^(SURFERS|AO)_/.test(k) || v.includes(token) || v.includes(old))).toEqual([]);
    expect(out).not.toContain(token);
  });
});
