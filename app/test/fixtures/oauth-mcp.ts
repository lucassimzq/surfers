/**
 * A fake remote MCP server with its own OAuth server, for tests. Follows the MCP authorization spec:
 * protected resource metadata, auth server metadata, Dynamic Client Registration, PKCE (S256),
 * rotating refresh tokens, and a 401 with resource_metadata when the token is missing or stale.
 * /authorize approves at once (no login page) and redirects back with a code.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

export interface FakeOAuth {
  url: string;
  base: string;
  stats: { registrations: number; codes: number; refreshes: number; mcpCalls: number };
  /** Makes every access token stale, as if they ran out. */
  expireAccess(): void;
  /** Makes the refresh token stop working too. */
  revokeRefresh(): void;
  /** Answers /authorize with error=access_denied. */
  deny: boolean;
  close(): Promise<void>;
}

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function startFakeOAuth(): Promise<FakeOAuth> {
  const clients = new Map<string, string[]>();
  const codes = new Map<string, { challenge: string; redirect: string; client: string }>();
  let access = new Set<string>();
  let refresh = new Set<string>();
  const stats = { registrations: 0, codes: 0, refreshes: 0, mcpCalls: 0 };
  let base = '';
  const issue = () => {
    const at = 'at_' + crypto.randomBytes(8).toString('hex');
    const rt = 'rt_' + crypto.randomBytes(8).toString('hex');
    access.add(at);
    refresh.add(rt);
    return { access_token: at, token_type: 'Bearer', expires_in: 3600, refresh_token: rt };
  };
  const json = (res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...extra });
    res.end(JSON.stringify(body));
  };
  const read = (req: http.IncomingMessage) =>
    new Promise<string>((resolve) => {
      let s = '';
      req.on('data', (c) => (s += c));
      req.on('end', () => resolve(s));
    });

  const fake: FakeOAuth = {
    url: '',
    base: '',
    stats,
    deny: false,
    expireAccess: () => (access = new Set()),
    revokeRefresh: () => (refresh = new Set()),
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || '/', base);
    if (u.pathname === '/.well-known/oauth-protected-resource/mcp' || u.pathname === '/.well-known/oauth-protected-resource') {
      return json(res, 200, { resource: base + '/mcp', authorization_servers: [base] });
    }
    if (u.pathname === '/.well-known/oauth-authorization-server') {
      return json(res, 200, {
        issuer: base,
        authorization_endpoint: base + '/authorize',
        token_endpoint: base + '/token',
        registration_endpoint: base + '/register',
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (u.pathname === '/register' && req.method === 'POST') {
      const meta = JSON.parse(await read(req));
      const id = 'client_' + ++stats.registrations;
      clients.set(id, meta.redirect_uris || []);
      return json(res, 201, { ...meta, client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000) });
    }
    if (u.pathname === '/authorize') {
      const p = u.searchParams;
      const redirect = p.get('redirect_uri') || '';
      const client = p.get('client_id') || '';
      if (!clients.get(client)?.includes(redirect)) return json(res, 400, { error: 'invalid_request', error_description: 'unknown redirect_uri' });
      if (p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge')) return json(res, 400, { error: 'invalid_request' });
      if (p.get('resource') !== base + '/mcp') return json(res, 400, { error: 'invalid_target' });
      const back = new URL(redirect);
      back.searchParams.set('state', p.get('state') || '');
      if (fake.deny) back.searchParams.set('error', 'access_denied');
      else {
        const code = 'code_' + ++stats.codes;
        codes.set(code, { challenge: p.get('code_challenge')!, redirect, client });
        back.searchParams.set('code', code);
      }
      res.writeHead(302, { Location: back.toString() });
      return res.end();
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      const p = new URLSearchParams(await read(req));
      if (p.get('grant_type') === 'authorization_code') {
        const c = codes.get(p.get('code') || '');
        codes.delete(p.get('code') || '');
        if (!c || c.redirect !== p.get('redirect_uri') || c.client !== p.get('client_id')) return json(res, 400, { error: 'invalid_grant' });
        if (b64url(crypto.createHash('sha256').update(p.get('code_verifier') || '').digest()) !== c.challenge) return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE' });
        return json(res, 200, issue());
      }
      if (p.get('grant_type') === 'refresh_token') {
        const rt = p.get('refresh_token') || '';
        if (!refresh.has(rt)) return json(res, 400, { error: 'invalid_grant' });
        refresh.delete(rt); // rotates
        stats.refreshes++;
        return json(res, 200, issue());
      }
      return json(res, 400, { error: 'unsupported_grant_type' });
    }
    if (u.pathname === '/mcp') {
      const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
      if (!access.has(token)) {
        return json(res, 401, { error: 'invalid_token' }, { 'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
      }
      stats.mcpCalls++;
      const mcp = new McpServer({ name: 'fake-oauth', version: '1.0.0' });
      mcp.tool('whoami', 'Says which token it got', async () => ({ content: [{ type: 'text', text: token }] }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => void transport.close());
      await mcp.connect(transport);
      const body = req.method === 'POST' ? JSON.parse((await read(req)) || 'null') : undefined;
      return transport.handleRequest(req, res, body);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.base = base;
  fake.url = base + '/mcp';
  return fake;
}
