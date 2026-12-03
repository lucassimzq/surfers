import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Sandboxes, parseDockerSize } from '../src/server/sandboxes.js';
import { computerTools, type ComputerTarget } from '../src/server/computer-tools.js';

// Skipped on Windows for now: the stand-in docker is a shell script.
const WIN = process.platform === 'win32';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-sbx-p1-'));
const data = path.join(root, 'data');
const bin = path.join(root, 'docker');
fs.writeFileSync(
  bin,
  `#!/bin/sh
echo "$@" >> "${root}/log"
[ "$1" = context ] && { echo orbstack; exit 0; }
[ "$(cat "${root}/state")" = down ] && { echo "Cannot connect to the Docker daemon" >&2; exit 1; }
case "$1" in
  version) echo 27.0 ;;
  ps) grep -F "\\"Labels\\":\\"\${4#label=}=1," "${root}/ps" ;;
  start)
    # Mark container as running in the ps file so subsequent list() sees it up.
    sed -i.bak 's/"State":"exited"/"State":"running"/g' "${root}/ps"
    ;;
  exec)
    if [ -f "${root}/delay" ]; then
      sleep "$(cat "${root}/delay")"
    fi
    # find /home/agent/Downloads -> empty output is fine
    exit 0
    ;;
esac
exit 0
`,
  { mode: 0o755 },
);

const container = (id: string, name: string, state = 'running', extra = '') =>
  JSON.stringify({
    Names: 'surfers-sbx-' + id,
    State: state,
    ...(extra ? { Size: extra } : {}),
    Labels: `surfers.sandbox=1,surfers.sandbox.id=${id},surfers.sandbox.name=${name},surfers.sandbox.image=chromium`,
  });

const docker = (state: 'up' | 'down', rows: string[] = []) => {
  fs.writeFileSync(path.join(root, 'state'), state);
  fs.writeFileSync(path.join(root, 'ps'), rows.join('\n'));
};
const log = () => (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8') : '');

beforeEach(() => {
  fs.rmSync(path.join(root, 'log'), { force: true });
  fs.rmSync(path.join(root, 'delay'), { force: true });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('Sandbox Phase 1: rename, size, auto-wake, concurrency lock, handoff', () => {
  it('parses Docker ps --size values into bytes', () => {
    expect(parseDockerSize('142MB (virtual 1.24GB)')).toBe(1_240_000_000);
    expect(parseDockerSize('0B (virtual 840MB)')).toBe(840_000_000);
    expect(parseDockerSize('512kB')).toBe(512_000);
    expect(parseDockerSize('')).toBeUndefined();
    expect(parseDockerSize('not a size')).toBeUndefined();
  });

  it.skipIf(WIN)('renames a sandbox in sandboxes.json and keeps the custom name across Docker lists and restarts', async () => {
    const dir = path.join(root, 'data-rename');
    docker('up', [container('aaaa1111', 'Linux 1')]);
    const s = new Sandboxes(bin, dir);
    expect((await s.list())[0].name).toBe('Linux 1');

    const res = await s.rename('aaaa1111', '  Job, hunt=browser  ');
    expect(res).toEqual({ id: 'aaaa1111', name: 'Job  hunt browser' });

    // Docker label is still "Linux 1", yet list() must keep the custom name.
    expect((await s.list())[0].name).toBe('Job  hunt browser');

    // Survives app restart even while Docker is offline.
    docker('down');
    const restarted = new Sandboxes(bin, dir);
    expect((await restarted.list())[0].name).toBe('Job  hunt browser');

    // Rejects blank names and unknown ids.
    await expect(restarted.rename('aaaa1111', '   ')).rejects.toThrow('Give it a name');
    await expect(restarted.rename('missing', 'New name')).rejects.toThrow('No such sandbox');
  });

  it.skipIf(WIN)('auto-wakes a stopped sandbox when an agent runs an action', async () => {
    const dir = path.join(root, 'data-wake');
    docker('up', [container('bbbb2222', 'Routine box', 'exited')]);
    const s = new Sandboxes(bin, dir);
    s.chromiumWait = 0;

    const r = await s.act('bbbb2222', { action: 'files' }, { projectId: 'p1', label: 'Surfers Dev' });
    expect(r.text).toBe('Downloads is empty.');
    expect(log()).toContain('start surfers-sbx-bbbb2222');
  });

  it.skipIf(WIN)('serialises overlapping actions per sandbox and reports active + queued crew', async () => {
    const dir = path.join(root, 'data-lock');
    docker('up', [container('cccc3333', 'Shared box', 'running')]);
    fs.writeFileSync(path.join(root, 'delay'), '0.12');
    const s = new Sandboxes(bin, dir);
    s.chromiumWait = 0;

    const snapshots: Array<{ current?: string; queued: string[] }> = [];
    s.onChange = () => {
      const act = s.activityOf('cccc3333');
      if (act) snapshots.push({ current: act.current?.projectId, queued: act.queued.map((q) => q.projectId) });
    };

    const order: string[] = [];
    const p1 = s.act('cccc3333', { action: 'files' }, { projectId: 'dev', label: 'Surfers Dev' }).then(() => order.push('dev'));
    const p2 = s.act('cccc3333', { action: 'files' }, { projectId: 'social', label: 'Social Media' }).then(() => order.push('social'));
    await Promise.all([p1, p2]);

    expect(order).toEqual(['dev', 'social']);
    expect(snapshots.some((x) => x.current === 'dev' && x.queued.includes('social'))).toBe(true);
    expect(s.activityOf('cccc3333')).toBeUndefined();
  });

  it('computer_handoff asks the owner to take over and returns a fresh screenshot on hand back', async () => {
    const actions: string[] = [];
    const target: ComputerTarget = {
      label: 'Social box',
      key: 'local:aaaa1111',
      act: async (a) => {
        actions.push(a.action);
        return { text: 'Screen is 1440 x 900.', image: 'FAKE_JPEG_BASE64' };
      },
    };
    let seenReq: { site?: string; reason: string } | null = null;
    const tools = computerTools(target, root, [root], async (req) => {
      seenReq = req;
      return 'Done — hand back';
    });
    const handoff = tools.find((t) => t.name === 'computer_handoff')!;
    expect(handoff).toBeDefined();

    const out = await handoff.run({ site: 'X', reason: 'Enter your password and 2FA code.' });
    expect(seenReq).toEqual({ site: 'X', reason: 'Enter your password and 2FA code.' });
    expect(actions).toEqual(['screenshot']);
    expect(out).toMatchObject({ image: 'FAKE_JPEG_BASE64' });

    // Skip path should not take a screenshot.
    actions.length = 0;
    const toolsSkip = computerTools(target, root, [root], async () => 'Skip for now');
    const skipOut = await toolsSkip.find((t) => t.name === 'computer_handoff')!.run({ reason: 'Sign in' });
    expect(typeof skipOut).toBe('string');
    expect(String(skipOut)).toContain('skipped');
    expect(actions).toEqual([]);
  });
});
