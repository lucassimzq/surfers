import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { AppUpdateWatch, type RestartFacts, type ShellOp } from '../src/server/app-update';
import { Store } from '../src/server/store';
import { appUpdateMode, type AppUpdateMode, type AppUpdateState } from '../src/shared/types';
import { appOffered, updateCard } from '../src/shared/updates';

const offered = (u: AppUpdateState, appUpdates: AppUpdateMode) => appOffered(u, { appUpdates });
const card = (app: AppUpdateState, appUpdates: AppUpdateMode) => updateCard({ app, settings: { appUpdates }, now: 0, jobs: () => 0 });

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
  it('Download first: downloads straight away, then the card offers Restart', () => {
    const { w, sent } = setup();
    w.check();
    expect(sent).toEqual(['check']);
    w.report({ state: 'available', version: '0.2.0', current: '0.1.0' });
    expect(sent).toEqual(['check', 'download']);
    expect(offered(w.state, 'download')).toBe(false);
    w.report({ state: 'downloading', version: '0.2.0', progress: 0.5 });
    // A background download shows no card of its own.
    expect(card(w.state, 'download')).toBeUndefined();
    w.report({ state: 'ready', version: '0.2.0' });
    expect(offered(w.state, 'download')).toBe(true);
    expect(card(w.state, 'download')).toMatchObject({ kind: 'offer', title: 'Surfers 0.2.0 is ready', act: 'Restart now' });
    w.install();
    expect(sent.at(-1)).toBe('install');
  });

  it('Ask: shows the card and downloads nothing until Update', () => {
    const { w, sent } = setup('ask');
    w.check();
    w.report({ state: 'available', version: '0.2.0', current: '0.1.0' });
    expect(sent).toEqual(['check']);
    expect(offered(w.state, 'ask')).toBe(true);
    expect(card(w.state, 'ask')).toMatchObject({ kind: 'offer', title: 'Surfers 0.2.0 is out', act: 'Update' });
    w.install();
    expect(sent).toEqual(['check', 'download']);
    // Pressed Update: the download's progress shows on the card.
    w.report({ state: 'downloading', version: '0.2.0', progress: 0.4 });
    expect(card(w.state, 'ask')).toMatchObject({ kind: 'updating', progress: 40 });
    // And it goes on to the restart by itself.
    w.report({ state: 'ready', version: '0.2.0' });
    expect(sent).toEqual(['check', 'download', 'install']);
    expect(card(w.state, 'ask')).toMatchObject({ kind: 'updating', title: 'Restarting Surfers…' });
  });

  it('Auto: downloads, never shows a card, and says Updated once after the next launch', () => {
    const { store, w, sent } = setup('auto');
    w.report({ state: 'available', version: '0.2.0' });
    w.report({ state: 'ready', version: '0.2.0' });
    expect(sent).toEqual(['download']);
    expect(offered(w.state, 'auto')).toBe(false);
    expect(card(w.state, 'auto')).toBeUndefined();
    // Quit installed it; the next launch runs 0.2.0.
    const next = setup('auto', '0.2.0', store).w;
    expect(next.state.updated).toEqual({ from: '0.1.0', to: '0.2.0' });
    expect(next.state.state).toBeUndefined();
    next.seen();
    expect(next.state.updated?.seen).toBe(true);
    // And not again on the launch after.
    expect(setup('auto', '0.2.0', store).w.state.updated?.seen).toBe(true);
  });

  it('Later hides the card for that version only', () => {
    const { w } = setup('ask');
    w.report({ state: 'available', version: '0.2.0' });
    w.later('0.2.0');
    expect(offered(w.state, 'ask')).toBe(false);
    w.report({ state: 'available', version: '0.3.0' });
    expect(offered(w.state, 'ask')).toBe(true);
  });

  it('keeps background errors off the card, but shows them once you asked', () => {
    const { w } = setup();
    w.report({ state: 'available', version: '0.2.0', current: '0.1.0' });
    w.report({ state: 'error', error: 'offline' });
    expect(card(w.state, 'download')).toBeUndefined();
    w.install();
    w.report({ state: 'error', error: 'offline' });
    expect(card(w.state, 'download')).toMatchObject({ kind: 'failed', note: 'offline You’re still on 0.1.0.', act: 'Try again' });
  });

  it('switching from Ask fetches an update that was waiting', () => {
    const { store, w, sent } = setup('ask');
    w.report({ state: 'available', version: '0.2.0' });
    store.data.settings = { ...store.data.settings, appUpdates: 'download' };
    w.modeChanged();
    expect(sent).toEqual(['download']);
  });
});

