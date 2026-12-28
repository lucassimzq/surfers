// The iPhone half of the merge gate (scripts/ios-gate.mjs): what a posted result means for a pull request, and running
// "CI ok" again when it lands late. GitHub is made up here: statuses, CI runs and their jobs, on a clock.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { CONTEXT, GATE_JOB, rerunLate, resultFor, waitForResult } from '../../scripts/ios-gate.mjs';
import { plan } from '../../scripts/ci-plan.mjs';

const NEW = 'b'.repeat(40);
const OLD = 'a'.repeat(40);
const at = (s: number) => new Date(Date.UTC(2026, 11, 23, 10, 0, s)).toISOString();
const err = (status: number) => Object.assign(new Error('HTTP ' + status), { status });

function hub() {
  const statuses: Record<string, any[]> = {};
  const roles: Record<string, string> = { ann: 'write', olly: 'read' };
  const runs: any[] = [];
  const reruns: number[] = [];
  let id = 0;
  return {
    runs, reruns,
    post(sha: string, state: string, s = 0, login = 'lucas', type = 'User', context = CONTEXT) {
      (statuses[sha] ??= []).unshift({ id: ++id, state, context, created_at: at(s), description: 'said', creator: { login, type } });
    },
    run(conclusion: string, startedAt: number, more: { name: string; conclusion: string }[] = [], status = 'completed') {
      const r = { id: ++id, status, jobs: [{ id: ++id, name: GATE_JOB, conclusion, started_at: at(startedAt) }, { id: ++id, name: 'App', conclusion: 'success' }, ...more] };
      runs.push(r);
      return r;
    },
    api: async (method: string, p: string): Promise<any> => {
      let m;
      if ((m = /^\/commits\/(\w+)\/statuses\?.*page=(\d+)$/.exec(p))) return (statuses[m[1]] ?? []).slice((+m[2] - 1) * 100, +m[2] * 100);
      if ((m = /^\/collaborators\/(.+)\/permission$/.exec(p))) {
        if (!roles[m[1]]) throw err(404);
        return { permission: roles[m[1]], role_name: roles[m[1]] };
      }
      if (p.startsWith('/actions/workflows/ci.yml/runs?')) return { workflow_runs: runs };
      if ((m = /^\/actions\/runs\/(\d+)\/jobs/.exec(p))) return { jobs: runs.find((r) => r.id === +m![1]).jobs };
      if ((m = /^\/actions\/runs\/(\d+)$/.exec(p))) return runs.find((r) => r.id === +m![1]);
      if (method === 'POST' && (m = /^\/actions\/jobs\/(\d+)\/rerun$/.exec(p))) {
        const r = runs.find((x) => x.jobs.some((j: any) => j.id === +m![1]));
        if (r.status !== 'completed' || r.busy) { r.status = 'in_progress'; throw err(403); }
        reruns.push(+m[1]);
        return {};
      }
      throw err(500);
    },
  };
}

/** "CI ok" on a clock that only moves when it sleeps. during runs before each look after the first. */
const gate = (h: ReturnType<typeof hub>, during: (minute: number) => void = () => {}, api = h.api) => {
  let t = 0;
  return waitForResult({ api, sha: NEW, owner: 'lucas', minutes: 5, every: 60_000, now: () => t, sleep: async (ms: number) => { t += ms; during(t / 60_000); } });
};

