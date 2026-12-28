import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AGY_MANIFEST, installerLine, ProgramInstalls, runScript, scriptError, type ScriptRunner } from '../src/server/program-install';
import { AGY_SCRIPT_WIN, CLAUDE_SCRIPT, CLAUDE_SCRIPT_WIN, GROK_SCRIPT, GROK_SCRIPT_WIN, installPlans, installShell } from '../src/shared/install-plan';
import { tarProgram } from '../src/server/platform.js';

const INSTALL_PLAN = installPlans(false);

// Skipped on Windows for now: checks the Mac installers (shell launcher, bash installer).
const WIN = process.platform === 'win32';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-install-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A stand-in for Google's npm package: package/bundle/gemini.js that prints its arguments. */
function geminiTarball(withBundle = true): Buffer {
  const dir = fs.mkdtempSync(path.join(tmp, 'pkg-'));
  fs.mkdirSync(path.join(dir, 'package', 'bundle'), { recursive: true });
  if (withBundle) fs.writeFileSync(path.join(dir, 'package', 'bundle', 'gemini.js'), 'console.log("gemini " + process.argv.slice(2).join(" "))\n');
  else fs.writeFileSync(path.join(dir, 'package', 'README.md'), 'nothing here');
  execFileSync(tarProgram(), ['-czf', path.join(dir, 'p.tgz'), '-C', dir, 'package']);
  return fs.readFileSync(path.join(dir, 'p.tgz'));
}

