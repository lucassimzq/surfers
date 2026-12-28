// A relay small enough to run inside a test: email sign-in with a test code, devices, and the room that passes sealed
// messages on. For tests of the computers on both ends; the real relay has its own tests (relay/, remote-accounts-e2e).
import crypto from 'node:crypto';
import http from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';

/** Minimal in-process relay supporting email OTP, /v1/me, /v1/devices/:id, /v1/signout, and Room WebSockets. */
export async function startFakeRelay() {
  const devices = new Map();
  const byToken = new Map();
  const codes = new Map();
  const sockets = new Map();
  const accountFor = (email) => 'acc_' + crypto.createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 12);
  const emails = new Map();
  // waits: new devices wait to be allowed. delay: how long a message takes, in ms. deaf: this device's messages get lost.
  const o = { waits: false, delay: 0, deaf: '' };

  const onlineFor = (accountId) =>
    [...sockets.keys()].filter((id) => devices.get(id)?.accountId === accountId && sockets.get(id)?.readyState === WebSocket.OPEN).sort();

  const broadcast = (accountId, msg, except) => {
    const raw = JSON.stringify(msg);
    for (const [id, ws] of sockets) {
      if (id !== except && devices.get(id)?.accountId === accountId && ws.readyState === WebSocket.OPEN) ws.send(raw);
    }
  };

  const readJson = (req) =>
    new Promise((resolve) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
        } catch {
          resolve({});
        }
      });
    });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const auth = () => {
      const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
      return m ? byToken.get(m[1]) || null : null;
    };
    if (url.pathname === '/' && req.method === 'GET') return json(200, { service: 'surfers-relay', signIn: ['email', 'test'] });
    if (url.pathname === '/v1/auth/email/start' && req.method === 'POST') {
      const b = await readJson(req);
      const email = String(b.email || '').trim().toLowerCase();
      const code = '482916';
      codes.set(email, code);
      return json(200, { sent: true, expiresAt: Date.now() + 600_000, testCode: code });
    }
    if (url.pathname === '/v1/auth/email/verify' && req.method === 'POST') {
      const b = await readJson(req);
      const email = String(b.email || '').trim().toLowerCase();
      const code = String(b.code || '');
      if (codes.get(email) !== code) return json(400, { error: 'wrong_code', message: 'That code isn’t right.' });
      codes.delete(email);
      const dev = b.device;
      const accountId = accountFor(email);
      emails.set(accountId, email);
      const id = 'dev_' + crypto.randomBytes(6).toString('hex');
      const tok = `${id}.${crypto.randomBytes(12).toString('base64url')}`;
      const row = {
        id,
        accountId,
        name: dev.name,
        kind: dev.kind,
        publicKey: dev.publicKey,
        token: tok,
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
        state: o.waits ? 'waiting' : 'approved',
        appVersion: dev.appVersion ?? null,
        osVersion: dev.osVersion ?? null,
        model: dev.model ?? null,
      };
      devices.set(id, row);
      byToken.set(tok, row);
      broadcast(accountId, { t: 'devices' }, id);
      return json(200, {
        status: o.waits ? 'waiting_for_approval' : 'signed_in',
        token: tok,
        account: { id: accountId, email, name: 'Personal' },
        device: { id, name: row.name, kind: row.kind, publicKey: row.publicKey },
      });
    }
    const me = auth();
    if (!me) return json(401, { error: 'signed_out' });
    if (url.pathname === '/v1/me/wait' && req.method === 'POST') return json(200, { waitUntil: (me.waitUntil ??= Date.now() + 86_400_000) });
    if (url.pathname === '/v1/me' && req.method === 'GET' && me.state !== 'approved') return json(200, { status: me.state, device: { id: me.id, waitUntil: me.waitUntil ?? null } });
    if (url.pathname === '/v1/me' && req.method === 'GET') {
      const list = [...devices.values()]
        .filter((d) => d.accountId === me.accountId && d.state !== 'denied')
        .map((d) => ({
          id: d.id,
          name: d.name,
          kind: d.kind,
          publicKey: d.publicKey,
          createdAt: d.createdAt,
          lastSeenAt: d.lastSeenAt,
          state: d.state,
          appVersion: d.appVersion ?? null,
          osVersion: d.osVersion,
          model: d.model,
        }));
      return json(200, {
        status: 'approved',
        account: { id: me.accountId, email: emails.get(me.accountId) || null, name: 'Personal' },
        device: { id: me.id, name: me.name, kind: me.kind, publicKey: me.publicKey },
        devices: list,
      });
    }
    if (url.pathname === '/v1/me' && req.method === 'PUT') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.pathname === '/v1/signout' && req.method === 'POST') {
      devices.delete(me.id);
      byToken.delete(me.token);
      sockets.get(me.id)?.close(4001, 'removed');
      sockets.delete(me.id);
      broadcast(me.accountId, { t: 'devices' });
      res.writeHead(204);
      res.end();
      return;
    }
    const delM = /^\/v1\/devices\/([\w-]+)$/.exec(url.pathname);
    if (delM && req.method === 'DELETE') {
      const target = devices.get(delM[1]);
      if (!target || target.accountId !== me.accountId) return json(404, { error: 'no_such_device' });
      devices.delete(target.id);
      byToken.delete(target.token);
      sockets.get(target.id)?.close(4001, 'removed');
      sockets.delete(target.id);
      broadcast(me.accountId, { t: 'devices' });
      res.writeHead(204);
      res.end();
      return;
    }
    json(404, { error: 'not_found' });
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    const me = m ? byToken.get(m[1]) : null;
    if (!me) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.set(me.id, ws);
      const online = onlineFor(me.accountId);
      ws.send(JSON.stringify({ t: 'hello', you: me.id, online }));
      broadcast(me.accountId, { t: 'presence', online }, me.id);
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.t === 'ping') return ws.send(JSON.stringify({ t: 'pong' }));
        if (msg.t === 'send' && msg.to && typeof msg.data === 'string') {
          const target = sockets.get(msg.to);
          if (!target || target.readyState !== WebSocket.OPEN) {
            return ws.send(JSON.stringify({ t: 'offline', to: msg.to, id: msg.id }));
          }
          if (o.deaf === msg.to) return;
          const out = JSON.stringify({ t: 'msg', from: me.id, id: msg.id, data: msg.data });
          if (!o.delay) return target.send(out);
          setTimeout(() => target.readyState === WebSocket.OPEN && target.send(out), o.delay);
        }
      });
      ws.on('close', () => {
        if (sockets.get(me.id) === ws) sockets.delete(me.id);
        broadcast(me.accountId, { t: 'presence', online: onlineFor(me.accountId) }, me.id);
      });
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    devices,
    o,
    close: async () => {
      for (const ws of sockets.values()) ws.close();
      wss.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}
