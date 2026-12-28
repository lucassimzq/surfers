import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { newKeyPair } from '../src/server/relay-crypto';
import { isHostTooOld } from '../src/server/remote-accounts';
import { resolveRemoteStatus } from '../src/shared/remote-status';
import { startFakeRelay } from './fake-relay.mjs';

async function waitFor<T>(fn: () => Promise<T | false | null | undefined>, timeoutMs = 5000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('waitFor timed out');
}

describe('remote desktop accounts (two computers)', () => {
  let root = '';
  let relay: Awaited<ReturnType<typeof startFakeRelay>>;
  let home: Awaited<ReturnType<typeof startApp>>;
  let work: Awaited<ReturnType<typeof startApp>>;
  let prevAppVersion: string | undefined;

  beforeEach(async () => {
    prevAppVersion = process.env.SURFERS_APP_VERSION;
    process.env.SURFERS_APP_VERSION = '0.2.0';
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-remote-acct-'));
    relay = await startFakeRelay();
    const homeDir = path.join(root, 'home');
    const workDir = path.join(root, 'work');
    home = await startApp({
      dataDir: homeDir,
      port: 0,
      token: 'home-tok',
      engine: new FakeEngine(),
      secrets: new FileSecrets(homeDir),
      relayUrl: relay.url,
      signInRequired: false,
      deferChores: true,
    });
    work = await startApp({
      dataDir: workDir,
      port: 0,
      token: 'work-tok',
      engine: new FakeEngine(),
      secrets: new FileSecrets(workDir),
      relayUrl: relay.url,
      signInRequired: false,
      deferChores: true,
    });
  });

  afterEach(async () => {
    if (prevAppVersion === undefined) delete process.env.SURFERS_APP_VERSION;
    else process.env.SURFERS_APP_VERSION = prevAppVersion;
    await work?.close();
    await home?.close();
    await relay?.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const callApp = async (app: { port: number; token: string }, method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, {
      method,
      headers: { 'x-surfers-token': app.token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, body: j };
  };

  it('lets a remote account ask to get in without the other device', async () => {
    relay.o.waits = true;
    await callApp(work, 'POST', '/api/remote-accounts/email/start', { email: 'lost@example.com' });
    const { body: acct } = await callApp(work, 'POST', '/api/remote-accounts/email/verify', { email: 'lost@example.com', code: '482916', label: 'Personal' });
    expect(acct.waiting.number).toMatch(/^\d\d$/);
    expect(acct.waiting.until).toBeUndefined();
    const asked = await callApp(work, 'POST', `/api/remote-accounts/${acct.id}/wait`);
    expect(asked.status).toBe(200);
    const dev = [...relay.devices.values()][0]!;
    expect(asked.body.waiting).toEqual({ number: acct.waiting.number, until: dev.waitUntil });
    expect((await callApp(work, 'POST', '/api/remote-accounts/ra_nope/wait')).status).toBe(404);
    // Its time came: the relay lets it in, and the app opens the account by itself.
    dev.waitUntil = Date.now();
    dev.state = 'approved';
    expect((await callApp(work, 'POST', `/api/remote-accounts/${acct.id}/reconnect`)).status).toBe(200);
    await waitFor(async () => (await callApp(work, 'GET', '/api/remote-accounts')).body.accounts[0]?.connected, 12_000);
  }, 20_000);

  it('signs Work PC into Personal via email OTP, proxies state & mutations E2E to Home PC with zero local data, handles offline and 1-click revoke', async () => {
    // 1. Home PC signs in to personal@example.com as a host ('mac') and creates a personal crew.
    await home.relayLink.emailStart('personal@example.com');
    await home.relayLink.emailVerify('482916');
    await waitFor(async () => home.relayLink.view().connected);
    const createdHome = await callApp(home, 'POST', '/api/projects', { name: 'Side Project' });
    expect(createdHome.status).toBe(200);

    // Toggle keepAwake on Home PC settings.
    const setRes = await callApp(home, 'PATCH', '/api/settings', { keepAwake: true });
    expect(setRes.status).toBe(200);
    expect(setRes.body.keepAwake).toBe(true);

    // 2. Work PC signs in to personal@example.com as a remote 'viewer' via email + 6-digit OTP.
    const startOtp = await callApp(work, 'POST', '/api/remote-accounts/email/start', { email: 'personal@example.com' });
    expect(startOtp.status).toBe(200);
    expect(startOtp.body.testCode).toBe('482916');

    const verifyOtp = await callApp(work, 'POST', '/api/remote-accounts/email/verify', {
      email: 'personal@example.com',
      code: '482916',
      label: 'Personal',
      muteNotifications: true,
    });
    expect(verifyOtp.status).toBe(200);
    const remoteId = verifyOtp.body.id as string;
    expect(remoteId).toMatch(/^ra_/);
    expect(verifyOtp.body.label).toBe('Personal');
    expect(verifyOtp.body.muteNotifications).toBe(true);

    // Wait until Work PC sees Home PC online over the Relay Room.
    const listView = await waitFor(async () => {
      const r = await callApp(work, 'GET', '/api/remote-accounts');
      const acct = r.body.accounts?.find((a: { id: string; host?: { online?: boolean } }) => a.id === remoteId);
      return acct?.host?.online ? acct : null;
    });
    expect(listView.host.online).toBe(true);

    // Home PC sees Work PC in Devices as kind 'viewer'.
    const homeDevices = await waitFor(async () => {
      const devs = home.relayLink.view().devices;
      return devs.find((d) => d.kind === 'viewer') || null;
    });
    expect(homeDevices.kind).toBe('viewer');
    expect(homeDevices.online).toBe(true);

    // 3. Work PC proxies GET /api/r/:id/state/window (deflated E2E) and sees Home PC's "Side Project".
    const proxiedState = await callApp(work, 'GET', `/api/r/${remoteId}/state/window`);
    expect(proxiedState.status).toBe(200);
    expect(proxiedState.body.state.projects.some((p: { name: string }) => p.name === 'Side Project')).toBe(true);

    // Work PC proxies POST /api/r/:id/projects — creates a crew on Home PC, NOT on Work PC.
    const proxiedCreate = await callApp(work, 'POST', `/api/r/${remoteId}/projects`, { name: 'Weekend App' });
    expect(proxiedCreate.status).toBe(200);
    expect(home.store.data.projects.some((p) => p.name === 'Weekend App')).toBe(true);
    expect(work.store.data.projects.some((p) => p.name === 'Weekend App')).toBe(false);

    // Verify ZERO personal project names or chats are saved on Work PC's disk.
    const workFiles = fs.readdirSync(path.join(root, 'work'));
    const savedRemoteMeta = fs.readFileSync(path.join(root, 'work', 'remote-accounts.json'), 'utf8');
    expect(savedRemoteMeta).not.toContain('Side Project');
    expect(savedRemoteMeta).not.toContain('Weekend App');
    expect(workFiles).not.toContain('personal-state.json');

    // Secret / destructive local-only routes are refused by Home PC over the proxy (404).
    const secretAttempt = await callApp(work, 'POST', `/api/r/${remoteId}/delete-everything`, { confirm: 'delete' });
    expect(secretAttempt.status).toBe(404);

    // Update label and mute setting on Work PC.
    const patched = await callApp(work, 'PATCH', `/api/remote-accounts/${remoteId}`, { label: 'Home Personal', muteNotifications: false });
    expect(patched.status).toBe(200);
    expect(patched.body.label).toBe('Home Personal');
    expect(patched.body.muteNotifications).toBe(false);

    // 4. Home PC goes offline -> Work PC gets clean 503 offline response.
    home.relayLink.stop();
    await waitFor(async () => {
      const r = await callApp(work, 'GET', '/api/remote-accounts');
      return r.body.accounts?.[0]?.host?.online === false;
    });
    const offlineState = await callApp(work, 'GET', `/api/r/${remoteId}/state/window`);
    expect(offlineState.status).toBe(503);
    expect(offlineState.body.offline).toBe(true);

    // 5. Home PC comes back and revokes Work PC in 1 click -> Work PC forgets the remote account immediately.
    await home.relayLink.start();
    await waitFor(async () => home.relayLink.view().connected);
    await home.relayLink.removeDevice(homeDevices.id);

    await waitFor(async () => {
      const r = await callApp(work, 'GET', '/api/remote-accounts');
      return Array.isArray(r.body.accounts) && r.body.accounts.length === 0;
    });
    const afterRevoke = await callApp(work, 'GET', `/api/r/${remoteId}/state/window`);
    expect(afterRevoke.status).toBe(404);
  });

  /** Home signed in as the host, Work joined as a viewer and sees it online. */
  const join = async () => {
    await home.relayLink.emailStart('personal@example.com');
    await home.relayLink.emailVerify('482916');
    await waitFor(async () => home.relayLink.view().connected);
    await callApp(work, 'POST', '/api/remote-accounts/email/start', { email: 'personal@example.com' });
    const joined = await callApp(work, 'POST', '/api/remote-accounts/email/verify', { email: 'personal@example.com', code: '482916' });
    const id = joined.body.id as string;
    await waitFor(async () => {
      const r = await callApp(work, 'GET', '/api/remote-accounts');
      return r.body.accounts?.find((a: { id: string; host?: { online?: boolean } }) => a.id === id)?.host?.online;
    });
    return id;
  };

  it('opens a file of the other computer by its address, without this computer’s token ever leaving it', async () => {
    const id = await join();
    const made = await callApp(home, 'POST', '/api/projects', { name: 'Side Project' });
    const up = await fetch(`http://127.0.0.1:${home.port}/api/projects/${made.body.id}/uploads`, {
      method: 'POST',
      headers: { 'x-surfers-token': home.token, 'x-surfers-name': 'notes.png', 'content-type': 'image/png' },
      body: Buffer.from('89504e470d0a1a0a', 'hex'),
    });
    const file = (await up.json()) as { id: string; name: string };
    const asked: string[] = [];
    const local = home.relayLink.local;
    home.relayLink.local = (method, p, headers, body) => (asked.push(p, JSON.stringify(headers)), local(method, p, headers, body));

    const r = await fetch(`http://127.0.0.1:${work.port}/api/r/${id}/projects/${made.body.id}/files/${file.id}/${file.name}?v=2&t=${work.token}`);
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer()).toString('hex')).toBe('89504e470d0a1a0a');
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(asked[0]).toContain('v=2');
    expect(asked.join('\n')).not.toContain(work.token);
  });

  it('sets the safety headers itself, whatever the other computer answers', async () => {
    const id = await join();
    const answerWith = (headers: Record<string, string>, status = 200) => {
      home.relayLink.local = async () => ({ status, headers, body: Buffer.from('<p>hello</p>') });
    };
    const get = () => fetch(`http://127.0.0.1:${work.port}/api/r/${id}/tasks/t_1/files/raw?path=a&t=${work.token}`);

    answerWith({ 'content-type': 'text/html', 'set-cookie': 'a=b', 'access-control-allow-origin': '*', 'content-security-policy': 'default-src *' });
    let r = await get();
    expect(r.headers.get('content-type')).toBe('application/octet-stream');
    expect(r.headers.get('content-disposition')).toMatch(/^attachment/);
    expect(r.headers.get('set-cookie')).toBeNull();
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    expect(r.headers.get('cache-control')).toBe('no-store');

    // A picture that is also a document keeps its type, locked down like this computer's own files.
    answerWith({ 'content-type': 'image/svg+xml', 'content-disposition': 'inline' });
    r = await get();
    expect(r.headers.get('content-type')).toBe('image/svg+xml');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");

    // A status or header Node can't send is an error for this one request, not a crash.
    answerWith({ 'content-type': 'image/png', 'content-disposition': 'inline\r\nx-evil: 1' }, 99);
    r = await get();
    expect(r.status).toBe(502);
    expect(r.headers.get('x-evil')).toBeNull();
    expect((await callApp(work, 'GET', '/api/remote-accounts')).status).toBe(200);
  });

  it('cuts a removed device off at once, even when the device list can’t be read again', async () => {
    await join();
    const viewer = await waitFor(async () => home.relayLink.view().devices.find((d) => d.kind === 'viewer'));
    const link = home.relayLink as unknown as { refreshDevices: () => Promise<void>; keyFor: (id: string) => Promise<Buffer | null> };
    expect(await link.keyFor(viewer.id)).not.toBeNull();
    link.refreshDevices = async () => undefined;
    await home.relayLink.removeDevice(viewer.id);
    expect(home.relayLink.view().devices.some((d) => d.id === viewer.id)).toBe(false);
    expect(await link.keyFor(viewer.id)).toBeNull();
  });

  it('goes on using the key the other computer was first seen with', async () => {
    const id = await join();
    const ask = async () => (await callApp(work, 'GET', `/api/r/${id}/state`)).status;
    expect(await ask()).toBe(200);
    const host = [...relay.devices.values()].find((d) => d.kind === 'mac')!;
    const own = host.publicKey;
    host.publicKey = newKeyPair().publicKey;
    const link = work.remoteAccounts.get(id) as unknown as { refreshDevices(): Promise<void>; devices: { id: string; publicKey: string }[] };
    await link.refreshDevices();
    expect(link.devices.find((d) => d.id === host.id)!.publicKey).toBe(own);
    expect(await ask()).toBe(200);
  });

  it('passes an event on as one event, even with line breaks in it', async () => {
    const id = await join();
    const ctl = new AbortController();
    const r = await fetch(`http://127.0.0.1:${work.port}/api/r/${id}/events?t=${work.token}`, { signal: ctl.signal });
    const reader = r.body!.getReader();
    let got = '';
    const reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        got += Buffer.from(value).toString('utf8');
      }
    })().catch(() => undefined);
    home.relayLink.event('changed\n\ndata: made-up');
    await waitFor(async () => got.includes('made-up'));
    ctl.abort();
    await reading;
    expect(got).toContain('data: changed data: made-up\n\n');
    expect(got).not.toContain('\ndata: made-up');
  });

  /** The lines of this computer's own event stream. */
  const listen = async (app: { port: number; token: string }) => {
    const ctl = new AbortController();
    const r = await fetch(`http://127.0.0.1:${app.port}/api/events?t=${app.token}`, { signal: ctl.signal });
    const got: string[] = [];
    const reading = (async () => {
      for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) got.push(...Buffer.from(chunk).toString('utf8').split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)));
    })().catch(() => undefined);
    return { got, stop: () => (ctl.abort(), reading) };
  };

  it('tells a window that isn’t in an account that something changed there, not what, and not for every change', async () => {
    const id = await join();
    const work1 = await listen(work);
    // A window that opens hears of every account once: it may have missed something.
    await waitFor(async () => work1.got.includes('remote-changed ' + id));
    await new Promise((r) => setTimeout(r, 1300));
    work1.got.length = 0;
    for (let i = 0; i < 10; i++) await callApp(home, 'POST', '/api/projects', { name: 'Secret plan ' + i });
    await waitFor(async () => work1.got.includes('remote-changed ' + id));
    await new Promise((r) => setTimeout(r, 1300));
    const news = work1.got.filter((l) => l.startsWith('remote-changed'));
    expect(news.length).toBeLessThanOrEqual(3);
    expect(news.every((l) => l === 'remote-changed ' + id)).toBe(true);
    expect(work1.got.join('\n')).not.toContain('Secret plan');
    await work1.stop();
  });

  it('sends a small first copy to another computer, and everything after it', async () => {
    const id = await join();
    const { body: p } = await callApp(home, 'POST', '/api/projects', { name: 'Side Project' });
    const few = await callApp(work, 'GET', `/api/r/${id}/state/window?recent=60&first=1`);
    expect(few.body.partial).toBeUndefined();
    expect(few.body.cursor).toBeTruthy();
    for (let i = 0; i < 500; i++) home.store.data.messages.push({ id: 'x' + i, projectId: p.id, role: 'assistant', text: 'message ' + i, at: Date.now() });
    home.store.changed();
    const first = await callApp(work, 'GET', `/api/r/${id}/state/window?recent=60&first=1`);
    expect(first.body).toMatchObject({ full: true, partial: true, cursor: '' });
    expect(first.body.state.messages.map((m: { id: string }) => m.id)).toEqual(Array.from({ length: 30 }, (_, i) => 'x' + (470 + i)));
    const all = await callApp(work, 'GET', `/api/r/${id}/state/window`);
    expect(all.body.state.messages.length).toBeGreaterThanOrEqual(500);
  });

  it('marks a remote account live only after the host actually answers, flags pre-0.2.0 hosts, and cancels hung proxies on abort', async () => {
    expect(isHostTooOld('0.1.9')).toBe(true);
    expect(isHostTooOld('0.0.1')).toBe(true);
    expect(isHostTooOld('0.2.0')).toBe(false);
    expect(isHostTooOld('0.2.1')).toBe(false);
    expect(isHostTooOld(null)).toBe(false);
    expect(isHostTooOld('dev')).toBe(false);

    const id = await join();

    // Before any proxied request succeeds, host is online but NOT yet live.
    const before = (await callApp(work, 'GET', '/api/remote-accounts')).body.accounts[0];
    expect(before.host.online).toBe(true);
    expect(before.live).toBe(false);

    // Once a proxied request succeeds, live becomes true.
    const state = await callApp(work, 'GET', `/api/r/${id}/state/window`);
    expect(state.status).toBe(200);
    const after = (await callApp(work, 'GET', '/api/remote-accounts')).body.accounts[0];
    expect(after.live).toBe(true);

    // If the host reports an older version (< 0.2.0), proxy fails immediately with tooOld instead of hanging.
    const homeDev = [...relay.devices.values()].find((d) => d.kind === 'mac')!;
    homeDev.appVersion = '0.1.9';
    await callApp(work, 'POST', `/api/remote-accounts/${id}/reconnect`);
    await waitFor(async () => (await callApp(work, 'GET', '/api/remote-accounts')).body.accounts[0]?.host?.tooOld === true);
    const tooOldRes = await callApp(work, 'GET', `/api/r/${id}/state/window`);
    expect(tooOldRes.status).toBe(503);
    expect(tooOldRes.body.tooOld).toBe(true);

    // Restore modern version, then simulate an unresponsive host (silently drops requests, like an older dev build).
    homeDev.appVersion = null;
    await callApp(work, 'POST', `/api/remote-accounts/${id}/reconnect`);
    await waitFor(async () => {
      const a = (await callApp(work, 'GET', '/api/remote-accounts')).body.accounts[0];
      return a?.host?.online && !a?.host?.tooOld;
    });
    const prevLocal = home.relayLink.local;
    home.relayLink.local = () => new Promise(() => undefined); // never answers

    // Client disconnecting (aborting fetch, e.g. switching back to Work) cancels the proxy cleanly right away.
    const ac = new AbortController();
    const startMs = Date.now();
    const abortedReq = fetch(`http://127.0.0.1:${work.port}/api/r/${id}/state/window`, {
      headers: { 'x-surfers-token': work.token },
      signal: ac.signal,
    }).catch(() => 'aborted');
    setTimeout(() => ac.abort(), 80);
    expect(await abortedReq).toBe('aborted');
    expect(Date.now() - startMs).toBeLessThan(2000);

    // Direct proxy timeout returns 504 with timeout + maybeOldVersion.
    const link = work.remoteAccounts.get(id)!;
    const timedOut = await link.proxy('GET', '/api/state/window', {}, null, 200);
    expect(timedOut.status).toBe(504);
    const timedBody = JSON.parse(timedOut.body.toString('utf8'));
    expect(timedBody.timeout).toBe(true);
    expect(timedBody.maybeOldVersion).toBe(true);

    home.relayLink.local = prevLocal;
  });

  it('resolves all seven remote account UI states unambiguously', () => {
    const base = {
      id: 'ra_1',
      label: 'Personal',
      muteNotifications: true,
      connected: true,
      hosts: [{ id: 'h1', name: 'Home Mac', online: true, lastSeenAt: Date.now() }],
      host: { id: 'h1', name: 'Home Mac', online: true, lastSeenAt: Date.now() },
    };
    expect(resolveRemoteStatus({ ...base, waiting: { number: '42' } }, { hasSnap: false, offline: false, err: null })).toBe('waiting');
    expect(resolveRemoteStatus({ ...base, refused: 'denied' }, { hasSnap: false, offline: false, err: null })).toBe('refused');
    expect(resolveRemoteStatus({ ...base, host: { ...base.host, tooOld: true } }, { hasSnap: false, offline: false, err: null })).toBe('too_old');
    expect(resolveRemoteStatus({ ...base, host: { ...base.host, online: false } }, { hasSnap: false, offline: false, err: null })).toBe('offline');
    expect(resolveRemoteStatus(base, { hasSnap: false, offline: false, err: null })).toBe('loading');
    expect(resolveRemoteStatus(base, { hasSnap: false, offline: false, err: { message: 'Timed out', timeout: true } })).toBe('error');
    expect(resolveRemoteStatus(base, { hasSnap: true, offline: false, err: null })).toBe('live');
  });
});
