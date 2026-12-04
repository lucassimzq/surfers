import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  WIN_BRIDGE_PS,
  WindowsDesktopDriver,
  isFrontCdpWindow,
  normalizedMouse,
  parseCdpPorts,
  parseKeyChord,
  parseKeySequence,
  safeWinFileName,
  scaledSize,
  winShellLine,
  type WinBridge,
  type WinKeyChord,
} from '../src/node/win-driver.js';
import { SurfersNode } from '../src/node/daemon.js';
import { computerRules, computerTools, type ComputerTarget } from '../src/server/computer-tools.js';
import type { SandboxPage } from '../src/server/sandbox-page.js';

function createFakeBridge(opts: { srcW?: number; srcH?: number; front?: { title: string; proc: string } } = {}) {
  const srcW = opts.srcW ?? 2560;
  const srcH = opts.srcH ?? 1440;
  let front = opts.front ?? { title: 'Desktop', proc: 'explorer' };
  const calls: Array<{ op: string; args: unknown }> = [];
  let closed = false;
  let shotCount = 0;

  const bridge: WinBridge = {
    async size(maxW, maxH) {
      calls.push({ op: 'size', args: { maxW, maxH } });
      const { width, height } = scaledSize(srcW, srcH, maxW, maxH);
      return { srcW, srcH, width, height };
    },
    async shot(quality, maxW, maxH) {
      shotCount++;
      calls.push({ op: 'shot', args: { quality, maxW, maxH } });
      const { width, height } = scaledSize(srcW, srcH, maxW, maxH);
      return { image: Buffer.from(`JPEG-${width}x${height}`), width, height, srcW, srcH };
    },
    async click(absX, absY, button, double) {
      calls.push({ op: 'click', args: { absX, absY, button, double } });
    },
    async scroll(absX, absY, delta) {
      calls.push({ op: 'scroll', args: { absX, absY, delta } });
    },
    async type(text) {
      calls.push({ op: 'type', args: { text } });
    },
    async key(chords: WinKeyChord[]) {
      calls.push({ op: 'key', args: { chords } });
    },
    async frontWindow() {
      calls.push({ op: 'front', args: {} });
      return front;
    },
    close() {
      closed = true;
      calls.push({ op: 'close', args: {} });
    },
  };

  return {
    bridge,
    calls,
    setFront: (f: { title: string; proc: string }) => {
      front = f;
    },
    isClosed: () => closed,
    shotCount: () => shotCount,
  };
}

describe('Windows surfers-node helpers', () => {
  it('maps xdotool and browser key chords to Windows VK codes', () => {
    expect(parseKeyChord('Return')).toEqual({ mods: [], vk: 0x0d });
    expect(parseKeyChord('BackSpace')).toEqual({ mods: [], vk: 0x08 });
    expect(parseKeyChord('Escape')).toEqual({ mods: [], vk: 0x1b });
    expect(parseKeyChord('Page_Down')).toEqual({ mods: [], vk: 0x22 });
    expect(parseKeyChord('F4')).toEqual({ mods: [], vk: 0x73 });
    expect(parseKeyChord('ctrl+l')).toEqual({ mods: [0x11], vk: 0x4c });
    expect(parseKeyChord('ctrl+shift+t')).toEqual({ mods: [0x11, 0x10], vk: 0x54 });
    expect(parseKeyChord('alt+F4')).toEqual({ mods: [0x12], vk: 0x73 });
    expect(parseKeyChord('super+r')).toEqual({ mods: [0x5b], vk: 0x52 });
    expect(parseKeySequence(['Tab', 'Return'])).toEqual([
      { mods: [], vk: 0x09 },
      { mods: [], vk: 0x0d },
    ]);
    expect(() => parseKeyChord('bogus+a')).toThrow(/Unknown modifier/);
    expect(() => parseKeyChord('NotAKey')).toThrow(/Unknown key/);
  });

  it('scales high-DPI displays proportionally and maps clicks to 0..65535 SendInput range', () => {
    expect(scaledSize(1280, 720, 1440, 900)).toEqual({ width: 1280, height: 720 });
    expect(scaledSize(2560, 1440, 1440, 900)).toEqual({ width: 1440, height: 810 });
    expect(scaledSize(3840, 2160, 1920, 1080)).toEqual({ width: 1920, height: 1080 });

    expect(normalizedMouse(0, 0, 1440, 810)).toEqual({ absX: 0, absY: 0 });
    expect(normalizedMouse(1439, 809, 1440, 810)).toEqual({ absX: 65535, absY: 65535 });
    expect(normalizedMouse(720, 405, 1440, 810)).toEqual({ absX: 32790, absY: 32808 });
    // Out-of-range coordinates clamp cleanly
    expect(normalizedMouse(-10, 9999, 1440, 810)).toEqual({ absX: 0, absY: 65535 });
  });

  it('parses CDP ports and recognises Chromium browsers and Surfers WebView2 in front', () => {
    expect(parseCdpPorts(undefined)).toEqual([9222, 9333]);
    expect(parseCdpPorts('9333, 9222, 9333, bad')).toEqual([9333, 9222]);
    expect(isFrontCdpWindow('Surfers', 'surfers')).toBe(true);
    expect(isFrontCdpWindow('GitHub - Microsoft Edge', 'msedge')).toBe(true);
    expect(isFrontCdpWindow('Google Chrome', 'chrome')).toBe(true);
    expect(isFrontCdpWindow('Untitled - Notepad', 'notepad')).toBe(false);
  });

  it('selects Git Bash when available and falls back to PowerShell otherwise', () => {
    expect(winShellLine('echo hi', { bash: 'C:\\Program Files\\Git\\bin\\bash.exe' })).toEqual({
      file: 'C:\\Program Files\\Git\\bin\\bash.exe',
      args: ['-lc', 'echo hi'],
    });
    expect(winShellLine('Get-Date', { bash: '' })).toEqual({
      file: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', 'Get-Date'],
    });
    expect(winShellLine('Get-Date', { pref: 'powershell', bash: 'C:\\Git\\bin\\bash.exe' }).file).toBe('powershell.exe');
    expect(winShellLine('dir', { pref: 'cmd' }).verbatim).toBe(true);
  });

  it('rejects unsafe Windows Downloads filenames', () => {
    expect(safeWinFileName('installer.exe')).toBe('installer.exe');
    expect(() => safeWinFileName('..\\secret.txt')).toThrow(/Give a file name/);
    expect(() => safeWinFileName('a/b.txt')).toThrow(/Give a file name/);
    expect(() => safeWinFileName('C:evil.txt')).toThrow(/Give a file name/);
    expect(() => safeWinFileName('.env')).toThrow(/Give a file name/);
  });

  it('keeps the embedded PowerShell/C# bridge script well-formed', () => {
    expect(WIN_BRIDGE_PS).toContain('SetProcessDpiAwarenessContext');
    expect(WIN_BRIDGE_PS).toContain('CopyFromScreen');
    expect(WIN_BRIDGE_PS).toContain('SendInput');
    expect(WIN_BRIDGE_PS).toContain('KEYEVENTF_UNICODE');
    expect(WIN_BRIDGE_PS).toContain('{"ready":true}');
  });
});

