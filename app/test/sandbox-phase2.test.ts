import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Sandboxes, dockerfile } from '../src/server/sandboxes.js';
import { computerRules, computerTools, type ComputerTarget } from '../src/server/computer-tools.js';

// Skipped on Windows for now: the stand-in docker is a shell script.
const WIN = process.platform === 'win32';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-sbx-p2-'));
const bin = path.join(root, 'docker');
fs.writeFileSync(
  bin,
  `#!/bin/sh
echo "$@" >> "${root}/log"
[ "$1" = context ] && { echo orbstack; exit 0; }
[ "$(cat "${root}/state")" = down ] && { echo "Cannot connect to the Docker daemon" >&2; exit 1; }
case "$1" in
  version) echo 27.0 ;;
  ps)
    if echo "$*" | grep -q -- "--filter"; then
      grep -F "\\"Labels\\":\\"\${4#label=}=1," "${root}/ps" || true
    else
      cat "${root}/ps"
    fi
    ;;
  inspect)
    if echo "$*" | grep -q "Config.Image"; then
      echo "node:22-bookworm"
    fi
    ;;
  exec)
    if echo "$*" | grep -q "du -sb"; then
      if [ -f "${root}/cleaned" ]; then echo "0 1000"; else echo "520000000 180000000"; fi
      exit 0
    fi
    if echo "$*" | grep -q "rm -rf /home/agent/.chromium/Default/Cache"; then
      touch "${root}/cleaned"
      exit 0
    fi
    if echo "$*" | grep -q "echo hello-sandbox"; then
      echo "hello-sandbox"
      exit 0
    fi
    if echo "$*" | grep -q "exit 7"; then
      echo "boom" >&2
      exit 7
    fi
    exit 0
    ;;
esac
exit 0
`,
  { mode: 0o755 },
);

const managed = (id: string, name: string, state = 'running') =>
  JSON.stringify({
    ID: id,
    Names: 'surfers-sbx-' + id,
    Image: 'surfers-sandbox-dev:abc',
    State: state,
    Labels: `surfers.sandbox=1,surfers.sandbox.id=${id},surfers.sandbox.name=${name},surfers.sandbox.image=dev`,
  });

const external = (name: string, image = 'node:22-bookworm', state = 'running') =>
  JSON.stringify({
    ID: 'ext-' + name,
    Names: name,
    Image: image,
    State: state,
    Ports: '127.0.0.1:6080->6080/tcp',
    Labels: 'com.docker.compose.project=demo',
  });

