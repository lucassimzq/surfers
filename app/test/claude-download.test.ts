import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { ClaudeForSdk, sdkVersion, sizeLine } from '../src/server/claude-download';
import { tarProgram } from '../src/server/platform.js';

// Skipped on Windows for now: the stand-in claude is a shell script.
const WIN = process.platform === 'win32';

/** An npm-style tarball with package/claude in it, and its sha512 integrity. */
function tarball(dir: string, body = '#!/bin/sh\necho 9.9.9\n') {
  const src = path.join(dir, 'src');
  fs.mkdirSync(path.join(src, 'package'), { recursive: true });
  fs.writeFileSync(path.join(src, 'package', 'claude'), body);
  const tgz = path.join(dir, 'pkg.tgz');
  execFileSync(tarProgram(), ['-czf', tgz, '-C', src, 'package']);
  const data = fs.readFileSync(tgz);
  return { data, integrity: 'sha512-' + crypto.createHash('sha512').update(data).digest('base64') };
}

function npm(data: Buffer, integrity: string): typeof fetch {
  return (async (url: string) => {
    if (String(url).endsWith('.tgz')) return new Response(data, { headers: { 'content-length': String(data.length) } });
    return Response.json({ dist: { integrity, tarball: 'https://registry.npmjs.org/@anthropic-ai/x/-/x.tgz' } });
  }) as any;
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-cc-'));

describe('Claude Code for the Agent SDK', () => {
  it('uses the Claude Code on this Mac before anything else', async () => {
    const c = new ClaudeForSdk(tmp(), undefined, async () => '/usr/local/bin/claude');
    expect(await c.resolve()).toEqual({ path: '/usr/local/bin/claude', from: 'mac' });
  });

  it.skipIf(WIN)('downloads the SDK’s version, checks it, and uses it when none is installed', async () => {
    const dir = tmp();
    const { data, integrity } = tarball(dir);
    const c = new ClaudeForSdk(path.join(dir, 'data'), npm(data, integrity), async () => undefined);
    await c.download();
    expect(c.state).toBeNull();
    const own = c.ownPath();
    expect(own).toBe(path.join(dir, 'data', 'claude-code', sdkVersion(), 'package', 'claude'));
    expect(execFileSync(own!).toString().trim()).toBe('9.9.9');
    expect(await c.resolve()).toEqual({ path: own, from: 'app' });
  });

  it('throws away a download that does not match the checksum', async () => {
    const dir = tmp();
    const { data } = tarball(dir);
    const c = new ClaudeForSdk(path.join(dir, 'data'), npm(data, 'sha512-' + Buffer.alloc(64).toString('base64')), async () => undefined);
    await c.download();
    expect(c.state?.state).toBe('failed');
    expect(c.state?.error).toMatch(/checksum/);
    expect(c.ownPath()).toBeUndefined();
  });

  it('says how much is downloaded', () => {
    expect(sizeLine(62914560, 146800640)).toBe('60 of 140 MB');
  });
});
