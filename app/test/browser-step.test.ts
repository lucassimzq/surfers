import { afterEach, describe, expect, it, vi } from 'vitest';
import { type BackHere, BrowserStep } from '../src/server/browser-step';

// The tests ask the relay every 40 ms (vite.config.ts), not every 2 seconds.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const open: BrowserStep<string>[] = [];
afterEach(() => open.splice(0).forEach((s) => s.cancel()));

/** A step and a stand-in relay: `right` is the code it sends the browser back with. */
async function begin(over: Partial<{ collect: (flow: string, code?: string) => Promise<string | undefined>; done: (got: string) => unknown; expiresAt: number }> = {}) {
  let back!: BackHere;
  const asked: (string | undefined)[] = [];
  const got: string[] = [];
  const failed: string[] = [];
  const step = await BrowserStep.start<string>({
    start: async (b) => {
      back = b;
      return { flow: 'flow1', url: 'https://accounts.example/sign-in', expiresAt: over.expiresAt };
    },
    collect: async (flow, code) => {
      asked.push(code);
      if (over.collect) return over.collect(flow, code);
      return code === 'right' ? 'Lucas' : undefined;
    },
    done: (g) => (got.push(g), over.done?.(g)),
    failed: (m) => failed.push(m),
    title: 'You’re signed in',
    timedOut: 'Out of time.',
  });
  open.push(step);
  const browser = async (q: string, p = '/back') => {
    const r = await fetch(`http://127.0.0.1:${back.port}${p}?${q}`);
    return { status: r.status, text: await r.text(), headers: r.headers };
  };
  return { step, back, asked, got, failed, browser };
}

describe('a step you finish in the browser', () => {
  it('collects the result with the code the browser brings back, then is gone', async () => {
    const s = await begin();
    expect(s.step.url).toBe('https://accounts.example/sign-in');
    expect(s.back).toEqual({ returnTo: 'local', port: expect.any(Number) });
    // The relay keeps saying "not yet" while the browser isn't back.
    await wait(120);
    expect(s.asked.length).toBeGreaterThan(1);
    expect(s.got).toEqual([]);

    const page = await s.browser('flow=flow1&code=right');
    expect(page.status).toBe(200);
    expect(page.text).toContain('You’re signed in');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(s.got).toEqual(['Lucas']);
    expect(s.asked.filter((c) => c === 'right')).toHaveLength(1);
    await expect(s.browser('flow=flow1&code=right')).rejects.toThrow();
    const asks = s.asked.length;
    await wait(120);
    expect(s.asked).toHaveLength(asks);
  });

  it('ignores a browser that comes back from another step', async () => {
    const s = await begin();
    const page = await s.browser('flow=someone-elses&code=right');
    expect(page.status).toBe(400);
    expect(page.text).toContain('out of date');
    expect((await s.browser('', '/favicon.ico')).status).toBe(404);
    // An address that can't be read gets an answer too, and the step goes on.
    expect((await s.browser('', '//')).status).toBe(400);
    expect(s.got).toEqual([]);
    await s.browser('flow=flow1&code=right');
    expect(s.got).toEqual(['Lucas']);
  });

  it('shows why when it didn’t work', async () => {
    const s = await begin({
      collect: async () => {
        throw Object.assign(new Error('You cancelled the <b>sign-in</b>.'), { status: 400 });
      },
    });
    const page = await s.browser('flow=flow1&error=1');
    expect(page.text).toContain('That didn’t work');
    expect(page.text).toContain('You cancelled the &lt;b&gt;sign-in&lt;/b&gt;.');
    expect(s.failed).toEqual(['You cancelled the <b>sign-in</b>.']);
  });

  it('counts as failed when the app can’t use the result', async () => {
    const s = await begin({
      done: () => {
        throw new Error('Leave every box ticked.');
      },
    });
    expect((await s.browser('flow=flow1&code=right')).text).toContain('Leave every box ticked.');
    expect(s.failed).toEqual(['Leave every box ticked.']);
  });

  it('keeps the code and finishes by itself when the internet is back', async () => {
    let online = false;
    const s = await begin({
      collect: async (_f, code) => {
        if (!online) throw Object.assign(new Error('Can’t reach the sign-in server.'), { status: 502 });
        return code === 'right' ? 'Lucas' : undefined;
      },
    });
    expect((await s.browser('flow=flow1&code=right')).text).toContain('Almost there');
    expect(s.failed).toEqual([]);
    online = true;
    await vi.waitFor(() => expect(s.got).toEqual(['Lucas']));
  });

  it('never asks twice at once, even when the browser comes back in the middle of an ask', async () => {
    let now = 0;
    let most = 0;
    const s = await begin({
      collect: async (_f, code) => {
        most = Math.max(most, ++now);
        await wait(100);
        now--;
        return code === 'right' ? 'Lucas' : undefined;
      },
    });
    await vi.waitFor(() => expect(s.asked).toHaveLength(1));
    const [one, two] = await Promise.all([s.browser('flow=flow1&code=right'), s.browser('flow=flow1&code=right')]);
    expect([one.text, two.text].some((t) => t.includes('signed in'))).toBe(true);
    expect(most).toBe(1);
    expect(s.got).toEqual(['Lucas']);
    expect(s.asked.filter((c) => c === 'right')).toHaveLength(1);
  });

  it('works with a relay from before the code, which never sends the browser back', async () => {
    let asks = 0;
    const s = await begin({ collect: async () => (++asks < 3 ? undefined : 'Lucas') });
    await vi.waitFor(() => expect(s.got).toEqual(['Lucas']));
    expect(s.asked).toEqual([undefined, undefined, undefined]);
  });

  it('ends when cancelled or out of time', async () => {
    const s = await begin();
    s.step.cancel();
    await expect(s.browser('flow=flow1&code=right')).rejects.toThrow();
    await wait(100);
    expect([s.asked, s.got, s.failed]).toEqual([[], [], []]);

    const late = await begin({ expiresAt: Date.now() + 60 });
    await vi.waitFor(() => expect(late.failed).toEqual(['Out of time.']));
    await expect(late.browser('flow=flow1&code=right')).rejects.toThrow();
  });
});