const docker = (state: 'up' | 'down', rows: string[] = []) => {
  fs.writeFileSync(path.join(root, 'state'), state);
  fs.writeFileSync(path.join(root, 'ps'), rows.join('\n'));
};
const log = () => (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8') : '');

beforeEach(() => {
  fs.rmSync(path.join(root, 'log'), { force: true });
  fs.rmSync(path.join(root, 'cleaned'), { force: true });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('Sandbox Phase 2: Dev box, custom images, attach, shell/computer_exec, viewports, storage', () => {
  it('generates Dev box and auto-wrapped custom Dockerfiles and rejects bad image refs', () => {
    const devDf = dockerfile('dev');
    expect(devDf).toContain('nodejs npm python3');
    const customDf = dockerfile('custom', 'ubuntu:24.04');
    expect(customDf).toContain('FROM ubuntu:24.04');
    expect(customDf).toContain('surfers-start');
    expect(() => dockerfile('custom', 'ubuntu; rm -rf /')).toThrow('valid Docker image name');
  });

  it.skipIf(WIN)('lists external containers, attaches without restarting, and detaches on remove without docker rm', async () => {
    const dir = path.join(root, 'data-attach');
    docker('up', [managed('aaaa1111', 'Dev 1'), external('my-saas-web-1')]);
    const s = new Sandboxes(bin, dir);

    const externals = await s.listExternalContainers();
    expect(externals).toHaveLength(1);
    expect(externals[0]).toMatchObject({ name: 'my-saas-web-1', image: 'node:22-bookworm', hasNoVnc: true });

    const { id } = await s.attach('My SaaS Stack', 'my-saas-web-1', { shell: true, localhostBridge: true });
    const list = await s.list();
    const attached = list.find((x) => x.id === id)!;
    expect(attached).toMatchObject({ name: 'My SaaS Stack', attached: true, containerName: 'my-saas-web-1', shell: true, localhostBridge: true, state: 'running' });

    // Once attached, it no longer appears in the external picker.
    expect(await s.listExternalContainers()).toHaveLength(0);

    // Removing an attached sandbox detaches only — never calls docker rm!
    await s.remove(id);
    expect(log()).not.toContain('rm -f my-saas-web-1');
    expect((await s.list()).some((x) => x.id === id)).toBe(false);
  });

  it.skipIf(WIN)('configures shell, localhostBridge, and viewport, and enforces shell toggle on exec action', async () => {
    const dir = path.join(root, 'data-cfg');
    docker('up', [managed('bbbb2222', 'Dev Box')]);
    const s = new Sandboxes(bin, dir);
    s.chromiumWait = 0;

    // Shell is off by default for an existing container until toggled on.
    await expect(s.act('bbbb2222', { action: 'exec', command: 'echo hello-sandbox' })).rejects.toThrow('Shell access is turned off');

    const updated = await s.configure('bbbb2222', { shell: true, localhostBridge: true, viewport: '390x844' });
    expect(updated).toMatchObject({ shell: true, localhostBridge: true, viewport: '390x844' });
    expect(log()).toContain('SCREEN=390x844');
    expect(log()).toContain('host.docker.internal');

    // Now exec action works and reports stdout + exit code.
    const ok = await s.act('bbbb2222', { action: 'exec', command: 'echo hello-sandbox' });
    expect(ok.text).toContain('Exit 0.');
    expect(ok.text).toContain('hello-sandbox');

    const fail = await s.execShell('bbbb2222', 'exit 7');
    expect(fail.exitCode).toBe(7);
    expect(fail.stderr).toContain('boom');
  });

  it.skipIf(WIN)('reports storage breakdown and cleans browser cache without touching logins', async () => {
    const dir = path.join(root, 'data-storage');
    docker('up', [managed('cccc3333', 'Cache Box')]);
    const s = new Sandboxes(bin, dir);

    const st = await s.storage('cccc3333');
    expect(st.cacheBytes).toBe(520_000_000);
    expect(st.downloadsBytes).toBe(180_000_000);

    const cleaned = await s.cleanCache('cccc3333');
    expect(cleaned.freedBytes).toBe(520_000_000);

    const reset = await s.resetBrowser('cccc3333');
    expect(reset).toEqual({ ok: true });
    expect(log()).toContain('rm -rf /home/agent/.chromium');
  });

  it('exposes computer_exec tool and prompt rules only when shell is enabled', async () => {
    const baseTarget: ComputerTarget = {
      label: 'QA Box',
      viewport: '390x844',
      localhostBridge: true,
      act: async (a) => ({ text: a.action === 'exec' ? 'Exit 0.\nv22.0.0' : 'ok' }),
    };
    expect(computerTools(baseTarget, root, [root]).some((t) => t.name === 'computer_exec')).toBe(false);

    const shellTools = computerTools({ ...baseTarget, shell: true }, root, [root]);
    const execTool = shellTools.find((t) => t.name === 'computer_exec')!;
    expect(execTool).toBeDefined();
    expect(await execTool.run({ command: 'node -v' })).toBe('Exit 0.\nv22.0.0');

    const rules = computerRules('QA Box', 'task', { shell: true, viewport: '390x844', localhostBridge: true });
    expect(rules).toContain('390 x 844');
    expect(rules).toContain('computer_exec');
    expect(rules).toContain('host.docker.internal');
  });
});
