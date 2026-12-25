// What a sandbox reaches (sandbox-network.ts): closed to this computer and other containers unless its switch is on,
// at every start. A stand-in docker answers here; test/sandbox-screen-e2e.mjs checks the real thing.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Sandboxes } from '../src/server/sandboxes.js';
import { networkArgs, ownAddresses } from '../src/server/sandbox-network.js';
import { computerRules } from '../src/server/computer-tools.js';

// Skipped on Windows for now: the stand-in docker is a shell script.
const WIN = process.platform === 'win32';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-sbx-net-'));
const bin = path.join(root, 'docker');
const at = (f: string) => path.join(root, f);
fs.writeFileSync(
  bin,
  `#!/bin/sh
cd "${root}"
case "$1 $2" in
  "context show") echo orbstack ;;
  version*) echo 29.0 ;;
  "ps -a") case "$*" in *label=surfers.sandbox*) cat ps ;; *--filter*) ;; *) cat ps all ;; esac ;;
  "network ls") echo n1; echo n2 ;;
  "network inspect") cat nets ;;
  "image ls") echo madebyapp ;;
  "start "*|"restart "*) echo "$1" >> log ;;
  inspect*) case "$*" in
      *State.Running*) echo "$(cat up)|$(cat since)|sha256:its-own|{\\"6080/tcp\\":[{\\"HostPort\\":\\"$(cat port)\\"}]}" ;;
      *Config.Image*) echo mine:1 ;;
    esac ;;
  "run -d") echo made >> log ;;
  "run --rm")
    for a in "$@"; do case "$a" in container:*) c="$a" ;; sha256:*|madebyapp) i="$a" ;; esac; done
    [ "$i" = "$(cat nopython)" ] && { echo 'exec: "python3": executable file not found in $PATH' >&2; exit 127; }
    [ -s fail ] && { cat fail >&2; exit 1; }
    shift $(($# - 4)); echo "$c $i $*" >> log
    [ "$1" = close ] && touch closed || rm -f closed ;;
esac
exit 0
`,
  { mode: 0o755 },
);
const put = (f: string, text: string) => fs.writeFileSync(at(f), text);
const row = (id: string) => JSON.stringify({ ID: id, Names: 'surfers-sbx-' + id, State: 'running', Labels: `surfers.sandbox=1,surfers.sandbox.id=${id},surfers.sandbox.name=Linux 1,surfers.sandbox.image=chromium` }) + '\n';
/** What was asked of docker since the last call, without this computer's own addresses, which differ. */
const asked = () => {
  const lines = fs.existsSync(at('log')) ? fs.readFileSync(at('log'), 'utf8').trim().split('\n').filter(Boolean) : [];
  put('log', '');
  return lines.map((l) => l.split(' ').slice(0, 5).join(' '));
};
const CLOSED = 'container:surfers-sbx-aa11 sha256:its-own close 6080,9223 192.168.147.0/24,192.168.215.0/24';
const OPEN = 'container:surfers-sbx-aa11 sha256:its-own open 6080,9223';

