import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ghVia } from './fake-gh';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { Bitbucket, GitHub, githubMergeable } from '../src/server/hosts';
import crypto from 'node:crypto';
import { BITBUCKET_ACTIVE_EVERY, BITBUCKET_EVERY, GITHUB_ACTIVE_EVERY, GITHUB_EVERY, GITHUB_QUIET_EVERY, GITHUB_WEBHOOK_AUTOMERGE_EVERY, GITHUB_WEBHOOK_EVERY, HostHints, IDLE_EVERY, RateLimited, everyFor, nextDelay, pool } from '../src/server/pr-poll';
import { newKeyPair, openPrNudge } from '../src/server/relay-crypto';
import type { Folder, PullRequest } from '../src/shared/types';

const folder = { host: 'github', owner: 'me', repo: 'app' } as Folder;
const pr = (id: string, host: PullRequest['host'] = 'github') => ({ id, host, state: 'open', number: 1 }) as PullRequest;
const json = (b: unknown, headers: Record<string, string> = {}, status = 200) => new Response(JSON.stringify(b), { status, headers });

describe('pull request schedule', () => {
  it('checks GitHub every 45 seconds, Bitbucket every 2 minutes, and idles with none open', () => {
    const hints = { github: new HostHints(), bitbucket: new HostHints() };
    const of = (h: PullRequest['host']) => hints[h as 'github'];
    const now = 1_000_000;
    expect(nextDelay([], new Map(), of, now)).toBe(IDLE_EVERY);
    // Never checked: due at once (the floor is a second).
    expect(nextDelay([pr('a')], new Map(), of, now)).toBe(1000);
    expect(nextDelay([pr('a')], new Map([['a', now]]), of, now)).toBe(GITHUB_EVERY);
    expect(nextDelay([pr('b', 'bitbucket')], new Map([['b', now]]), of, now)).toBe(BITBUCKET_EVERY);
    expect(nextDelay([pr('a'), pr('b', 'bitbucket')], new Map([['a', now - 30_000], ['b', now]]), of, now)).toBe(15_000);
    // GitHub asked for a slower pace, then rate limited us.
    hints.github.pollMs = 90_000;
    expect(nextDelay([pr('a')], new Map([['a', now]]), of, now)).toBe(90_000);
    hints.github.until = now + 200_000;
    expect(nextDelay([pr('a')], new Map([['a', now]]), of, now)).toBe(200_000);
    // Adaptive intervals: faster when CI is pending or auto-merge is armed, slower for drafts or waiting on review.
    hints.github.pollMs = 0;
    hints.github.until = 0;
    expect(nextDelay([{ ...pr('a'), checks: 'pending' }], new Map([['a', now]]), of, now)).toBe(GITHUB_ACTIVE_EVERY);
    expect(nextDelay([{ ...pr('a'), autoMerge: { mode: 'app', method: 'squash', armedAt: now } }], new Map([['a', now]]), of, now)).toBe(GITHUB_ACTIVE_EVERY);
    expect(nextDelay([{ ...pr('a'), draft: true }], new Map([['a', now]]), of, now)).toBe(GITHUB_QUIET_EVERY);
    expect(nextDelay([{ ...pr('a'), mergeable: 'blocked' }], new Map([['a', now]]), of, now)).toBe(GITHUB_QUIET_EVERY);
    expect(nextDelay([{ ...pr('b', 'bitbucket'), checks: 'pending' }], new Map([['b', now]]), of, now)).toBe(BITBUCKET_ACTIVE_EVERY);
    // Live GitHub App webhooks drop polling to a 10-min safety net (60s if app-side auto-merge is armed).
    expect(everyFor({ ...pr('a'), checks: 'pending' }, undefined, { webhook: true })).toBe(GITHUB_WEBHOOK_EVERY);
    expect(everyFor({ ...pr('a'), autoMerge: { mode: 'app', method: 'squash', armedAt: now } }, undefined, { webhook: true })).toBe(GITHUB_WEBHOOK_AUTOMERGE_EVERY);
    expect(nextDelay([pr('a')], new Map([['a', now]]), of, now, () => true)).toBe(IDLE_EVERY);
  });

  it('opens E2E-sealed PR nudges from Relay and rejects tampered ids or wrong keys', () => {
    const mac = newKeyPair();
    const other = newKeyPair();
    const nudgeId = 'ndg_123';
    const plain = { repo: 'lucassimzq/surfers', prNumber: 30, headSha: 'abc', event: 'check_run', action: 'completed', at: 1234 };
    // Simulate Relay's WebCrypto sealPrNudge (ephemeral X25519 -> HKDF-SHA256 -> AES-256-GCM).
    const eph = newKeyPair();
    const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'X25519', x: eph.publicKey, d: eph.privateKey }, format: 'jwk' });
    const pub = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: mac.publicKey }, format: 'jwk' });
    const shared = crypto.diffieHellman({ privateKey: priv, publicKey: pub });
    const aes = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.from('surfers-pr-nudge-v1'), Buffer.from(nudgeId), 32));
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', aes, iv);
    c.setAAD(Buffer.from(nudgeId));
    const ct = Buffer.concat([c.update(JSON.stringify(plain), 'utf8'), c.final()]);
    const sealed = Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64url');

    expect(openPrNudge(mac, nudgeId, eph.publicKey, sealed)).toEqual(plain);
    expect(openPrNudge(mac, 'wrong_id', eph.publicKey, sealed)).toBeNull();
    expect(openPrNudge(other, nudgeId, eph.publicKey, sealed)).toBeNull();
  });

  it('runs at most a few at once', async () => {
    let running = 0;
    let most = 0;
    await pool([1, 2, 3, 4, 5, 6, 7], 3, async () => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
    });
    expect(most).toBe(3);
  });
});

