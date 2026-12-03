import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Sandboxes } from '../src/server/sandboxes.js';

// Skipped on Windows for now: the stand-in docker is a shell script.
const WIN = process.platform === 'win32';

// A stand-in for the docker CLI: "down" in the state file acts like OrbStack being closed.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-offline-'));
const data = path.join(root, 'data');
const bin = path.join(root, 'docker');
fs.writeFileSync(
  bin,
  `#!/bin/sh
echo "$@" >> "${root}/log"
[ "$1" = context ] && { echo orbstack; exit 0; }
[ "$(cat "${root}/state")" = down ] && { echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock" >&2; exit 1; }
case "$1" in
  version) echo 27.0 ;;
  ps) grep -F "\\"Labels\\":\\"\${4#label=}=1," "${root}/ps" ;;
esac
exit 0
`,
  { mode: 0o755 },
);
const container = (id: string, name: string, state = 'running') => JSON.stringify({ Names: 'surfers-sbx-' + id, State: state, Labels: `surfers.sandbox=1,surfers.sandbox.id=${id},surfers.sandbox.name=${name},surfers.sandbox.image=chromium` });
const docker = (state: 'up' | 'down', rows: string[] = []) => {
  fs.writeFileSync(path.join(root, 'state'), state);
  fs.writeFileSync(path.join(root, 'ps'), rows.join('\n'));
};
const log = () => (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8') : '');

beforeEach(() => fs.rmSync(path.join(root, 'log'), { force: true }));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('sandboxes stay listed when Docker is closed', () => {
  const s = new Sandboxes(bin, data);

  it.skipIf(WIN)('remembers sandboxes it sees, even ones made before it kept a list', async () => {
    docker('up', [container('aaaa1111', 'Linux 1'), container('bbbb2222', 'Linux 2', 'exited')]);
    const rows = await s.list();
    expect(rows.map((r) => [r.name, r.state])).toEqual([['Linux 1', 'running'], ['Linux 2', 'stopped']]);
    const saved = JSON.parse(fs.readFileSync(path.join(data, 'sandboxes.json'), 'utf8'));
    expect(saved.sandboxes.map((k: { id: string }) => k.id)).toEqual(['aaaa1111', 'bbbb2222']);
  });

  it.skipIf(WIN)('shows them by name as Offline when OrbStack is closed', async () => {
    docker('down');
    const rows = await s.list();
    expect(rows.map((r) => [r.name, r.state, r.step])).toEqual([
      ['Linux 1', 'offline', "OrbStack isn't running"],
      ['Linux 2', 'offline', "OrbStack isn't running"],
    ]);
    expect(await s.docker()).toMatchObject({ state: 'stopped', app: 'OrbStack' });
  });

  it.skipIf(WIN)('still knows them after the app restarts', async () => {
    const again = new Sandboxes(bin, data);
    expect((await again.list()).map((r) => r.name)).toEqual(['Linux 1', 'Linux 2']);
  });

  it.skipIf(WIN)('removing one while Docker is closed deletes its container once Docker is back', async () => {
    await s.remove('bbbb2222');
    expect((await s.list()).map((r) => r.name)).toEqual(['Linux 1']);
    docker('up', [container('aaaa1111', 'Linux 1', 'exited'), container('bbbb2222', 'Linux 2', 'exited')]);
    const rows = await s.list();
    expect(rows.map((r) => [r.name, r.state])).toEqual([['Linux 1', 'stopped']]);
    expect(log()).toContain('rm -f surfers-sbx-bbbb2222');
    expect(JSON.parse(fs.readFileSync(path.join(data, 'sandboxes.json'), 'utf8')).toDelete).toEqual([]);
  });

  it.skipIf(WIN)('keeps sandboxes made before the rename, renaming their containers to surfers-sbx-', async () => {
    const old = JSON.stringify({ Names: 'ao-sbx-cccc3333', State: 'running', Labels: 'ao.sandbox=1,ao.sandbox.id=cccc3333,ao.sandbox.name=Old one,ao.sandbox.image=office' });
    docker('up', [container('aaaa1111', 'Linux 1'), old]);
    const fresh = new Sandboxes(bin, path.join(root, 'data-old'));
    await fresh.stop('cccc3333');
    expect(log()).toContain('rename ao-sbx-cccc3333 surfers-sbx-cccc3333');
    expect(log()).toContain('stop -t 3 surfers-sbx-cccc3333');
    expect((await fresh.list()).map((r) => [r.id, r.name, r.image])).toEqual([
      ['aaaa1111', 'Linux 1', 'chromium'],
      ['cccc3333', 'Old one', 'office'],
    ]);
  });

  it.skipIf(WIN)('one deleted outside the app shows as Offline, not gone', async () => {
    docker('up', []);
    expect((await s.list()).map((r) => [r.name, r.state, r.step])).toEqual([['Linux 1', 'offline', 'Not found in Docker']]);
    await s.remove('aaaa1111');
    expect(await s.list()).toEqual([]);
  });
});

describe('a demo or test data folder', () => {
  it.skipIf(WIN)('lists and controls only the sandboxes it made, never yours', async () => {
    const own = path.join(root, 'data-own');
    fs.mkdirSync(own, { recursive: true });
    fs.writeFileSync(path.join(own, 'sandboxes.json'), JSON.stringify({ sandboxes: [{ id: 'dddd4444', name: 'Demo one', image: 'chromium', addedAt: 1 }] }));
    docker('up', [container('aaaa1111', 'Your real one'), container('dddd4444', 'Demo one')]);
    const demo = new Sandboxes(bin, own, true);
    expect((await demo.list()).map((r) => [r.id, r.state])).toEqual([['dddd4444', 'running']]);
    await expect(demo.stop('aaaa1111')).rejects.toMatchObject({ status: 404 });
    await expect(demo.start('aaaa1111')).rejects.toMatchObject({ status: 404 });
    await expect(demo.remove('aaaa1111')).rejects.toMatchObject({ status: 404 });
    await demo.stop('dddd4444');
    expect(log()).toContain('stop -t 3 surfers-sbx-dddd4444');
    expect(log()).not.toMatch(/(stop|start|rm)( -[\w-]+)*( \d+)? surfers-sbx-aaaa1111/);
    // Yours are not adopted into its list either.
    expect(JSON.parse(fs.readFileSync(path.join(own, 'sandboxes.json'), 'utf8')).sandboxes.map((k: { id: string }) => k.id)).toEqual(['dddd4444']);
  });
});
