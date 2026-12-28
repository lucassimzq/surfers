import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODEX_VERSION, type CodexHooks } from '../src/server/codex-copies';
import { OpenAIImages } from '../src/server/openai';
import { tarProgram } from '../src/server/platform';
import { FileSecrets } from '../src/server/secrets';

// Shell scripts stand in for Codex, so these run on a Mac and Linux only.
const WIN = process.platform === 'win32';
const NEW = '0.999.0';
const NEWER = '0.999.1';
let tmp: string;
let PATH: string | undefined;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-copies-'));
  PATH = process.env.PATH;
  process.env.PATH = ['/usr/bin', '/bin'].join(path.delimiter);
});
afterEach(() => {
  process.env.PATH = PATH;
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** npm, with a Codex for every version asked: it says whether it is signed in from a file, so a test can sign it out. */
function npm(asked: string[] = [], spoil?: string) {
  return (async (url: string) => {
    const v = /codex(?:\/|-)(\d+\.\d+\.\d+)/.exec(url)![1];
    const root = path.join(tmp, 'pkg-' + v);
    const bin = path.join(root, 'package', 'vendor', 'x', 'bin');
    const tgz = path.join(tmp, v + '.tgz');
    if (!fs.existsSync(tgz)) {
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\n[ -e '${tmp}/out-${v}' ] && echo 'Not logged in' || echo 'Logged in using ChatGPT'\n`, { mode: 0o755 });
      execFileSync(tarProgram(), ['-czf', tgz, '-C', root, 'package']);
    }
    const body = fs.readFileSync(tgz);
    if (url.includes('/-/')) return new Response(body, { status: 200 });
    asked.push(v);
    const integrity = 'sha512-' + (v === spoil ? Buffer.alloc(64).toString('base64') : crypto.createHash('sha512').update(body).digest('base64'));
    return Response.json({ dist: { integrity, tarball: `https://registry.npmjs.org/@openai/codex/-/codex-${v}.tgz` } });
  }) as unknown as typeof fetch;
}

function make(over: Partial<CodexHooks> & { spoil?: string } = {}) {
  const asked: string[] = [];
  const hooks = { test: vi.fn(async (_bin: string): Promise<string | undefined> => undefined), models: vi.fn(async (_bin: string) => true), onBack: vi.fn(), app: '1.0.0', ...over };
  const open = (app = hooks.app) => {
    const ai = new OpenAIImages(path.join(tmp, 'data'), new FileSecrets(tmp), npm(asked, over.spoil), false, { ...hooks, app });
    ai.signed = async () => true;
    return ai;
  };
  return { ai: open(), open, hooks, asked };
}
const versions = () => fs.readdirSync(path.join(tmp, 'data', 'codex', 'bin')).filter((d) => /^\d/.test(d)).sort();

describe.skipIf(WIN)('a newer Codex', () => {
  it('is used once it passes, with the one before it as the spare', async () => {
    const { ai, hooks, open } = make();
    await ai.installCodex();
    expect(hooks.test).not.toHaveBeenCalled(); // the version Surfers was written against
    expect(ai.codexNext(NEW)).toEqual({ version: NEW });
    const testing = vi.fn();
    expect(await ai.updateCodex(NEW, testing)).toEqual({ version: NEW });
    expect(testing).toHaveBeenCalledOnce();
    // Tested where it was unpacked, before it could be picked up by a chat.
    expect(hooks.test.mock.calls[0][0]).toContain('.download-');
    expect(ai.codexInUse()).toEqual({ version: NEW, spare: CODEX_VERSION });
    expect(versions()).toEqual([CODEX_VERSION, NEW]);
    // The same after a restart, and nothing more to offer.
    expect(open().codexInUse()).toEqual({ version: NEW, spare: CODEX_VERSION });
    expect(open().codexNext(NEW)).toEqual({ version: undefined });
    // The next one takes the oldest one's place.
    await ai.updateCodex(NEWER);
    expect(versions()).toEqual([NEW, NEWER]);
  });

  it('that fails the test changes nothing, isn’t offered again, and gets another chance with a newer Surfers', async () => {
    const { ai, hooks, open } = make({ test: vi.fn(async () => 'could write outside a task’s folders') });
    await ai.installCodex();
    const was = ai.codexPath();
    expect(await ai.updateCodex(NEW)).toEqual({ version: CODEX_VERSION, kept: `${NEW} is out, but it didn’t pass Surfers’ safety check: it could write outside a task’s folders.` });
    expect(hooks.test).toHaveBeenCalledTimes(2); // a busy computer can fail it once
    expect(ai.codexPath()).toBe(was);
    expect(versions()).toEqual([CODEX_VERSION]);
    expect(ai.codexNext(NEW)).toEqual({ version: undefined, held: expect.stringContaining('safety check') });
    expect(ai.codexNext(NEWER)).toEqual({ version: NEWER });
    expect(open('1.0.1').codexNext(NEW)).toEqual({ version: NEW });
    ai.codexForgive(NEW);
    expect(ai.codexNext(NEW)).toEqual({ version: NEW });
  });

  it('that can’t see your sign-in isn’t used', async () => {
    const { ai } = make();
    await ai.installCodex();
    fs.writeFileSync(path.join(tmp, 'out-' + NEW), '');
    expect((await ai.updateCodex(NEW)).kept).toContain('couldn’t see your ChatGPT sign-in');
    expect(ai.codexInUse()?.version).toBe(CODEX_VERSION);
  });

  it('with a wrong checksum or signature is thrown away, and may be tried again', async () => {
    const { ai, hooks } = make({ spoil: NEW });
    await ai.installCodex();
    await expect(ai.updateCodex(NEW)).rejects.toThrow(/checksum/);
    ai.signed = async () => false;
    await expect(ai.updateCodex(NEWER)).rejects.toThrow(/signed by OpenAI/);
    expect(hooks.test).not.toHaveBeenCalled();
    expect(versions()).toEqual([CODEX_VERSION]);
    expect(ai.codexNext(NEW)).toEqual({ version: NEW });
  });

  it('keeps old copies while turns run on them', async () => {
    let busy = true;
    const { ai } = make({ busy: () => busy });
    await ai.installCodex();
    await ai.updateCodex(NEW);
    await ai.updateCodex(NEWER);
    expect(versions()).toEqual([CODEX_VERSION, NEW, NEWER]);
    busy = false;
    await ai.codexRecheck();
    expect(versions()).toEqual([NEW, NEWER]);
  });
});

describe.skipIf(WIN)('going back', () => {
  it('happens by itself when the new one stops working and the spare doesn’t', async () => {
    let works = (_bin: string) => true;
    const { ai, hooks } = make({ models: vi.fn(async (bin: string) => works(bin)) });
    await ai.installCodex();
    await ai.updateCodex(NEW);
    const bin = ai.codexPath()!;
    works = (b) => !b.includes(NEW);
    // Two turns that fail at once: both hear it's worth another try, and it goes back once.
    expect(await Promise.all([ai.broke(bin), ai.broke(bin)])).toEqual([true, true]);
    expect(await ai.broke(bin)).toBe(true);
    expect(hooks.onBack.mock.calls).toEqual([[NEW, CODEX_VERSION]]);
    expect(ai.codexInUse()).toEqual({ version: CODEX_VERSION, spare: undefined });
    expect(ai.codexNext(NEW).held).toBe(`${NEW} stopped working, so Surfers went back.`);
  });

  it('doesn’t when neither works: that’s the internet, not the version', async () => {
    let up = true;
    const { ai, hooks } = make({ models: vi.fn(async () => up) });
    await ai.installCodex();
    await ai.updateCodex(NEW);
    up = false;
    expect(await ai.broke(ai.codexPath()!)).toBe(false);
    expect(hooks.onBack).not.toHaveBeenCalled();
    expect(ai.codexInUse()?.version).toBe(NEW);
  });

  it('happens when the new one loses a sign-in the spare still sees, and not when you signed out', async () => {
    const { ai, hooks } = make();
    await ai.installCodex();
    await ai.updateCodex(NEW);
    expect(await ai.chatgptSignedIn(true)).toBe(true);
    fs.writeFileSync(path.join(tmp, 'out-' + NEW), '');
    expect(await ai.chatgptSignedIn(true)).toBe(true);
    expect(hooks.onBack).toHaveBeenCalledWith(NEW, CODEX_VERSION);
    expect(ai.codexInUse()?.version).toBe(CODEX_VERSION);
    fs.writeFileSync(path.join(tmp, 'out-' + CODEX_VERSION), '');
    expect(await ai.chatgptSignedIn(true)).toBe(false);
  });

  it('is yours to ask for, and stays until a newer version or you say so', async () => {
    const { ai, open } = make();
    await ai.installCodex();
    expect(ai.codexBack()).toBeUndefined();
    await ai.updateCodex(NEW);
    expect(ai.codexBack()).toEqual({ from: NEW, to: CODEX_VERSION });
    expect(open('1.0.1').codexNext(NEW)).toEqual({ version: undefined, held: `You went back from ${NEW}.` });
  });

  it('happens when the version in use fails the test of a newer Surfers', async () => {
    const { ai, hooks, open } = make();
    await ai.installCodex();
    await ai.updateCodex(NEW);
    await ai.codexRecheck();
    expect(hooks.test).toHaveBeenCalledTimes(1);
    hooks.test.mockResolvedValue('ran a command without asking');
    const next = open('1.0.1');
    await next.codexRecheck();
    expect(next.codexInUse()?.version).toBe(CODEX_VERSION);
    expect(next.codexNext(NEW).held).toContain('ran a command without asking');
  });
});

describe.skipIf(WIN)('a Codex you installed yourself', () => {
  const mine = () => {
    const dir = path.join(tmp, 'mine');
    fs.mkdirSync(dir);
    const bin = path.join(dir, 'codex');
    fs.writeFileSync(bin, `#!/bin/sh\n[ -e '${tmp}/out-mine' ] && echo 'Not logged in' || echo 'Logged in using ChatGPT'\n`, { mode: 0o755 });
    process.env.PATH = [dir, '/usr/bin', '/bin'].join(path.delimiter);
    return bin;
  };

  it('is used after one test, and never changed', async () => {
    const bin = mine();
    const was = fs.readFileSync(bin, 'utf8');
    const { ai, hooks, open, asked } = make();
    expect(ai.codexPath()).toBeUndefined();
    await Promise.all([ai.ready(), ai.ready()]);
    expect(ai.codexPath()).toBe(bin);
    expect(ai.codexInUse()).toEqual({ bin });
    await open().ready();
    expect(hooks.test).toHaveBeenCalledTimes(1);
    expect(asked).toEqual([]);
    expect(fs.readFileSync(bin, 'utf8')).toBe(was);
  });

  it('that fails is left alone, and the app gets its own when you’re signed in', async () => {
    const bin = mine();
    const { ai, asked } = make({ test: vi.fn(async () => 'ran a command after a no') });
    await ai.ready();
    expect(asked).toEqual([CODEX_VERSION]);
    expect(ai.codexInUse()?.version).toBe(CODEX_VERSION);
    expect(fs.existsSync(bin)).toBe(true);
  });
});
