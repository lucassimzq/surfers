// Two profiles in one window (this computer's own, and another computer's account): nothing of one may be sent, shown or
// saved in the other, however quickly you switch. The hard case throughout: both hold the same ids, as when one Mac's
// data was moved to the other.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Snapshot } from '../src/shared/types';

type Api = typeof import('../src/ui/api');
let m: Api;
let p: typeof import('../src/ui/active-remote');
let sends: typeof import('../src/ui/pending-send');
let answers: typeof import('../src/ui/pending-answer');
let live: typeof import('../src/ui/live-text');
let attach: typeof import('../src/ui/attach');
let last: typeof import('../src/ui/last-sent');
let menu: typeof import('../src/ui/menu');

const store = () => {
  const s = new Map<string, string>();
  return { s, getItem: (k: string) => s.get(k) ?? null, setItem: (k: string, v: string) => void s.set(k, v), removeItem: (k: string) => void s.delete(k) };
};
let disk = store();

/** A server that answers when told to. */
interface Asked {
  method: string;
  url: string;
  signal?: AbortSignal;
  answer: (body?: unknown, status?: number) => void;
  drop: () => void;
}
let asked: Asked[] = [];
const urls = () => asked.map((a) => `${a.method} ${a.url}`);
/** Lets every promise that can go on do so. */
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeAll(async () => {
  vi.stubGlobal('location', { href: 'http://127.0.0.1:4317/?t=tok' });
  vi.stubGlobal('history', { replaceState: () => {} });
  vi.stubGlobal('sessionStorage', store());
  vi.stubGlobal('localStorage', disk);
  m = await import('../src/ui/api');
  p = await import('../src/ui/active-remote');
  sends = await import('../src/ui/pending-send');
  answers = await import('../src/ui/pending-answer');
  live = await import('../src/ui/live-text');
  attach = await import('../src/ui/attach');
  last = await import('../src/ui/last-sent');
  menu = await import('../src/ui/menu');
});

beforeEach(() => {
  asked = [];
  disk = store();
  vi.stubGlobal('localStorage', disk);
  vi.stubGlobal('fetch', (url: string, o: { method: string; signal?: AbortSignal }) =>
    new Promise<Response>((ok, no) => {
      o.signal?.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')));
      asked.push({ method: o.method, url, signal: o.signal, answer: (body = {}, status = 200) => ok(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })), drop: () => no(new TypeError('Load failed')) });
    }),
  );
});
afterEach(() => {
  p.setActiveRemote(null);
  sends.clearPendingSends();
  answers.clearPendingAnswers();
  live.clearLive();
  live.clearLive('ra_1');
  vi.useRealTimers();
});

describe('requests', () => {
  it('a message you send goes through when you switch at once, to the profile you sent it in', async () => {
    p.setActiveRemote('ra_1');
    const sent = m.api('POST', '/api/projects/p1/messages', { text: 'hi' });
    p.setActiveRemote(null);
    expect(asked[0].signal?.aborted).toBeFalsy();
    asked[0].answer({ ok: true });
    await expect(sent).resolves.toEqual({ ok: true });
    expect(urls()).toEqual(['POST /api/r/ra_1/projects/p1/messages']);
  });

  it('a read of a profile you left stops, and is not said to have failed', async () => {
    p.setActiveRemote('ra_1');
    const read = m.api('GET', '/api/usage').catch((e) => e);
    p.setActiveRemote(null);
    const e = await read;
    expect(m.isAborted(e)).toBe(true);
    expect(asked[0].signal?.aborted).toBe(true);
  });

  it('what follows an answer that came after you switched still goes to its own profile', async () => {
    p.setActiveRemote('ra_1');
    // As a button does it: one request, then another with what came back.
    const two = (async () => {
      const made = await m.api<{ id: string }>('POST', '/api/projects', { name: 'x' });
      await m.api('POST', `/api/projects/${made.id}/messages`, { text: 'hello' });
    })();
    p.setActiveRemote(null);
    asked[0].answer({ id: 'p9' });
    await settle();
    expect(urls()).toEqual(['POST /api/r/ra_1/projects', 'POST /api/r/ra_1/projects/p9/messages']);
    asked[1].answer();
    await two;
    await settle();
    // And what you do next is the business of the one on screen.
    void m.api('POST', '/api/projects/p1/seen');
    expect(urls().at(-1)).toBe('POST /api/projects/p1/seen');
  });

  it('the same the other way round: this computer’s answer while you are in the other account', async () => {
    const two = (async () => {
      await m.api('POST', '/api/tasks/t1/stop');
      await m.api('POST', '/api/tasks/t1/seen');
    })();
    p.setActiveRemote('ra_1');
    asked[0].answer();
    await settle();
    expect(urls()).toEqual(['POST /api/tasks/t1/stop', 'POST /api/tasks/t1/seen']);
    asked[1].answer();
    await two;
  });

  it('several answers from both profiles at once each carry on for their own', async () => {
    const chain = (name: string) => (async () => {
      await m.api('POST', `/api/first/${name}`);
      await m.api('POST', `/api/second/${name}`);
    })();
    const all = [chain('work')];
    p.setActiveRemote('ra_1');
    all.push(chain('home'));
    p.setActiveRemote('ra_2');
    all.push(chain('third'));
    p.setActiveRemote(null);
    for (const a of asked.slice(0, 3).reverse()) a.answer();
    await settle();
    expect(urls().slice(3).sort()).toEqual(['POST /api/r/ra_1/second/home', 'POST /api/r/ra_2/second/third', 'POST /api/second/work']);
    asked.slice(3).forEach((a) => a.answer());
    await Promise.all(all);
  });

  it('Undo pressed late and Try again run for the profile they belong to', async () => {
    p.setActiveRemote('ra_1');
    const mine = p.getActiveRemote();
    p.setActiveRemote(null);
    void p.runAs(mine, () => m.api('DELETE', '/api/projects/p1'));
    void p.runAs(null, () => m.api('DELETE', '/api/projects/p1'));
    void m.api('GET', '/api/usage');
    expect(urls()).toEqual(['DELETE /api/r/ra_1/projects/p1', 'DELETE /api/projects/p1', 'GET /api/usage']);
  });

  it('managing accounts and devices always stays on this computer', () => {
    p.setActiveRemote('ra_1');
    for (const path of ['/api/remote-accounts', '/api/relay', '/api/app-update', '/api/pages/x']) expect(m.apiPath(path)).toBe(path);
    expect(m.apiPath('/api/remote-accounts-of-mine')).toBe('/api/r/ra_1/remote-accounts-of-mine');
  });
});