/** npm's registry: /latest with the tarball's checksum (or a wrong one), and the tarball itself. */
function registry(tgz: Buffer, o: { version?: string; badSum?: boolean; status?: number } = {}): typeof fetch {
  const integrity = 'sha512-' + crypto.createHash('sha512').update(o.badSum ? Buffer.from('other') : tgz).digest('base64');
  const tarball = `https://registry.npmjs.org/@google/gemini-cli/-/gemini-cli-${o.version || '0.70.0'}.tgz`;
  return (async (url: any) => {
    const u = String(url);
    if (u.endsWith('/@google/gemini-cli/latest')) return o.status ? new Response('no', { status: o.status }) : Response.json({ version: o.version || '0.70.0', dist: { integrity, tarball } });
    if (u === tarball) return new Response(tgz, { headers: { 'content-length': String(tgz.length) } });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

const done = async (ins: ProgramInstalls, a: 'gemini' | 'grok' | 'claude' | 'antigravity') => {
  await ins.install(a);
  return ins.state(a);
};

describe('Gemini CLI, downloaded by the app', () => {
  it.skipIf(WIN)('downloads the npm package, checks it, and runs it through a launcher on the app’s own Node.js', async () => {
    const data = path.join(tmp, 'd1');
    const ins = new ProgramInstalls(data, { fx: registry(geminiTarball()) });
    expect(ins.ownGemini()).toBeUndefined();
    const p = ins.install('gemini');
    expect(ins.state('gemini')).toMatchObject({ state: 'installing', progress: 0 });
    expect(ins.install('gemini')).toBe(p); // a second click joins the first
    await p;
    expect(ins.state('gemini')).toBeUndefined();
    const bin = ins.ownGemini()!;
    expect(bin).toBe(path.join(data, 'gemini-cli', 'gemini'));
    expect(fs.readFileSync(bin, 'utf8')).toContain(process.execPath);
    expect(execFileSync(bin, ['--acp', 'x y']).toString().trim()).toBe('gemini --acp x y');
    // A newer version replaces the old one.
    await new ProgramInstalls(data, { fx: registry(geminiTarball(), { version: '0.71.2' }) }).install('gemini');
    expect(fs.readdirSync(path.join(data, 'gemini-cli')).sort()).toEqual(['0.71.2', 'gemini']);
    expect(fs.readFileSync(ins.ownGemini()!, 'utf8')).toContain('0.71.2');
  });

  it.skipIf(WIN)('writes the launcher again when the app’s Node.js moved', async () => {
    const data = path.join(tmp, 'd2');
    await new ProgramInstalls(data, { fx: registry(geminiTarball()) }).install('gemini');
    const moved = new ProgramInstalls(data, { node: '/Applications/Agent Orchestrator.app/Contents/MacOS/node' });
    expect(fs.readFileSync(moved.ownGemini()!, 'utf8')).toContain(`exec '/Applications/Agent Orchestrator.app/Contents/MacOS/node' `);
  });

  it('throws away a download that doesn’t match npm’s checksum, and says why things failed', async () => {
    const data = path.join(tmp, 'd3');
    expect(await done(new ProgramInstalls(data, { fx: registry(geminiTarball(), { badSum: true }) }), 'gemini')).toEqual({ state: 'failed', error: 'The download didn’t match npm’s checksum, so it was thrown away.' });
    expect(fs.readdirSync(path.join(data, 'gemini-cli'))).toEqual([]); // nothing half-done left behind
    expect((await done(new ProgramInstalls(data, { fx: registry(geminiTarball(), { status: 503 }) }), 'gemini'))?.error).toBe('npm answered 503. Try again later.');
    expect((await done(new ProgramInstalls(data, { fx: (async () => Promise.reject(new TypeError('fetch failed'))) as any }), 'gemini'))?.error).toBe('Couldn’t reach npm. Check your internet connection.');
    expect((await done(new ProgramInstalls(data, { fx: registry(geminiTarball(false)) }), 'gemini'))?.error).toMatch(/^Gemini CLI wasn’t in the download/);
    expect((await done(new ProgramInstalls(data, { fx: registry(geminiTarball()), nodeVersion: '18.20.0' }), 'gemini'))?.error).toMatch(/needs Node\.js 20 or newer, and the app runs on 18\.20\.0/);
    expect(new ProgramInstalls(data).ownGemini()).toBeUndefined();
  });
});

/** Google's build of agy: one `antigravity` binary in a tar.gz (here a shell script that prints its arguments). */
function agyTarball(withBin = true): Buffer {
  const dir = fs.mkdtempSync(path.join(tmp, 'agy-'));
  fs.mkdirSync(path.join(dir, 'in'));
  fs.writeFileSync(path.join(dir, 'in', withBin ? 'antigravity' : 'README'), '#!/bin/sh\necho "agy $@"\n');
  execFileSync(tarProgram(), ['-czf', path.join(dir, 'a.tgz'), '-C', path.join(dir, 'in'), '.']);
  return fs.readFileSync(path.join(dir, 'a.tgz'));
}

/** agy's update manifest for the Mac's chip, and the download it names. */
function agyServer(tgz: Buffer, o: { badSum?: boolean; url?: string; seen?: string[] } = {}): typeof fetch {
  const sha512 = crypto.createHash('sha512').update(o.badSum ? Buffer.from('other') : tgz).digest('hex');
  const url = o.url || 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.15/darwin-arm/cli_mac_arm.tar.gz';
  return (async (u: any) => {
    o.seen?.push(String(u));
    if (String(u).startsWith(AGY_MANIFEST)) return Response.json({ version: '1.5.15', url, sha512 });
    if (String(u) === url) return new Response(tgz, { headers: { 'content-length': String(tgz.length) } });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

describe('Antigravity CLI, downloaded by the app', () => {
  it.skipIf(WIN)('reads Google’s manifest for this chip, checks the sha512 and keeps the binary as agy', async () => {
    const data = path.join(tmp, 'agy-ok');
    const seen: string[] = [];
    const ins = new ProgramInstalls(data, { fx: agyServer(agyTarball(), { seen }), arch: 'arm64', os: 'darwin' });
    expect(ins.ownAgy()).toBeUndefined();
    expect(await done(ins, 'antigravity')).toBeUndefined();
    expect(seen[0]).toBe(AGY_MANIFEST + 'darwin_arm64.json');
    const bin = ins.ownAgy()!;
    expect(bin).toBe(path.join(data, 'antigravity-cli', 'agy'));
    expect(execFileSync(bin, ['acp']).toString().trim()).toBe('agy acp');
    expect(fs.readdirSync(path.join(data, 'antigravity-cli')).sort()).toEqual(['agy', 'version']);
    const intel: string[] = [];
    await new ProgramInstalls(path.join(tmp, 'agy-x64'), { fx: agyServer(agyTarball(), { seen: intel }), arch: 'x64', os: 'darwin' }).install('antigravity');
    expect(intel[0]).toBe(AGY_MANIFEST + 'darwin_amd64.json');
  });

  it('on Windows, gets Google’s Windows build (one .exe, nothing to unpack) and keeps it as agy.exe', async () => {
    const exe = Buffer.from('MZ stand-in for agy.exe');
    const url = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.23/windows-x64/cli_windows_x64.exe';
    const data = path.join(tmp, 'agy-win');
    const seen: string[] = [];
    const ins = new ProgramInstalls(data, { fx: agyServer(exe, { seen, url }), arch: 'x64', os: 'win32' });
    expect(await done(ins, 'antigravity')).toBeUndefined();
    expect(seen[0]).toBe(AGY_MANIFEST + 'windows_amd64.json');
    expect(ins.ownAgy()).toBe(path.join(data, 'antigravity-cli', 'agy.exe'));
    expect(fs.readFileSync(ins.ownAgy()!).equals(exe)).toBe(true);
    expect(fs.readdirSync(path.join(data, 'antigravity-cli')).sort()).toEqual(['agy.exe', 'version']);
    // A newer one replaces it, after the app heard so: Windows can't replace one that is still open for a message.
    const newer = Buffer.from('MZ a newer agy.exe');
    const before: Buffer[] = [];
    await new ProgramInstalls(data, { fx: agyServer(newer, { url }), arch: 'x64', os: 'win32', onReplace: () => before.push(fs.readFileSync(ins.ownAgy()!)) }).install('antigravity');
    expect(before).toEqual([exe]);
    expect(fs.readFileSync(ins.ownAgy()!).equals(newer)).toBe(true);
    const arm: string[] = [];
    await new ProgramInstalls(path.join(tmp, 'agy-win-arm'), { fx: agyServer(exe, { seen: arm, url }), arch: 'arm64', os: 'win32' }).install('antigravity');
    expect(arm[0]).toBe(AGY_MANIFEST + 'windows_arm64.json');
    // A bad checksum is thrown away there too, and other systems are told the truth.
    expect((await done(new ProgramInstalls(path.join(tmp, 'agy-win-bad'), { fx: agyServer(exe, { url, badSum: true }), arch: 'x64', os: 'win32' }), 'antigravity'))?.error).toMatch(/didn’t match Google’s checksum/);
    expect((await done(new ProgramInstalls(path.join(tmp, 'agy-linux'), { fx: agyServer(exe, { url }), arch: 'x64', os: 'linux' }), 'antigravity'))?.error).toMatch(/on a Mac or Windows only/);
  });

  it('throws away a download that doesn’t match, and won’t download from anywhere but Google’s storage', async () => {
    const data = path.join(tmp, 'agy-bad');
    expect(await done(new ProgramInstalls(data, { fx: agyServer(agyTarball(), { badSum: true }), arch: 'arm64', os: 'darwin' }), 'antigravity')).toEqual({ state: 'failed', error: 'The download didn’t match Google’s checksum, so it was thrown away.' });
    expect((await done(new ProgramInstalls(data, { fx: agyServer(agyTarball(), { url: 'https://evil.example/agy.tgz' }), arch: 'arm64', os: 'darwin' }), 'antigravity'))?.error).toMatch(/pointed somewhere unexpected/);
    expect((await done(new ProgramInstalls(data, { fx: agyServer(agyTarball(false)), arch: 'arm64', os: 'darwin' }), 'antigravity'))?.error).toMatch(/^Antigravity CLI wasn’t in the download/);
    expect((await done(new ProgramInstalls(data, { fx: (async () => Promise.reject(new TypeError('fetch failed'))) as any, arch: 'arm64', os: 'darwin' }), 'antigravity'))?.error).toBe('Couldn’t reach Google. Check your internet connection.');
    expect(new ProgramInstalls(data).ownAgy()).toBeUndefined();
  });
});

describe('Claude Code and Grok Build, with their makers’ scripts', () => {
  it.skipIf(WIN)('runs the exact command the sheet shows, then checks the program is there', async () => {
    const ran: string[] = [];
    let have = false;
    const run: ScriptRunner = async (c) => (ran.push(c), (have = true), { code: 0, out: 'Installed' });
    const ins = new ProgramInstalls(path.join(tmp, 'd4'), { run, find: async () => (have ? '/x' : undefined) });
    expect(await done(ins, 'grok')).toBeUndefined();
    expect(await done(ins, 'claude')).toBeUndefined();
    expect(ran).toEqual([GROK_SCRIPT, CLAUDE_SCRIPT]);
    expect(INSTALL_PLAN.grok!.run).toBe(GROK_SCRIPT);
    expect(INSTALL_PLAN.claude!.run).toBe(CLAUDE_SCRIPT);
    // Gemini runs nothing: the app downloads it.
    expect(INSTALL_PLAN.gemini!.run).toBeUndefined();
  });

  it('shows Windows its own steps: PowerShell commands, and no Mac, Terminal or bash', () => {
    const win = installPlans(true);
    expect(Object.keys(win).sort()).toEqual(Object.keys(INSTALL_PLAN).sort());
    expect(win.claude!.run).toBe(CLAUDE_SCRIPT_WIN);
    expect(win.grok!.run).toBe(GROK_SCRIPT_WIN);
    expect(win.antigravity!.yourself).toBe(AGY_SCRIPT_WIN);
    expect(installShell(true)).toBe('PowerShell');
    for (const plan of Object.values(win)) {
      const text = [...plan.steps, plan.run || '', plan.after, plan.yourself].join('\n');
      expect(text).not.toMatch(/\bMac\b|Terminal|bash|install\.sh|~\//);
    }
    // And a Mac never sees the PowerShell ones.
    for (const plan of Object.values(INSTALL_PLAN)) expect([plan.run || '', plan.yourself, plan.after].join('\n')).not.toMatch(/\birm\b|iex|\bPC\b|\.exe/);
  });

  it.skipIf(!WIN)('runs the PowerShell installers on Windows', async () => {
    const ran: string[] = [];
    const run: ScriptRunner = async (c) => (ran.push(c), { code: 0, out: 'Installed' });
    const ins = new ProgramInstalls(path.join(tmp, 'd4w'), { run, find: async () => 'C:\\x.exe' });
    expect(await done(ins, 'grok')).toBeUndefined();
    expect(await done(ins, 'claude')).toBeUndefined();
    expect(ran).toEqual([GROK_SCRIPT_WIN, CLAUDE_SCRIPT_WIN]);
  });

  it.skipIf(WIN)('upgrades a legacy Grok CLI to the Unified channel, falling back to the unified installer on unknown channel', async () => {
    const ran: string[] = [];
    const run: ScriptRunner = async (c, _t, onLine) => (ran.push(c), onLine?.('Updating to unified 2.0.0…'), { code: 0, out: 'Updated' });
    const ins = new ProgramInstalls(path.join(tmp, 'd4-up'), { run, find: async () => '/Users/me/.grok/bin/grok' });
    await ins.install('grok', { upgrade: true, bin: '/Users/me/.grok/bin/grok' });
    expect(ran).toEqual(["'/Users/me/.grok/bin/grok' update --channel unified"]);
    expect(ins.state('grok')).toBeUndefined();

    const ran2: string[] = [];
    const run2: ScriptRunner = async (c) => {
      ran2.push(c);
      if (c.includes('--channel unified')) return { code: 1, out: 'Error: unknown channel "unified".' };
      return { code: 0, out: 'Installed unified' };
    };
    const ins2 = new ProgramInstalls(path.join(tmp, 'd4-up2'), { run: run2, find: async () => '/Users/me/.grok/bin/grok' });
    await ins2.install('grok', { upgrade: true, bin: '/Users/me/.grok/bin/grok' });
    expect(ran2).toEqual(["'/Users/me/.grok/bin/grok' update --channel unified", GROK_SCRIPT]);
    expect(ins2.state('grok')).toBeUndefined();
  });

  it('fails when the script did but the program still isn’t found', async () => {
    const ins = new ProgramInstalls(path.join(tmp, 'd5'), { run: async () => ({ code: 0, out: '' }), find: async () => undefined });
    expect((await done(ins, 'grok'))?.error).toMatch(/can’t find grok/);
  });

  it('turns an installer’s failure into plain words', () => {
    expect(scriptError('curl: (6) Could not resolve host: x.ai', 6, 'x.ai')).toBe('Couldn’t reach x.ai. Check your internet connection.');
    expect(scriptError('curl: (22) The requested URL returned error: 404', 22, 'claude.ai')).toBe('claude.ai didn’t send the installer. Try again later.');
    expect(scriptError('Downloading…\n\x1b[31mError: unsupported platform darwin-ppc\x1b[0m\nbye\n', 1, 'x.ai')).toBe('Error: unsupported platform darwin-ppc');
    expect(scriptError('', 2, 'x.ai')).toBe('The installer stopped (exit code 2).');
  });

  it('says when it started and passes on the installer’s latest line while it runs', async () => {
    let go!: () => void;
    const run: ScriptRunner = (_c, _t, onLine) => new Promise((resolve) => ((onLine?.('Downloading Claude Code 3.1.0…'), (go = () => resolve({ code: 0, out: '' })))));
    const ins = new ProgramInstalls(path.join(tmp, 'd6'), { run, find: async () => '/x' });
    const before = Date.now();
    const p = ins.install('claude');
    await new Promise((r) => setTimeout(r, 10));
    const st = ins.state('claude')!;
    expect(st.state).toBe('installing');
    expect(st.since).toBeGreaterThanOrEqual(before);
    expect(st.note).toBe('Downloading Claude Code 3.1.0…');
    // A script doesn't know how far it is: no percent.
    expect(st.progress).toBeUndefined();
    go();
    await p;
    expect(ins.state('claude')).toBeUndefined();
  });

  it('reads an installer’s line the way a person would', () => {
    expect(installerLine('\x1b[32mInstalling Claude Code…\x1b[0m\n')).toBe('Installing Claude Code…');
    // The last line that says something; spinner frames and bare progress marks say nothing.
    expect(installerLine('Setting up\r\n⠋\r\n')).toBe('Setting up');
    expect(installerLine('#=#=#   \r###   \r')).toBe('');
    expect(installerLine('x'.repeat(400)).length).toBe(120);
  });

  it.skipIf(WIN)('passes a real script’s lines on as it prints them', async () => {
    const lines: string[] = [];
    const r = await runScript('echo one; sleep 0.2; echo two >&2', 5000, (l) => lines.push(l));
    expect(r.code).toBe(0);
    expect(lines).toEqual(['one', 'two']);
  });

  it.skipIf(WIN)('runs a real shell, so a failing download in the pipe counts as failing', async () => {
    expect(await runScript('echo hi | cat', 5000)).toEqual({ code: 0, out: 'hi\n' });
    expect((await runScript('false | cat', 5000)).code).not.toBe(0);
  });
});