describe('CI ok on an iPhone change', () => {
  it('passes with a pass on the newest commit', async () => {
    const h = hub();
    h.post(NEW, 'success');
    expect(await gate(h)).toMatchObject({ ok: true });
  });

  it('fails without one once the time is up, and says what to run', async () => {
    const r = await gate(hub());
    expect(r.ok).toBe(false);
    expect(r.say).toContain('make ios-check');
  });

  it('fails at once with a fail', async () => {
    const h = hub();
    h.post(NEW, 'failure');
    expect(await gate(h, () => { throw new Error('waited'); })).toMatchObject({ ok: false });
  });

  it('does not take a pass on an older commit', async () => {
    const h = hub();
    h.post(OLD, 'success');
    expect((await gate(h)).ok).toBe(false);
  });

  it('picks up a pass that arrives while it waits', async () => {
    const h = hub();
    expect((await gate(h, (m) => { if (m === 3) h.post(NEW, 'success', 180); })).ok).toBe(true);
  });

  it('goes by the newest result', async () => {
    const h = hub();
    h.post(NEW, 'failure', 1);
    h.post(NEW, 'success', 2);
    expect((await gate(h)).ok).toBe(true);
    h.post(NEW, 'failure', 3);
    expect((await gate(h)).ok).toBe(false);
  });

  it('counts only people who can write: not a stranger, a reader or a workflow, even over a fail', async () => {
    const h = hub();
    h.post(NEW, 'success', 1, 'stranger');
    h.post(NEW, 'success', 2, 'olly');
    h.post(NEW, 'success', 3, 'github-actions[bot]', 'Bot');
    h.post(NEW, 'success', 4, 'lucas', 'User', 'something else');
    expect(await resultFor(h.api, NEW, 'lucas')).toBeNull();
    h.post(NEW, 'failure', 0, 'ann');
    expect(await resultFor(h.api, NEW, 'lucas')).toMatchObject({ pass: false, by: 'ann' });
  });

  it('finds a result behind a hundred other statuses, and keeps trying when GitHub hiccups', async () => {
    const h = hub();
    h.post(NEW, 'success');
    for (let i = 0; i < 100; i++) h.post(NEW, 'success', 1, 'lucas', 'User', 'other ' + i);
    let calls = 0;
    const flaky = async (m: string, p: string) => { if (!calls++) throw err(502); return h.api(m, p); };
    expect((await gate(h, undefined, flaky)).ok).toBe(true);
  });
});

describe('a result that lands after CI ok ended', () => {
  const late = (h: ReturnType<typeof hub>) => rerunLate({ api: h.api, sha: NEW, owner: 'lucas' });

  it('runs CI ok again, once', async () => {
    const h = hub();
    const r = h.run('failure', 10);
    h.post(NEW, 'success', 50);
    await late(h);
    expect(h.reruns).toEqual([r.jobs[0].id]);
    // The second try started after the result. However it ended, there is nothing new to look at.
    r.jobs[0].started_at = at(60);
    await late(h);
    r.jobs[0].conclusion = 'success';
    await late(h);
    expect(h.reruns).toHaveLength(1);
  });

  it('takes a green CI ok back when a fail comes after the pass', async () => {
    const h = hub();
    h.run('success', 10);
    h.post(NEW, 'success', 5);
    h.post(NEW, 'failure', 50);
    await late(h);
    expect(h.reruns).toHaveLength(1);
  });

  it('leaves CI alone while it runs, when another job failed too, without a result that counts, or when it agrees', async () => {
    const h = hub();
    h.run('', 10, [], 'in_progress');
    h.run('failure', 10, [{ name: 'Relay', conclusion: 'failure' }]);
    h.run('failure', 10, [{ name: 'App on Windows', conclusion: 'cancelled' }]);
    h.post(NEW, 'success', 50, 'stranger');
    await late(h);
    h.post(NEW, 'success', 51);
    expect((await late(h)).join('\n')).toMatch(/still going[^]*Relay[^]*App on Windows/);
    h.runs.length = 0;
    h.run('success', 10);
    await late(h);
    expect(h.reruns).toEqual([]);
  });

  it('is fine with somebody else having just started it again', async () => {
    const h = hub();
    Object.assign(h.run('failure', 10), { busy: true });
    h.post(NEW, 'success', 50);
    expect((await late(h))[0]).toContain('just started again');
  });
});

describe('the workflows', () => {
  const yml = (f: string) => fs.readFileSync(path.join(__dirname, '../../.github/workflows', f), 'utf8').replace(/\r\n/g, '\n');
  const ci = yml('ci.yml');
  const ok = ci.slice(ci.indexOf('\n  ok:\n'));

  it('ask for the result only on pull requests that change ios/, and keep the name main requires', () => {
    expect(ok).toContain(`name: ${GATE_JOB}`);
    const when = "if: github.event_name == 'pull_request' && needs.changes.outputs.ios == 'true'";
    expect(ok.split(when)).toHaveLength(2); // the gate
    expect(ok).toContain('github.event.pull_request.head.sha');
    expect(plan(['ios/Sources/App.swift']).ios).toBe(true);
    expect(plan(['app/src/ui/views.tsx']).ios).toBe(false);
  });

  it("don't let GitHub's own iPhone build near the gate", () => {
    expect(/needs: \[(.*)\]/.exec(ok)![1].split(', ')).not.toContain('ios');
    expect(yml('ios-build.yml')).toContain('make -C ios build-tests');
  });

  it('listen for the name the check posts under', () => expect(yml('ios-result.yml')).toContain(`github.event.context == '${CONTEXT}'`));
});