describe('conditional requests', () => {
  it('sends the ETag back and uses the old answer on a 304, including legacy commit statuses', async () => {
    const sent: (string | undefined)[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      const h = init.headers as Record<string, string>;
      const u = String(url);
      const etag = u.includes('/check-runs') ? '"c1"' : u.includes('/status') ? '"s1"' : '"p1"';
      sent.push(h['If-None-Match']);
      if (h['If-None-Match'] === etag) return new Response(null, { status: 304, headers: { etag } });
      if (u.includes('/check-runs')) return json({ check_runs: [{ id: 1, name: 'ci', status: 'completed', conclusion: 'success' }] }, { etag });
      if (u.includes('/status')) return json({ statuses: [] }, { etag });
      return json({ state: 'open', merged: false, head: { sha: 'abc' }, base: { ref: 'main' }, mergeable: false, mergeable_state: 'dirty' }, { etag });
    }) as never;
    const hints = new HostHints();
    const gh = new GitHub('t', fake, 'https://api', hints);
    const first = await gh.refresh(folder, 1);
    expect(first).toMatchObject({ state: 'open', checks: 'pass', headSha: 'abc', mergeable: 'conflicts' });
    expect(sent).toEqual([undefined, undefined, undefined]);
    const again = await gh.refresh(folder, 1);
    expect(again).toEqual(first);
    expect(sent.slice(3)).toEqual(['"p1"', '"c1"', '"s1"']);
  });

  it('catches failing legacy commit statuses and uses the newest check run on re-runs', async () => {
    const fake = (async (url: string) => {
      const u = String(url);
      if (u.includes('/check-runs')) {
        return json({
          check_runs: [
            { id: 1, name: 'test', status: 'completed', conclusion: 'failure', started_at: '2026-12-01T10:00:00Z' },
            { id: 2, name: 'test', status: 'completed', conclusion: 'success', started_at: '2026-12-01T10:05:00Z' },
          ],
        });
      }
      if (u.includes('/status')) return json({ statuses: [{ context: 'vercel', state: 'failure' }] });
      return json({ state: 'open', merged: false, head: { sha: 'abc' }, base: { ref: 'main' }, mergeable_state: 'clean' });
    }) as never;
    const gh = new GitHub('t', fake, 'https://api', new HostHints());
    expect((await gh.refresh(folder, 1)).checks).toBe('fail');
  });

  it('reads mergeable_state', () => {
    for (const s of ['clean', 'unstable', 'has_hooks', 'behind']) expect(githubMergeable({ mergeable_state: s })).toBe('clean');
    expect(githubMergeable({ mergeable_state: 'dirty' })).toBe('conflicts');
    expect(githubMergeable({ mergeable_state: 'blocked' })).toBe('blocked');
    expect(githubMergeable({ mergeable_state: 'draft' })).toBe('blocked');
    expect(githubMergeable({ mergeable_state: 'unknown' })).toBe('unknown');
    expect(githubMergeable({})).toBe('unknown');
  });

  it('uses Bitbucket ETags when it sends them, and leaves mergeable unset', async () => {
    let n = 0;
    const fake = (async (url: string, init: RequestInit) => {
      n++;
      const h = init.headers as Record<string, string>;
      if (String(url).endsWith('/statuses')) return json({ values: [] });
      if (h['If-None-Match'] === '"b"') return new Response(null, { status: 304, headers: { etag: '"b"' } });
      return json({ state: 'OPEN', source: { commit: { hash: 'def' } } }, { etag: '"b"' });
    }) as never;
    const bb = new Bitbucket('u', 't', fake, 'https://bb', new HostHints());
    const a = await bb.refresh({ ...folder, host: 'bitbucket' }, 3);
    expect(await bb.refresh({ ...folder, host: 'bitbucket' }, 3)).toEqual(a);
    expect(a.mergeable).toBeUndefined();
    expect(n).toBe(4);
  });
});

