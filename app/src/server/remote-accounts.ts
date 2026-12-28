/**
 * Remote Surfers accounts signed in on this computer as a 'viewer' device (e.g. your Personal account on your Work PC).
 *
 * Nothing personal is stored on disk here except the account label, account id and Keychain credentials: every chat,
 * task, file, artifact, app, PR and AI turn runs on the remote host computer and is proxied end-to-end encrypted over
 * the Surfers Relay Room WebSocket.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import WebSocket from 'ws';
import type { RelayCounts, RemoteAccountSummary, RemoteAccountView, RemoteHostView } from '../shared/types.js';
import { type KeyPair, type KnownKeys, Parts, firstKeys, newKeyPair, open, seal, sharedKey, split } from './relay-crypto.js';
import { type LocalAnswer, RELAY_URL, macName, pairNumber, waitPoll } from './relay-link.js';
import { keepPulse } from './relay-pulse.js';
import type { Secrets } from './secrets.js';
import { HttpError } from './store.js';

const inflateRaw = promisify(zlib.inflateRaw);
const PASS_HEADERS = ['content-type', 'x-surfers-name', 'x-ao-name'];
/** The most an answer may unpack to. The other computer sends at most 25 MB; more than this is not a real answer. */
const MAX_UNPACKED = 64 * 1024 * 1024;

interface SavedRemoteAccount {
  id: string;
  label: string;
  muteNotifications: boolean;
  account?: { id: string; email: string | null; name: string | null };
  deviceId?: string;
  waiting?: boolean;
  pickedHostId?: string | null;
  /** The key each device of that account was first seen with (firstKeys). */
  known?: KnownKeys;
}

interface RelayDevice {
  id: string;
  name: string;
  kind: string;
  publicKey: string;
  createdAt: number;
  lastSeenAt: number | null;
  state?: string;
  model?: string | null;
  appVersion?: string | null;
  osVersion?: string | null;
}

interface SignedInResponse {
  status?: string;
  token?: string;
  account?: { id: string; email: string | null; name: string | null };
  device?: { id: string };
  message?: string;
}

const allowed = (d: RelayDevice) => !d.state || d.state === 'approved';

/** Remote desktop viewers ('viewer' kind) were added in 0.2.0; older hosts silently drop viewer requests. */
export function isHostTooOld(version?: string | null): boolean {
  if (!version) return false;
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(version.trim());
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major === 0 && minor < 2;
}

export function chooseHost(hosts: RemoteHostView[], pickedId?: string | null): RemoteHostView | null {
  if (pickedId) {
    const found = hosts.find((h) => h.id === pickedId);
    if (found) return found;
  }
  return (
    hosts.find((h) => h.online) ||
    [...hosts].sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0))[0] ||
    null
  );
}

/** The path as the other computer may see it: without `t`, which is this computer's own token (EventSource and <img> send it there). */
export function pathForHost(rawPath: string): string {
  const q = rawPath.indexOf('?');
  if (q < 0) return rawPath;
  const params = new URLSearchParams(rawPath.slice(q + 1));
  params.delete('t');
  const rest = params.toString();
  return rawPath.slice(0, q) + (rest ? '?' + rest : '');
}

/** What an answer may be shown as. Anything else only downloads, like this computer's own files. */
const SHOWN_TYPES = /^(application\/json|application\/pdf|text\/plain|image\/[\w.+-]+)$/;

/**
 * An answer from the other computer as this one serves it. The window that shows it also holds this computer's token,
 * so nothing here may run as a page: the other computer picks the bytes and, from a short list, the type; this
 * computer sets every other header. Never kept by the browser either: nothing of that account is saved here.
 */