describe('the followed state', () => {
  const full = (name: string, cursor: string) => ({ full: true, cursor, state: { projects: [{ id: 'p1', name }], tasks: [], messages: [], prs: [], notes: [] } });

  it('goes on for its own profile whatever is on screen, and asks only for what is new when you come back', async () => {
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: never) => clearTimeout(id));
    vi.stubGlobal('window', globalThis);
    const seen: string[] = [];
    const home = m.followState((s) => seen.push('home ' + s.projects[0].name), () => {}, 'ra_1');
    let answered = 0;
    const work = m.followState((s) => seen.push('work ' + s.projects[0].name), () => {}, null, () => answered++);
    p.setActiveRemote('ra_1');
    const loading = home.now();
    void work.now();
    p.setActiveRemote(null);
    expect(asked[0].signal?.aborted).toBeFalsy();
    asked[1].answer(full('Work', 'w:1'));
    asked[0].answer(full('Home', 'h:1'));
    await loading;
    await settle();
    expect(seen.sort()).toEqual(['home Home', 'work Work']);
    expect(asked[0].url).toMatch(/^\/api\/r\/ra_1\/state\/window\?recent=60&first=1$/);
    expect(asked[1].url).toMatch(/^\/api\/state\/window\?recent=/);
    // An answer with nothing new still says the server is there.
    work.poke();
    asked.at(-1)!.answer({ full: false, unchanged: true, cursor: 'w:1' });
    await settle();
    expect(answered).toBe(2);
    expect(seen.length).toBe(2);
    home.poke();
    expect(asked.at(-1)!.url).toBe('/api/r/ra_1/state/window?since=' + encodeURIComponent('h:1'));
    // Started over (its account was signed out): an answer still on its way is dropped.
    const n = seen.length;
    const late = asked.at(-1)!;
    home.reset();
    late.answer(full('Home, too late', 'h:2'));
    await settle();
    expect(seen.length).toBe(n);
    home.stop();
    work.stop();
  });
});

