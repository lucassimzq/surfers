// When the background server doesn't answer at all (force quit, crash, restarting), the window's requests used to
// fail with the browser's own words, "Load failed", and Settings → AI & Usage showed its loading foam forever.
// api() now says what happened, tries reads again for a few seconds while the Mac app brings the server back,
// never sends a write twice, and gives up on a slow request when asked to.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

type Api = typeof import('../src/ui/api');
let m: Api;

beforeAll(async () => {
  // api.ts reads its token from the page's address when it loads.
  const store = new Map<string, string>();
  vi.stubGlobal('location', { href: 'http://127.0.0.1:4317/?t=tok' });
  vi.stubGlobal('history', { replaceState: () => {} });
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  m = await import('../src/ui/api');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.stubGlobal('location', { href: 'http://127.0.0.1:4317/' });
});

/** fetch as WebKit does it with nothing listening on the port. */
const refused = () => Promise.reject(new TypeError('Load failed'));
const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));

describe('api() when the server is unreachable', () => {
  it('says the server is unreachable, not "Load failed", and sends a message only once', async () => {
    const fetch = vi.fn(refused);
    vi.stubGlobal('fetch', fetch);
    const err = await m.api('POST', '/api/projects/p1/messages', { text: 'hi' }).catch((e) => e);
    expect(err.message).toBe(m.UNREACHABLE);
    expect(err.message).not.toMatch(/load failed/i);
    expect(err.status).toBe(0);
    expect(m.isUnreachable(err)).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('tries a read again while the server comes back', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockImplementationOnce(refused).mockImplementationOnce(refused).mockImplementation(() => ok({ fine: true }));
    vi.stubGlobal('fetch', fetch);
    const got = m.api('GET', '/api/image-makers');
    await vi.advanceTimersByTimeAsync(m.READ_RETRY_MS[0] + m.READ_RETRY_MS[1]);
    await expect(got).resolves.toEqual({ fine: true });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('gives up on a read after a few seconds with the clear message', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(refused);
    vi.stubGlobal('fetch', fetch);
    const got = m.api('GET', '/api/state').catch((e) => e);
    await vi.advanceTimersByTimeAsync(m.READ_RETRY_MS.reduce((a, b) => a + b, 0));
    const err = await got;
    expect(err.message).toBe(m.UNREACHABLE);
    expect(fetch).toHaveBeenCalledTimes(m.READ_RETRY_MS.length + 1);
    expect(m.READ_RETRY_MS.reduce((a, b) => a + b, 0)).toBeLessThan(6000);
  });

  it('stops waiting for a server that never answers when given a timeout', async () => {
    vi.useFakeTimers();
    // Connected, but no reply ever comes (a hung server): only the abort ends it.
    vi.stubGlobal('fetch', vi.fn((_p: string, init?: RequestInit) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))))));
    const got = m.api('GET', '/api/image-makers', undefined, { timeoutMs: 15_000 }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(15_000);
    const err = await got;
    expect(err.message).toBe(m.TIMED_OUT);
    expect(m.isUnreachable(err)).toBe(true);
  });

  it('still passes on what the server says when it does answer', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ error: 'No such project' }), { status: 404 }))));
    const err = await m.api('POST', '/api/projects/nope/messages', { text: 'hi' }).catch((e) => e);
    expect(err.message).toBe('No such project');
    expect(err.status).toBe(404);
    expect(m.isUnreachable(err)).toBe(false);
  });
});
