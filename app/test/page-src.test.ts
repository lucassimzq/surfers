import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressOf } from '../src/ui/page-src';

vi.mock('../src/ui/api', () => ({ token: 'key', UNREACHABLE: 'Can’t reach Surfers' }));

/** Every page that was sent, in order. */
const sent: string[] = [];
let answer = () => new Response(JSON.stringify({ url: 'http://127.0.0.1:1/page/' + sent.length }));
vi.stubGlobal('fetch', async (_: string, o: { body: string }) => (sent.push(o.body), answer()));
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => void sent.splice(0));

const big = (n: number) => String(n).padEnd(20 * 1024 * 1024, 'x');

describe('the address of a page', () => {
  it('sends a page once, however often it is shown', async () => {
    const first = await addressOf('<h1>Plan</h1>');
    expect(await addressOf('<h1>Plan</h1>')).toBe(first);
    expect(sent).toEqual(['<h1>Plan</h1>']);
  });

  it('sends big pages again after a while, because the server doesn’t keep them forever', async () => {
    for (const n of [1, 2]) await addressOf(big(n));
    // Shown again, so the second is now the one shown longest ago.
    await addressOf(big(1));
    await addressOf(big(3));
    expect(sent).toHaveLength(3);
    await addressOf(big(1));
    expect(sent).toHaveLength(3);
    await addressOf(big(2));
    expect(sent).toHaveLength(4);
  });

  it('tries again after a page that didn’t get through', async () => {
    const works = answer;
    answer = () => new Response(JSON.stringify({ error: 'That page is too big to show here.' }), { status: 413 });
    await expect(addressOf('<h1>Report</h1>')).rejects.toThrow('That page is too big to show here.');
    answer = works;
    expect(await addressOf('<h1>Report</h1>')).toContain('/page/');
  });
});
