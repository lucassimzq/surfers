// Faster computer use: batches, reading pages as text, no repeat screenshots, no Docker check per step.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { computerTools, type ComputerTarget } from '../src/server/computer-tools.js';
import { Desktop, shotScript, type DesktopHost } from '../src/server/desktop.js';
import { describePage, itemProblem } from '../src/server/sandbox-page.js';
import { Sandboxes, type ActionResult, type ComputerAction } from '../src/server/sandboxes.js';

// Skipped on Windows for now: the stand-in docker is a shell script.
const WIN = process.platform === 'win32';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-speed-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** A desktop that records what it was asked to run; no Chromium to talk to. */
function fakeHost() {
  const runs: string[][] = [];
  const shots: string[] = [];
  const host: DesktopHost = {
    run: async (cmd) => {
      runs.push(cmd);
      return '';
    },
    bytes: async (script) => {
      shots.push(script);
      return Buffer.from('JPEG');
    },
    page: async () => null,
    openUrl: async (url) => void runs.push(['open', url]),
    shotFile: '/tmp/s.jpg',
  };
  return { host, runs, shots };
}

describe('shotScript', () => {
  it('takes one screenshot when asked for one', () => {
    expect(shotScript('/tmp/s.jpg')).toBe('scrot -o -q 70 /tmp/s.jpg && cat /tmp/s.jpg');
  });
  it('waits, then takes screenshots until two match, in one command', () => {
    const s = shotScript('/tmp/s.jpg', 250, 6);
    expect(s.startsWith('sleep 0.25; ')).toBe(true);
    expect(s).toContain('cksum < /tmp/s.jpg');
    expect(s).toContain('[ $i -ge 6 ] && break');
    expect(s.endsWith('cat /tmp/s.jpg')).toBe(true);
  });
});