describe('Restart now', () => {
  const ready = (mode?: AppUpdateMode, facts?: RestartFacts) => {
    const store = new Store(tmp());
    if (mode) store.data.settings = { ...store.data.settings, appUpdates: mode };
    const sent: ShellOp['op'][] = [];
    const time = { now: 1_000_000 };
    const w = new AppUpdateWatch(store, (op) => sent.push(op.op), '0.1.0', () => time.now, facts);
    w.report({ state: 'available', version: '0.2.0', current: '0.1.0' });
    w.report({ state: 'ready', version: '0.2.0' });
    sent.length = 0;
    return { store, w, sent, time };
  };

  it('is on the card in Auto too, once you asked for the update yourself', () => {
    const { w } = ready('auto');
    expect(card(w.state, 'auto')).toBeUndefined();
    w.check(true);
    expect(card(w.state, 'auto')).toMatchObject({ act: 'Restart now', later: true });
    w.later();
    expect(card(w.state, 'auto')).toBeUndefined();
  });

  it('says at once that it restarts, and runs once however often it is pressed', () => {
    const { w, sent } = ready();
    w.install();
    expect(w.state.state).toBe('installing');
    w.install();
    w.install(true);
    // A late answer to a check doesn't bring the button back.
    w.report({ state: 'ready', version: '0.2.0' });
    expect(w.state.state).toBe('installing');
    expect(sent).toEqual(['install']);
  });

  it('goes straight ahead with work going on where that lives through it', () => {
    const { w, sent } = ready(undefined, { stops: false, jobs: () => 2 });
    w.install();
    expect(sent).toEqual(['install']);
  });

  it('asks where it would stop the work, and a double press only picks waiting', () => {
    let cut = 0;
    const { w, sent } = ready(undefined, { stops: true, jobs: () => 2, cut: () => void cut++ });
    w.install();
    expect(sent).toEqual([]);
    expect(card(w.state, 'download')).toMatchObject({ kind: 'ask', title: '2 jobs are working', act: 'When done', alt: 'Restart anyway' });
    expect(card(w.state, 'download')?.tone).toBeUndefined();
    w.install();
    expect(card(w.state, 'download')).toMatchObject({ kind: 'waiting', sub: 'When 2 jobs finish, so nothing is cut off.', close: 'Cancel' });
    w.cancel();
    expect(card(w.state, 'download')).toMatchObject({ kind: 'offer', act: 'Restart now' });
    w.install();
    w.install(true);
    expect(sent).toEqual(['install']);
    expect(cut).toBe(1);
  });

  it('waits until the work is really over, not between two turns', () => {
    vi.useFakeTimers();
    try {
      let jobs = 1;
      const { w, sent } = ready(undefined, { stops: true, jobs: () => jobs });
      w.install();
      w.install();
      expect(w.waiting).toBe(true);
      jobs = 0;
      w.worked();
      jobs = 1;
      vi.advanceTimersByTime(5000);
      expect(sent).toEqual([]);
      jobs = 0;
      w.worked();
      vi.advanceTimersByTime(5000);
      expect(sent).toEqual(['install']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts the plain button back when the work ends before you choose', () => {
    let jobs = 1;
    const { w } = ready(undefined, { stops: true, jobs: () => jobs });
    w.install();
    jobs = 0;
    w.worked();
    expect(w.state.hold).toBeUndefined();
    expect(card(w.state, 'download')).toMatchObject({ act: 'Restart now' });
  });

  it('says so when it did not go in, and Try again fetches it afresh', () => {
    const { w, sent } = ready();
    w.install();
    w.report({ state: 'error', error: 'There is no room on the disk.' });
    expect(card(w.state, 'download')).toMatchObject({ kind: 'failed', title: 'Couldn’t update Surfers', note: 'There is no room on the disk. You’re still on 0.1.0.', act: 'Try again' });
    w.install();
    w.report({ state: 'ready', version: '0.2.0' });
    expect(sent).toEqual(['install', 'download', 'install']);
  });

  it('says so when the app opens again on the old version, also if you never asked', () => {
    const { w } = setup('auto');
    w.report({ state: 'error', opened: true, version: '0.2.0', current: '0.1.0', error: 'The installer didn’t finish.' });
    expect(card(w.state, 'auto')).toMatchObject({ kind: 'failed', act: 'Try again' });
  });

  it('is over when the new version opens onto the server that kept running', () => {
    const { w } = ready();
    w.install();
    w.report({ state: 'none', opened: true, current: '0.2.0' });
    expect(w.state).toMatchObject({ state: 'none', current: '0.2.0' });
    expect(card(w.state, 'download')).toBeUndefined();
    w.stop();
  });

  it('never restarts by itself later when nothing was out', () => {
    const { w, sent } = setup();
    w.install();
    w.report({ state: 'none', current: '0.1.0' });
    w.report({ state: 'available', version: '0.2.0' });
    w.report({ state: 'ready', version: '0.2.0' });
    expect(sent).not.toContain('install');
  });

  it('gives the button back when nobody answers', () => {
    const { w, time } = ready();
    w.install();
    time.now += 6 * 60_000;
    w.tick();
    expect(card(w.state, 'download')).toMatchObject({ kind: 'failed', act: 'Try again' });
  });
});

describe('outside the Mac app', () => {
  it('never checks and shows nothing', () => {
    const store = new Store(tmp());
    const w = new AppUpdateWatch(store, null, undefined);
    w.check();
    expect(w.state.shell).toBe(false);
    expect(card(w.state, 'download')).toBeUndefined();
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