describe('what the window keeps by chat, with the same ids in both', () => {
  const user = (id: string): Message => ({ id, projectId: 'p1', role: 'user', text: id, at: 1 }) as Message;
  const snap = (messages: Message[]) => ({ messages, threads: [] }) as Pick<Snapshot, 'messages' | 'threads'>;
  const texts = () => sends.pendingIn('lead:p1').map((x) => x.text);

  it('a message on its way shows in its own profile only, and goes when that one has it', async () => {
    p.setActiveRemote('ra_1');
    await sends.sendShown(snap([]), 'lead:p1', 'for home', undefined, async () => true);
    p.setActiveRemote(null);
    expect(texts()).toEqual([]);
    await sends.sendShown(snap([]), 'lead:p1', 'for work', undefined, async () => true);
    expect(texts()).toEqual(['for work']);
    sends.settleSends(snap([user('for work')]));
    expect(texts()).toEqual([]);
    p.setActiveRemote('ra_1');
    expect(texts()).toEqual(['for home']);
    sends.settleSends(snap([user('for home')]), Date.now(), 'ra_1');
    expect(texts()).toEqual([]);
  });

  it('Try again on an offer goes to the profile it was tapped in', async () => {
    p.setActiveRemote('ra_1');
    const tap = sends.sendTapped({ chat: 'lead:p1', key: 'k1', label: 'Yes', text: 'Yes', run: () => m.api('POST', '/api/projects/p1/messages') }, null);
    p.setActiveRemote(null);
    asked[0].drop();
    expect((await tap)!.message).toBe(m.UNREACHABLE);
    expect(sends.tapPending('lead:p1')).toBeUndefined();
    p.setActiveRemote('ra_1');
    const failed = sends.tapPending('lead:p1')!;
    expect(failed.failed).toBeTruthy();
    p.setActiveRemote(null);
    sends.retryPending(failed.id);
    expect(urls()).toEqual(['POST /api/r/ra_1/projects/p1/messages', 'POST /api/r/ra_1/projects/p1/messages']);
    asked[1].answer();
    await settle();
  });

  it('an answer you tapped marks the question in its own profile only', async () => {
    p.setActiveRemote('ra_1');
    await answers.sendAnswer('q1', 'Allow', () => Promise.resolve(), () => {});
    p.setActiveRemote(null);
    expect(answers.pendingAnswer('q1')).toBeUndefined();
    answers.settleAnswers([], null);
    p.setActiveRemote('ra_1');
    expect(answers.pendingAnswer('q1')).toBe('Allow');
    answers.settleAnswers([], 'ra_1');
    expect(answers.pendingAnswer('q1')).toBeUndefined();
  });

  it('a reply being written shows in its own profile only, and is there when you come back to it', () => {
    p.setActiveRemote('ra_1');
    live.takeLive({ key: 'lead:p1', turn: 'a', text: 'Dear home' } as never, 'ra_1');
    expect(live.liveNow('lead:p1')?.text).toBe('Dear home');
    p.setActiveRemote(null);
    expect(live.liveNow('lead:p1')).toBeFalsy();
    live.takeLive({ key: 'lead:p1', turn: 'b', text: 'Dear work' } as never, null);
    p.setActiveRemote('ra_1');
    expect(live.liveNow('lead:p1')?.text).toBe('Dear home');
    p.setActiveRemote(null);
    expect(live.liveNow('lead:p1')?.text).toBe('Dear work');
  });

  it('unsent text stays in its own profile’s box, and only this computer’s is saved', () => {
    vi.useFakeTimers();
    attach.setDraft(p.scoped('lead:p1', 'ra_1'), () => ({ text: 'a personal thought', files: [] }));
    attach.setDraft(p.scoped('lead:p1', null), () => ({ text: 'a work thought', files: [] }));
    last.rememberSent(p.scoped('lead:p1', 'ra_1'), 'a personal message');
    last.rememberSent(p.scoped('lead:p1', null), 'a work message');
    vi.advanceTimersByTime(1000);
    expect(last.lastSent(p.scoped('lead:p1', 'ra_1'))).toBe('a personal message');
    expect(last.lastSent('lead:p1')).toBe('a work message');
    const saved = [...disk.s.values()].join('\n');
    expect(saved).toContain('a work thought');
    expect(saved).toContain('a work message');
    expect(saved).not.toContain('personal');
  });

  it('signing out forgets what was kept for that account, and nothing else', async () => {
    live.takeLive({ key: 'lead:p1', turn: 'a', text: 'Dear home' } as never, 'ra_1');
    live.takeLive({ key: 'lead:p1', turn: 'b', text: 'Dear work' } as never, null);
    last.rememberSent(p.scoped('lead:p1', 'ra_1'), 'a personal message');
    p.setActiveRemote('ra_1');
    await sends.sendShown(snap([]), 'lead:p1', 'for home', undefined, async () => true);
    p.setActiveRemote(null);
    await sends.sendShown(snap([]), 'lead:p1', 'for work', undefined, async () => true);
    p.forgetProfile('ra_1');
    expect(texts()).toEqual(['for work']);
    expect(live.liveNow('lead:p1')?.text).toBe('Dear work');
    p.setActiveRemote('ra_1');
    expect(texts()).toEqual([]);
    expect(live.liveNow('lead:p1')).toBeFalsy();
    expect(last.lastSent(p.scoped('lead:p1', 'ra_1'))).toBe('');
  });
});

describe('what is said', () => {
  it('knows when an answer is about a profile you left, for a moment only', async () => {
    let said: { id: string | null } | null | undefined;
    p.setActiveRemote('ra_1');
    const act = m.api('POST', '/api/tasks/t1/stop').catch(() => void (said = p.speaksFor()));
    p.setActiveRemote(null);
    asked[0].answer({ error: 'No such task' }, 404);
    await act;
    expect(said).toMatchObject({ id: 'ra_1' });
    await settle();
    expect(p.speaksFor()).toBeNull();
  });

  it('a read dropped by a switch is never shown as an error', () => {
    const shown: string[] = [];
    menu.setToaster({ show: (t: string) => (shown.push(t), 1), close: () => {} });
    menu.toastError(m.SWITCHED);
    menu.toastError('No such task');
    expect(shown).toEqual(['No such task']);
  });
});