let s: Sandboxes;
let dir = 0;
beforeEach(() => {
  for (const [f, text] of Object.entries({ log: '', ps: row('aa11'), all: '', nets: '192.168.215.0/24 \n\n192.168.147.0/24 \n', up: 'true', since: 'monday', port: '0', nopython: '-', fail: '' })) put(f, text);
  fs.rmSync(at('closed'), { force: true });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  s = new Sandboxes(bin, at('data' + ++dir));
  s.chromiumWait = 0;
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe.skipIf(WIN)('what a sandbox reaches', () => {
  it('is closed to this computer and other containers at every start, and only set again when something changed', async () => {
    await s.start('aa11');
    expect(asked()).toEqual(['start', CLOSED]);
    await s.start('aa11');
    expect(asked()).toEqual(['start']);
    // It stopped and started: Docker forgot.
    put('since', 'tuesday');
    await s.restart('aa11').catch(() => undefined);
    expect(asked()).toEqual(['restart', CLOSED]);
    // Another project's containers came up on a network of their own.
    put('nets', '192.168.215.0/24 \n10.5.0.0/16 \n');
    await s.act('aa11', { action: 'files' });
    expect(asked()).toEqual([CLOSED.replace('192.168.147.0/24,192.168.215.0/24', '10.5.0.0/16,192.168.215.0/24')]);
  });

  it('opens and closes with the switch, and with the one picked when it was added', async () => {
    expect(await s.configure('aa11', { localhostBridge: true })).toMatchObject({ localhostBridge: true });
    expect(asked()).toContain(OPEN);
    const off = await s.configure('aa11', { localhostBridge: false });
    expect(off.localhostBridge).toBeUndefined();
    expect(off.networkError).toBeUndefined();
    expect(asked()).toEqual([CLOSED]);
    // Other changes leave it alone.
    await s.configure('aa11', { name: 'Linux 2', shell: true });
    expect(asked()).toEqual([]);

    const { id } = s.install('New one', 'chromium', { localhostBridge: true });
    await vi.waitFor(async () => expect(asked().concat('-').join('\n')).toContain(OPEN.replace('aa11', id)));
  });

  it('looks over running sandboxes when they are listed, without holding the list up', async () => {
    expect((await s.list())[0]).toMatchObject({ id: 'aa11', state: 'running' });
    await vi.waitFor(() => expect(fs.readFileSync(at('log'), 'utf8')).toContain(CLOSED));
  });

  it('leaves an attached container the network you gave it', async () => {
    put('ps', '');
    put('all', JSON.stringify({ ID: 'x', Names: 'my-web-1', Image: 'mine:1', State: 'running', Labels: '' }) + '\n');
    const { id } = await s.attach('My stack', 'my-web-1');
    await s.start(id);
    await s.act(id, { action: 'files' });
    expect(asked()).toEqual(['start']);
  });

  it('says so when Docker would not take it, and keeps working', async () => {
    put('fail', 'docker: Error response from daemon: operation not permitted');
    await s.start('aa11');
    const [now] = await s.list();
    expect(now.networkError).toContain('operation not permitted');
    expect((await s.act('aa11', { action: 'files' })).text).toBe('Downloads is empty.');
    // Open anyway: nothing to say.
    put('fail', '');
    expect((await s.configure('aa11', { localhostBridge: true })).networkError).toBeUndefined();
    expect((await s.configure('aa11', { localhostBridge: false })).networkError).toBeUndefined();
  });

  it('puts it back when the screen stopped answering', async () => {
    const screen = http.createServer((q, r) => (fs.existsSync(at('closed')) ? q.socket.destroy() : r.end()));
    await new Promise<void>((r) => screen.listen(0, '127.0.0.1', r));
    put('port', String((screen.address() as AddressInfo).port));
    await s.start('aa11');
    expect(asked()).toEqual(['start', CLOSED, OPEN + ' 192.168.147.0/24,192.168.215.0/24']);
    expect((await s.list())[0].networkError).toBe('its screen stopped answering');
    screen.close();
  });

  it('uses an image the app made when the sandbox has no Python', async () => {
    put('nopython', 'sha256:its-own');
    await s.start('aa11');
    expect(asked()).toEqual(['start', CLOSED.replace('sha256:its-own', 'madebyapp')]);
    expect((await s.list())[0].networkError).toBeUndefined();
  });

  it('never offers its helper as a container to attach', async () => {
    put('ps', '');
    put('all', JSON.stringify({ ID: 'h', Names: 'busy_name', Image: 'x', State: 'running', Labels: 'surfers.helper=1' }) + '\n' + JSON.stringify({ ID: 'w', Names: 'web', Image: 'x', State: 'running', Labels: '' }) + '\n');
    expect((await s.listExternalContainers()).map((c) => c.name)).toEqual(['web']);
  });
});

describe('the pieces', () => {
  it('gives the helper only the right to change the network of that one sandbox', () => {
    const args = networkArgs({ container: 'box', image: 'img', open: false, nets: ['10.0.0.0/8'], own: ['192.168.1.5'] });
    expect(args.join(' ')).toMatch(/^run --rm --pull never .*--network container:box -u 0 --cap-drop ALL --cap-add NET_ADMIN --read-only /);
    expect(args.slice(-4)).toEqual(['close', '6080,9223', '10.0.0.0/8', '192.168.1.5']);
    expect(args.join(' ')).not.toMatch(/privileged|--volume| -v /);
  });

  it("knows this computer's addresses, without its own loopback and one-card ones", () => {
    const card = (address: string, internal = false) => ({ address, internal }) as os.NetworkInterfaceInfo;
    expect(ownAddresses({ lo0: [card('127.0.0.1', true)], en0: [card('fe80::1'), card('192.168.1.5')], utun3: [card('100.101.1.2')], en5: [card('169.254.9.9')], bridge0: undefined })).toEqual(['100.101.1.2', '192.168.1.5']);
  });

  it('tells crew when the sandbox can not open apps on the Mac', () => {
    expect(computerRules('Linux 1', 'task', { localhostBridge: false })).toMatch(/"Linux 1" can't open apps running on the owner's .*Reach apps on this/);
    expect(computerRules('Linux 1', 'task', { localhostBridge: true })).toContain('http://host.docker.internal:<port>');
    expect(computerRules('My server', 'task')).not.toMatch(/Reach apps|host\.docker/);
  });
});