export function answerFromHost(status: unknown, headers: Record<string, string> | undefined, body: Buffer): LocalAnswer {
  const fail = (error: string): LocalAnswer => ({ status: 502, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ error })) });
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status > 599) return fail('The other computer sent an answer this one can’t read.');
  const said = String(headers?.['content-type'] || '').split(';')[0].trim().toLowerCase();
  const shown = SHOWN_TYPES.test(said);
  const disposition = String(headers?.['content-disposition'] || '');
  const name = /filename\*=UTF-8''([\w.%!~*'()-]+)/.exec(disposition)?.[1];
  const inline = shown && !/^\s*attachment/i.test(disposition);
  return {
    status,
    headers: {
      'content-type': shown ? (said.startsWith('image/') || said === 'application/pdf' ? said : `${said}; charset=utf-8`) : 'application/octet-stream',
      ...(disposition || !shown ? { 'content-disposition': (inline ? 'inline' : 'attachment') + (name ? `; filename*=UTF-8''${name}` : '') } : {}),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      'cache-control': 'no-store',
    },
    body,
  };
}

class RemoteAccountLink {
  private token: string | undefined;
  private keys: KeyPair | undefined;
  private devices: RelayDevice[] = [];
  private online = new Set<string>();
  private connected = false;
  private ws: WebSocket | null = null;
  private retry: NodeJS.Timeout | null = null;
  /** Stops watching the connection (relay-pulse.ts). */
  private quiet: (() => void) | null = null;
  private waitTimer: NodeJS.Timeout | null = null;
  private backoff = 1000;
  private stopped = false;
  private problem = '';
  private waitNumber: string | null = null;
  /** It gets in by itself at this time if nobody says no (askToWait). */
  private waitUntil: number | null = null;
  private refused: 'denied' | 'expired' | null = null;
  private parts = new Parts();
  private keyCache = new Map<string, Buffer>();
  private pending = new Map<string, { hostId: string; resolve: (v: LocalAnswer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; cleanup?: () => void }>();
  private sseClients = new Set<http.ServerResponse>();
  private heartbeat: NodeJS.Timeout | null = null;
  private summary: RemoteAccountSummary | undefined;
  private lastHostOnline = false;
  /** Set once the selected host has actually answered a proxied request (proves it is live and supports viewer). */
  private lastAnswerAt: number | null = null;
  private lastAnswerHostId: string | null = null;

  constructor(
    public saved: SavedRemoteAccount,
    private base: string,
    private secrets: Secrets,
    private fetcher: typeof fetch,
    private counts: () => Promise<RelayCounts>,
    private excludeDeviceId: () => string | undefined,
    private onPersist: () => void,
    private onChange: () => void,
    private onRevoked: (id: string) => void,
    private onNews: (id: string) => void,
  ) {}

  private tokenKey(): `remote-relay-token-${string}` {
    return `remote-relay-token-${this.saved.id}`;
  }
  private keySecret(): `remote-relay-key-${string}` {
    return `remote-relay-key-${this.saved.id}`;
  }

  async start(): Promise<void> {
    this.stopped = false;
    const [token, key] = await Promise.all([this.secrets.get(this.tokenKey()), this.secrets.get(this.keySecret())]);
    const [publicKey, privateKey] = (key || '').split('.');
    if (!token || !publicKey || !privateKey || !this.saved.deviceId) {
      this.problem = 'Sign in again to reconnect.';
      this.onChange();
      return;
    }
    this.token = token;
    this.keys = { publicKey, privateKey };
    this.startHeartbeat();
    if (this.saved.waiting) {
      this.waitNumber = pairNumber(publicKey);
      this.pollApproval();
      return;
    }
    this.connect();
  }

  async setCredentials(token: string, keys: KeyPair, waiting: boolean): Promise<void> {
    this.token = token;
    this.keys = keys;
    this.refused = null;
    this.problem = '';
    this.saved.waiting = waiting || undefined;
    await Promise.all([
      this.secrets.set(this.tokenKey(), token),
      this.secrets.set(this.keySecret(), `${keys.publicKey}.${keys.privateKey}`),
    ]);
    this.onPersist();
    this.startHeartbeat();
    if (waiting) {
      this.waitNumber = pairNumber(keys.publicKey);
      this.onChange();
      this.pollApproval();
    } else {
      this.waitNumber = null;
      this.connect();
      this.onChange();
    }
  }

  stop(): void {
    this.stopped = true;
    this.hangUp(false);
    if (this.waitTimer) clearTimeout(this.waitTimer);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.waitTimer = this.heartbeat = null;
    for (const c of this.sseClients) {
      try {
        c.end();
      } catch {
        /* ignore */
      }
    }
    this.sseClients.clear();
  }

  async signOutAndForget(): Promise<void> {
    if (this.token) await this.call('POST', '/v1/signout').catch(() => undefined);
    await this.clearSecrets();
    this.stop();
  }

  async clearSecrets(): Promise<void> {
    await Promise.all([this.secrets.remove(this.tokenKey()), this.secrets.remove(this.keySecret())]).catch(() => undefined);
  }

  hosts(): RemoteHostView[] {
    const me = this.saved.deviceId;
    const localMe = this.excludeDeviceId();
    return this.devices
      .filter((d) => d.kind === 'mac' && allowed(d) && d.id !== me && d.id !== localMe)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((d) => ({
        id: d.id,
        name: d.name,
        online: this.connected && this.online.has(d.id),
        lastSeenAt: d.lastSeenAt,
        osVersion: d.osVersion ?? null,
        model: d.model ?? null,
        appVersion: d.appVersion ?? null,
        ...(isHostTooOld(d.appVersion) ? { tooOld: true } : {}),
      }));
  }

  selectedHost(): RemoteHostView | null {
    return chooseHost(this.hosts(), this.saved.pickedHostId);
  }

  resetLive(): void {
    this.lastAnswerAt = null;
    this.lastAnswerHostId = null;
  }

  view(): RemoteAccountView {
    const hosts = this.hosts();
    const host = chooseHost(hosts, this.saved.pickedHostId);
    const live = !!host?.online && !host.tooOld && this.lastAnswerAt !== null && this.lastAnswerHostId === host.id;
    return {
      id: this.saved.id,
      label: this.saved.label,
      muteNotifications: this.saved.muteNotifications,
      account: this.saved.account,
      deviceId: this.saved.deviceId,
      connected: this.connected,
      live,
      waiting: this.waitNumber ? { number: this.waitNumber, ...(this.waitUntil ? { until: this.waitUntil } : {}) } : undefined,
      refused: this.refused || undefined,
      problem: this.problem || undefined,
      hosts,
      host,
      summary: host?.online ? this.summary : undefined,
    };
  }

  reconnect(): void {
    this.problem = '';
    if (this.saved.waiting) {
      this.pollApproval();
    } else if (this.token) {
      this.connect();
    }
    this.onChange();
  }

  addEventClient(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const host = this.selectedHost();
    const ready = !!host?.online && !host.tooOld && !this.waitNumber && !this.refused;
    res.write(ready ? 'data: changed\n\n' : 'data: offline\n\n');
    this.sseClients.add(res);
    req.on('close', () => {
      this.sseClients.delete(res);
    });
  }

  private emitSse(line: string): void {
    // The windows showing this account hear every event; those that only keep a copy of it, that something changed.
    if (line === 'changed') this.onNews(this.saved.id);
    // One event is one line: a line break from the other computer must not start another event.
    const one = line.replace(/[\r\n]+/g, ' ');
    for (const c of this.sseClients) if (!c.writableEnded) c.write(`data: ${one}\n\n`);
  }

  private startHeartbeat(): void {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      for (const c of this.sseClients) if (!c.writableEnded) c.write(': ping\n\n');
    }, 20_000);
    this.heartbeat.unref();
  }

  /** Proxies one HTTP request E2E encrypted to the selected remote host computer. */
  async proxy(method: string, rawPath: string, headers: Record<string, string>, body: Buffer | null, timeoutMs = 15_000, signal?: AbortSignal): Promise<LocalAnswer> {
    if (signal?.aborted) {
      return {
        status: 499,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ error: 'Request cancelled.', aborted: true })),
      };
    }
    if (this.waitNumber) {
      return {
        status: 503,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ error: 'Waiting for another device to allow this computer.', waiting: true })),
      };
    }
    if (this.refused) {
      return {
        status: 503,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ error: 'Access was not allowed.', refused: this.refused })),
      };
    }
    const host = this.selectedHost();
    if (!this.connected || this.ws?.readyState !== WebSocket.OPEN || !host || !host.online || !this.saved.deviceId) {
      const name = host?.name || 'Your remote computer';
      return {
        status: 503,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ error: `${name} is offline.`, offline: true, host })),
      };
    }
    if (host.tooOld) {
      return {
        status: 503,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(
          JSON.stringify({
            error: `${host.name} is running Surfers ${host.appVersion}. Update it to 0.2.0 or later to connect remotely.`,
            tooOld: true,
            host,
          }),
        ),
      };
    }
    const key = await this.keyFor(host.id);
    if (!key) {
      return {
        status: 503,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ error: `${host.name} is not reachable right now.`, offline: true, host })),
      };
    }
    if (signal?.aborted) {
      return {
        status: 499,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ error: 'Request cancelled.', aborted: true })),
      };
    }
    const reqId = 'rv_' + crypto.randomBytes(10).toString('base64url');
    const pass: Record<string, string> = { 'accept-encoding': 'deflate' };
    for (const [k, v] of Object.entries(headers)) {
      if (PASS_HEADERS.includes(k.toLowerCase()) && typeof v === 'string') pass[k.toLowerCase()] = v;
    }
    const payload = {
      t: 'req',
      method,
      path: pathForHost(rawPath),
      headers: pass,
      body: body && body.length > 0 ? body.toString('base64') : null,
      ts: Date.now(),
    };
    const sealed = seal(key, payload, this.saved.deviceId, host.id, reqId);
    return new Promise<LocalAnswer>((resolve, reject) => {
      const onAbort = () => {
        const entry = this.pending.get(reqId);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(reqId);
        entry.cleanup?.();
        resolve({
          status: 499,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify({ error: 'Request cancelled.', aborted: true })),
        });
      };
      const cleanup = signal ? () => signal.removeEventListener('abort', onAbort) : undefined;
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        cleanup?.();
        resolve({
          status: 504,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(
            JSON.stringify({
              error: `${host.name} did not answer in time.`,
              timeout: true,
              maybeOldVersion: !host.appVersion || isHostTooOld(host.appVersion),
              host,
            }),
          ),
        });
      }, timeoutMs);
      this.pending.set(reqId, { hostId: host.id, resolve, reject, timer, cleanup });
      for (const part of split(sealed)) this.send({ t: 'send', to: host.id, id: reqId, data: part });
    });
  }

  private pollApproval(): void {
    if (this.waitTimer) clearTimeout(this.waitTimer);
    if (this.stopped || !this.token) return;
    this.waitTimer = setTimeout(async () => {
      if (this.stopped || !this.token) return;
      try {
        const me = (await this.call('GET', '/v1/me')) as { status?: string; account?: SavedRemoteAccount['account']; device?: { waitUntil?: number | null }; devices?: RelayDevice[] };
        if (this.stopped) return;
        const until = me.device?.waitUntil ?? null;
        if (until !== this.waitUntil) {
          this.waitUntil = until;
          this.onChange();
        }
        if (me.account) this.saved.account = me.account;
        if (me.status === 'approved') {
          this.saved.waiting = undefined;
          this.waitNumber = null;
          this.refused = null;
          if (me.devices) this.takeDevices(me.devices);
          this.onPersist();
          this.connect();
          this.onChange();
          return;
        }
        if (me.status === 'denied' || me.status === 'expired') {
          this.saved.waiting = undefined;
          this.waitNumber = null;
          this.refused = me.status;
          this.onPersist();
          this.onChange();
          return;
        }
      } catch {
        /* keep polling */
      }
      this.pollApproval();
    }, waitPoll(this.waitUntil));
  }

  /** "I don't have my other device": in after 24 hours if none of that account's devices says no. */
  async askToWait(): Promise<void> {
    if (!this.token || !this.waitNumber) throw new HttpError(400, 'This account isn’t waiting to be allowed.');
    const got = (await this.call('POST', '/v1/me/wait', {})) as { waitUntil?: number };
    if (this.waitNumber && got.waitUntil) this.waitUntil = got.waitUntil;
    this.onChange();
  }

  private async call(method: string, p: string, body?: unknown): Promise<unknown> {
    let r: Response;
    try {
      r = await this.fetcher(this.base + p, {
        method,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new HttpError(502, 'Can’t reach the sign-in server. Check your internet connection.');
    }
    if (r.status === 401 && this.token) {
      await this.handleRevoked();
      throw new HttpError(401, 'This computer was removed from the account.');
    }
    if (r.status === 204) return null;
    const out = (await r.json().catch(() => ({}))) as { message?: string; error?: string };
    if (!r.ok) throw new HttpError(r.status >= 500 ? 502 : r.status, out.message || `Relay error (${out.error || r.status})`);
    return out;
  }

  private async handleRevoked(): Promise<void> {
    const id = this.saved.id;
    this.token = undefined;
    this.keys = undefined;
    this.stop();
    await this.clearSecrets();
    this.onRevoked(id);
  }

  /** That account's list, with each device's key as this computer first saw it. */
  private takeDevices(listed: RelayDevice[]): void {
    const { devices, known } = firstKeys(listed, this.saved.known);
    this.devices = devices;
    this.saved.known = known;
  }

  private async refreshDevices(): Promise<void> {
    try {
      const me = (await this.call('GET', '/v1/me')) as { account?: SavedRemoteAccount['account']; devices?: RelayDevice[] };
      if (Array.isArray(me.devices)) this.takeDevices(me.devices);
      if (me.account) this.saved.account = me.account;
      this.onPersist();
      this.keyCache.clear();
      this.checkHostFlip();
      this.onChange();
    } catch {
      /* will retry on reconnect */
    }
  }

  private async reportMe(): Promise<void> {
    if (!this.token || !this.connected) return;
    const c = await this.counts().catch(() => null);
    if (!c) return;
    await this.call('PUT', '/v1/me', { appVersion: c.appVersion, osVersion: c.osVersion, model: c.model }).catch(() => undefined);
  }

  private checkHostFlip(): void {
    const host = this.selectedHost();
    const nowOnline = !!host?.online;
    if (!nowOnline || (host && this.lastAnswerHostId && this.lastAnswerHostId !== host.id)) {
      this.resetLive();
    }
    if (nowOnline !== this.lastHostOnline) {
      this.lastHostOnline = nowOnline;
      if (nowOnline) {
        this.emitSse('changed');
        this.emitSse('agents');
      } else {
        this.summary = undefined;
        this.emitSse('offline');
      }
    }
  }

  private async checkWaiting(): Promise<void> {
    if (this.stopped || !this.token || !this.keys) return;
    try {
      const me = (await this.call('GET', '/v1/me')) as { status?: string; account?: SavedRemoteAccount['account']; device?: { state?: string; waitUntil?: number | null } };
      if (this.stopped) return;
      if (me.account) this.saved.account = me.account;
      if (me.status === 'waiting_for_approval' || me.device?.state === 'waiting') {
        this.saved.waiting = true;
        this.waitNumber = pairNumber(this.keys.publicKey);
        this.waitUntil = me.device?.waitUntil ?? null;
        this.refused = null;
        this.hangUp(false);
        this.onPersist();
        this.onChange();
        this.pollApproval();
        return;
      }
      if (me.status === 'denied' || me.status === 'expired' || me.device?.state === 'denied') {
        this.saved.waiting = undefined;
        this.waitNumber = null;
        this.refused = me.status === 'expired' ? 'expired' : 'denied';
        this.hangUp(false);
        this.onPersist();
        this.onChange();
      }
    } catch {
      /* will retry */
    }
  }

  private connect(): void {
    if (!this.token || this.stopped || this.saved.waiting || this.waitNumber) return;
    this.hangUp(false);
    const url = this.base.replace(/^http/, 'ws') + '/v1/connect';
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${this.token}` }, handshakeTimeout: 15_000 });
    this.ws = ws;
    // After a sleep the connection from before is most likely gone, and so is the wait for the next try.
    this.quiet = keepPulse(ws, () => {
      this.backoff = 1000;
      this.connect();
    });
    ws.on('open', () => (this.backoff = 1000));
    ws.on('message', (raw) => void this.onMessage(String(raw)));
    ws.on('unexpected-response', (_req, res) => {
      if (res.statusCode === 401) void this.handleRevoked();
      else if (res.statusCode === 403) void this.checkWaiting();
    });
    ws.on('error', () => undefined);
    ws.on('close', (code) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.connected = false;
      this.resetLive();
      this.online.clear();
      this.failPending('Connection to remote account dropped.');
      this.checkHostFlip();
      this.onChange();
      if (code === 4001) return void this.handleRevoked();
      if (code === 4002) {
        this.quiet?.();
        this.problem = 'Connected from another copy of the app.';
        this.onChange();
        return;
      }
      if (this.token && !this.stopped && !this.saved.waiting && !this.waitNumber && !this.refused) {
        this.retry = setTimeout(() => this.connect(), this.backoff);
        this.backoff = Math.min(this.backoff * 2, 30_000);
      } else this.quiet?.();
    });
  }

  private hangUp(tell = true): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.quiet?.();
    this.quiet = null;
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    this.resetLive();
    this.failPending('Disconnected from remote account.');
    if (ws) ws.close(1000);
    if (tell) {
      this.checkHostFlip();
      this.onChange();
    }
  }

  private failPending(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.cleanup?.();
      p.resolve({ status: 503, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ error: reason, offline: true })) });
      this.pending.delete(id);
    }
  }

  private send(m: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private async keyFor(deviceId: string): Promise<Buffer | null> {
    if (!this.keys || deviceId === this.saved.deviceId) return null;
    const cached = this.keyCache.get(deviceId);
    if (cached) return cached;
    let d = this.devices.find((x) => x.id === deviceId && allowed(x));
    if (!d) {
      await this.refreshDevices();
      d = this.devices.find((x) => x.id === deviceId && allowed(x));
    }
    if (!d) return null;
    const k = sharedKey(this.keys, d.publicKey);
    this.keyCache.set(deviceId, k);
    return k;
  }

  private async onMessage(raw: string): Promise<void> {
    let m: { t?: string; online?: string[]; from?: string; to?: string; id?: string; data?: string };
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.t === 'hello' || m.t === 'presence') {
      this.online = new Set(m.online || []);
      if (m.t === 'hello') {
        this.connected = true;
        this.problem = '';
        await this.refreshDevices();
        void this.reportMe();
      } else {
        this.checkHostFlip();
        this.onChange();
      }
      return;
    }
    if (m.t === 'devices') return void this.refreshDevices();
    if (m.t === 'offline' && m.id) {
      const p = this.pending.get(m.id);
      if (p) {
        clearTimeout(p.timer);
        p.cleanup?.();
        this.pending.delete(m.id);
        const host = this.selectedHost();
        p.resolve({
          status: 503,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify({ error: `${host?.name || 'Remote computer'} is offline.`, offline: true, host })),
        });
      }
      return;
    }
    if (m.t === 'msg' && m.from && typeof m.data === 'string') return void this.onSealed(m.from, m.id || '', m.data);
  }

  private async onSealed(from: string, id: string, data: string): Promise<void> {
    const whole = this.parts.add(`${from}\n${id}`, data);
    if (whole === null) return;
    const me = this.saved.deviceId;
    if (!me) return;
    const key = await this.keyFor(from);
    if (!key) return;
    const msg = open(key, whole, from, me, id) as {
      t?: string;
      status?: number;
      headers?: Record<string, string>;
      body?: string;
      what?: string;
      ev?: unknown;
      working?: number;
      needs?: number;
      ready?: number;
      unread?: number;
    } | null;
    if (!msg) return;

    if (msg.t === 'res') {
      const p = this.pending.get(id);
      if (!p || p.hostId !== from) return;
      clearTimeout(p.timer);
      p.cleanup?.();
      this.pending.delete(id);
      if (this.selectedHost()?.id === from) {
        const wasLive = this.lastAnswerAt !== null && this.lastAnswerHostId === from;
        this.lastAnswerAt = Date.now();
        this.lastAnswerHostId = from;
        if (!wasLive) this.onChange();
      }
      let status: unknown = msg.status;
      let body: Buffer = typeof msg.body === 'string' ? Buffer.from(msg.body, 'base64') : Buffer.alloc(0);
      if (msg.headers?.['content-encoding'] === 'deflate') {
        try {
          body = Buffer.from(await inflateRaw(body, { maxOutputLength: MAX_UNPACKED }));
        } catch {
          status = undefined;
        }
      }
      p.resolve(answerFromHost(status, msg.headers, body));
      return;
    }

    // Only accept events/summaries from the currently selected host.
    const host = this.selectedHost();
    if (!host || host.id !== from) return;

    if (msg.t === 'event' && typeof msg.what === 'string') {
      this.emitSse(msg.what);
      return;
    }
    if (msg.t === 'live' && msg.ev && typeof msg.ev === 'object') {
      this.emitSse('live ' + JSON.stringify(msg.ev));
      return;
    }
    if (msg.t === 'summary') {
      this.summary = {
        working: Number(msg.working) || 0,
        needs: Number(msg.needs) || 0,
        ready: Number(msg.ready) || 0,
        unread: Number(msg.unread) || 0,
      };
      this.onChange();
    }
  }
}

export class RemoteAccounts {
  private links = new Map<string, RemoteAccountLink>();
  onChange = () => {};
  /** Something changed in this account's state, on its own computer. */
  onNews: (id: string) => void = () => {};
  counts: () => Promise<RelayCounts> = async () => ({});
  excludeDeviceId: () => string | undefined = () => undefined;

  constructor(
    private dataDir: string,
    private secrets: Secrets,
    private base = RELAY_URL,
    private fetcher: typeof fetch = fetch,
  ) {
    this.load();
  }

  private file(): string {
    return path.join(this.dataDir, 'remote-accounts.json');
  }

  private load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file(), 'utf8'));
      if (!Array.isArray(raw)) return;
      for (const item of raw as SavedRemoteAccount[]) {
        if (!item || typeof item.id !== 'string' || typeof item.label !== 'string') continue;
        this.links.set(item.id, this.makeLink(item));
      }
    } catch {
      /* none added yet */
    }
  }

  private save(): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const list = [...this.links.values()].map((l) => l.saved);
    fs.writeFileSync(this.file(), JSON.stringify(list, null, 2), { mode: 0o600 });
  }

  private makeLink(saved: SavedRemoteAccount): RemoteAccountLink {
    return new RemoteAccountLink(
      saved,
      this.base,
      this.secrets,
      this.fetcher,
      () => this.counts(),
      () => this.excludeDeviceId(),
      () => this.save(),
      () => this.onChange(),
      (id) => {
        this.links.delete(id);
        this.save();
        this.onChange();
      },
      (id) => this.onNews(id),
    );
  }

  async start(): Promise<void> {
    await Promise.all([...this.links.values()].map((l) => l.start()));
  }

  stop(): void {
    for (const l of this.links.values()) l.stop();
  }

  list(): RemoteAccountView[] {
    return [...this.links.values()].map((l) => l.view());
  }

  get(id: string): RemoteAccountLink | undefined {
    return this.links.get(id);
  }

  /** Step 1: send a 6-digit sign-in code to the remote account's email address. */
  async emailStart(address: string): Promise<{ sent: true; expiresAt?: number; testCode?: string }> {
    const email = address.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Type a full email address.');
    let r: Response;
    try {
      r = await this.fetcher(this.base + '/v1/auth/email/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new HttpError(502, 'Can’t reach the sign-in server. Check your internet connection.');
    }
    const out = (await r.json().catch(() => ({}))) as { expiresAt?: number; testCode?: string; message?: string; error?: string };
    if (!r.ok) throw new HttpError(r.status >= 500 ? 502 : r.status, out.message || `Could not send code (${out.error || r.status}).`);
    return {
      sent: true,
      ...(typeof out.expiresAt === 'number' ? { expiresAt: out.expiresAt } : {}),
      ...(typeof out.testCode === 'string' ? { testCode: out.testCode } : {}),
    };
  }

  /** Step 2: verify the 6-digit code and join that account as a remote 'viewer' device. */
  async emailVerify(opts: { email: string; code: string; label?: string; muteNotifications?: boolean }): Promise<RemoteAccountView> {
    const email = opts.email.trim().toLowerCase();
    const code = opts.code.replace(/\D/g, '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Type a full email address.');
    if (!/^\d{6}$/.test(code)) throw new HttpError(400, 'Enter the 6-digit code from your email.');
    const keys = newKeyPair();
    const c = await this.counts().catch((): RelayCounts => ({}));
    const device = {
      name: macName(),
      kind: 'viewer',
      publicKey: keys.publicKey,
      ...(c.model ? { model: c.model } : {}),
      ...(c.appVersion ? { appVersion: c.appVersion } : {}),
      ...(c.osVersion ? { osVersion: c.osVersion } : {}),
    };
    let r: Response;
    try {
      r = await this.fetcher(this.base + '/v1/auth/email/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, code, device }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new HttpError(502, 'Can’t reach the sign-in server. Check your internet connection.');
    }
    const out = (await r.json().catch(() => ({}))) as SignedInResponse & { error?: string };
    if (!r.ok) throw new HttpError(r.status >= 500 ? 502 : r.status, out.message || 'That code didn’t work. Try again.');
    if (!out.token || !out.device?.id) throw new HttpError(502, 'The sign-in server sent an incomplete answer.');

    const label = (opts.label || '').trim().slice(0, 32) || 'Personal';
    const muteNotifications = opts.muteNotifications !== false;
    const waiting = out.status === 'waiting_for_approval';

    // If this account was already connected on this computer, replace its device cleanly instead of duplicating.
    const existing = out.account?.id ? [...this.links.values()].find((l) => l.saved.account?.id === out.account!.id) : undefined;
    if (existing) {
      await existing.signOutAndForget();
      this.links.delete(existing.saved.id);
    }

    const id = 'ra_' + crypto.randomBytes(6).toString('hex');
    const saved: SavedRemoteAccount = {
      id,
      label,
      muteNotifications,
      account: out.account,
      deviceId: out.device.id,
      ...(waiting ? { waiting: true } : {}),
    };
    const link = this.makeLink(saved);
    this.links.set(id, link);
    this.save();
    await link.setCredentials(out.token, keys, waiting);
    return link.view();
  }

  update(id: string, patch: { label?: string; muteNotifications?: boolean; pickedHostId?: string | null }): RemoteAccountView {
    const link = this.links.get(id);
    if (!link) throw new HttpError(404, 'Remote account not found.');
    if (typeof patch.label === 'string') {
      const clean = patch.label.trim().slice(0, 32);
      if (!clean) throw new HttpError(400, 'Label cannot be empty.');
      link.saved.label = clean;
    }
    if (typeof patch.muteNotifications === 'boolean') link.saved.muteNotifications = patch.muteNotifications;
    if (patch.pickedHostId !== undefined && patch.pickedHostId !== link.saved.pickedHostId) {
      link.saved.pickedHostId = patch.pickedHostId;
      link.resetLive();
    }
    this.save();
    this.onChange();
    return link.view();
  }

  async askToWait(id: string): Promise<RemoteAccountView> {
    const link = this.links.get(id);
    if (!link) throw new HttpError(404, 'Remote account not found.');
    await link.askToWait();
    return link.view();
  }

  async remove(id: string): Promise<void> {
    const link = this.links.get(id);
    if (!link) throw new HttpError(404, 'Remote account not found.');
    this.links.delete(id);
    this.save();
    await link.signOutAndForget();
    this.onChange();
  }

  reconnect(id: string): RemoteAccountView {
    const link = this.links.get(id);
    if (!link) throw new HttpError(404, 'Remote account not found.');
    link.reconnect();
    return link.view();
  }
}
