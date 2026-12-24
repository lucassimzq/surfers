import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PR_CARD_MS, cardFresh, linkState, prAge, prRef, type PrCard } from '../src/shared/pr-link';
import { prPillSays } from '../src/shared/pr-status';
import { PrCards } from '../src/server/pr-cards';
import { Bitbucket, GitHub, HostError } from '../src/server/hosts';
import { RateLimited } from '../src/server/pr-poll';
import type { PullRequest, Snapshot } from '../src/shared/types';

// ui.tsx reads the page address and storage when it loads; give it stand-ins.
vi.hoisted(() => {
  const store = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  g.location = { href: 'http://127.0.0.1/?t=x', search: '?t=x', pathname: '/' };
  g.localStorage = g.sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  g.history = { replaceState() {} };
  g.addEventListener = g.removeEventListener = () => {};
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  g.window = g;
});
const { Text } = await import('../src/ui/ui');
const { PrCardBody, knowPrs, stateOf } = await import('../src/ui/pr-link');

const URL9 = 'https://github.com/me/app/pull/9';
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({ id: 'pr_1', projectId: 'p', taskId: 't', folderName: 'app', host: 'github', number: 9, url: URL9, title: 'T', state: 'open', checks: 'pass', updatedAt: 1, ...over });
const card = (over: Partial<PrCard> = {}): PrCard => ({ title: 'Faster diffs', state: 'open', author: 'me', added: 3, removed: 1, files: 2, ...over });

describe('which links are pull requests', () => {
  it('reads GitHub and Bitbucket ones, whatever follows the number', () => {
    expect(prRef(URL9 + '/files?w=1#diff')).toMatchObject({ host: 'github', owner: 'me', repo: 'app', number: 9, key: 'github:me/app#9' });
    expect(prRef('https://github.com/Me/App/pull/9')?.key).toBe('github:me/app#9');
    expect(prRef('https://bitbucket.org/team/api/pull-requests/3')?.key).toBe('bitbucket:team/api#3');
  });
  it('leaves issues, other sites and odd paths alone', () => {
    for (const u of ['https://github.com/me/app/issues/9', 'https://github.com/me/app/pulls', 'https://github.com/me/app/pull/new', 'https://github.com.evil.dev/me/app/pull/9', 'https://github.com/me/%2e%2e/pull/9', 'https://github.com/me/a%2Fb/pull/9', 'https://gitlab.com/g/w/-/merge_requests/1', 'nope']) expect(prRef(u), u).toBeUndefined();
  });
});

describe('how long a card holds', () => {
  it('is 5 minutes, for ever once merged, and not when Surfers knows better', () => {
    expect(cardFresh(card(), PR_CARD_MS - 1)).toBe(true);
    expect(cardFresh(card(), PR_CARD_MS)).toBe(false);
    expect(cardFresh(card({ state: 'merged' }), PR_CARD_MS * 1000)).toBe(true);
    expect(cardFresh(card(), 0, 'merged')).toBe(false);
    expect(cardFresh(card({ state: 'closed' }), 0, 'open')).toBe(false);
  });
  it('says its age plainly', () => {
    const now = 1e12;
    const ago = (m: number) => prAge(now - m * 60_000, now);
    expect([0, 12, 60 * 3, 60 * 30, 60 * 72, 60 * 24 * 40, 60 * 24 * 70, 60 * 24 * 400].map(ago)).toEqual(['just now', '12 min ago', '3 h ago', 'yesterday', '3 days ago', 'last month', '2 months ago', 'last year']);
  });
});

describe('the server side of a card', () => {
  let now = 0;
  let answers: (PrCard | Error)[] = [];
  let asked = 0;
  let rechecked = 0;
  let data: Snapshot;
  let api: unknown;
  const make = () => new PrCards({ get data() { return data; }, hints: {}, host: async () => api as never, changed: () => {}, recheck: () => void rechecked++ }, () => now);
  beforeEach(() => {
    now = 1e9;
    asked = rechecked = 0;
    data = { prs: [] } as unknown as Snapshot;
    api = { card: async () => { asked++; const a = answers.shift()!; if (a instanceof Error) throw a; return a; } };
  });

  it('asks once for many hovers, then again after 5 minutes', async () => {
    answers = [card(), card({ title: 'Renamed' })];
    const c = make();
    await Promise.all([c.get(URL9), c.get(URL9 + '/files')]);
    now += 60_000;
    expect(await c.get(URL9)).toEqual({ card: card(), age: 60_000 });
    expect(asked).toBe(1);
    now += PR_CARD_MS;
    expect(await c.get(URL9)).toMatchObject({ card: { title: 'Renamed' }, age: 0 });
    expect(asked).toBe(2);
  });

  it('keeps merged for good and remembers it in the settings once', async () => {
    answers = [card({ state: 'merged' })];
    const c = make();
    await c.get(URL9);
    now += PR_CARD_MS * 100;
    expect(await c.get(URL9)).toMatchObject({ card: { state: 'merged' } });
    expect(asked).toBe(1);
    expect(data.settings?.mergedPrs).toEqual(['github:me/app#9']);
  });

  it('says why it has none, and tries again next time', async () => {
    answers = [new HostError(404, 'Not Found'), new HostError(401, 'Bad'), new HostError(502, 'x'), new RateLimited(5), new Error('offline'), card()];
    const c = make();
    const got = [];
    for (let i = 0; i < 6; i++) got.push(await c.get(URL9));
    expect(got.map((g) => ('error' in g ? g.error : 'card'))).toEqual(['access', 'signin', 'unreachable', 'busy', 'unreachable', 'card']);
    api = undefined;
    expect(await make().get(URL9)).toEqual({ error: 'signin' });
    await expect(make().get('https://github.com/me/app/issues/9')).rejects.toThrow('Not a pull request link');
  });

  it('looks at a tracked pull request again when the host knows better, and drops a card the tracked state outran', async () => {
    data.prs = [pr()];
    answers = [card(), card({ state: 'merged' })];
    const c = make();
    await c.get(URL9);
    expect(rechecked).toBe(0);
    data.prs = [pr({ state: 'closed' })];
    expect(await c.get(URL9)).toMatchObject({ card: { state: 'merged' } });
    expect(rechecked).toBe(1);
  });

  it('reads GitHub in one request and Bitbucket in two', async () => {
    const urls: string[] = [];
    const via = (bodies: unknown[]) => (async (u: string) => (urls.push(String(u)), new Response(JSON.stringify(bodies.shift()), { status: 200 }))) as unknown as typeof fetch;
    const f = { path: '', name: 'app', isGit: true, host: 'github', owner: 'me', repo: 'app' } as const;
    expect(await new GitHub('t', via([{ title: 'A', merged: true, state: 'closed', user: { login: 'lu', avatar_url: 'http://x/y.png' }, created_at: '2026-12-01T00:00:00Z', additions: 34, deletions: 3, changed_files: 3 }])).card(f, 9)).toEqual({ title: 'A', state: 'merged', author: 'lu', createdAt: Date.parse('2026-12-01T00:00:00Z'), added: 34, removed: 3, files: 3 });
    expect(urls).toHaveLength(1);
    const bb = await new Bitbucket('u', 't', via([{ title: 'B', state: 'DECLINED', author: { display_name: 'Mia' } }, { values: [{ lines_added: 2, lines_removed: 1 }, { lines_added: 5, lines_removed: 0 }] }])).card(f, 3);
    expect(bb).toEqual({ title: 'B', state: 'closed', author: 'Mia', added: 7, removed: 1, files: 2 });
  });
});

