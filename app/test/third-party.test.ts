import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkEndpoint, endpointId, endpointModels, modelIds, sameHost } from '../src/server/api-endpoints';
import { openrouterCredit, openrouterModels, openrouterSignIn, checkOpenrouterKey, authUrl, pkcePair } from '../src/server/openrouter';
import { OPENCODE_VERSION } from '../src/server/opencode';
import { ProgramInstalls, programOf } from '../src/server/program-install';
import { tarProgram } from '../src/server/platform.js';
import { modelChoices } from '../src/server/prompts';
import { API_PRESETS, isLocalUrl, modelsAfterTest } from '../src/shared/api-presets';

const WIN = process.platform === 'win32';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-third-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('OpenRouter', () => {
  it('lists the models a chat can use, newest first, with prices per million tokens', () => {
    const list = openrouterModels({
      data: [
        { id: 'old/model', name: 'Old: Model', created: 1, supported_parameters: ['tools'], pricing: { prompt: '0.000003', completion: '0.000015' } },
        { id: 'moonshotai/kimi-k3', name: 'MoonshotAI: Kimi K3', created: 9, supported_parameters: ['tools', 'reasoning'], pricing: { prompt: '0.0000006', completion: '0.0000025' } },
        { id: 'moonshotai/kimi-k3:batch', name: 'MoonshotAI: Kimi K3 (batch)', created: 9, supported_parameters: ['tools'], endpoints: ['/api/v1/batches'] },
        { id: 'batches/only', name: 'Batches only', created: 9, supported_parameters: ['tools'], endpoints: ['/api/v1/batches'] },
        { id: '~moonshotai/kimi-latest', name: 'MoonshotAI: Kimi Latest', created: 9, supported_parameters: ['tools'] },
        { id: 'no/tools', name: 'No tools', created: 5, supported_parameters: ['temperature'] },
        { id: 'openrouter/auto', name: 'Auto Router', created: 3, supported_parameters: ['tools'], endpoints: ['/api/v1/chat/completions', '/api/v1/messages'], pricing: { prompt: '-1', completion: '-1' } },
      ],
    });
    expect(list).toEqual([
      { id: 'moonshotai/kimi-k3', label: 'Kimi K3', efforts: [], price: { in: 0.6, out: 2.5 } },
      { id: 'openrouter/auto', label: 'Auto Router', efforts: [], isDefault: true },
      { id: 'old/model', label: 'Model', efforts: [], price: { in: 3, out: 15 } },
    ]);
    expect(openrouterModels(null)).toEqual([]);
  });

  it('reads a key’s credit: a limit only when the key has one', () => {
    expect(openrouterCredit({ data: { usage: 4.12, limit: 20, limit_remaining: 15.88, usage_daily: 0.38 } })?.credit).toEqual({ used: 4.12, limit: 20, left: 15.88, today: 0.38 });
    expect(openrouterCredit({ data: { usage: 1.5, limit: null } })?.credit).toEqual({ used: 1.5 });
    // A weekly limit: `usage` is all the key ever used, the limit only this week's.
    expect(openrouterCredit({ data: { usage: 200, limit: 20, limit_remaining: 15 } })?.credit).toEqual({ used: 5, limit: 20, left: 15 });
    expect(openrouterCredit({})).toBeNull();
  });

  it('checks a pasted key’s shape, then asks OpenRouter', async () => {
    await expect(checkOpenrouterKey('sk-ant-123')).rejects.toThrow(/starts with sk-or-/);
    const fx = (async (_u: any, init: any) => new Response('{}', { status: init.headers.Authorization === 'Bearer sk-or-v1-' + 'a'.repeat(30) ? 200 : 401 })) as typeof fetch;
    await expect(checkOpenrouterKey('sk-or-v1-' + 'a'.repeat(30), fx)).resolves.toBeUndefined();
    await expect(checkOpenrouterKey('sk-or-v1-' + 'b'.repeat(30), fx)).rejects.toThrow('OpenRouter didn’t accept that key.');
  });

  it('PKCE: an S256 challenge of the verifier, sent to OpenRouter’s page with the callback', () => {
    const { verifier, challenge } = pkcePair();
    expect(challenge).toBe(crypto.createHash('sha256').update(verifier).digest('base64url'));
    const u = new URL(authUrl('http://localhost:5555/callback/abc', challenge));
    expect(u.origin + u.pathname).toBe('https://openrouter.ai/auth');
    expect(Object.fromEntries(u.searchParams)).toEqual({ callback_url: 'http://localhost:5555/callback/abc', code_challenge: challenge, code_challenge_method: 'S256' });
  });

  it('signs in through the browser: the callback brings a code, traded for a key', async () => {
    let sent: any;
    const fx = (async (url: any, init: any) => {
      sent = { url: String(url), body: JSON.parse(init.body) };
      return Response.json({ key: 'sk-or-v1-handed-over' });
    }) as typeof fetch;
    const ctl = new AbortController();
    let challenge = '';
    const key = await openrouterSignIn({
      fx,
      signal: ctl.signal,
      // "The browser": follows OpenRouter's redirect back to the app with a code (and a wrong path first).
      open: (page) => {
        const u = new URL(page);
        challenge = u.searchParams.get('code_challenge')!;
        const cb = new URL(u.searchParams.get('callback_url')!);
        expect(cb.hostname).toBe('localhost');
        const base = `http://127.0.0.1:${cb.port}`;
        // Something else on the port, even a request that makes no sense, doesn't end the sign-in.
        net.connect(Number(cb.port), '127.0.0.1').end('GET // HTTP/1.1\r\nHost: x\r\n\r\n');
        void fetch(`${base}/callback/wrong-state?code=x`).then((r) => expect(r.status).toBe(404)).then(() => fetch(`${base}${cb.pathname}?code=the-code`));
      },
    });
    expect(key).toBe('sk-or-v1-handed-over');
    expect(sent.url).toBe('https://openrouter.ai/api/v1/auth/keys');
    expect(sent.body.code).toBe('the-code');
    expect(sent.body.code_challenge_method).toBe('S256');
    expect(crypto.createHash('sha256').update(sent.body.code_verifier).digest('base64url')).toBe(challenge);
  });

  it('a sign-in you cancel or that times out stops listening', async () => {
    const ctl = new AbortController();
    const p = openrouterSignIn({ fx: fetch, signal: ctl.signal, open: () => setTimeout(() => ctl.abort(), 20) });
    await expect(p).rejects.toThrow('Stopped');
    await expect(openrouterSignIn({ fx: fetch, signal: new AbortController().signal, open: () => undefined, timeoutMs: 30 })).rejects.toThrow(/took too long/);
  });

  it('prompts name the newest few of a long list, not hundreds', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ id: `v/m${i}`, label: `M${i}`, efforts: [] }));
    const text = modelChoices(many);
    expect(text).toMatch(/M0 \(v\/m0\)/);
    expect(text).toMatch(/M24 \(v\/m24\), and 275 more \(any of its model ids works\)$/);
    expect(text).not.toMatch(/M25 /);
  });
});

