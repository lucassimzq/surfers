import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GrafanaProgram, checkGrafana, grafanaEnv, grafanaSettings, type GrafanaSettings } from '../src/server/grafana-mcp';
import { McpLibrary, type McpRunConfig } from '../src/server/mcp';
import { CATALOG } from '../src/server/mcp-catalog';
import { FileSecrets } from '../src/server/secrets';
import { Store } from '../src/server/store';

// Skipped on Windows for now: Grafana’s server is only downloaded for Macs so far.
const WIN = process.platform === 'win32';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-grafana-'));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('grafanaSettings', () => {
  it('takes any Grafana address, self-hosted included', () => {
    expect(grafanaSettings({ url: 'https://grafana.example.ts.net/', token: 'glsa_x' }).url).toBe('https://grafana.example.ts.net');
    expect(grafanaSettings({ url: 'http://localhost:3000', token: 't' }).url).toBe('http://localhost:3000');
    expect(grafanaSettings({ url: 'http://10.0.0.5:3000/grafana/?orgId=1', token: 't' }).url).toBe('http://10.0.0.5:3000/grafana');
    expect(grafanaSettings({ url: 'my-org.grafana.net', token: 't' }).url).toBe('https://my-org.grafana.net');
  });

  it('takes a token, or a username and password, and a numeric org ID', () => {
    expect(grafanaSettings({ url: 'https://g.example.com', token: ' glsa_x ' }).auth).toEqual({ token: 'glsa_x' });
    expect(grafanaSettings({ url: 'https://g.example.com', username: 'admin', password: 'pw', orgId: '2' })).toEqual({ url: 'https://g.example.com', auth: { username: 'admin', password: 'pw' }, orgId: '2' });
    expect(() => grafanaSettings({ url: 'https://g.example.com' })).toThrow(/token/);
    expect(() => grafanaSettings({ url: 'https://g.example.com', username: 'admin' })).toThrow(/both/);
    expect(() => grafanaSettings({ url: 'https://g.example.com', token: 't', orgId: 'main' })).toThrow(/number/);
    expect(() => grafanaSettings({ url: 'ftp://g.example.com', token: 't' })).toThrow(/http/);
    expect(() => grafanaSettings({ url: '', token: 't' })).toThrow(/address/);
  });

  it("maps to mcp-grafana's environment", () => {
    expect(grafanaEnv({ url: 'https://g', auth: { token: 'a' }, orgId: '3' })).toEqual({ GRAFANA_URL: 'https://g', GRAFANA_SERVICE_ACCOUNT_TOKEN: 'a', GRAFANA_ORG_ID: '3' });
    expect(grafanaEnv({ url: 'https://g', auth: { username: 'u', password: 'p' } })).toEqual({ GRAFANA_URL: 'https://g', GRAFANA_USERNAME: 'u', GRAFANA_PASSWORD: 'p' });
  });
});

