/**
 * A sandbox's live screen for your phone, through the relay (docs/relay-api.md, "Sandbox screens").
 *
 * The phone opens the noVNC page from the Mac with sealed GET /sbx/<ticket>/… requests (fileFor), and its
 * websocket rides sealed room messages (ScreenStreams):
 *
 *   phone -> Mac  {t:'sbx_open', sid, ticket, protocols?}   {t:'sbx_send', sid, data}   {t:'sbx_close', sid}
 *   Mac -> phone  {t:'sbx_opened', sid, protocol}           {t:'sbx_data', sid, data}   {t:'sbx_closed', sid, reason?}
 *
 * `data` is base64. What the screen sends is gathered for a moment (FLUSH_MS) before it goes, so a busy screen
 * makes at most ~40 room messages a second: the relay bills each message coming in.
 */
import http from 'node:http';
import WebSocket from 'ws';
import { cleanPage } from './sandbox-proxy.js';

/** What the screen needs from the sandboxes (Sandboxes in sandboxes.ts). */
export interface ScreenSource {
  viewTicket(id: string, who: string): Promise<{ ticket: string; password: string }>;
  checkTicket(ticket: string): { id: string; who: string } | null;
  target(id: string): Promise<{ port: number }>;
  healScreen(id: string): Promise<unknown>;
}

/** Who a ticket made for one of your devices belongs to. The Mac's own pane uses 'local'. */
export const deviceWho = (deviceId: string) => `device:${deviceId}`;

export const FLUSH_MS = 25;
/** Gathered screen data goes at once when it reaches this much (well under one room message once sealed). */
export const FLUSH_BYTES = 160 * 1024;
/** Screens one device may have open at once. */
const MAX_PER_DEVICE = 3;
/** The relay link is behind by this much: stop reading the screen until it catches up. */
const SLOW_BYTES = 2 * 1024 * 1024;

export interface ScreenFile {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/** One file of the noVNC page, for GET /sbx/<ticket>/<rest> from a device of yours. */
export async function fileFor(screens: ScreenSource, from: string, ticket: string, rest: string): Promise<ScreenFile> {
  const text = (status: number, s: string): ScreenFile => ({ status, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: Buffer.from(s) });
  const t = screens.checkTicket(ticket);
  if (!t || t.who !== deviceWho(from)) return text(403, 'Expired. Open the sandbox again.');
  let port: number;
  try {
    ({ port } = await screens.target(t.id));
  } catch (e) {
    return text(409, (e as Error).message || 'The sandbox is not running');
  }
  const page = /^\/vnc\.html(\?|$)/.test(rest);
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: rest || '/', headers: { 'accept-encoding': 'identity' }, timeout: 15_000 }, (r) => {
      const parts: Buffer[] = [];
      r.on('data', (c: Buffer) => parts.push(c));
      r.on('end', () => {
        const status = r.statusCode || 502;
        const raw = Buffer.concat(parts);
        const type = String(r.headers['content-type'] || 'application/octet-stream');
        resolve({ status, headers: { 'content-type': type }, body: page && status === 200 ? Buffer.from(cleanPage(raw.toString('utf8'))) : raw });
      });
      r.on('error', () => resolve(text(502, 'The sandbox did not answer. It may still be starting.')));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(text(502, 'The sandbox did not answer. It may still be starting.')));
  });
}

interface Stream {
  from: string;
  sid: string;
  ws: WebSocket;
  out: Buffer[];
  outBytes: number;
  timer: NodeJS.Timeout | null;
  slow: NodeJS.Timeout | null;
}

/** Screens your devices are watching, each one a websocket from here to the sandbox's screen server. */
export class ScreenStreams {
  private streams = new Map<string, Stream>();

  constructor(
    private screens: () => ScreenSource | null,
    /** Seals one message for a device and hands it to the room. */
    private sendTo: (to: string, msg: Record<string, unknown>) => void,
    /** How far behind the room link is, in bytes. */
    private behind: () => number = () => 0,
  ) {}