describe('Your own API', () => {
  /** A server's model list by URL: answers, refusals (401), or nothing there. */
  const server = (routes: Record<string, number | object>) =>
    (async (url: any, init: any) => {
      const r = routes[String(url)];
      if (r === undefined) return new Response('nope', { status: 404 });
      if (typeof r === 'number') return new Response('x', { status: r });
      (server as any).last = init?.headers;
      return Response.json(r);
    }) as typeof fetch;

  it('a saved key only goes back to the server it was saved for', () => {
    expect(sameHost('https://api.moonshot.ai/anthropic', ' https://api.moonshot.ai/v1 ')).toBe(true);
    for (const other of ['https://api.moonshot.ai.example.com/anthropic', 'http://api.moonshot.ai/anthropic', 'https://api.moonshot.ai:8443/anthropic', 'not a url', '']) expect(sameHost('https://api.moonshot.ai/anthropic', other), other).toBe(false);
  });

  it('finds the OpenAI format as typed, or with /v1 added', async () => {
    expect(await checkEndpoint(server({ 'https://api.deepseek.com/v1/models': { data: [{ id: 'deepseek-chat' }, { id: 'deepseek-coder' }] } }), { baseUrl: 'https://api.deepseek.com/v1/', key: 'sk-1' })).toEqual({ format: 'openai', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-coder'] });
    expect(await checkEndpoint(server({ 'http://localhost:11434/v1/models': { data: [{ id: 'llama5:8b' }] } }), { baseUrl: 'http://localhost:11434' })).toMatchObject({ format: 'openai', baseUrl: 'http://localhost:11434/v1', models: ['llama5:8b'] });
  });

  it('falls back to the Anthropic format, sending the key both ways', async () => {
    let headers: any;
    const fx = (async (url: any, init: any) => {
      if (String(url) !== 'https://api.moonshot.ai/anthropic/v1/models') return new Response('', { status: 404 });
      headers = init.headers;
      return Response.json({ data: [{ id: 'kimi-k3', type: 'model' }] });
    }) as typeof fetch;
    expect(await checkEndpoint(fx, { baseUrl: 'https://api.moonshot.ai/anthropic', key: 'sk-k' })).toEqual({ format: 'anthropic', baseUrl: 'https://api.moonshot.ai/anthropic', models: ['kimi-k3'] });
    expect(headers).toMatchObject({ 'x-api-key': 'sk-k', Authorization: 'Bearer sk-k', 'anthropic-version': '2023-06-01' });
    // A gateway whose URL doesn't say: an Anthropic-style list under /v1 is read as Anthropic, not OpenAI.
    const gw = server({ 'https://gw.example.com/v1/models': { data: [{ id: 'claude-x', type: 'model', display_name: 'X' }] } });
    expect(await checkEndpoint(gw, { baseUrl: 'https://gw.example.com' })).toEqual({ format: 'anthropic', baseUrl: 'https://gw.example.com', models: ['claude-x'] });
  });

  it('uses the names given when it lists none; asks for them when there are none', async () => {
    const fx = server({ 'https://api.z.ai/api/anthropic/v1/models': { data: [] }, 'https://api.z.ai/api/anthropic/v1/messages': {} });
    expect(await checkEndpoint(fx, { baseUrl: 'https://api.z.ai/api/anthropic', format: 'anthropic', models: ['glm-5.4'] })).toEqual({ format: 'anthropic', baseUrl: 'https://api.z.ai/api/anthropic', models: ['glm-5.4'] });
    expect(await checkEndpoint(fx, { baseUrl: 'https://api.z.ai/api/anthropic', format: 'anthropic' })).toEqual({ format: 'anthropic', baseUrl: 'https://api.z.ai/api/anthropic', models: [], unlisted: true });
  });

  it('a service with no list: one short message to the first name says whether the key works', async () => {
    const sent: any[] = [];
    const says = (status: number, body: unknown = {}) =>
      (async (url: any, init: any) => {
        if (init?.method !== 'POST') return new Response('', { status: 404 });
        sent.push({ url: String(url), body: JSON.parse(init.body), headers: init.headers });
        return new Response(JSON.stringify(body), { status });
      }) as typeof fetch;
    const kimi = { baseUrl: 'https://api.moonshot.ai/anthropic', format: 'anthropic' as const, key: 'sk-k', models: ['kimi-k3.1-pro', 'kimi-k3'] };
    expect(await checkEndpoint(says(200), kimi)).toEqual({ format: 'anthropic', baseUrl: kimi.baseUrl, models: kimi.models });
    expect(sent).toEqual([{ url: 'https://api.moonshot.ai/anthropic/v1/messages', body: { model: 'kimi-k3.1-pro', max_tokens: 16, messages: [{ role: 'user', content: 'Hi' }] }, headers: expect.objectContaining({ 'x-api-key': 'sk-k' }) }]);
    await checkEndpoint(says(200), { baseUrl: 'https://gw.example.com/v1', format: 'openai', models: ['m'] });
    expect(sent.at(-1).url).toBe('https://gw.example.com/v1/chat/completions');
    await expect(checkEndpoint(says(401), kimi)).rejects.toThrow('didn’t accept the key');
    await expect(checkEndpoint(says(200, { code: 401, msg: 'token expired', success: false }), kimi)).rejects.toThrow('didn’t accept the key');
    await expect(checkEndpoint(says(404), kimi)).rejects.toThrow('no model called kimi-k3.1-pro');
    await expect(checkEndpoint(says(502), kimi)).rejects.toThrow(/error \(502\)/);
    // Out of credit or too many at once: the key and the URL are right.
    for (const s of [402, 429]) expect(await checkEndpoint(says(s), kimi)).toMatchObject({ models: kimi.models });
  });

  it('says why when the key is refused, it can’t be reached or the URL is incomplete', async () => {
    await expect(checkEndpoint(server({ 'https://gw.example.com/v1/models': 401 }), { baseUrl: 'https://gw.example.com/v1', key: 'bad' })).rejects.toThrow('The endpoint didn’t accept the key.');
    // Z.ai's list says so in the body of a 200.
    await expect(checkEndpoint(server({ 'https://api.z.ai/api/anthropic/v1/models': { code: 401, msg: 'token expired or incorrect', success: false } }), { baseUrl: 'https://api.z.ai/api/anthropic', format: 'anthropic', key: 'bad', models: ['glm-5.4'] })).rejects.toThrow('The endpoint didn’t accept the key.');
    const down = (async () => Promise.reject(new TypeError('fetch failed'))) as any;
    await expect(checkEndpoint(down, { baseUrl: 'http://localhost:1234/v1' })).rejects.toThrow(/Couldn’t reach it/);
    // Also with the format and names filled in by a preset.
    await expect(checkEndpoint(down, { baseUrl: 'https://api.z.ai/api/anthropic', format: 'anthropic', models: ['glm-5.4'] })).rejects.toThrow(/Couldn’t reach it/);
    await expect(checkEndpoint(server({}), { baseUrl: 'api.example.com' })).rejects.toThrow(/starting with https/);
  });

  it('Auto: a refusal of one format’s key isn’t the last word', async () => {
    const xOnly = (async (_u: any, init: any) => (init.headers['x-api-key'] === 'good' ? Response.json({ data: [{ id: 'm', type: 'model' }] }) : new Response('', { status: 401 }))) as typeof fetch;
    expect(await checkEndpoint(xOnly, { baseUrl: 'https://gw.example.com', key: 'good' })).toEqual({ format: 'anthropic', baseUrl: 'https://gw.example.com', models: ['m'] });
    await expect(checkEndpoint(xOnly, { baseUrl: 'https://gw.example.com', key: 'bad' })).rejects.toThrow('didn’t accept the key');
  });

  it('never follows a redirect with the key', async () => {
    const seen: any[] = [];
    const fx = (async (_u: any, init: any) => (seen.push(init.redirect), new Response('', { status: 307, headers: { location: 'https://else.example.com' } }))) as typeof fetch;
    await expect(checkEndpoint(fx, { baseUrl: 'https://gw.example.com', format: 'openai', key: 'k', models: ['m'] })).rejects.toThrow(/another address/);
    expect(new Set(seen)).toEqual(new Set(['manual']));
  });

  it('a service’s own list replaces a preset’s names, not yours', () => {
    const found = { models: ['a', 'b', 'c'] };
    expect(modelsAfterTest('a, b', ['a', 'b'], found)).toBe('a, b, c');
    expect(modelsAfterTest('', undefined, found)).toBe('a, b, c');
    expect(modelsAfterTest('b', ['a', 'b'], found)).toBe('b');
    expect(modelsAfterTest('a, b', ['a', 'b'], { models: [], unlisted: true })).toBe('a, b');
  });

  it('ids, lists and presets', () => {
    expect(endpointId('Moonshot (Kimi)', [])).toBe('moonshot-kimi');
    expect(endpointId('Moonshot (Kimi)', ['moonshot-kimi'])).toBe('moonshot-kimi-2');
    expect(endpointId('!!!', [])).toBe('api');
    expect(modelIds({ models: [{ name: 'qwen:7b' }, { name: 'qwen:7b' }, { model: 'a' }] })).toEqual(['a', 'qwen:7b']);
    expect(endpointModels([{ id: 'k', name: 'Kimi', baseUrl: 'x', format: 'openai', models: ['a', 'b'] }])).toEqual([
      { id: 'k/a', label: 'a', efforts: [], group: 'Kimi' },
      { id: 'k/b', label: 'b', efforts: [], group: 'Kimi' },
    ]);
    expect(isLocalUrl('http://localhost:11434/v1')).toBe(true);
    expect(isLocalUrl('https://api.deepseek.com')).toBe(false);
    for (const p of API_PRESETS) expect(p.baseUrl).toMatch(/^https?:\/\//);
    // Services that list no models in the Anthropic format need names to offer.
    for (const p of API_PRESETS) if (p.format === 'anthropic') expect(p.models?.length, p.id).toBeGreaterThan(0);
    expect(API_PRESETS.filter((p) => !p.keyUrl).map((p) => p.id)).toEqual(['ollama', 'lmstudio', 'litellm']);
  });
});

describe('installing OpenCode', () => {
  /** A stand-in for @opencode/cli-<system>-<chip>: package/bin/opencode that prints its arguments. */
  function tarball(withBin = true): Buffer {
    const dir = fs.mkdtempSync(path.join(tmp, 'pkg-'));
    fs.mkdirSync(path.join(dir, 'package', 'bin'), { recursive: true });
    if (withBin) fs.writeFileSync(path.join(dir, 'package', 'bin', 'opencode'), '#!/bin/sh\necho "opencode $@"\n', { mode: 0o755 });
    execFileSync(tarProgram(), ['-czf', path.join(dir, 'p.tgz'), '-C', dir, 'package']);
    return fs.readFileSync(path.join(dir, 'p.tgz'));
  }
  function registry(tgz: Buffer, o: { badSum?: boolean; version?: string } = {}) {
    const asked: string[] = [];
    const integrity = 'sha512-' + crypto.createHash('sha512').update(o.badSum ? Buffer.from('other') : tgz).digest('base64');
    const url = `https://registry.npmjs.org/@opencode/cli-darwin-arm64/-/cli-darwin-arm64-${OPENCODE_VERSION}.tgz`;
    const fx = (async (u: any) => {
      asked.push(String(u));
      if (String(u) === `https://registry.npmjs.org/@opencode%2Fcli-darwin-arm64/${OPENCODE_VERSION}`) return Response.json({ version: o.version || OPENCODE_VERSION, dist: { integrity, tarball: url } });
      if (String(u) === url) return new Response(tgz, { headers: { 'content-length': String(tgz.length) } });
      return new Response('', { status: 404 });
    }) as typeof fetch;
    return { fx, asked };
  }
  const opts = { os: 'darwin', arch: 'arm64' };

  it.skipIf(WIN)('downloads the pinned build for this Mac, checks npm’s checksum, keeps it in the app’s folder', async () => {
    const data = path.join(tmp, 'd1');
    const r = registry(tarball());
    const ins = new ProgramInstalls(data, { fx: r.fx, ...opts });
    expect(ins.ownOpencode()).toBeUndefined();
    const p = ins.install('opencode');
    // OpenRouter and Your own API show OpenCode's download as theirs.
    expect(ins.state('openrouter')).toMatchObject({ state: 'installing', progress: 0 });
    expect(ins.state('custom')).toBe(ins.state('opencode'));
    await p;
    expect(ins.state('opencode')).toBeUndefined();
    const bin = ins.ownOpencode()!;
    expect(bin).toBe(path.join(data, 'opencode-cli', OPENCODE_VERSION, 'opencode'));
    expect(execFileSync(bin, ['acp']).toString().trim()).toBe('opencode acp');
    expect(programOf('openrouter')).toBe('opencode');
    expect(programOf('grok')).toBe('grok');
  });

  it.skipIf(WIN)('throws away a download that doesn’t match, or the wrong version', async () => {
    const data = path.join(tmp, 'd2');
    const bad = new ProgramInstalls(data, { fx: registry(tarball(), { badSum: true }).fx, ...opts });
    await bad.install('opencode');
    expect(bad.state('opencode')).toEqual({ state: 'failed', error: 'The download didn’t match npm’s checksum, so it was thrown away.' });
    expect(bad.ownOpencode()).toBeUndefined();
    const other = new ProgramInstalls(data, { fx: registry(tarball(), { version: '9.9.9' }).fx, ...opts });
    await other.install('opencode');
    expect(other.state('opencode')?.error).toMatch(/no checksum/);
    const empty = new ProgramInstalls(data, { fx: registry(tarball(false)).fx, ...opts });
    await empty.install('opencode');
    expect(empty.state('opencode')?.error).toMatch(/wasn’t in the download/);
  });
});