describe('checkGrafana', () => {
  let server: http.Server;
  let base = '';
  let seen: http.IncomingHttpHeaders = {};
  beforeEach(async () => {
    // A stand-in Grafana: /api/search answers JSON for the right token or admin:pw, 401 otherwise.
    server = http.createServer((req, res) => {
      seen = req.headers;
      if (!req.url?.startsWith('/api/search')) return res.writeHead(404).end();
      const ok = req.headers.authorization === 'Bearer good' || req.headers.authorization === 'Basic ' + Buffer.from('admin:pw').toString('base64');
      res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' }).end(ok ? '[]' : '{"message":"invalid API key"}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterEach(() => server.close());

  const s = (auth: GrafanaSettings['auth'], url = base, orgId?: string): GrafanaSettings => ({ url, auth, ...(orgId ? { orgId } : {}) });

  it('passes with a good token or password, and sends the org ID', async () => {
    await checkGrafana(s({ token: 'good' }, base, '4'));
    expect(seen['x-grafana-org-id']).toBe('4');
    await checkGrafana(s({ username: 'admin', password: 'pw' }));
  });

  it('says plainly what went wrong, without the token', async () => {
    await expect(checkGrafana(s({ token: 'nope-secret' }))).rejects.toThrow(/didn’t accept the token/);
    await expect(checkGrafana(s({ token: 'nope-secret' }))).rejects.not.toThrow(/nope-secret/);
    await expect(checkGrafana(s({ username: 'admin', password: 'x' }))).rejects.toThrow(/username or password/);
    await expect(checkGrafana(s({ token: 'good' }, base + '/sub'))).rejects.toThrow(/doesn’t look like Grafana/);
    await expect(checkGrafana(s({ token: 'good' }, 'http://127.0.0.1:1'))).rejects.toThrow(/Couldn't reach 127.0.0.1:1/);
  });
});

describe('GrafanaProgram', () => {
  function tarball(): Buffer {
    const src = path.join(tmp, 'src');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'mcp-grafana'), '#!/bin/sh\necho hi\n');
    fs.writeFileSync(path.join(src, 'README.md'), 'readme');
    const out = path.join(tmp, 'b.tar.gz');
    execFileSync('/usr/bin/tar', ['-czf', out, '-C', src, 'mcp-grafana', 'README.md']);
    return fs.readFileSync(out);
  }

  it.skipIf(WIN)('downloads once, checks the checksum, and keeps only the program', async () => {
    const data = tarball();
    let gets = 0;
    const p = new GrafanaProgram(path.join(tmp, 'data'), async () => (gets++, data), { url: 'https://example.test/b.tar.gz', sha256: crypto.createHash('sha256').update(data).digest('hex') });
    const [a, b] = await Promise.all([p.ensure(), p.ensure()]);
    expect(a).toBe(b);
    expect(gets).toBe(1);
    expect(fs.statSync(a).mode & 0o111).toBeTruthy();
    expect(execFileSync(a).toString().trim()).toBe('hi');
    expect(fs.readdirSync(path.dirname(path.dirname(a))).filter((f) => f.startsWith('.dl-'))).toEqual([]);
    await p.ensure();
    expect(gets).toBe(1);
  });

  it.skipIf(WIN)("refuses a download that doesn't match the checksum", async () => {
    const p = new GrafanaProgram(path.join(tmp, 'data'), async () => tarball(), { url: 'https://example.test/b.tar.gz', sha256: '0'.repeat(64) });
    await expect(p.ensure()).rejects.toThrow(/checksum/);
    expect(fs.existsSync(p.file)).toBe(false);
  });
});

describe('Grafana in the library', () => {
  let lib: McpLibrary;
  let secrets: FileSecrets;
  let probes: McpRunConfig[];
  let store: Store;
  beforeEach(() => {
    store = new Store(path.join(tmp, 'data'));
    secrets = new FileSecrets(store.dir);
    lib = new McpLibrary(store, secrets);
    probes = [];
    lib.probe = async (cfg) => (probes.push(cfg), [{ name: 'search_dashboards', description: '' }]);
    lib.grafanaCheck = async (s) => {
      if ('token' in s.auth && s.auth.token === 'bad') throw new Error('Grafana didn’t accept the token');
    };
    lib.grafana = { ensure: async () => '/fake/mcp-grafana' } as unknown as GrafanaProgram;
  });

  it('is in the gallery with a form and keeps the Grafana Cloud sign-in', () => {
    const g = CATALOG.find((c) => c.id === 'grafana')!;
    expect(g.form).toBe('grafana');
    expect(g.auth).toBe('oauth');
    expect(g.url).toBe('https://mcp.grafana.com/mcp');
  });

  it('adds a self-hosted Grafana as a local server, secrets in the Keychain', async () => {
    const { server } = await lib.addGrafana({ url: 'https://grafana.example.ts.net', token: 'glsa_good', orgId: '1', onByDefault: false });
    expect(server).toMatchObject({ kind: 'local', command: '/fake/mcp-grafana', catalogId: 'grafana', status: 'connected', onByDefault: false });
    expect(server.secrets.sort()).toEqual(['GRAFANA_ORG_ID', 'GRAFANA_SERVICE_ACCOUNT_TOKEN', 'GRAFANA_URL']);
    expect(await secrets.get(`mcp:${server.id}:GRAFANA_SERVICE_ACCOUNT_TOKEN`)).toBe('glsa_good');
    expect(JSON.stringify(store.data)).not.toContain('glsa_good');
    expect(probes[0]).toMatchObject({ type: 'stdio', command: '/fake/mcp-grafana', env: { GRAFANA_URL: 'https://grafana.example.ts.net', GRAFANA_SERVICE_ACCOUNT_TOKEN: 'glsa_good', GRAFANA_ORG_ID: '1' } });
  });

  it('saves nothing when Grafana refuses', async () => {
    await expect(lib.addGrafana({ url: 'https://grafana.example.com', token: 'bad' })).rejects.toThrow(/didn’t accept/);
    expect(lib.servers).toEqual([]);
  });

  it('moves a Grafana Cloud sign-in over to the form, and back', async () => {
    lib.oauth.signIn = async () => ({ url: 'https://example.test/auth' }) as never;
    const { server: cloud } = await lib.addFromCatalog('grafana');
    expect(cloud).toMatchObject({ kind: 'remote', auth: 'oauth' });
    const { server } = await lib.addGrafana({ url: 'http://localhost:3000', username: 'admin', password: 'pw' });
    expect(server.id).toBe(cloud.id);
    expect(lib.servers).toHaveLength(1);
    expect(server).toMatchObject({ kind: 'local', status: 'connected' });
    expect(server.auth).toBeUndefined();
    expect(server.url).toBeUndefined();
    expect(server.secrets.sort()).toEqual(['GRAFANA_PASSWORD', 'GRAFANA_URL', 'GRAFANA_USERNAME']);
    // Back to Grafana Cloud: the local settings go.
    await lib.addFromCatalog('grafana').catch(() => undefined);
    expect(lib.servers[0]).toMatchObject({ kind: 'remote', auth: 'oauth', url: 'https://mcp.grafana.com/mcp', secrets: [] });
    expect(await secrets.get(`mcp:${server.id}:GRAFANA_PASSWORD`)).toBeUndefined();
  });
});