describe('Desktop batch', () => {
  it('runs every step and takes one screenshot at the end', async () => {
    const { host, runs, shots } = fakeHost();
    const r = await new Desktop(host).act({
      action: 'batch',
      steps: [
        { action: 'click', x: 10, y: 20 },
        { action: 'type', text: 'hello' },
        { action: 'key', keys: 'Return' },
      ],
    });
    expect(r!.text).toBe('1. Clicked at 10, 20.\n2. Typed 5 characters.\n3. Pressed Return.');
    expect(r!.image).toBe(Buffer.from('JPEG').toString('base64'));
    expect(runs.map((c) => c.slice(0, 2).join(' '))).toEqual(['xdotool mousemove', 'xdotool type', 'xdotool key']);
    expect(shots).toHaveLength(1);
  });

  it('stops at the step that fails, says which, and still shows the screen', async () => {
    const { host, runs } = fakeHost();
    const r = await new Desktop(host).act({
      action: 'batch',
      steps: [{ action: 'click', x: 1, y: 2 }, { action: 'type', text: '' }, { action: 'key', keys: 'Tab' }, { action: 'key', keys: 'Return' }],
    });
    expect(r!.text).toBe('1. Clicked at 1, 2.\n2. Failed: Give the text to type\nSteps 3-4 did not run.');
    expect(r!.image).toBeTruthy();
    expect(runs).toHaveLength(1);
  });

  it("refuses steps a batch can't hold, and too many", async () => {
    const { host } = fakeHost();
    const d = new Desktop(host);
    await expect(d.act({ action: 'batch', steps: [{ action: 'read_file', name: 'a.pdf' }] })).rejects.toThrow(/can't hold "read_file"/);
    await expect(d.act({ action: 'batch', steps: Array.from({ length: 21 }, () => ({ action: 'wait', ms: 0 }) as ComputerAction) })).rejects.toThrow(/At most 20/);
  });

  it('leaves files and shell actions to the host', async () => {
    const { host } = fakeHost();
    expect(await new Desktop(host).act({ action: 'files' })).toBeNull();
  });

  it('needs Chromium in front to read the page', async () => {
    const { host } = fakeHost();
    await expect(new Desktop(host).act({ action: 'read_page' })).rejects.toThrow(/Chromium is not the window in front/);
  });
});

describe('page reading wording', () => {
  it('lists items with numbers, then the words', () => {
    const text = describePage(
      {
        title: 'Sign in',
        url: 'https://example.com/login',
        top: 0,
        max: 0,
        items: [
          { n: 1, role: 'textbox', name: 'Email', value: '' },
          { n: 2, role: 'checkbox', name: 'Remember me', checked: true },
          { n: 3, role: 'button', name: 'Sign in', disabled: true },
        ],
        moreItems: false,
        text: 'Welcome back\nSign in to go on',
        cut: false,
        frames: 1,
      },
      false,
    );
    expect(text).toContain('Page: Sign in (https://example.com/login)');
    expect(text).toContain('The page is it all fits on screen, nothing to scroll.');
    expect(text).toContain('[1] textbox "Email", empty');
    expect(text).toContain('[2] checkbox "Remember me", checked');
    expect(text).toContain('[3] button "Sign in", turned off');
    expect(text).toContain('Words on screen:\nWelcome back\nSign in to go on');
    expect(text).toContain('1 frame (embedded boxes)');
  });
  it('says why an item number does not work', () => {
    expect(itemProblem(4, null)).toMatch(/Read the page first/);
    expect(itemProblem(9, { error: 'range', count: 5 })).toMatch(/no item 9: the last read listed 5/);
    expect(itemProblem(2, { error: 'covered', by: 'dialog "Cookies"' })).toMatch(/covered by dialog "Cookies"/);
  });
});

describe('computer tools', () => {
  const calls: ComputerAction[] = [];
  let image = 'AAAA';
  const target: ComputerTarget = {
    label: 'Linux 1',
    act: async (a): Promise<ActionResult> => {
      calls.push(a);
      if (a.action === 'read_page') return { text: 'Page: Home' };
      if (a.action === 'batch' && a.steps.some((s) => s.action === 'key' && s.keys === 'F13')) throw new Error('Unknown action');
      return { text: 'Done.', image };
    },
  };
  const tools = computerTools(target, root);
  const tool = (name: string) => tools.find((t) => t.name === name)!;

  it('leaves out a screenshot exactly like the last one sent', async () => {
    const first = (await tool('computer_click').run({ x: 1, y: 1 })) as { text: string; image?: string };
    expect(first.image).toBe('AAAA');
    const same = (await tool('computer_key').run({ keys: 'Tab' })) as { text: string; image?: string };
    expect(same.image).toBeUndefined();
    expect(same.text).toMatch(/looks exactly as in your last screenshot/);
    image = 'BBBB';
    expect(((await tool('computer_key').run({ keys: 'Tab' })) as { image?: string }).image).toBe('BBBB');
  });

  it('reads the page as text, with no screenshot', async () => {
    expect(await tool('computer_read_page').run({})).toBe('Page: Home');
  });

  it('passes batch steps through without empty fields', async () => {
    await tool('computer_batch').run({ steps: [{ action: 'fill_item', item: 2, text: 'cats', submit: true, x: undefined }] });
    expect(calls.at(-1)).toEqual({ action: 'batch', steps: [{ action: 'fill_item', item: 2, text: 'cats', submit: true }] });
  });

  it('says plainly when a remote server is too old for an action', async () => {
    expect(await tool('computer_batch').run({ steps: [{ action: 'key', keys: 'F13' }] })).toMatch(/older surfers-node/);
  });

  it('gives the lead the fast tools too', async () => {
    const { LEAD_COMPUTER_TOOLS } = await import('../src/server/computer-tools.js');
    for (const t of ['computer_read_page', 'computer_click_item', 'computer_fill_item', 'computer_batch']) expect(LEAD_COMPUTER_TOOLS).toContain(t);
  });
});

describe('Sandboxes state check', () => {
  it.skipIf(WIN)('asks Docker if the sandbox runs once, not on every step', async () => {
    const dir = path.join(root, 'docker');
    fs.mkdirSync(dir, { recursive: true });
    const log = path.join(dir, 'log');
    const bin = path.join(dir, 'docker');
    fs.writeFileSync(
      bin,
      `#!/bin/sh
echo "$*" >> "${log}"
case "$1" in
  ps) echo '{"Names":"surfers-sbx-aaaa1111","State":"running","Labels":"surfers.sandbox=1,surfers.sandbox.id=aaaa1111,surfers.sandbox.name=Linux 1,surfers.sandbox.image=chromium"}' ;;
  exec) case "$*" in *scrot*) printf JPEG ;; esac ;;
esac
exit 0
`,
      { mode: 0o755 },
    );
    const s = new Sandboxes(bin, dir);
    s.chromiumWait = 0;
    await s.act('aaaa1111', { action: 'screenshot' });
    await s.act('aaaa1111', { action: 'screenshot' });
    await s.act('aaaa1111', { action: 'key', keys: 'Tab' });
    const ps = fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('ps') && !l.includes('--size'));
    // One list (two docker ps: the new label and the old one), then none. The --size ones are the background disk check.
    expect(ps.length).toBe(2);
  });
});
