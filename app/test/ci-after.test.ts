// What happens after CI ends (scripts/ci-after.mjs), against a made-up GitHub: lost jobs start again, main failing is told.
import { describe, expect, it } from 'vitest';
import { afterRun, MARK, MAX_TRIES } from '../../scripts/ci-after.mjs';

type Job = { name: string; conclusion: string; runner_id?: number; steps?: unknown[] };
const pass = (name: string): Job => ({ name, conclusion: 'success', runner_id: 5, steps: [1] });
const fail = (name: string): Job => ({ name, conclusion: 'failure', runner_id: 5, steps: [1] });
/** How GitHub lists a job that never got a machine. */
const lost = (name: string): Job => ({ name, conclusion: 'cancelled', runner_id: 0, steps: [] });
const gate = fail('CI ok');
const BOT = { login: 'github-actions[bot]' };

const run = (id: number, over: Record<string, unknown> = {}) => ({
  id, status: 'completed', conclusion: 'failure', event: 'push', head_branch: 'main', head_sha: String(id).repeat(40).slice(0, 40), run_attempt: 1,
  created_at: new Date(Date.UTC(2026, 11, 28, 0, id)).toISOString(), html_url: `https://github.com/o/r/actions/runs/${id}`, ...over,
});

function hub(runs: ReturnType<typeof run>[], jobs: Record<number, Job[]>, o: { issues?: any[]; comments?: any[]; pulls?: any[]; main?: string } = {}) {
  const posts: { method: string; path: string; body?: any }[] = [];
  const api = async (method: string, path: string, body?: any): Promise<any> => {
    if (method !== 'GET') return void posts.push({ method, path, body });
    const id = Number(/^\/actions\/runs\/(\d+)/.exec(path)?.[1]);
    if (path.includes('/jobs?')) return { jobs: jobs[id] };
    if (id) return runs.find((r) => r.id === id);
    const wf = /^\/actions\/workflows\/ci\.yml\/runs\?(.*)/.exec(path);
    if (wf) {
      const q = new URLSearchParams(wf[1]);
      const list = runs.filter((r) => r.event === q.get('event') && r.head_branch === q.get('branch')).sort((a, b) => b.id - a.id);
      return { workflow_runs: list.slice(0, Number(q.get('per_page'))) };
    }
    if (path.startsWith('/issues?')) return o.issues ?? [];
    if (/^\/issues\/\d+\/comments/.test(path)) return o.comments ?? [];
    if (/^\/commits\/\w+\/pulls/.test(path)) return o.pulls ?? [];
    if (path === '/branches/main') return { commit: { sha: o.main } };
    throw new Error('not faked: ' + path);
  };
  return { posts, go: (id: number) => afterRun({ api, runId: String(id), owner: 'lucas' }) };
}
const merged = (number: number) => ({ number, merged_at: 'then', base: { ref: 'main' } });

describe('a job that never got a machine', () => {
  const pr = { event: 'pull_request', head_branch: 'fix/a' };

  it('starts again by itself, on a pull request and on main', async () => {
    for (const over of [pr, {}]) {
      const h = hub([run(1, over)], { 1: [pass('App'), lost('Mac'), gate] });
      expect((await h.go(1))[0]).toMatch(/no machine for Mac\. Started again \(try 2 of 4\)/);
      expect(h.posts).toEqual([{ method: 'POST', path: '/actions/runs/1/rerun-failed-jobs', body: undefined }]);
    }
  });

  it('is left alone when another job really failed, a newer push came, the run was stopped or already runs again', async () => {
    const really = hub([run(1, pr)], { 1: [fail('App'), lost('Mac'), gate] });
    expect(await really.go(1)).toEqual(['Failed: App.']);
    const newer = hub([run(1, pr), run(2, { ...pr, status: 'in_progress', conclusion: null })], { 1: [lost('Mac'), gate] });
    expect((await newer.go(1))[0]).toContain('a newer push');
    const stopped = hub([run(1, { ...pr, conclusion: 'cancelled' })], { 1: [lost('Mac')] });
    await stopped.go(1);
    const again = hub([run(1, { ...pr, status: 'in_progress' })], { 1: [lost('Mac')] });
    await again.go(1);
    for (const h of [really, newer, stopped, again]) expect(h.posts).toEqual([]);
  });

  it('stops trying after a few times, and on main says that nothing checked the commit', async () => {
    const h = hub([run(1, { ...pr, run_attempt: MAX_TRIES })], { 1: [lost('Mac'), gate] });
    expect((await h.go(1))[0]).toContain('Start it again later');
    expect(h.posts).toEqual([]);
    const m = hub([run(1, { run_attempt: MAX_TRIES })], { 1: [lost('Mac'), gate] }, { pulls: [merged(7)] });
    await m.go(1);
    expect(m.posts.map((p) => p.path)).toEqual(['/issues']);
    expect(m.posts[0].body.body).toContain("main isn't checked at 1111111, which came from #7");
  });
});

