import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { ghVia } from './fake-gh';

/** Accounts answers from the last known GitHub login and asks GitHub again in the background. */
describe('accounts', { timeout: 20_000 }, () => {
  let tmp: string;
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  afterEach(async () => {
    await app?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('does not wait on GitHub once a login is known', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-accounts-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    let login = 'octo-old';
    let asks = 0;
    const slowGitHub = (async (url: string) => {
      asks++;
      await new Promise((r) => setTimeout(r, 800));
      if (String(url).endsWith('/user')) return new Response(JSON.stringify({ login }), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    const start = () => startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true, gh: ghVia(slowGitHub), githubSignIn: { cancel() {} } as any });
    const get = async () => {
      const r = await fetch(`http://127.0.0.1:${app!.port}/api/accounts`, { headers: { 'x-surfers-token': 'tok' } });
      return (await r.json()).github.login as string | undefined;
    };
    // First launch ever: nothing known, so it asks and remembers.
    app = await start();
    expect(await get()).toBe('octo-old');
    await app.close();
    // Next launch: answers at once from what it remembered, and asks GitHub behind the scenes.
    login = 'octo-new';
    asks = 0;
    app = await start();
    const events: string[] = [];
    const ctl = new AbortController();
    void fetch(`http://127.0.0.1:${app.port}/api/events?t=tok`, { signal: ctl.signal })
      .then(async (r) => {
        const dec = new TextDecoder();
        for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) for (const m of dec.decode(chunk).matchAll(/data: (\S+)/g)) events.push(m[1]);
      })
      .catch(() => undefined);
    await new Promise((r) => setTimeout(r, 100));
    const t0 = performance.now();
    expect(await get()).toBe('octo-old');
    expect(performance.now() - t0).toBeLessThan(500);
    const end = Date.now() + 5000;
    while ((await get()) !== 'octo-new' && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    expect(await get()).toBe('octo-new');
    expect(asks).toBe(1);
    // The window heard that the login changed, so it asks for accounts again (review).
    expect(events).toContain('accounts');
    ctl.abort();
  });
});