  get size() {
    return this.streams.size;
  }

  /** A sealed sbx_* message from one of your devices. */
  async handle(from: string, msg: { t?: string; sid?: unknown; ticket?: unknown; data?: unknown; protocols?: unknown }) {
    const sid = typeof msg.sid === 'string' && /^[\w-]{1,40}$/.test(msg.sid) ? msg.sid : null;
    if (!sid) return;
    const key = `${from}\n${sid}`;
    if (msg.t === 'sbx_send') {
      const s = this.streams.get(key);
      if (s && s.ws.readyState === WebSocket.OPEN && typeof msg.data === 'string') s.ws.send(Buffer.from(msg.data, 'base64'));
      return;
    }
    if (msg.t === 'sbx_close') return this.end(key);
    if (msg.t !== 'sbx_open') return;
    const closed = (reason: string) => this.sendTo(from, { t: 'sbx_closed', sid, reason });
    const screens = this.screens();
    const t = screens && typeof msg.ticket === 'string' ? screens.checkTicket(msg.ticket) : null;
    if (!screens || !t || t.who !== deviceWho(from)) return closed('Expired. Open the sandbox again.');
    if (this.streams.has(key)) return;
    if ([...this.streams.values()].filter((s) => s.from === from).length >= MAX_PER_DEVICE) return closed('Too many screens open on this phone.');
    let port: number;
    try {
      ({ port } = await screens.target(t.id));
    } catch (e) {
      return closed((e as Error).message || 'The sandbox is not running');
    }
    // Each connection (noVNC reconnects on its own) brings back whatever part of the screen stopped.
    void screens.healScreen(t.id).catch(() => undefined);
    const protocols = Array.isArray(msg.protocols) ? msg.protocols.filter((p): p is string => typeof p === 'string' && /^[\w.-]{1,30}$/.test(p)).slice(0, 4) : [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/websockify`, protocols);
    const s: Stream = { from, sid, ws, out: [], outBytes: 0, timer: null, slow: null };
    this.streams.set(key, s);
    ws.on('open', () => this.sendTo(from, { t: 'sbx_opened', sid, protocol: ws.protocol }));
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      const b = isBinary ? data : Buffer.from(String(data));
      s.out.push(b);
      s.outBytes += b.length;
      if (s.outBytes >= FLUSH_BYTES) this.flush(s);
      else if (!s.timer) s.timer = setTimeout(() => this.flush(s), FLUSH_MS);
    });
    ws.on('error', () => undefined);
    ws.on('close', () => {
      if (this.streams.get(key) !== s) return;
      this.flush(s);
      this.drop(key, s);
      closed('The screen closed.');
    });
  }

  private flush(s: Stream) {
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    if (!s.outBytes) return;
    const data = Buffer.concat(s.out).toString('base64');
    s.out = [];
    s.outBytes = 0;
    this.sendTo(s.from, { t: 'sbx_data', sid: s.sid, data });
    // The phone (or the internet) can't keep up: stop reading the screen for a moment, so nothing piles up here.
    if (this.behind() > SLOW_BYTES && !s.slow) {
      s.ws.pause();
      s.slow = setInterval(() => {
        if (this.behind() > SLOW_BYTES / 2 && s.ws.readyState === WebSocket.OPEN) return;
        if (s.slow) clearInterval(s.slow);
        s.slow = null;
        s.ws.resume();
      }, 50);
    }
  }

  private drop(key: string, s: Stream) {
    if (s.timer) clearTimeout(s.timer);
    if (s.slow) clearInterval(s.slow);
    s.timer = s.slow = null;
    this.streams.delete(key);
  }

  private end(key: string) {
    const s = this.streams.get(key);
    if (!s) return;
    this.drop(key, s);
    s.ws.close();
  }

  /** Closes the screens of devices that left the room (or every screen, when the room link dropped). */
  keepOnly(online: Set<string>) {
    for (const [key, s] of this.streams) if (!online.has(s.from)) this.end(key);
  }
}
