// One room per account. Its approved devices hold a WebSocket here, and the room passes their messages along.
// Messages are sealed end to end by the devices; the room reads only the envelope (to, id), never `data`.
//
// Device -> room:  {"t":"ping"}                                   answered {"t":"pong"} without waking the room
//                  {"t":"send","to":"<deviceId>|*","id":"…","data":"…"}
// Room -> device:  {"t":"hello","you":"<deviceId>","online":[…]}  right after connecting
//                  {"t":"msg","from":"<deviceId>","id":"…","data":"…"}
//                  {"t":"offline","to":"<deviceId>","id":"…"}      the device you sent to isn't connected
//                  {"t":"presence","online":[…]}                  someone connected or left
//                  {"t":"devices"}                                 the device list changed: fetch GET /v1/me
//                  {"t":"error","code":"…"}
// Close codes: 4001 removed from the account (or the account was deleted), 4002 the same device connected again elsewhere.

import { DurableObject } from 'cloudflare:workers';
import type { Env } from './util';

/** Largest message a device may send, in characters. Bigger things (files) are sent in parts by the apps. */
export const MAX_MESSAGE = 512 * 1024;

interface Tag {
  deviceId: string;
  /** mac, iphone or computer, as the worker read it from the device's row. */
  kind?: string;
}

/** The socket tag every Mac's connection carries, so webhook deliveries find the Macs. Device ids hold no colon. */
const MAC_TAG = 'kind:mac';