describe('main failing', () => {
  it('is told on the pull request that did it, and in an issue for the owner', async () => {
    const h = hub([run(1, { conclusion: 'success' }), run(2)], { 2: [pass('Relay'), fail('App tests (1 of 2)'), gate] }, { pulls: [merged(42)] });
    expect(await h.go(2)).toEqual(['Told #42.', 'Opened an issue.']);
    expect(h.posts.map((p) => p.path)).toEqual(['/issues/42/comments', '/issues']);
    expect(h.posts[0].body.body).toContain('**App tests (1 of 2)** failed on main at 2222222, which came from #42.');
    expect(h.posts[1].body).toMatchObject({ title: 'Main is failing since 2222222', assignees: ['lucas'] });
    expect(h.posts[1].body.body).toContain(MARK);
  });

  it('doesn’t blame the next pull request for it, only for something new', async () => {
    const issue = { number: 9, user: BOT, body: MARK };
    const same = hub([run(1), run(2)], { 1: [fail('Relay'), gate], 2: [fail('Relay'), gate] }, { issues: [issue], pulls: [merged(43)] });
    expect(await same.go(2)).toEqual(['Added to issue #9.']);
    expect(same.posts[0].body.body).toContain('**Relay** still fails on main');
    const more = hub([run(1), run(2)], { 1: [fail('Relay'), gate], 2: [fail('Relay'), fail('Image'), gate] }, { issues: [issue], pulls: [merged(43)] });
    expect(await more.go(2)).toEqual(['Told #43.', 'Added to issue #9.']);
    expect(more.posts[0].body.body).toContain('**Image** failed');
    expect(more.posts[0].body.body).not.toContain('Relay');
  });

  it('counts a job lost on the commit before as nothing known, and says when that one is still being checked', async () => {
    const before = hub([run(1), run(2)], { 1: [lost('App'), gate], 2: [fail('App'), gate] }, { pulls: [merged(44)] });
    expect(await before.go(2)).toContain('Told #44.');
    const going = hub([run(1, { status: 'in_progress', conclusion: null }), run(2)], { 2: [fail('App'), gate] }, { pulls: [merged(44)] });
    await going.go(2);
    expect(going.posts[0].body.body).toContain('can also have come from that one');
  });

  it('tells when "CI ok" alone failed, because a job was skipped that had to run', async () => {
    const h = hub([run(2)], { 2: [pass('App'), { name: 'Image', conclusion: 'skipped' }, gate] }, { pulls: [merged(45)] });
    await h.go(2);
    expect(h.posts[0].body.body).toContain('**CI ok** failed');
  });

  it('is told once for a run, and not at all when a newer commit has passed', async () => {
    const told = hub([run(2)], { 2: [fail('App'), gate] }, { issues: [{ number: 9, user: BOT, body: MARK + run(2).html_url }] });
    expect(await told.go(2)).toEqual(['This run was told already.']);
    const newer = hub([run(2), run(3, { conclusion: 'success' })], { 2: [fail('App'), gate] });
    expect((await newer.go(2))[0]).toContain('passed again');
    expect([...told.posts, ...newer.posts]).toEqual([]);
  });

  it('closes the issue once main’s newest commit passes, and only the app’s own issue', async () => {
    const good = run(3, { conclusion: 'success' });
    const issues = [{ number: 8, user: { login: 'someone' }, body: MARK }, { number: 9, user: BOT, body: MARK }];
    const h = hub([good], {}, { issues, main: good.head_sha });
    expect(await h.go(3)).toEqual(['Main passes again. Closed issue #9.']);
    expect(h.posts.at(-1)).toEqual({ method: 'PATCH', path: '/issues/9', body: { state: 'closed' } });
    const old = hub([good], {}, { issues, main: 'f'.repeat(40) });
    await old.go(3);
    expect(old.posts).toEqual([]);
  });
});
