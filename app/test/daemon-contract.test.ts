// The daemon's wire contract with Surfers Build (build-app/), docs/surfers-build-gpui.md Phase 1. The typed examples in
// fixtures/daemon/fixtures.ts are written out as .json/.sse files that the Rust client's serde tests read; this keeps
// those files equal to the typed source and checks the real daemon sends every key contract.json says Rust needs.
// After changing fixtures.ts: UPDATE_FIXTURES=1 npx vitest run test/daemon-contract.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { FIXTURES, stateWindowDelta, stateWindowFull, taskChanges, diffText, prChecks, live, runtime } from './fixtures/daemon/fixtures';

const DIR = path.join(__dirname, 'fixtures/daemon');
const contract = JSON.parse(fs.readFileSync(path.join(DIR, 'contract.json'), 'utf8')) as Record<string, string[]>;
const text = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2) + '\n');

function missing(obj: unknown, kind: string): string[] {
  const o = (obj ?? {}) as Record<string, unknown>;
  return contract[kind].filter((k) => o[k] === undefined || o[k] === null);
}

describe('daemon contract fixtures', () => {
  it('the .json and .sse files match the typed source', () => {
    const update = process.env.UPDATE_FIXTURES === '1';
    const stale: string[] = [];
    for (const [file, value] of Object.entries(FIXTURES)) {
      const want = text(value);
      const p = path.join(DIR, file);
      if (update) fs.writeFileSync(p, want);
      else if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== want) stale.push(file);
    }
    expect(stale, 'run UPDATE_FIXTURES=1 npx vitest run test/daemon-contract.test.ts').toEqual([]);
  });

  it('every typed example carries the keys Rust needs', () => {
    const s = stateWindowFull.state!;
    expect(missing(runtime, 'runtime')).toEqual([]);
    expect(missing(stateWindowFull, 'stateDelta')).toEqual([]);
    expect(missing(stateWindowDelta, 'stateDelta')).toEqual([]);
    for (const p of s.projects) {
      expect(missing(p, 'project')).toEqual([]);
      for (const f of p.folders) expect(missing(f, 'folder')).toEqual([]);
    }
    for (const t of s.tasks) expect(missing(t, 'task')).toEqual([]);
    for (const m of s.messages) expect(missing(m, 'message')).toEqual([]);
    for (const p of s.prs) expect(missing(p, 'pr')).toEqual([]);
    for (const j of s.jobs || []) expect(missing(j, 'job')).toEqual([]);
    for (const g of s.groups || []) expect(missing(g, 'group')).toEqual([]);
    for (const ev of live) expect(missing(ev, 'live')).toEqual([]);
    expect(missing(taskChanges, 'taskChanges')).toEqual([]);
    for (const r of taskChanges.repos) {
      expect(missing(r, 'repoChanges')).toEqual([]);
      for (const f of r.files) expect(missing(f, 'changeFile')).toEqual([]);
    }
    expect(missing(diffText, 'diffText')).toEqual([]);
    for (const c of prChecks.checks) expect(missing(c, 'prCheck')).toEqual([]);
  });
});

describe('the running daemon keeps the contract', () => {
  let tmp: string;
  let data: string;
  let repo: string;
  let app: Awaited<ReturnType<typeof startApp>>;
  const req = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(new URL(p, app.url), {
      method,
      headers: { 'x-surfers-token': 'tok', 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: await r.json() };
  };
  /** The first `n` bytes an SSE stream writes. */
  const firstOf = async (p: string, until: (s: string) => boolean) => {
    const ac = new AbortController();
    const r = await fetch(new URL(p, app.url), { signal: ac.signal });
    expect(r.headers.get('content-type')).toBe('text/event-stream');
    const reader = r.body!.getReader();
    let got = '';
    while (!until(got)) {
      const { value, done } = await reader.read();
      if (done) break;
      got += new TextDecoder().decode(value);
    }
    ac.abort();
    return got;
  };

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-contract-'));
    data = path.join(tmp, 'data');
    repo = path.join(tmp, 'repo');
    fs.mkdirSync(data);
    fs.mkdirSync(repo);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok' });
  });

  afterAll(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('writes runtime.json with the keys Surfers Build attaches by', () => {
    const rt = JSON.parse(fs.readFileSync(path.join(data, 'runtime.json'), 'utf8'));
    expect(missing(rt, 'runtime')).toEqual([]);
    expect(rt.token).toBe('tok');
    expect(typeof rt.port).toBe('number');
  });

  it('serves the state window full, then as deltas, with space on projects', async () => {
    const code = await req('POST', '/api/projects', { name: 'Code crew', folders: [repo] });
    expect(code.status).toBe(200);
    const life = await req('POST', '/api/projects', { name: 'Life crew' });
    const full = (await req('GET', '/api/state/window')).json;
    expect(missing(full, 'stateDelta')).toEqual([]);
    expect(full.full).toBe(true);
    for (const p of full.state.projects) {
      expect(missing(p, 'project')).toEqual([]);
      for (const f of p.folders) expect(missing(f, 'folder')).toEqual([]);
    }
    // No space stored yet: spaceOf guesses from the folders on both sides.
    expect(full.state.projects.find((p: { id: string }) => p.id === code.json.id).space).toBeUndefined();

    expect((await req('PATCH', `/api/projects/${life.json.id}`, { space: 'build' })).json.space).toBe('build');
    expect((await req('PATCH', `/api/projects/${life.json.id}`, { space: 'work' })).status).toBe(400);
    const delta = (await req('GET', '/api/state/window?since=' + encodeURIComponent(full.cursor))).json;
    expect(missing(delta, 'stateDelta')).toEqual([]);
    expect(delta.full).toBe(false);
    const up = delta.collections.projects.upsert.find((p: { id: string }) => p.id === life.json.id);
    expect(up.space).toBe('build');
    expect(missing(up, 'project')).toEqual([]);
    expect(delta.sizes.projects).toBe(2);

    expect((await req('PATCH', `/api/projects/${life.json.id}`, { space: null })).json.space).toBeUndefined();
  });

  it('messages the daemon writes carry the keys Rust needs', async () => {
    const p = (await req('POST', '/api/projects', { name: 'Chatty', folders: [repo] })).json;
    await req('POST', `/api/projects/${p.id}/messages`, { text: 'hello' });
    await app.orch.idle();
    const state = (await req('GET', '/api/state/window')).json.state;
    const mine = state.messages.filter((m: { projectId: string }) => m.projectId === p.id);
    expect(mine.length).toBeGreaterThan(0);
    for (const m of mine) expect(missing(m, 'message')).toEqual([]);
  });

  it('streams /api/events and /api/shell/events in the framing the fixtures use', async () => {
    const ev = await firstOf('/api/events?t=tok', (s) => s.includes('\n\n'));
    expect(ev.startsWith('data: changed\n\n')).toBe(true);
    const shell = await firstOf('/api/shell/events?t=tok&app=build', (s) => s.includes('\n\n'));
    expect(shell).toMatch(/^data: Badge: \d+\n\n/);
  });

  it('turns away a wrong token, as the Rust client expects', async () => {
    const r = await fetch(new URL('/api/state/window', app.url), { headers: { 'x-surfers-token': 'nope' } });
    expect(r.status).toBe(401);
  });
});
