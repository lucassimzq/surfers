import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { stepTools } from '../src/server/workflows';
import type { Task } from '../src/shared/types';

function repo(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# r\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  return dir;
}

let tmp: string;
let app: Awaited<ReturnType<typeof startApp>>;
let api: (method: string, p: string, body?: unknown) => Promise<any>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-wf-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok' });
  api = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
    return j;
  };
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const STEPS = [
  { title: 'Work on it' },
  { title: 'Check it running', text: 'Start it and look.', proof: { screenshots: true } },
  { title: 'Run the tests', proof: { command: 'test -f FAKE_CHANGE.md' } },
  { title: 'Write it up', proof: { custom: 'the docs page is updated', link: true } },
];

describe('workflows', () => {
  it('keeps only what the owner typed, and the first one becomes the default', async () => {
    const w = await api('POST', '/api/workflows', { name: '  Mine ', steps: [{ title: 'A', proof: { screenshots: true, command: '  ', link: false } }, { title: '   ' }, { title: 'B', text: 'do b' }] });
    expect(w.name).toBe('Mine');
    expect(w.steps.map((s: any) => s.title)).toEqual(['A', 'B']);
    expect(w.steps[0].proof).toEqual({ screenshots: true });
    expect(w.steps[1].proof).toBeUndefined();
    expect(app.store.data.settings?.defaultWorkflow).toBe(w.id);
    const p = await api('POST', '/api/projects', { name: 'P' });
    expect(p.workflow).toBe(w.id);
    const copy = await api('POST', '/api/workflows', { copyOf: w.id });
    expect(copy.name).toBe('Copy of Mine');
    expect(copy.steps[0].id).not.toBe(w.steps[0].id);
    await api('PATCH', `/api/workflows/${copy.id}`, { isDefault: true });
    expect(app.store.data.settings?.defaultWorkflow).toBe(copy.id);
    // Deleting leaves projects on no workflow.
    const out = await api('DELETE', `/api/workflows/${w.id}`);
    expect(out.projects).toBe(1);
    expect(app.store.project(p.id).workflow).toBeUndefined();
    await expect(api('PATCH', `/api/projects/${p.id}`, { workflow: 'wf_nope' })).rejects.toThrow('No such workflow');
  });

  it('a task follows it on the fake engine, with proof checked by the app', async () => {
    const r = repo(path.join(tmp, 'r'));
    const w = await api('POST', '/api/workflows', { name: 'Ship', steps: STEPS });
    const p = await api('POST', '/api/projects', { name: 'P', folders: [r] });
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Add a thing', brief: 'Add a thing' });
    expect(t.workflow?.steps.map((s) => s.state)).toEqual(['live', 'todo', 'todo', 'todo']);
    await app.orch.idle();
    const done = app.store.task(t.id);
    expect(done.status).toBe('ready');
    expect(done.workflow!.steps.every((s) => s.state === 'done')).toBe(true);
    const shots = done.workflow!.steps[1].shots!;
    expect(shots.length).toBe(2);
    expect(fs.existsSync(path.join(done.dir, shots[0]))).toBe(true);
    expect(done.workflow!.steps[2].ran?.ok).toBe(true);
    expect(done.workflow!.steps[3].link).toBe('https://example.com/fake/pull/1');
    expect(done.workflow!.steps[3].linkChecked).toBe(false);
    expect(done.workflow!.steps[3].note).toMatch(/docs page/);
    // Editing the workflow later doesn't change the task's copy.
    await api('PATCH', `/api/workflows/${w.id}`, { steps: [{ title: 'Only one' }] });
    expect(app.store.task(t.id).workflow!.steps.length).toBe(4);
  });

  it('when it gets stuck, you can skip the step and it carries on', async () => {
    const r = repo(path.join(tmp, 'r'));
    await api('POST', '/api/workflows', { name: 'Ship', steps: STEPS.slice(0, 2) });
    const p = await api('POST', '/api/projects', { name: 'P', folders: [r] });
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Stuck one', brief: 'Add it, get stuck' });
    for (let i = 0; i < 50 && app.store.task(t.id).status !== 'needs'; i++) await new Promise((res) => setTimeout(res, 50));
    const q = app.store.task(t.id).question!;
    expect(q.step).toBe(true);
    expect(q.options).toEqual(['Try again', 'Skip this step']);
    await api('POST', `/api/tasks/${t.id}/answer`, { questionId: q.id, answer: 'Skip this step' });
    await app.orch.idle();
    const after = app.store.task(t.id);
    expect(after.workflow!.steps[1].state).toBe('skipped');
    expect(after.status).toBe('ready');
  });

  it('sends the agent back for missing proof, and finish waits for the last step', async () => {
    const dir = path.join(tmp, 'task');
    fs.mkdirSync(dir);
    const t = { id: 't1', dir, worktrees: [], workflow: { id: 'w', name: 'W', steps: [{ id: 's1', title: 'Show it', state: 'live', proof: { screenshots: true } }, { id: 's2', title: 'Run', state: 'todo', proof: { command: 'exit 3' } }] } } as unknown as Task;
    const tools = stepTools(t, { roots: () => [dir], cwd: () => dir, prLinks: () => [], ask: async () => 'Try again', changed: () => {} });
    const finishStep = tools.find((x) => x.name === 'finish_step')!;
    expect(String(await finishStep.run({}))).toMatch(/^Not yet.*at least one screenshot/);
    expect(t.workflow!.steps[0].sentBack).toMatch(/screenshot/);
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    expect(String(await finishStep.run({ screenshots: ['notes.txt'] }))).toMatch(/not a png/);
    expect(String(await finishStep.run({ screenshots: ['/etc/hosts.png'] }))).toMatch(/does not exist|outside/);
    fs.writeFileSync(path.join(dir, 'a.png'), Buffer.from([137, 80, 78, 71]));
    expect(String(await finishStep.run({ screenshots: ['a.png'] }))).toMatch(/is done.*Next: Step 2 of 2/s);
    expect(t.workflow!.steps[1].state).toBe('live');
    expect(String(await finishStep.run({}))).toMatch(/exit 3.*failed/s);
    expect(t.workflow!.steps[1].state).toBe('live');
  });
});
