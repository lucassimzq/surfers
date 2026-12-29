import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { startFakeOAuth, type FakeOAuth } from './fixtures/oauth-mcp';

let tmp: string;
let data: string;
let fake: FakeOAuth;
let app: Awaited<ReturnType<typeof startApp>>;
let api: (method: string, p: string, body?: unknown) => Promise<any>;
let opened: string[];

async function until<T>(fn: () => Promise<T | undefined | false>, ms = 10000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('timed out');
}

/** Plays the browser: follows the sign-in link and the redirect back to the app. */
async function browser(url: string) {
  const r = await fetch(url, { redirect: 'manual' });
  const back = r.headers.get('location');
  if (!back) throw new Error('no redirect: ' + r.status + ' ' + (await r.text()));
  // The app listens on 127.0.0.1 and ::1; "localhost" may resolve to either.
  return fetch(back);
}

const server = async (id: string) => (await api('GET', '/api/state')).mcpServers.find((s: any) => s.id === id);

/** Talks to the relay the way an agent would, and calls one tool. */
async function callThroughRelay(key: string) {
  const relay = app.mcp.relay!;
  const client = new Client({ name: 'test-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${relay.base}/${key}`), { requestInit: { headers: { 'x-surfers-relay': relay.secret } } }));
  try {
    const r: any = await client.callTool({ name: 'whoami', arguments: {} });
    return r.content[0].text as string;
  } finally {
    await client.close();
  }
}

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-oauth-'));
  data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  fake = await startFakeOAuth();
  opened = [];
  app = await startApp({
    dataDir: data,
    port: 0,
    engine: new FakeEngine(),
    secrets: new FileSecrets(data),
    token: 'tok',
    noMcpCheck: true,
    openUrl: (u) => opened.push(u),
  });
  api = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
    return j;
  };
});

