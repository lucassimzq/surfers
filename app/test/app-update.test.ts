import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { AppUpdateWatch, type ShellOp } from '../src/server/app-update';
import { Store } from '../src/server/store';
import { appUpdateCard, appUpdateDot, appUpdateMode, type AppUpdateMode } from '../src/shared/types';

// Skipped on Windows for now: the update key lives in the Mac Keychain.
const WIN = process.platform === 'win32';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-appu-'));

function setup(mode?: AppUpdateMode, current = '0.1.0', store = new Store(tmp())) {
  if (mode) store.data.settings = { ...store.data.settings, appUpdates: mode };
  const sent: ShellOp['op'][] = [];
  const w = new AppUpdateWatch(store, (op) => sent.push(op.op), current);
  return { store, w, sent };
}

describe('the update choice', () => {
  it('is Download first unless set', () => {
    expect(appUpdateMode(undefined)).toBe('download');
    expect(appUpdateMode({ appUpdates: 'auto' })).toBe('auto');
    expect(appUpdateMode({ appUpdates: 'nonsense' as AppUpdateMode })).toBe('download');
  });
});

describe('what happens when a newer version is out', () => {
  it('Download first: downloads straight away, then the dot offers Restart now', () => {
    const { w, sent } = setup();
    w.check();
    expect(sent).toEqual(['check']);
    w.report({ state: 'available', version: '0.2.0', current: '0.1.0' });
    expect(sent).toEqual(['check', 'download']);
    expect(appUpdateDot(w.state, 'download')).toBe(false);
    w.report({ state: 'downloading', version: '0.2.0', progress: 0.5 });
    // A background download shows no card of its own.
    expect(appUpdateCard(w.state, 'download')).toBeNull();
    w.report({ state: 'ready', version: '0.2.0' });
    expect(appUpdateDot(w.state, 'download')).toBe(true);
    expect(appUpdateCard(w.state, 'download')).toEqual({ kind: 'ready', version: '0.2.0' });
    w.install();
    expect(sent.at(-1)).toBe('install');
  });

  it('Ask: shows the dot and downloads nothing until Update', () => {
    const { w, sent } = setup('ask');
    w.check();
    w.report({ state: 'available', version: '0.2.0', current: '0.1.0' });
    expect(sent).toEqual(['check']);
    expect(appUpdateDot(w.state, 'ask')).toBe(true);
    expect(appUpdateCard(w.state, 'ask')).toEqual({ kind: 'offer', version: '0.2.0', current: '0.1.0' });
    w.install();
    expect(sent).toEqual(['check', 'install']);
    // Pressed Update: the download's progress shows on the card.
    w.report({ state: 'downloading', version: '0.2.0', progress: 0.4 });
    expect(appUpdateCard(w.state, 'ask')).toEqual({ kind: 'downloading', version: '0.2.0', progress: 0.4 });
  });

  it('Auto: downloads, never shows a dot, and says Updated once after the next launch', () => {
    const { store, w, sent } = setup('auto');
    w.report({ state: 'available', version: '0.2.0' });
    w.report({ state: 'ready', version: '0.2.0' });
    expect(sent).toEqual(['download']);
    expect(appUpdateDot(w.state, 'auto')).toBe(false);
    expect(appUpdateCard(w.state, 'auto')).toBeNull();
    // Quit installed it; the next launch runs 0.2.0.
    const next = setup('auto', '0.2.0', store).w;
    expect(next.state.updated).toEqual({ from: '0.1.0', to: '0.2.0' });
    expect(next.state.state).toBeUndefined();
    next.seen();
    expect(next.state.updated?.seen).toBe(true);
    // And not again on the launch after.
    expect(setup('auto', '0.2.0', store).w.state.updated?.seen).toBe(true);
  });

  it('Later hides the dot for that version only', () => {
    const { w } = setup('ask');
    w.report({ state: 'available', version: '0.2.0' });
    w.later('0.2.0');
    expect(appUpdateDot(w.state, 'ask')).toBe(false);
    w.report({ state: 'available', version: '0.3.0' });
    expect(appUpdateDot(w.state, 'ask')).toBe(true);
  });

  it('keeps background errors off the card, but shows them once you asked', () => {
    const { w } = setup();
    w.report({ state: 'error', error: 'offline' });
    expect(appUpdateCard(w.state, 'download')).toBeNull();
    w.install();
    w.report({ state: 'error', error: 'offline' });
    expect(appUpdateCard(w.state, 'download')).toEqual({ kind: 'error', error: 'offline' });
  });

  it('switching from Ask fetches an update that was waiting', () => {
    const { store, w, sent } = setup('ask');
    w.report({ state: 'available', version: '0.2.0' });
    store.data.settings = { ...store.data.settings, appUpdates: 'download' };
    w.modeChanged();
    expect(sent).toEqual(['download']);
  });
});

describe('outside the Mac app', () => {
  it('never checks and shows nothing', () => {
    const store = new Store(tmp());
    const w = new AppUpdateWatch(store, null, undefined);
    w.check();
    expect(w.state.shell).toBe(false);
    expect(appUpdateCard(w.state, 'download')).toBeNull();
    expect(w.install()).toEqual({ ok: false });
  });
});

describe('the update key script', () => {
  const script = path.join(__dirname, '..', 'src-tauri', 'scripts', 'update-key.mjs');
  it.skipIf(WIN)('signs in the minisign format the updater checks, with the version in the trusted comment', async () => {
    // Load the script's signing with a throwaway key (no Keychain): run it as a module with a stub `security`.
    const dir = tmp();
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    const id = crypto.randomBytes(8);
    const raw = Buffer.from(JSON.stringify({ id: id.toString('hex'), pkcs8: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') })).toString('base64');
    fs.writeFileSync(path.join(dir, 'security'), `#!/bin/sh\necho '${raw}'\n`, { mode: 0o755 });
    const file = path.join(dir, 'Surfers.app.tar.gz');
    fs.writeFileSync(file, crypto.randomBytes(5000));
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
    const sig = Buffer.from(execFileSync(process.execPath, [script, 'sign', file, '0.2.0'], { env, encoding: 'utf8' }), 'base64').toString('utf8');
    const pub = Buffer.from(execFileSync(process.execPath, [script, 'pubkey'], { env, encoding: 'utf8' }).trim(), 'base64').toString('utf8');

    const [, sigLine, trustedLine, globalLine] = sig.split('\n');
    const sigBytes = Buffer.from(sigLine, 'base64');
    expect(sigBytes.subarray(0, 2).toString()).toBe('ED');
    expect(sigBytes.subarray(2, 10).equals(id)).toBe(true);
    const trusted = trustedLine.replace('trusted comment: ', '');
    expect(trusted.split('\t')).toContain('version:0.2.0');
    const pk = Buffer.from(pub.split('\n')[1], 'base64');
    expect(pk.subarray(0, 2).toString()).toBe('Ed');
    expect(pk.subarray(2, 10).equals(id)).toBe(true);
    const publicKey = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pk.subarray(10)]), format: 'der', type: 'spki' });
    const hash = crypto.createHash('blake2b512').update(fs.readFileSync(file)).digest();
    expect(crypto.verify(null, hash, publicKey, sigBytes.subarray(10))).toBe(true);
    expect(crypto.verify(null, Buffer.concat([sigBytes.subarray(10), Buffer.from(trusted)]), publicKey, Buffer.from(globalLine, 'base64'))).toBe(true);
  });
});