describe('rate limits', () => {
  it('waits until x-ratelimit-reset, then asks nothing until then', async () => {
    let now = 1_000_000;
    let n = 0;
    const fake = (async () => {
      n++;
      return json({ message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000 + 600) }, 403);
    }) as never;
    const hints = new HostHints(() => now);
    const gh = new GitHub('t', fake, 'https://api', hints);
    await expect(gh.refresh(folder, 1)).rejects.toBeInstanceOf(RateLimited);
    expect(hints.until).toBe(now + 600_000);
    await expect(gh.refresh(folder, 1)).rejects.toBeInstanceOf(RateLimited);
    expect(n).toBe(1);
    now += 600_000;
    await expect(gh.refresh(folder, 1)).rejects.toBeInstanceOf(RateLimited);
    expect(n).toBe(2);
  });

  it('follows retry-after, else waits a minute and doubles', async () => {
    const now = 5_000_000;
    const hints = new HostHints(() => now);
    expect(hints.limited(new Response('', { status: 429, headers: { 'retry-after': '30' } }))).toBe(now + 30_000);
    hints.until = 0;
    expect(hints.limited(new Response('', { status: 429 }))).toBe(now + 120_000);
    hints.until = 0;
    hints.answered(new Response('{}'));
    expect(hints.limited(new Response('', { status: 429 }))).toBe(now + 60_000);
  });

  it('treats a plain 403 as an error, not a reason to wait', async () => {
    const hints = new HostHints();
    const gh = new GitHub('t', (async () => json({ message: 'Resource not accessible' }, {}, 403)) as never, 'https://api', hints);
    await expect(gh.refresh(folder, 1)).rejects.toThrow(/403 Resource not accessible/);
    expect(hints.until).toBe(0);
  });

  it('respects x-poll-interval', async () => {
    const hints = new HostHints();
    hints.answered(new Response('{}', { headers: { 'x-poll-interval': '60' } }));
    expect(hints.pollMs).toBe(60_000);
  });
});

describe('polling through the app', () => {
  let tmp: string;
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  afterEach(async () => {
    vi.useRealTimers();
    await app?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('checks right after opening, skips what is not due, gets 304s, and marks the task merged once merged', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-poll-'));
    const bare = path.join(tmp, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    const a = path.join(tmp, 'app');
    fs.mkdirSync(a);
    const g = (...x: string[]) => execFileSync('git', x, { cwd: a });
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(a, 'README.md'), '# app\n');
    g('add', '.');
    g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
    g('remote', 'add', 'origin', 'git@github.com:me/app.git');
    g('remote', 'set-url', '--push', 'origin', bare);
    let merged = false;
    const asks: { inm?: string; status: number }[] = [];
    const fake: typeof fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith('/user')) return json({ login: 'me' });
      if (u.endsWith('/pulls') && init?.method === 'POST') return json({ number: 7, html_url: 'https://github.com/me/app/pull/7', head: { sha: 'abc' } });
      if (u.endsWith('/pulls/7')) {
        const inm = (init?.headers as Record<string, string>)['If-None-Match'];
        const etag = merged ? '"merged"' : '"open"';
        const status = inm === etag ? 304 : 200;
        asks.push({ inm, status });
        if (status === 304) return new Response(null, { status, headers: { etag } });
        return json({ merged, state: merged ? 'closed' : 'open', head: { sha: 'abc' }, mergeable: true, mergeable_state: 'clean' }, { etag });
      }
      if (u.includes('/check-runs')) return json({ check_runs: [] });
      return new Response('{}', { status: 404 });
    }) as never;
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', fetch: fake, gh: ghVia(fake) });
    const api = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${app!.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return r.json();
    };
    const p = await api('POST', '/api/projects', { name: 'P', folders: [a] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const t = (await api('GET', '/api/state')).tasks[0];
    await api('POST', `/api/tasks/${t.id}/open-pr`);
    // Opening it checks at once, without waiting for the next round; a timer round right after asks nothing.
    await app.orch.refreshPrs(false);
    expect(asks).toEqual([{ inm: undefined, status: 200 }]);
    expect((await api('GET', '/api/state')).prs[0].mergeable).toBe('clean');
    // Three "check now"s at once don't overlap: one check, and one more queued behind it.
    await Promise.all([app.orch.refreshPrs(), app.orch.refreshPrs(), app.orch.refreshPrs()]);
    expect(asks.length).toBe(3);

    // 46 seconds later it is due, and unchanged: a 304.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 46_000);
    await app.orch.refreshPrs(false);
    expect(asks.at(-1)).toEqual({ inm: '"open"', status: 304 });
    expect((await api('GET', '/api/state')).tasks[0].status).not.toBe('done');

    // Merged on GitHub: the next round sees it and the task settles as merged (still Ready).
    merged = true;
    vi.setSystemTime(Date.now() + 46_000);
    await app.orch.refreshPrs(false);
    expect(asks.at(-1)).toEqual({ inm: '"open"', status: 200 });
    const s = await api('GET', '/api/state');
    expect(s.prs[0].state).toBe('merged');
    expect(s.prs[0].mergeable).toBeUndefined();
    expect(s.tasks[0]).toMatchObject({ status: 'ready', settled: { kind: 'merged' } });
  });
});
