/**
 * The relay between agents and the MCP servers you sign in to.
 *
 * The Agent SDK takes a server's headers once, when a run starts, and can't renew a token.
 * Sign-in tokens often last about an hour, so a long run would break halfway. Instead, agents get
 * http://127.0.0.1:<app port>/mcp-relay/<key> and a per-launch secret, and every request they make
 * is sent on to the real server with a fresh token. On a 401 the token is renewed and the request
 * sent once more. Responses, including event streams, are passed back as they arrive.
 */
import type http from 'node:http';
import { Readable } from 'node:stream';
import { NeedsSignIn } from './mcp-oauth.js';

export const RELAY_PATH = /^\/mcp-relay\/([a-z0-9_-]+)$/;

/** Request headers worth passing on. Everything else (cookies, host, our secret) stays here. */
const PASS_UP = ['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id', 'user-agent'];
/** Response headers worth passing back. */
const PASS_DOWN = ['content-type', 'mcp-session-id', 'mcp-protocol-version', 'cache-control'];
const MAX_BODY = 8 * 1024 * 1024;

export interface RelayTarget {
  url: string;
  token: (force?: boolean) => Promise<string>;
}

export async function relay(req: http.IncomingMessage, res: http.ServerResponse, target: RelayTarget, fetchFn: typeof fetch = fetch) {
  let body: Buffer | undefined;
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'DELETE') {
    try {
      body = await readBody(req);
    } catch (e) {
      return fail(res, 413, (e as Error).message);
    }
  }
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const send = async (force: boolean) => {
    const headers: Record<string, string> = {};
    for (const h of PASS_UP) {
      const v = req.headers[h];
      if (typeof v === 'string') headers[h] = v;
    }
    headers.authorization = 'Bearer ' + (await target.token(force));
    return fetchFn(target.url, { method: req.method, headers, body: body ? new Uint8Array(body) : undefined, signal: abort.signal, redirect: 'manual' });
  };
  let up: Response;
  try {
    up = await send(false);
    if (up.status === 401) {
      await up.body?.cancel().catch(() => undefined);
      up = await send(true);
    }
  } catch (e) {
    if (abort.signal.aborted) return;
    if (e instanceof NeedsSignIn) return fail(res, 401, e.message);
    return fail(res, 502, "Couldn't reach the server: " + ((e as Error).message || e));
  }
  if (up.status === 401) {
    // Still refused with a fresh token. Don't pass the server's sign-in challenge on: agents can't sign in.
    await up.body?.cancel().catch(() => undefined);
    return fail(res, 401, 'The server refused the sign-in. Sign in again in Settings.');
  }
  const out: Record<string, string> = {};
  for (const h of PASS_DOWN) {
    const v = up.headers.get(h);
    if (v) out[h] = v;
  }
  res.writeHead(up.status, out);
  if (!up.body) return res.end();
  const stream = Readable.fromWeb(up.body as import('node:stream/web').ReadableStream);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('Request too large'));
        req.destroy();
      } else parts.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

function fail(res: http.ServerResponse, status: number, message: string) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { 'Content-Type': 'application/json' });
  // JSON-RPC shaped, so an MCP client shows the message.
  res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message } }));
}