describe('WindowsDesktopDriver', () => {
  const dirs: string[] = [];
  const mkDir = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-win-drv-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it('drives screenshots, clicks, typing, keys, scroll, and batches via WinBridge', async () => {
    const dir = mkDir();
    const fake = createFakeBridge({ srcW: 2560, srcH: 1440 });
    const launched: string[] = [];
    const driver = new WindowsDesktopDriver({
      name: 'Windows Test PC',
      shell: true,
      viewport: '1440x900',
      dataDir: dir,
      downloadsDir: path.join(dir, 'Downloads'),
      bridge: fake.bridge,
      openCdp: async () => null,
      launchUrl: async (u) => void launched.push(u),
    });

    const info = await driver.info();
    expect(info.hasDisplay).toBe(true);
    expect(info.name).toBe('Windows Test PC');

    const frame = await driver.frame(60);
    expect(frame.width).toBe(1440);
    expect(frame.height).toBe(810);
    expect(Buffer.from(frame.image, 'base64').toString()).toBe('JPEG-1440x810');

    const shot = await driver.act({ action: 'screenshot' });
    expect(shot.text).toBe('Screen is 1440 x 810.');
    expect(shot.image).toBeTruthy();

    const batch = await driver.act({
      action: 'batch',
      steps: [
        { action: 'click', x: 1439, y: 809, button: 'right', double: true },
        { action: 'type', text: 'hello' },
        { action: 'key', keys: 'ctrl+l Return' },
      ],
    });
    expect(batch.text).toBe('1. Clicked at 1439, 809.\n2. Typed 5 characters.\n3. Pressed ctrl+l Return.');
    expect(batch.image).toBeTruthy();
    expect(fake.calls.find((c) => c.op === 'click')?.args).toEqual({ absX: 65535, absY: 65535, button: 'right', double: true });
    expect(fake.calls.find((c) => c.op === 'type')?.args).toEqual({ text: 'hello' });
    expect(fake.calls.find((c) => c.op === 'key')?.args).toEqual({
      chords: [
        { mods: [0x11], vk: 0x4c },
        { mods: [], vk: 0x0d },
      ],
    });

    await driver.act({ action: 'scroll', x: 500, y: 400, direction: 'down', distance: 'small' });
    const scrollCall = fake.calls.find((c) => c.op === 'scroll')?.args as { delta: number };
    expect(scrollCall.delta).toBeLessThan(0);

    await driver.act({ action: 'open_url', url: 'https://example.com' });
    expect(launched).toEqual(['https://example.com']);

    driver.close();
    expect(fake.isClosed()).toBe(true);
  });

  it('connects CDP across configured ports when Surfers WebView2 is in front', async () => {
    const dir = mkDir();
    const fake = createFakeBridge({ front: { title: 'Surfers', proc: 'surfers' } });
    const triedPorts: number[] = [];
    const fakePage = {
      readPage: async () => ({
        title: 'Surfers',
        url: 'http://127.0.0.1:4500/',
        top: 0,
        max: 0,
        items: [{ n: 1, role: 'button', name: 'Send' }],
        moreItems: false,
        text: 'Ready to help',
        cut: false,
        frames: 0,
      }),
      clickItem: async () => ({ role: 'button', name: 'Send' }),
      watch: async () => true,
      quiet: async () => {},
      close: () => {},
    } as unknown as SandboxPage;

    const driver = new WindowsDesktopDriver({
      name: 'Win PC',
      shell: true,
      viewport: '1440x900',
      dataDir: dir,
      cdpPorts: [9222, 9333],
      bridge: fake.bridge,
      openCdp: async (port) => {
        triedPorts.push(port);
        return port === 9333 ? fakePage : null;
      },
    });

    const read = await driver.act({ action: 'read_page' });
    expect(triedPorts).toEqual([9222, 9333]);
    expect(read.text).toContain('Page: Surfers (http://127.0.0.1:4500/)');
    expect(read.text).toContain('[1] button "Send"');

    // When a non-browser/non-Surfers window is in front, read_page refuses cleanly
    fake.setFront({ title: 'Notepad', proc: 'notepad' });
    await expect(driver.act({ action: 'read_page' })).rejects.toThrow(/not the window in front/);
  });

  it('handles Downloads files, open_file, shell toggle, and config persistence', async () => {
    const dir = mkDir();
    const downloads = path.join(dir, 'Downloads');
    const fake = createFakeBridge();
    const opened: string[] = [];
    const savedPatches: Array<{ shell?: boolean; viewport?: string }> = [];

    const driver = new WindowsDesktopDriver({
      name: 'Win PC',
      shell: true,
      viewport: '1440x900',
      dataDir: dir,
      downloadsDir: downloads,
      bridge: fake.bridge,
      openCdp: async () => null,
      openFile: async (p) => void opened.push(p),
      runShell: async (cmd) => ({ exitCode: 0, stdout: `ran:${cmd}`, stderr: '' }),
      onConfigChange: (p) => savedPatches.push(p),
    });

    const w1 = await driver.act({ action: 'write_file', name: 'notes.txt', file: Buffer.from('v1').toString('base64') });
    expect(w1.name).toBe('notes.txt');
    const w2 = await driver.act({ action: 'write_file', name: 'notes.txt', file: Buffer.from('v2').toString('base64') });
    expect(w2.name).toBe('notes (2).txt');

    const list = await driver.act({ action: 'files' });
    expect(list.text).toContain('notes.txt');
    expect(list.text).toContain('notes (2).txt');

    const r1 = await driver.act({ action: 'read_file', name: 'notes.txt' });
    expect(Buffer.from(r1.file || '', 'base64').toString()).toBe('v1');

    const op = await driver.act({ action: 'open_file', name: 'notes.txt' });
    expect(op.text).toBe('Opened notes.txt.');
    expect(opened).toEqual([path.join(downloads, 'notes.txt')]);

    const ex = await driver.act({ action: 'exec', command: 'whoami' });
    expect(ex.text).toBe('Exit 0.\nran:whoami');

    await driver.configure({ shell: false, viewport: '1920x1080' });
    expect(savedPatches).toEqual([{ shell: false, viewport: '1920x1080' }]);
    await expect(driver.act({ action: 'exec', command: 'whoami' })).rejects.toThrow(/Shell access is turned off/);
  });

  it('closes the driver when SurfersNode.stop() is called', () => {
    const dir = mkDir();
    const fake = createFakeBridge();
    const driver = new WindowsDesktopDriver({
      name: 'Win PC',
      shell: true,
      viewport: '1440x900',
      dataDir: dir,
      bridge: fake.bridge,
    });
    const node = new SurfersNode({ relayUrl: 'http://127.0.0.1:1', dataDir: dir, driver });
    node.stop();
    expect(fake.isClosed()).toBe(true);
  });

  it('describes Windows remote sandboxes accurately in computerTools and computerRules', () => {
    const dir = mkDir();
    const target: ComputerTarget = {
      label: 'Windows Test PC',
      os: 'windows',
      shell: true,
      viewport: '1920x1080',
      act: async () => ({ text: 'ok' }),
    };
    const tools = computerTools(target, dir);
    const shotTool = tools.find((t) => t.name === 'computer_screenshot')!;
    const execTool = tools.find((t) => t.name === 'computer_exec')!;
    expect(shotTool.description).toContain('a Windows desktop');
    expect(execTool.description).toContain('Windows shell (Git Bash or PowerShell)');
    const rules = computerRules('Windows Test PC', 'task', target);
    expect(rules).toContain('a Windows desktop (1920 x 1080)');
    expect(rules).toContain('Windows commands (Git Bash or PowerShell)');
  });
});