describe('links in a chat', () => {
  const html = (text: string) => renderToStaticMarkup(createElement(Text, { text, reply: true, onLink: () => {} }));
  beforeEach(() => knowPrs(null));

  it('starts green, and is purple at once when Surfers knows it is merged', () => {
    expect(html(`See [#9](${URL9}).`)).toMatch(/class="lnk-btn pr-link pr-ready"/);
    knowPrs({ prs: [pr({ state: 'merged' })] });
    expect(html(`See [#9](${URL9}).`)).toMatch(/class="lnk-btn pr-link pr-merged"/);
    knowPrs({ prs: [], settings: { mergedPrs: ['github:me/app#9'] } });
    expect(html(URL9)).toMatch(/pr-merged[\s\S]*<u>app<\/u>[\s\S]*<u> #9<\/u>/);
  });
  it('never goes back from merged, and is grey for a draft or closed one', () => {
    knowPrs({ prs: [pr()], settings: { mergedPrs: ['github:me/app#9'] } });
    expect(stateOf('github:me/app#9')).toBe('merged');
    knowPrs({ prs: [pr({ draft: true })] });
    expect(html(URL9)).toMatch(/pr-link pr-quiet/);
    expect(linkState(pr({ state: 'closed', draft: true }))).toBe('closed');
    expect(linkState(pr({ state: 'untracked' }))).toBeUndefined();
  });
  it('gives issues and other links no icon', () => {
    expect(html('https://github.com/me/app/issues/4')).toMatch(/title="https:\/\/github.com\/me\/app\/issues\/4">app #4</);
    expect(html('[docs](https://x.dev)')).not.toContain('pr-link');
  });
  it('shows the details, or why there are none', () => {
    const to = prRef(URL9)!;
    const body = (p: object) => renderToStaticMarkup(createElement(PrCardBody, { to, ...p })).replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
    expect(body({ card: card({ state: 'merged', files: 1 }) })).toBe('|Faster diffs|me/app #9|me · |+3| |−1| · 1 file|Merged|');
    expect(body({ error: 'access' })).toContain('Your GitHub sign-in can&#x27;t see this repo.');
    expect(body({})).toContain('Loading');
  });
});

describe('the PRs pill in words', () => {
  const says = (...prs: PullRequest[]) => { const s = prPillSays(prs); return [s.main, s.note, s.tone].join(' | '); };
  it('names the one pull request and where it stands', () => {
    expect(says(pr())).toBe('PR #9 | Ready to merge | ready');
    expect(says(pr({ checks: 'fail' }))).toBe('PR #9 | Needs a fix | fail');
    expect(says(pr({ checks: 'fail', autofix: { state: 'fixing', tries: 1, at: 1 } as never }))).toBe('PR #9 | Fixing | wait');
    expect(says(pr({ draft: true }), pr({ number: 8, state: 'merged' }))).toBe('PR #9 | Draft | quiet');
    expect(says(pr({ state: 'untracked', number: undefined }))).toBe('PR | Not opened yet | quiet');
  });
  it('counts several and says what matters most', () => {
    expect(says(pr(), pr(), pr({ checks: 'fail' }))).toBe('3 PRs | 1 failing | fail');
    expect(says(pr(), pr())).toBe('2 PRs | 2 ready | ready');
    expect(says(pr({ state: 'merged' }), pr({ state: 'merged' }))).toBe('2 PRs | Merged | merged');
    expect(says(pr({ checks: 'pending' }), pr({ checks: 'pending' }))).toBe('2 PRs |  | wait');
  });
});
