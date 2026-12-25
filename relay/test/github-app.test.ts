import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { b64url, fromB64url, sha256b64url } from '../src/util';

const BASE = 'http://relay.test';
const GH_SECRET = 'whsec_test_github_app_secret_12345';
const GH_ENV = { ...env, GITHUB_APP_SLUG: 'surfers-pr', GITHUB_WEBHOOK_SECRET: GH_SECRET, GITHUB_CLIENT_ID: 'Iv1.test', GITHUB_CLIENT_SECRET: 'client-secret' };
const HERE = { returnTo: 'local', port: 40123 };
type Json = Record<string, any>;

const call = (path: string, init: RequestInit = {}, token?: string, customEnv: any = GH_ENV) =>
  worker.fetch(
    new Request(`${BASE}${path}`, {
      ...init,
      headers: {
        'cf-connecting-ip': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
        ...(init.body && !(init.headers as Record<string, string>)?.['content-type'] ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    }) as never,
    customEnv,
  );

const post = (path: string, body: unknown, token?: string, customEnv: any = GH_ENV) =>
  call(path, { method: 'POST', body: JSON.stringify(body) }, token, customEnv);

async function hmac256(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  return 'sha256=' + [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function makeMacKeyPair(): Promise<{ publicKey: string; privateKey: CryptoKey }> {
  const kp = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
  const rawPub = new Uint8Array((await crypto.subtle.exportKey('raw', kp.publicKey)) as ArrayBuffer);
  return { publicKey: b64url(rawPub), privateKey: kp.privateKey };
}

async function openNudge(privateKey: CryptoKey, id: string, epk: string, sealed: string): Promise<Json> {
  const pub = await crypto.subtle.importKey('raw', fromB64url(epk)!, { name: 'X25519' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'X25519', public: pub } as unknown as SubtleCryptoDeriveKeyAlgorithm, privateKey, 256);
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const idBytes = new TextEncoder().encode(id);
  const aes = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode('surfers-pr-nudge-v1'), info: idBytes },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const box = fromB64url(sealed)!;
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: box.subarray(0, 12), additionalData: idBytes }, aes, box.subarray(12));
  return JSON.parse(new TextDecoder().decode(plain));
}

async function signInMac(email: string, publicKey: string): Promise<Json> {
  const start = (await (await post('/v1/auth/email/start', { email })).json()) as Json;
  const res = await post('/v1/auth/email/verify', { email, code: start.testCode, device: { name: 'MacBook', kind: 'mac', publicKey } });
  expect(res.status).toBe(200);
  return res.json();
}

interface Person {
  id: number;
  installs: Array<{ id: number; account: { id: number; login: string }; repository_selection: 'all' | 'selected' }>;
  repos: string[];
}

/** Stands in for GitHub: whoever is `person` approves, and GitHub answers for them alone. */
function github(person: Person) {
  const asked: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = String(input);
      asked.push({ url, init });
      if (url === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: `ghu_${person.id}`, token_type: 'bearer', scope: '' });
      if (init.method === 'DELETE') return new Response(null, { status: 204 });
      expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ghu_${person.id}`);
      const u = new URL(url);
      const page = Number(u.searchParams.get('page') ?? 1);
      const cut = <T,>(all: T[]) => all.slice((page - 1) * 100, page * 100);
      if (u.pathname === '/user') return Response.json({ id: person.id, login: `user${person.id}` });
      if (u.pathname === '/user/installations') return Response.json({ total_count: person.installs.length, installations: cut(person.installs) });
      return Response.json({ total_count: person.repos.length, repositories: cut(person.repos.map(full_name => ({ full_name }))) });
    }),
  );
  return asked;
}

/** The browser's trip after installing: the Setup URL, GitHub's approval, and back. Returns where the browser ends up. */
async function browser(state: string, installationId: number, person: Person, customEnv: any = GH_ENV) {
  const asked = github(person);
  const setup = await call(`/v1/github/callback?installation_id=${installationId}&state=${encodeURIComponent(state)}&setup_action=install`, {}, undefined, customEnv);
  expect(setup.status).toBe(302);
  const authorize = new URL(setup.headers.get('location')!);
  const back = await call(`/v1/github/callback?code=gh-code&state=${encodeURIComponent(authorize.searchParams.get('state')!)}`, {}, undefined, customEnv);
  expect(back.status).toBe(303);
  return { authorize, asked, to: new URL(back.headers.get('location')!) };
}

/** Enable in Settings, all the way through. */
async function link(token: string, installationId: number, person: Person) {
  const { state } = (await (await post('/v1/github/app/install', HERE, token)).json()) as Json;
  const { to } = await browser(state, installationId, person);
  const done = await post('/v1/github/app/finish', { state, code: to.searchParams.get('code') }, token);
  expect(done.status).toBe(200);
  return (await done.json()) as Json;
}

const hook = async (event: string, payload: Json, customEnv: any = GH_ENV) => {
  const raw = JSON.stringify(payload);
  const res = await call('/v1/webhooks/github', { method: 'POST', headers: { 'x-github-event': event, 'x-hub-signature-256': await hmac256(GH_SECRET, raw) }, body: raw }, undefined, customEnv);
  return (await res.json()) as Json;
};
const checkRun = (installation: number, repo: string) => ({
  action: 'completed',
  installation: { id: installation },
  repository: { full_name: repo },
  check_run: { head_sha: 'sha_1', pull_requests: [{ number: 7 }] },
});
const newMac = async (email: string) => signInMac(email, (await makeMacKeyPair()).publicKey);
const reposOf = async (token: string) => ((await (await call('/v1/github/app', {}, token)).json()) as Json).installations[0]?.repos;

afterEach(() => vi.unstubAllGlobals());

describe('GitHub App instant PR webhooks (E2E sealed)', () => {
  it('reports configured: false when env vars are unset', async () => {
    const kp = await makeMacKeyPair();
    const mac = await signInMac('gh-off@example.com', kp.publicKey);
    const st = await call('/v1/github/app', {}, mac.token, env);
    expect(st.status).toBe(200);
    expect(await st.json()).toEqual({ configured: false, installations: [] });
    const wh = await call('/v1/webhooks/github', { method: 'POST', body: '{}' }, undefined, env);
    expect(wh.status).toBe(503);
  });

  it('links an installation, verifies HMAC, updates repo selection, seals nudges E2E, coalesces offline, and flushes on connect', async () => {
    const kp = await makeMacKeyPair();
    const mac = await signInMac('gh-on@example.com', kp.publicKey);

    // 1. Start the install, approve on GitHub, and collect it with the code the browser brings back.
    const startRes = await post('/v1/github/app/install', HERE, mac.token);
    expect(startRes.status).toBe(200);
    const start = (await startRes.json()) as Json;
    expect(start.url).toContain('https://github.com/apps/surfers-pr/installations/new?state=');
    expect((await post('/v1/github/app/finish', { state: start.state }, mac.token)).status).toBe(202);

    const me: Person = { id: 1, installs: [{ id: 778899, account: { id: 1, login: 'lucassimzq' }, repository_selection: 'selected' }], repos: ['LucasSimZQ/surfers'] };
    const { authorize, asked, to } = await browser(start.state, 778899, me);
    expect(authorize.origin + authorize.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(authorize.searchParams.get('client_id')).toBe('Iv1.test');
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${BASE}/v1/github/callback`);
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    const trade = new URLSearchParams(String(asked[0]!.init.body));
    expect(trade.get('code')).toBe('gh-code');
    expect(await sha256b64url(trade.get('code_verifier')!)).toBe(authorize.searchParams.get('code_challenge'));
    // The token was only for asking: it is revoked, and nothing keeps it.
    expect(asked.at(-1)).toMatchObject({ url: 'https://api.github.com/applications/Iv1.test/token', init: { method: 'DELETE', body: JSON.stringify({ access_token: 'ghu_1' }) } });
    const kept = await env.DB.prepare('SELECT * FROM github_install_flows WHERE state = ?').bind(start.state).first();
    expect(JSON.stringify(kept)).not.toContain('ghu_');

    expect(to.origin + to.pathname).toBe('http://127.0.0.1:40123/back');
    expect(to.searchParams.get('flow')).toBe(start.state);
    const code = to.searchParams.get('code')!;
    expect(JSON.stringify(kept)).not.toContain(code);
    expect((await post('/v1/github/app/finish', { state: start.state }, mac.token)).status).toBe(202);
    expect((await post('/v1/github/app/finish', { state: start.state, code: 'x'.repeat(43) }, mac.token)).status).toBe(403);
    expect(await reposOf(mac.token)).toBeUndefined();
    const done = await post('/v1/github/app/finish', { state: start.state, code }, mac.token);
    expect(done.status).toBe(200);
    expect(((await done.json()) as Json).installations).toMatchObject([{ installationId: '778899', accountLogin: 'lucassimzq', repos: ['lucassimzq/surfers'] }]);
    expect((await post('/v1/github/app/finish', { state: start.state, code }, mac.token)).status).toBe(410);

    // 2. Reject invalid HMAC signature.
    const bad = await call('/v1/webhooks/github', {
      method: 'POST',
      headers: { 'x-github-event': 'ping', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) },
      body: '{}',
    });
    expect(bad.status).toBe(401);

    // 3. Accept valid ping.
    const pingRaw = JSON.stringify({ zen: 'Keep it clean.' });
    const ping = await call('/v1/webhooks/github', {
      method: 'POST',
      headers: { 'x-github-event': 'ping', 'x-hub-signature-256': await hmac256(GH_SECRET, pingRaw) },
      body: pingRaw,
    });
    expect(ping.status).toBe(200);
    expect(await ping.json()).toEqual({ ok: true, pong: true });

    // 4. The installation webhook leaves the list GitHub gave for this person alone.
    const instRaw = JSON.stringify({
      action: 'created',
      installation: { id: 778899, account: { login: 'lucassimzq' }, repository_selection: 'selected' },
      repositories: [{ full_name: 'lucassimzq/surfers' }, { full_name: 'lucassimzq/other' }],
    });
    const instRes = await call('/v1/webhooks/github', {
      method: 'POST',
      headers: { 'x-github-event': 'installation', 'x-hub-signature-256': await hmac256(GH_SECRET, instRaw) },
      body: instRaw,
    });
    expect(instRes.status).toBe(200);

    const status = (await (await call('/v1/github/app', {}, mac.token)).json()) as Json;
    expect(status).toMatchObject({
      configured: true,
      slug: 'surfers-pr',
      installations: [{ installationId: '778899', accountLogin: 'lucassimzq', repos: ['lucassimzq/surfers'] }],
    });

    // 5. Two check_run webhooks for the same PR while Mac is offline -> coalesced into 1 sealed nudge in DO storage!
    for (const action of ['in_progress', 'completed']) {
      const evRaw = JSON.stringify({
        action,
        installation: { id: 778899 },
        repository: { full_name: 'lucassimzq/surfers' },
        check_run: { head_sha: 'sha_abc', pull_requests: [{ number: 30 }] },
      });
      const res = await call('/v1/webhooks/github', {
        method: 'POST',
        headers: { 'x-github-event': 'check_run', 'x-hub-signature-256': await hmac256(GH_SECRET, evRaw) },
        body: evRaw,
      });
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({ ok: true, delivered: 0, queued: 1 });
    }

    // 6. Mac connects over WebSocket -> receives the 1 coalesced sealed nudge and decrypts it cleanly!
    const wsRes = await call('/v1/connect', { headers: { upgrade: 'websocket' } }, mac.token);
    expect(wsRes.status).toBe(101);
    const ws = wsRes.webSocket!;
    const received: Json[] = [];
    ws.accept();
    ws.addEventListener('message', (e) => {
      received.push(JSON.parse(String(e.data)));
    });
    // Wait briefly for queued messages flushed on accept.
    await new Promise((r) => setTimeout(r, 50));
    const nudges = received.filter((m) => m.t === 'pr_nudge');
    expect(nudges).toHaveLength(1);
    // Plaintext never appears on the wire.
    expect(JSON.stringify(nudges[0])).not.toContain('lucassimzq/surfers');
    const plain = await openNudge(kp.privateKey, nudges[0].id, nudges[0].epk, nudges[0].sealed);
    expect(plain).toMatchObject({ repo: 'lucassimzq/surfers', prNumber: 30, headSha: 'sha_abc', event: 'check_run', action: 'completed' });

    // 7. Live webhook while Mac is connected delivers immediately (delivered: 1, queued: 0).
    const prRaw = JSON.stringify({
      action: 'submitted',
      installation: { id: 778899 },
      repository: { full_name: 'lucassimzq/surfers' },
      pull_request: { number: 30, head: { sha: 'sha_abc' } },
    });
    const liveRes = await call('/v1/webhooks/github', {
      method: 'POST',
      headers: { 'x-github-event': 'pull_request_review', 'x-hub-signature-256': await hmac256(GH_SECRET, prRaw) },
      body: prRaw,
    });
    expect(liveRes.status).toBe(202);
    expect(await liveRes.json()).toMatchObject({ ok: true, delivered: 1, queued: 0 });
    await new Promise((r) => setTimeout(r, 50));
    const liveNudge = received.filter((m) => m.t === 'pr_nudge').at(-1)!;
    const livePlain = await openNudge(kp.privateKey, liveNudge.id, liveNudge.epk, liveNudge.sealed);
    expect(livePlain).toMatchObject({ repo: 'lucassimzq/surfers', prNumber: 30, event: 'pull_request_review', action: 'submitted' });

    ws.close();

    // 8. Unlinking stops forwarding.
    const del = await call('/v1/github/app/778899', { method: 'DELETE' }, mac.token);
    expect(del.status).toBe(204);
    const afterStatus = (await (await call('/v1/github/app', {}, mac.token)).json()) as Json;
    expect(afterStatus.installations).toEqual([]);
  });

  it('links only an install the person who approved can see', async () => {
    const mac = await newMac('gh-other@example.com');
    const { state } = (await (await post('/v1/github/app/install', HERE, mac.token)).json()) as Json;
    const { to, asked } = await browser(state, 5001, { id: 9, installs: [{ id: 5002, account: { id: 9, login: 'user9' }, repository_selection: 'all' }], repos: ['user9/x'] });
    expect(to.searchParams.get('code')).toBeNull();
    expect(to.searchParams.get('error')).toBe('1');
    expect(asked.at(-1)!.init.method).toBe('DELETE');
    const done = await post('/v1/github/app/finish', { state }, mac.token);
    expect(done.status).toBe(400);
    expect(((await done.json()) as Json).message).toContain('can’t see that install');
    expect(await reposOf(mac.token)).toBeUndefined();
    // Over: going through GitHub again needs a new start.
    expect((await call(`/v1/github/callback?installation_id=5002&state=${state}`)).status).toBe(410);
  });

  it('says why when the person cancels, or GitHub is down', async () => {
    const mac = await newMac('gh-cancel@example.com');
    for (const [back, says] of [['error=access_denied', 'You cancelled on GitHub.'], ['code=x', 'GitHub didn’t answer']] as const) {
      const { state } = (await (await post('/v1/github/app/install', HERE, mac.token)).json()) as Json;
      vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 502 })));
      expect((await call(`/v1/github/callback?installation_id=5010&state=${state}`)).status).toBe(302);
      expect((await call(`/v1/github/callback?${back}&state=${state}`)).status).toBe(303);
      expect(((await (await post('/v1/github/app/finish', { state }, mac.token)).json()) as Json).message).toContain(says);
    }
  });

  it('is finished by the account that started it, on a computer that can take the browser back', async () => {
    const mac = await newMac('gh-mine@example.com');
    const other = await newMac('gh-not-mine@example.com');
    const { state } = (await (await post('/v1/github/app/install', HERE, mac.token)).json()) as Json;
    const { to } = await browser(state, 5020, { id: 2, installs: [{ id: 5020, account: { id: 2, login: 'user2' }, repository_selection: 'all' }], repos: [] });
    const code = to.searchParams.get('code');
    expect((await post('/v1/github/app/finish', { state, code }, other.token)).status).toBe(410);
    expect((await post('/v1/github/app/finish', { state, code }, mac.token)).status).toBe(200);
    // Every repository of their own account, also ones made later.
    expect(await reposOf(mac.token)).toBe('*');

    const old = await post('/v1/github/app/install', {}, mac.token);
    expect(old.status).toBe(400);
    expect(((await old.json()) as Json).message).toBe('Update Surfers to turn on instant PR updates.');
    expect((await post('/v1/github/app/install', { returnTo: 'local', port: 80 }, mac.token)).status).toBe(400);
    const off = await post('/v1/github/app/install', HERE, mac.token, { ...GH_ENV, GITHUB_CLIENT_SECRET: '' });
    expect(off.status).toBe(503);
    // What is already linked keeps working without the client.
    expect(((await (await call('/v1/github/app', {}, mac.token, { ...GH_ENV, GITHUB_CLIENT_SECRET: '' })).json()) as Json).installations).toHaveLength(1);
  });

  it('tells each person in an organisation only about the repositories they can see', async () => {
    const org = { id: 6001, account: { id: 500, login: 'acme' }, repository_selection: 'all' as const };
    const a = await newMac('gh-a@example.com');
    const b = await newMac('gh-b@example.com');
    const many = Array.from({ length: 130 }, (_, i) => `acme/app-${i}`);
    await link(a.token, 6001, { id: 11, installs: [org], repos: many });
    await link(b.token, 6001, { id: 12, installs: [org], repos: ['acme/site'] });
    expect(await reposOf(a.token)).toHaveLength(130);
    expect(await reposOf(b.token)).toEqual(['acme/site']);
    vi.unstubAllGlobals();

    expect(await hook('check_run', checkRun(6001, 'acme/app-129'))).toMatchObject({ queued: 1 });
    expect(await hook('check_run', checkRun(6001, 'Acme/Site'))).toMatchObject({ queued: 1 });
    expect(await hook('check_run', checkRun(6001, 'acme/payroll'))).toMatchObject({ queued: 0 });

    // A new repository joins the list of the person who added it; a removed one leaves everyone's.
    const change = { action: 'added', installation: org, repository_selection: 'all', sender: { id: 12 } };
    await hook('installation_repositories', { ...change, repositories_added: [{ full_name: 'acme/new' }], repositories_removed: [{ full_name: 'acme/app-0' }] });
    expect(await reposOf(b.token)).toEqual(['acme/new', 'acme/site']);
    expect(await reposOf(a.token)).toHaveLength(129);
    await hook('installation', { action: 'new_permissions_accepted', installation: org, sender: { id: 12 }, repositories: many.map(full_name => ({ full_name })) });
    expect(await reposOf(b.token)).toEqual(['acme/new', 'acme/site']);
  });

  it('follows the install for someone’s own account', async () => {
    const mine = { id: 6100, account: { id: 21, login: 'solo' }, repository_selection: 'selected' as const };
    const mac = await newMac('gh-solo@example.com');
    await link(mac.token, 6100, { id: 21, installs: [mine], repos: ['solo/one'] });
    vi.unstubAllGlobals();
    await hook('installation_repositories', { action: 'added', installation: mine, repository_selection: 'selected', sender: { id: 21 }, repositories_added: [{ full_name: 'solo/two' }] });
    expect(await reposOf(mac.token)).toEqual(['solo/one', 'solo/two']);
    await hook('installation_repositories', { action: 'added', installation: mine, repository_selection: 'all', sender: { id: 21 } });
    expect(await reposOf(mac.token)).toBe('*');
    await hook('installation', { action: 'deleted', installation: mine });
    expect(await reposOf(mac.token)).toBeUndefined();
  });

  it('keeps links from before the check until SAME_DEVICE is on', async () => {
    const mac = await newMac('gh-before@example.com');
    await env.DB.prepare("INSERT INTO github_installations (installation_id, account_id, repos, created_at, updated_at) VALUES ('6200', ?, '*', 1, 1)").bind(mac.account.id).run();
    await hook('installation', { action: 'created', installation: { id: 6200, account: { id: 31, login: 'before' }, repository_selection: 'selected' }, repositories: [{ full_name: 'before/one' }] });
    expect(await reposOf(mac.token)).toEqual(['before/one']);
    expect(await hook('check_run', checkRun(6200, 'before/one'))).toMatchObject({ queued: 1 });
    const on = { ...GH_ENV, SAME_DEVICE: '1' };
    expect(((await (await call('/v1/github/app', {}, mac.token, on)).json()) as Json).installations).toEqual([]);
    expect(await hook('check_run', checkRun(6200, 'before/one'), on)).toMatchObject({ queued: 0 });
  });

  it('has a page for an install made or changed on GitHub itself', async () => {
    expect(await (await call('/v1/github/callback?installation_id=1&setup_action=update')).text()).toContain('Saved on GitHub');
    expect(await (await call('/v1/github/callback?installation_id=1&setup_action=install')).text()).toContain('press Enable');
    expect((await call('/v1/github/callback?installation_id=1&state=nope')).status).toBe(410);
  });
});