export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keep-alive pings are answered by Cloudflare itself, so a quiet room stays asleep and isn't billed for time.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/connect') return this.accept(req);
    if (url.pathname === '/notify' && req.method === 'POST') {
      const kick = url.searchParams.get('kick');
      if (kick) for (const ws of kick === '*' ? this.ctx.getWebSockets() : this.ctx.getWebSockets(kick)) ws.close(4001, 'removed');
      const event = url.searchParams.get('event');
      this.broadcast({ t: event === 'github_app' ? 'github_app' : 'devices' });
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/pr-nudge' && req.method === 'POST') {
      const body = (await req.json().catch(() => null)) as {
        id?: string;
        coalesceKey?: string;
        byDevice?: Record<string, { epk: string; sealed: string }>;
        at?: number;
      } | null;
      if (!body?.id || !body.coalesceKey || !body.byDevice) return new Response('bad request', { status: 400 });
      const at = typeof body.at === 'number' ? body.at : Date.now();
      const remaining: Record<string, { epk: string; sealed: string }> = { ...body.byDevice };
      let delivered = false;
      for (const [deviceId, box] of Object.entries(body.byDevice)) {
        const sockets = this.ctx.getWebSockets(deviceId).filter((ws) => this.isOpen(ws));
        if (!sockets.length) continue;
        const out = JSON.stringify({ t: 'pr_nudge', id: body.id, epk: box.epk, sealed: box.sealed, at });
        for (const ws of sockets) ws.send(out);
        delete remaining[deviceId];
        delivered = true;
      }
      // Queue only for offline Mac(s), coalesced by hashed repo#pr key so sleeping Macs don't accumulate spam.
      if (Object.keys(remaining).length) {
        const stored = (await this.ctx.storage.get<Record<string, { id: string; byDevice: Record<string, { epk: string; sealed: string }>; at: number }>>('pending_pr_nudges')) || {};
        stored[body.coalesceKey] = { id: body.id, byDevice: remaining, at };
        // Keep the 40 newest coalesced entries (drop entries older than 24h).
        const cutoff = Date.now() - 24 * 60 * 60 * 1000;
        const kept = Object.entries(stored)
          .filter(([, v]) => v.at >= cutoff)
          .sort((a, b) => a[1].at - b[1].at)
          .slice(-40);
        await this.ctx.storage.put('pending_pr_nudges', Object.fromEntries(kept));
      }
      return new Response(null, { status: 204, headers: { 'x-delivered': delivered ? '1' : '0' } });
    }
    if (url.pathname === '/hook' && req.method === 'POST') {
      const payload = (await req.json().catch(() => null)) as Record<string, unknown> | null;
      if (!payload) return new Response('bad request', { status: 400 });
      const msg = { t: 'hook', ...payload };
      // Only a Mac runs routines. A phone or a remote computer would drop the delivery, so it never counts as one.
      const open = this.ctx.getWebSockets(MAC_TAG).filter((ws) => this.isOpen(ws));
      if (open.length) {
        const out = JSON.stringify(msg);
        for (const ws of open) ws.send(out);
        return new Response(null, { status: 204, headers: { 'x-delivered': '1' } });
      }
      // Mac is asleep/offline: queue up to 25 recent webhook deliveries in DO storage until a Mac connects.
      const prev = ((await this.ctx.storage.get<unknown[]>('pending_hooks')) || []).slice(-24);
      prev.push(msg);
      await this.ctx.storage.put('pending_hooks', prev);
      return new Response(null, { status: 204, headers: { 'x-delivered': '0' } });
    }
    return new Response('not found', { status: 404 });
  }

  private async accept(req: Request): Promise<Response> {
    const deviceId = req.headers.get('x-device-id');
    if (req.headers.get('upgrade') !== 'websocket' || !deviceId) return new Response('expected a websocket', { status: 426 });
    for (const old of this.ctx.getWebSockets(deviceId)) old.close(4002, 'replaced');
    const kind = req.headers.get('x-device-kind') || undefined;
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, kind === 'mac' ? [deviceId, MAC_TAG] : [deviceId]);
    server.serializeAttachment({ deviceId, kind } satisfies Tag);
    const online = this.online();
    server.send(JSON.stringify({ t: 'hello', you: deviceId, online }));
    this.broadcast({ t: 'presence', online }, server);
    // Flush any webhook deliveries queued while no Mac was connected. Other devices leave them for the Mac.
    const queued = kind === 'mac' ? await this.ctx.storage.get<unknown[]>('pending_hooks') : undefined;
    if (queued?.length) {
      await this.ctx.storage.delete('pending_hooks');
      for (const q of queued) server.send(JSON.stringify(q));
    }
    // Flush any E2E-sealed PR nudges queued for this Mac while it slept.
    const nudges = await this.ctx.storage.get<Record<string, { id: string; byDevice: Record<string, { epk: string; sealed: string }>; at: number }>>('pending_pr_nudges');
    if (nudges) {
      let dirty = false;
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      for (const [k, entry] of Object.entries(nudges)) {
        if (entry.at < cutoff) {
          delete nudges[k];
          dirty = true;
          continue;
        }
        const box = entry.byDevice[deviceId];
        if (!box) continue;
        server.send(JSON.stringify({ t: 'pr_nudge', id: entry.id, epk: box.epk, sealed: box.sealed, at: entry.at }));
        delete entry.byDevice[deviceId];
        if (!Object.keys(entry.byDevice).length) delete nudges[k];
        dirty = true;
      }
      if (dirty) {
        if (Object.keys(nudges).length) await this.ctx.storage.put('pending_pr_nudges', nudges);
        else await this.ctx.storage.delete('pending_pr_nudges');
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string') return this.reply(ws, { t: 'error', code: 'text_only' });
    if (raw.length > MAX_MESSAGE) return this.reply(ws, { t: 'error', code: 'too_big' });
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(raw);
    } catch {
      return this.reply(ws, { t: 'error', code: 'bad_message' });
    }
    const from = (ws.deserializeAttachment() as Tag | null)?.deviceId;
    if (!from) return;
    if (m.t === 'ping') return this.reply(ws, { t: 'pong' });
    if (m.t !== 'send' || typeof m.to !== 'string' || typeof m.data !== 'string') {
      return this.reply(ws, { t: 'error', code: 'bad_message' });
    }
    const id = typeof m.id === 'string' && m.id.length <= 64 ? m.id : undefined;
    const out = JSON.stringify({ t: 'msg', from, id, data: m.data });
    if (m.to === '*') {
      for (const other of this.ctx.getWebSockets()) if (other !== ws && this.isOpen(other)) other.send(out);
      return;
    }
    const targets = this.ctx.getWebSockets(m.to).filter(s => this.isOpen(s));
    if (!targets.length || m.to === from) return this.reply(ws, { t: 'offline', to: m.to, id });
    for (const s of targets) s.send(out);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      // Already closed.
    }
    this.broadcast({ t: 'presence', online: this.online(ws) }, ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.broadcast({ t: 'presence', online: this.online(ws) }, ws);
  }

  private isOpen(ws: WebSocket): boolean {
    return ws.readyState === WebSocket.READY_STATE_OPEN;
  }

  private online(leaving?: WebSocket): string[] {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === leaving || !this.isOpen(ws)) continue;
      const tag = ws.deserializeAttachment() as Tag | null;
      if (tag) ids.add(tag.deviceId);
    }
    return [...ids].sort();
  }

  private reply(ws: WebSocket, m: unknown): void {
    if (this.isOpen(ws)) ws.send(JSON.stringify(m));
  }

  private broadcast(m: unknown, except?: WebSocket): void {
    const out = JSON.stringify(m);
    for (const ws of this.ctx.getWebSockets()) if (ws !== except && this.isOpen(ws)) ws.send(out);
  }
}