afterEach(async () => {
  await app.close();
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('MCP sign-in', () => {
  it('signs in through the browser, keeps tokens out of the state, and lists the tools', async () => {
    // Pasted as a plain URL: the check finds it wants a sign-in.
    const s = await api('POST', '/api/mcp', { name: 'Fake', kind: 'remote', url: fake.url });
    await until(async () => (await server(s.id)).status === 'needs-auth');

    const r = await api('POST', `/api/mcp/${s.id}/sign-in`);
    expect(r.url).toContain(fake.base + '/authorize');
    expect(opened).toEqual([r.url]);
    const u = new URL(r.url);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('redirect_uri')).toBe('http://localhost:33418/callback');
    expect((await server(s.id)).signIn.state).toBe('waiting');

    const page = await browser(r.url);
    expect(await page.text()).toContain('Signed in');
    const ok = await until(async () => {
      const x = await server(s.id);
      return x.status === 'connected' && x;
    });
    expect(ok.auth).toBe('oauth');
    expect(ok.signIn).toBeUndefined();
    expect(ok.tools.map((t: any) => t.name)).toEqual(['whoami']);
    expect(fake.stats.registrations).toBe(1);

    // Tokens are in the secret store, never in the state.
    expect(JSON.stringify(await api('GET', '/api/state'))).not.toMatch(/at_|rt_/);
    app.store.flush();
    const file = path.join(data, 'state.json');
    if (fs.existsSync(file)) expect(fs.readFileSync(file, 'utf8')).not.toMatch(/at_|rt_/);
  });

  it('relays agent calls with a fresh token and renews it when it runs out', async () => {
    const s = await api('POST', '/api/mcp', { name: 'Fake', kind: 'remote', url: fake.url });
    const r = await api('POST', `/api/mcp/${s.id}/sign-in`);
    await browser(r.url);
    await until(async () => (await server(s.id)).status === 'connected');

    // Agents get the relay, never the real URL or token.
    const proj = await api('POST', '/api/projects', { name: 'P', folders: [], mcp: [s.id] });
    const cfg: any = (await app.mcp.configsFor(app.store.project(proj.id), 'task'))[s.key];
    expect(cfg.url).toBe(`${app.mcp.relay!.base}/${s.key}`);
    expect(cfg.headers).toEqual({ 'x-surfers-relay': app.mcp.relay!.secret });

    const first = await callThroughRelay(s.key);
    expect(first).toMatch(/^at_/);

    // The token runs out mid-run: the relay renews it and the call still works.
    fake.expireAccess();
    const second = await callThroughRelay(s.key);
    expect(second).toMatch(/^at_/);
    expect(second).not.toBe(first);
    expect(fake.stats.refreshes).toBe(1);

    // Without the relay secret, or with a wrong key, nothing gets through.
    const no = await fetch(`${app.mcp.relay!.base}/${s.key}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(no.status).toBe(401);
    const missing = await fetch(`${app.mcp.relay!.base}/nope`, { method: 'POST', headers: { 'x-surfers-relay': app.mcp.relay!.secret }, body: '{}' });
    expect(missing.status).toBe(404);

    // When renewing fails too, the server asks you to sign in again and agents stop getting it.
    fake.expireAccess();
    fake.revokeRefresh();
    await expect(callThroughRelay(s.key)).rejects.toThrow();
    const after = await until(async () => {
      const x = await server(s.id);
      return x.status === 'needs-auth' && x;
    });
    expect(after.error).toMatch(/renew|Sign in/i);
    expect(Object.keys(await app.mcp.configsFor(app.store.project(proj.id), 'task'))).toEqual([]);
  });

  it('reports a cancelled sign-in, and signs out', async () => {
    const s = await api('POST', '/api/mcp', { name: 'Fake', kind: 'remote', url: fake.url });
    fake.deny = true;
    const r = await api('POST', `/api/mcp/${s.id}/sign-in`);
    await browser(r.url);
    const x = await until(async () => {
      const v = await server(s.id);
      return v.signIn?.state === 'error' && v;
    });
    expect(x.signIn.error).toMatch(/cancelled/i);

    fake.deny = false;
    const r2 = await api('POST', `/api/mcp/${s.id}/sign-in`);
    await browser(r2.url);
    await until(async () => (await server(s.id)).status === 'connected');
    const secretsFile = () => fs.readdirSync(data).map((f) => fs.readFileSync(path.join(data, f), 'utf8')).join('\n');
    expect(secretsFile()).toMatch(/at_/);

    const out = await api('POST', `/api/mcp/${s.id}/sign-out`);
    expect(out.status).toBe('needs-auth');
    expect(secretsFile()).not.toMatch(/at_/);
  });

  it('cancels a waiting sign-in', async () => {
    const s = await api('POST', '/api/mcp', { name: 'Fake', kind: 'remote', url: fake.url });
    const r = await api('POST', `/api/mcp/${s.id}/sign-in`);
    await api('POST', `/api/mcp/${s.id}/sign-in/cancel`);
    expect((await server(s.id)).signIn).toBeUndefined();
    // The old link no longer reaches the app.
    await expect(browser(r.url)).rejects.toThrow();
  });
});

describe('MCP client ID document', () => {
  it('lists every callback the app can use', async () => {
    const { CALLBACK_PORTS } = await import('../src/server/mcp-oauth');
    const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'oauth', 'client.json'), 'utf8'));
    expect(doc.client_id).toMatch(/^https:\/\/.+\/oauth\/client\.json$/);
    for (const p of CALLBACK_PORTS) expect(doc.redirect_uris).toEqual(expect.arrayContaining([`http://localhost:${p}/callback`, `http://127.0.0.1:${p}/callback`]));
    expect(doc.token_endpoint_auth_method).toBe('none');
  });
});

describe('MCP gallery', () => {
  it('lists official servers and explains the ones that need more', async () => {
    const c = await api('GET', '/api/mcp-catalog');
    const ids = c.entries.map((e: any) => e.id);
    expect(ids).toEqual(expect.arrayContaining(['notion', 'linear', 'gmail', 'slack', 'github', 'datadog', 'grafana']));
    expect(new Set(ids).size).toBe(ids.length);
    expect(c.googleClient).toBe(false);
    expect(c.googleRedirect).toBe('http://localhost:33418/callback');
    for (const e of c.entries) expect(e.url).toMatch(/^https:\/\//);

    await expect(api('POST', '/api/mcp-catalog/slack')).rejects.toMatchObject({ status: 400 });
    await expect(api('POST', '/api/mcp-catalog/datadog', { site: 'us1-fed' })).rejects.toMatchObject({ status: 400 });
    await expect(api('POST', '/api/mcp-catalog/gmail')).rejects.toThrow(/Sign in to Surfers/);
    expect(c.googleRelay).toBe(false);
    await expect(api('POST', '/api/mcp-catalog/github')).rejects.toThrow(/GitHub/);
    await expect(api('POST', '/api/mcp-google-client', { clientId: 'nope' })).rejects.toThrow(/googleusercontent/);
    await api('POST', '/api/mcp-google-client', { clientId: '123-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-x' });
    expect((await api('GET', '/api/mcp-catalog')).googleClient).toBe(true);
  });

  it('has Datadog on every site with an MCP server, and Grafana Cloud as one address', async () => {
    const c = await api('GET', '/api/mcp-catalog');
    const dd = c.entries.find((e: any) => e.id === 'datadog');
    expect(dd).toMatchObject({ auth: 'oauth', category: 'Dev', url: 'https://mcp.datadoghq.com/v1/mcp', host: 'app.datadoghq.com' });
    expect(dd.sites.map((x: any) => x.id)).toEqual(['us1', 'us3', 'us5', 'eu1', 'ap1', 'ap2', 'uk1']);
    expect(dd.sites[0]).toMatchObject({ url: dd.url, host: dd.host });
    expect(dd.sites.find((x: any) => x.id === 'eu1')).toMatchObject({ url: 'https://mcp.datadoghq.eu/v1/mcp', host: 'app.datadoghq.eu', label: 'EU1 · app.datadoghq.eu' });
    for (const x of dd.sites) expect(x.url).toMatch(/^https:\/\/mcp\.[a-z0-9.]+\/v1\/mcp$/);
    const gf = c.entries.find((e: any) => e.id === 'grafana');
    expect(gf).toMatchObject({ auth: 'oauth', url: 'https://mcp.grafana.com/mcp', host: 'grafana.com' });
    expect(gf.sites).toBeUndefined();
  });

  it('connects Datadog on the site you pick and moves it when you pick another', async () => {
    const { DATADOG_SITES } = await import('../src/server/mcp-catalog');
    const us1 = DATADOG_SITES.find((x) => x.id === 'us1')!;
    const eu1 = DATADOG_SITES.find((x) => x.id === 'eu1')!;
    const real = [us1.url, eu1.url];
    const other = await startFakeOAuth();
    us1.url = fake.url;
    eu1.url = other.url;
    try {
      const r = await api('POST', '/api/mcp-catalog/datadog', { site: 'eu1' });
      expect(r.server.url).toBe(other.url);
      await browser(r.url);
      await until(async () => (await server(r.server.id)).status === 'connected');
      // Sign in again without a site keeps the one you're on.
      const again = await api('POST', '/api/mcp-catalog/datadog');
      expect(again.server.url).toBe(other.url);
      await api('POST', `/api/mcp/${r.server.id}/sign-in/cancel`);
      // Picking US1 instead moves the same server there and asks to sign in again.
      const moved = await api('POST', '/api/mcp-catalog/datadog', { site: 'us1' });
      expect(moved.server.id).toBe(r.server.id);
      expect(moved.server.url).toBe(fake.url);
      expect(moved.url).toContain(new URL(fake.url).host);
      await browser(moved.url);
      await until(async () => (await server(r.server.id)).status === 'connected');
      await api('POST', `/api/mcp/${r.server.id}/sign-in/cancel`);
    } finally {
      [us1.url, eu1.url] = real;
      await other.close();
    }
  });

  it('adds a gallery server once and opens its sign-in', async () => {
    // Point the Notion entry at the fake so nothing leaves this machine.
    const { CATALOG } = await import('../src/server/mcp-catalog');
    const notion = CATALOG.find((e) => e.id === 'notion')!;
    const real = notion.url;
    notion.url = fake.url;
    try {
      const r = await api('POST', '/api/mcp-catalog/notion', { onByDefault: false });
      expect(r.server.name).toBe('Notion');
      expect(r.server.catalogId).toBe('notion');
      expect(r.server.onByDefault).toBe(false);
      expect(r.url).toContain('/authorize');
      await browser(r.url);
      await until(async () => (await server(r.server.id)).status === 'connected');
      // Adding it again finds the same one.
      const again = await api('POST', '/api/mcp-catalog/notion');
      expect(again.server.id).toBe(r.server.id);
      expect((await api('GET', '/api/state')).mcpServers.filter((s: any) => s.catalogId === 'notion')).toHaveLength(1);
      await api('POST', `/api/mcp/${r.server.id}/sign-in/cancel`);
    } finally {
      notion.url = real;
    }
  });
});

/** Here and not in accounts.test.ts, because test files run side by side and a sign-in listens on a fixed port. */
describe('two sign-ins of one app', () => {
  let work: FakeOAuth;
  let restore: () => void;
  beforeEach(async () => {
    const { CATALOG } = await import('../src/server/mcp-catalog');
    const notion = CATALOG.find((e) => e.id === 'notion')!;
    const real = notion.url;
    restore = () => void (notion.url = real);
    work = await startFakeOAuth();
    notion.url = fake.url;
    const a = await api('POST', '/api/mcp-catalog/notion');
    await browser(a.url);
    home = a.server.id;
    await until(async () => (await server(home)).status === 'connected');
    notion.url = work.url;
    second = await api('POST', '/api/mcp-catalog/notion', { account: 'Work', current: 'Home' });
  });
  afterEach(async () => {
    restore();
    await work.close();
  });
  let home: string;
  let second: { server: { id: string }; url: string };
  const token = (key: string) => app.mcp.relayTarget(key)!.token();

  it('each has its own address and token, and signing out of one keeps the other', async () => {
    const id = second.server.id;
    expect(await server(home)).toMatchObject({ name: 'Notion Home', status: 'connected' });
    await browser(second.url);
    expect(await until(async () => (await server(id)).status === 'connected' && server(id))).toMatchObject({ name: 'Notion Work', key: 'notion-work' });
    const [a, b] = [await token('notion-home'), await token('notion-work')];
    expect(a).not.toBe(b);
    expect(app.mcp.relayTarget('notion-home')!.url).toBe(fake.url);
    expect(app.mcp.relayTarget('notion-work')!.url).toBe(work.url);
    await api('POST', `/api/mcp/${id}/sign-out`);
    expect(await token('notion-home')).toBe(a);
    // Signing in again is about that account alone.
    const again = await api('POST', '/api/mcp-catalog/notion', { server: id });
    expect(again.server.id).toBe(id);
    await browser(again.url);
    await until(async () => (await server(id)).status === 'connected');
    expect(await token('notion-home')).toBe(a);
    expect((await api('GET', '/api/state')).mcpServers).toHaveLength(2);
  });

  it('one that cannot start leaves nothing behind', async () => {
    const { CATALOG } = await import('../src/server/mcp-catalog');
    CATALOG.find((e) => e.id === 'notion')!.url = 'http://127.0.0.1:1/mcp';
    await expect(api('POST', '/api/mcp-catalog/notion', { account: 'Third' })).rejects.toMatchObject({ status: 502 });
    expect((await api('GET', '/api/state')).mcpServers.map((s: any) => s.name)).toEqual(['Notion Home', 'Notion Work']);
    expect(await server(home)).toMatchObject({ status: 'connected' });
  });

  it('one you cancel leaves everything as it was', async () => {
    await api('POST', `/api/mcp/${second.server.id}/sign-in/cancel`);
    const all = (await api('GET', '/api/state')).mcpServers;
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: home, name: 'Notion', key: 'notion', status: 'connected' });
    expect(all[0].account).toBeUndefined();
  });
});

describe('Google refusing a sign-in', () => {
  it('says what to set up in Google Cloud instead of showing the 401 body', async () => {
    const http = await import('node:http');
    const { probeServer } = await import('../src/server/mcp');
    // Google's MCP servers answer a token they don't accept with 401 and the full tool list as the body.
    const google = http.createServer((req, res) => {
      if (req.method !== 'POST') return res.writeHead(405).end();
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const msg = JSON.parse(body);
        if (msg.method === 'notifications/initialized') return res.writeHead(202).end();
        if (msg.method === 'initialize') {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ id: msg.id, jsonrpc: '2.0', result: { capabilities: { tools: {} }, protocolVersion: msg.params.protocolVersion, serverInfo: { name: 'g', version: '1' } } }));
        }
        res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer error="invalid_token"' });
        res.end(JSON.stringify({ id: msg.id, jsonrpc: '2.0', result: { tools: [{ name: 'create_draft', annotations: { destructiveHint: false } }] } }));
      });
    });
    await new Promise<void>((r) => google.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(google.address() as { port: number }).port}/mcp/v1`;
    try {
      const err = await probeServer({ type: 'http', url, headers: { Authorization: 'Bearer ya29.x' } }).catch((e: Error) => e);
      expect((err as Error).message).toBe("Unauthorized (401): the server didn't accept the sign-in");

      await api('POST', '/api/mcp-google-client', { clientId: '123-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-x' });
      const s = await api('POST', '/api/mcp', { name: 'Gmail', url: 'https://gmailmcp.googleapis.com/mcp/v1' });
      const mcp = app.mcp as any;
      Object.assign(mcp.get(s.id), { auth: 'oauth', catalogId: 'gmail' });
      mcp.runConfig = async () => ({ type: 'http', url, headers: { Authorization: 'Bearer ya29.x' } });
      const checked = await app.mcp.check(s.id);
      expect(checked.status).toBe('failed');
      expect(checked.error).toMatch(/^Google didn't accept the sign-in for Gmail\. .*Gmail's MCP API.*AI-powered agent/);
    } finally {
      google.close();
    }
  });
});
