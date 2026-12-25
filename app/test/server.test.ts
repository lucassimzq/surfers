import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { ghVia } from './fake-gh';
import { isWebLink, moveOutOfAppBundle, startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { parseRemote } from '../src/server/git';
import { plainSummary } from '../src/server/orchestrator';
import { GhSignIn } from '../src/server/github-auth';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { leadSystem } from '../src/server/prompts';
import { leadUnread, projectUnread, taskUnread, totalUnread } from '../src/shared/unread';

function repo(dir: string, remote?: string) {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# ' + path.basename(dir) + '\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  if (remote) g('remote', 'add', 'origin', remote);
  return dir;
}

let tmp: string;
let app: Awaited<ReturnType<typeof startApp>>;
let api: (method: string, p: string, body?: unknown) => Promise<any>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-'));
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
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('remote parsing', () => {
  it('reads GitHub and Bitbucket remotes', () => {
    expect(parseRemote('git@github.com:acme/kl.git')).toEqual({ host: 'github', owner: 'acme', repo: 'kl' });
    expect(parseRemote('https://github.com/acme/kl')).toEqual({ host: 'github', owner: 'acme', repo: 'kl' });
    expect(parseRemote('https://someone@bitbucket.org/team/api.git')).toEqual({ host: 'bitbucket', owner: 'team', repo: 'api' });
    expect(parseRemote('ssh://git@gitlab.example.com:2222/g/p.git').host).toBe('other');
  });
});

describe('security', () => {
  it('refuses calls without the token or from a foreign Host', async () => {
    const r = await fetch(`http://127.0.0.1:${app.port}/api/state`);
    expect(r.status).toBe(401);
    // fetch will not let us set Host, so use a raw request (what DNS rebinding would send).
    const status = await new Promise<number>((resolve) => {
      http.get({ host: '127.0.0.1', port: app.port, path: '/api/state', headers: { 'x-surfers-token': 'tok', Host: 'evil.example' } }, (res) => resolve(res.statusCode!));
    });
    expect(status).toBe(403);
  });

  it('answers 400 to an address it cannot read, with no token, and keeps running', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const raw = (p: string, method = 'GET', headers: Record<string, string> = {}) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: app.port, path: p, method, headers }, (res) => {
          res.resume();
          resolve(res.statusCode!);
        });
        req.on('error', reject);
        req.end();
      });
    // A broken %-code, and // (which reads as a link with no host): each used to end the whole server.
    expect(await raw('/%E0%A4%A')).toBe(400);
    expect(await raw('//')).toBe(400);
    expect(await raw('//', 'POST')).toBe(400);
    expect(await raw('/api/%E0%A4%A')).toBe(401);
    // The same address on a websocket: there are none here, so it isn't even read.
    expect(await raw('//', 'GET', { Connection: 'Upgrade', Upgrade: 'websocket' })).toBe(404);
    expect((await api('GET', '/api/state')).projects).toEqual([]);
    expect((await fetch(`http://127.0.0.1:${app.port}/`)).status).toBeLessThan(500);
    errors.mockRestore();
  });

  it('stops reading a body over 1 MB: answers 413 and closes the connection', async () => {
    const out = await new Promise<{ status: number; closed: boolean }>((resolve) => {
      // A client that sends too much and never finishes.
      let status = 0;
      const req = http.request({ host: '127.0.0.1', port: app.port, path: '/api/projects', method: 'POST', headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' } }, (res) => {
        res.resume();
        status = res.statusCode!;
      });
      const timer = setTimeout(() => resolve({ status, closed: false }), 3000);
      // The server hangs up once its answer is out (seen here as the socket closing, or as a reset).
      req.on('error', () => undefined);
      req.on('close', () => {
        clearTimeout(timer);
        resolve({ status, closed: true });
      });
      req.write('x'.repeat(1.1e6));
    });
    expect(out).toEqual({ status: 413, closed: true });
    expect((await api('GET', '/api/state')).projects).toEqual([]);
  });

  it('opens only web links in the browser', () => {
    for (const ok of ['https://example.com/a?b=1', 'http://127.0.0.1:4317/?t=x', 'http://localhost:5173/', 'HTTPS://Example.com']) expect(isWebLink(ok), ok).toBe(true);
    for (const no of ['file:///etc/passwd', 'smb://host/share', 'vscode://file/x', 'javascript:alert(1)', 'data:text/html,x', 'ms-msdt:/id', '/Applications/Calculator.app', 'example.com', '']) expect(isWebLink(no), no).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('keeps the data folder to yourself, also one an older version left open', () => {
    const chdir = vi.spyOn(process, 'chdir').mockImplementation(() => undefined);
    const mode = (d: string) => fs.statSync(d).mode & 0o777;
    const fresh = path.join(tmp, 'new-data');
    moveOutOfAppBundle(fresh);
    expect(mode(fresh)).toBe(0o700);
    const old = path.join(tmp, 'old-data');
    fs.mkdirSync(old, { mode: 0o755 });
    fs.chmodSync(old, 0o755);
    moveOutOfAppBundle(old);
    expect(mode(old)).toBe(0o700);
    chdir.mockRestore();
  });

  it('starts a webhook routine only for its own token, never for its id alone', async () => {
    const p = await api('POST', '/api/projects', { name: 'Hooks', kind: 'bot' });
    // A token that is too short to be a secret is replaced with one of the app's own.
    const r = await api('POST', '/api/routines', { projectId: p.id, name: 'On signup', prompt: 'Log it', trigger: { kind: 'webhook', token: 'a' } });
    expect(r.trigger.token).toMatch(/^hk_[0-9a-f]{36}$/);
    const post = (token: string) => fetch(`http://127.0.0.1:${app.port}/api/hooks/${token}`, { method: 'POST', body: '{}' });
    expect((await post('a')).status).toBe(404);
    const started = async () => (await api('GET', '/api/state')).tasks.filter((t: any) => t.routineId === r.id).length;

    // From the relay: the id alone, or the id with another token, starts nothing.
    await expect(app.orch.fireWebhook({ routineId: r.id })).rejects.toMatchObject({ status: 404 });
    await expect(app.orch.fireWebhook({ routineId: r.id, token: 'hk_' + '0'.repeat(36) })).rejects.toMatchObject({ status: 404 });
    await expect(app.orch.fireWebhook({ routineId: 'rt_someone_else', token: r.trigger.token })).rejects.toMatchObject({ status: 404 });
    app.relayLink.onHook({ routineId: r.id, body: '{}' });
    app.relayLink.onHook({ routineId: r.id, token: 'hk_' + '0'.repeat(36), body: '{}' });
    await new Promise((res) => setTimeout(res, 150));
    expect(await started()).toBe(0);

    // With the routine's own token it runs.
    app.relayLink.onHook({ routineId: r.id, token: r.trigger.token, event: 'signup', body: '{"n":1}' });
    for (let i = 0; i < 50 && !(await started()); i++) await new Promise((res) => setTimeout(res, 50));
    expect(await started()).toBe(1);
    // The local address takes the same token (one open run at a time, so this one is skipped).
    const again = await post(r.trigger.token);
    expect(again.status).toBe(202);
  });
});

describe('projects and tasks', () => {
  it('gives a new project a face from its name, lets you change cat and accessory, and refuses unknown ones', async () => {
    const bot = await api('POST', '/api/projects', { name: 'Job search', kind: 'bot' });
    expect(bot.avatar).toBe('silver-tabby');
    // An older phone still sends a colour: it's ignored, not refused.
    const plain = await api('POST', '/api/projects', { name: 'Zzz', avatar: 'tuxedo', avatarAccessory: 'hibiscus', avatarColor: '#1f7cf2' });
    expect(plain.avatar).toBe('tuxedo');
    expect(plain.avatarAccessory).toBe('hibiscus');
    expect(plain.avatarColor).toBeUndefined();
    const changed = await api('PATCH', `/api/projects/${plain.id}`, { avatar: 'british-shorthair', avatarAccessory: 'none', avatarColor: '#ec4899' });
    expect(changed.avatar).toBe('british-shorthair');
    expect(changed.avatarAccessory).toBe('none');
    expect(changed.avatarColor).toBeUndefined();
    const resetAcc = await api('PATCH', `/api/projects/${plain.id}`, { avatarAccessory: null });
    expect(resetAcc.avatarAccessory).toBeUndefined();
    await expect(api('PATCH', `/api/projects/${plain.id}`, { avatar: 'cat' })).rejects.toThrow();
    await expect(api('PATCH', `/api/projects/${plain.id}`, { avatarAccessory: 'cape' })).rejects.toThrow();
  });

  it('keeps the sidebar order you set: listed ids first, the rest after, unknown ids ignored, new ones on top', async () => {
    const a = await api('POST', '/api/projects', { name: 'A' });
    const b = await api('POST', '/api/projects', { name: 'B', kind: 'bot' });
    const c = await api('POST', '/api/projects', { name: 'C' });
    const order = async () => (await api('GET', '/api/state')).projects.map((p: { id: string }) => p.id);
    expect(await order()).toEqual([c.id, b.id, a.id]);
    const saved = await api('PUT', '/api/projects/order', { ids: [a.id, c.id, b.id] });
    expect(saved.ids).toEqual([a.id, c.id, b.id]);
    expect(await order()).toEqual([a.id, c.id, b.id]);
    // Missing ids keep their order after the listed ones; unknown and repeated ids are ignored.
    await api('PUT', '/api/projects/order', { ids: ['p_nope', b.id, b.id] });
    expect(await order()).toEqual([b.id, a.id, c.id]);
    const d = await api('POST', '/api/projects', { name: 'D' });
    expect(await order()).toEqual([d.id, b.id, a.id, c.id]);
    // Activity doesn't move anything.
    await api('POST', `/api/projects/${c.id}/messages`, { text: 'hello' });
    expect(await order()).toEqual([d.id, b.id, a.id, c.id]);
    await expect(api('PUT', '/api/projects/order', { ids: 'nope' })).rejects.toThrow('ids must be');
    await expect(api('PUT', '/api/projects/order', { ids: [1] })).rejects.toThrow('ids must be');
  });

  it('lists the 12 surfer cats and accessories with British Shorthair as the app face', async () => {
    const list = await api('GET', '/api/avatars');
    expect(list.avatars).toHaveLength(12);
    expect(list.accessories).toHaveLength(13);
    expect(list.app).toBe('british-shorthair');
    await expect(api('GET', '/api/avatar-still?avatar=british-shorthair')).rejects.toThrow();
  });

  it('runs a task across two repos, reviews and merges it', async () => {
    const a = repo(path.join(tmp, 'kl-app'), 'git@github.com:me/kl-app.git');
    const b = repo(path.join(tmp, 'kl-api'), 'https://bitbucket.org/team/kl-api.git');
    const plain = path.join(tmp, 'notes');
    fs.mkdirSync(plain);
    const p = await api('POST', '/api/projects', { name: 'KL transit', folders: [a, b, plain] });
    expect(p.model).toBe('claude-opus-5-5');
    expect(p.effort).toBe('medium');
    expect(p.folders.map((f: any) => [f.name, f.host])).toEqual([['kl-app', 'github'], ['kl-api', 'bitbucket'], ['notes', 'none']]);

    await api('POST', `/api/projects/${p.id}/messages`, { text: 'what is this project about' });
    await app.orch.idle();
    let s = await api('GET', '/api/state');
    expect(s.tasks).toHaveLength(0);
    expect(s.messages.at(-1).role).toBe('assistant');

    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Fix the bus fallback' });
    await app.orch.idle();
    s = await api('GET', '/api/state');
    expect(s.tasks).toHaveLength(1);
    const t = s.tasks[0];
    expect(t.status).toBe('ready');
    expect(t.worktrees).toHaveLength(2);
    // A task's finish notes are kept by themselves, marked New until you open Memory.
    expect(s.notes.filter((n: any) => n.status === 'kept' && n.unseen)).toHaveLength(1);
    expect(s.projects[0].pending.some((x: string) => x.includes('is ready:'))).toBe(true);

    const rv = await api('GET', `/api/tasks/${t.id}/review`);
    expect(rv.repos.map((r: any) => r.files.map((f: any) => f.path))).toEqual([['FAKE_CHANGE.md'], ['FAKE_CHANGE.md']]);

    // Your own checkout is untouched until you merge.
    expect(fs.existsSync(path.join(a, 'FAKE_CHANGE.md'))).toBe(false);
    await api('POST', `/api/tasks/${t.id}/merge`);
    expect(fs.existsSync(path.join(a, 'FAKE_CHANGE.md'))).toBe(true);
    expect(fs.existsSync(path.join(b, 'FAKE_CHANGE.md'))).toBe(true);
    s = await api('GET', '/api/state');
    expect(s.tasks[0]).toMatchObject({ status: 'ready', settled: { kind: 'merged' } });

    // The next lead turn carries the news.
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'how are things' });
    await app.orch.idle();
    s = await api('GET', '/api/state');
    expect(s.projects[0].pending).toEqual([]);
  }, 20_000); // Two repos of real git work: over vitest's 5 s default under a full run or on a CI runner.

  it('asks you, waits, and asks before a shell command', async () => {
    const a = repo(path.join(tmp, 'app'));
    const p = await api('POST', '/api/projects', { name: 'P', folders: [a] });
    await api('PATCH', `/api/projects/${p.id}`, { commands: 'safe' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build it, ask me first, then run the shell tests' });
    await waitFor(async () => (await api('GET', '/api/state')).tasks[0]?.status === 'needs');
    let t = (await api('GET', '/api/state')).tasks[0];
    expect(t.question.kind).toBe('question');
    await api('POST', `/api/tasks/${t.id}/answer`, { questionId: t.question.id, answer: 'One per line' });
    await waitFor(async () => (await api('GET', '/api/state')).tasks[0]?.question?.kind === 'permission');
    t = (await api('GET', '/api/state')).tasks[0];
    expect(t.question.detail).toBe('npm test');
    await api('POST', `/api/tasks/${t.id}/answer`, { questionId: t.question.id, answer: 'Deny' });
    await app.orch.idle();
    t = (await api('GET', '/api/state')).tasks[0];
    expect(t.status).toBe('ready');
    expect(t.steps).toContain('Did not run npm test');
    // The turn shows as phases: the fake engine plans three and works through them.
    const runs = (await api('GET', '/api/state')).messages.filter((m: any) => m.taskId === t.id && m.role === 'run');
    const phases = runs.flatMap((m: any) => m.run.phases);
    expect(runs.every((m: any) => !m.run.live)).toBe(true);
    expect(phases.map((ph: any) => ph.title)).toContain('Making the change');
    expect(phases.flatMap((ph: any) => ph.steps)).toContain('Did not run npm test');
    // Your answer came mid-turn, so the turn's steps moved below it and carried on there.
    const order = (await api('GET', '/api/state')).messages.filter((m: any) => m.taskId === t.id).map((m: any) => (m.role === 'user' ? 'you:' + m.text : m.role));
    expect(order.indexOf('run')).toBeGreaterThan(order.indexOf('you:One per line'));
  });

  it('runs every command on its own in a new project (Run everything)', async () => {
    const a = repo(path.join(tmp, 'app'));
    const p = await api('POST', '/api/projects', { name: 'P', folders: [a] });
    expect(p.commands).toBeUndefined();
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build it, then run the shell tests' });
    await app.orch.idle();
    const t = (await api('GET', '/api/state')).tasks[0];
    expect(t.status).toBe('ready');
    expect(t.steps).toContain('Ran npm test, 3 pass');
  });

  it('offers "Always allow" on a command card, saves it in the project, and stops asking for it', async () => {
    const a = repo(path.join(tmp, 'app'));
    const p = await api('POST', '/api/projects', { name: 'P', folders: [a] });
    await api('PATCH', `/api/projects/${p.id}`, { commands: 'safe' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build it, then run the shell tests' });
    await waitFor(async () => (await api('GET', '/api/state')).tasks[0]?.question?.kind === 'permission');
    let t = (await api('GET', '/api/state')).tasks[0];
    expect(t.question.options).toEqual(['Allow', 'Always allow npm test', 'Deny']);
    await api('POST', `/api/tasks/${t.id}/answer`, { questionId: t.question.id, answer: 'Always allow npm test' });
    await app.orch.idle();
    let s = await api('GET', '/api/state');
    expect(s.projects[0].allowCommands).toEqual(['npm test']);
    // Every step is in the task's runs (task.steps keeps only the latest, M12).
    const ran = (st: any) => st.messages.filter((m: any) => m.taskId === t.id && m.role === 'run').flatMap((m: any) => m.run.phases.flatMap((ph: any) => ph.steps)).filter((x: string) => x === 'Ran npm test, 3 pass').length;
    expect(ran(s)).toBe(1);
    // The next turn runs it without asking.
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'run the shell tests again' });
    await app.orch.idle();
    s = await api('GET', '/api/state');
    t = s.tasks[0];
    expect(t.question).toBeUndefined();
    expect(ran(s)).toBe(2);
    // You can change the mode and remove the rule in project settings.
    await api('PATCH', `/api/projects/${p.id}`, { commands: 'ask', allowCommands: [] });
    s = await api('GET', '/api/state');
    expect(s.projects[0].commands).toBe('ask');
    expect(s.projects[0].allowCommands).toEqual([]);
    await expect(api('PATCH', `/api/projects/${p.id}`, { commands: 'yolo' })).rejects.toThrow('Unknown command setting');
    await expect(api('PATCH', `/api/projects/${p.id}`, { allowCommands: ['npm test; rm -rf /'] })).rejects.toThrow('without pipes');
  });

  it('stops a task, then deletes the project but keeps your folder and branch', async () => {
    const a = repo(path.join(tmp, 'app'));
    const p = await api('POST', '/api/projects', { name: 'P', folders: [a] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build it, ask me first' });
    await waitFor(async () => (await api('GET', '/api/state')).tasks[0]?.status === 'needs');
    let t = (await api('GET', '/api/state')).tasks[0];
    await api('POST', `/api/tasks/${t.id}/stop`);
    await app.orch.idle();
    t = (await api('GET', '/api/state')).tasks[0];
    expect(t.status).toBe('needs');
    expect(t.question.text).toBe('You stopped this task.');
    expect((await api('GET', '/api/state')).projects[0].pending.some((x: string) => x.includes('stopped by the owner'))).toBe(true);
    expect(fs.existsSync(t.dir)).toBe(true);

    await api('POST', `/api/projects/${p.id}/stop`); // nothing running: no-op
    await api('DELETE', `/api/projects/${p.id}`);
    const s = await api('GET', '/api/state');
    expect(s.projects).toEqual([]);
    expect(s.tasks).toEqual([]);
    expect(s.messages).toEqual([]);
    expect(s.notes).toEqual([]);
    expect(fs.existsSync(t.dir)).toBe(false);
    expect(fs.existsSync(path.join(a, 'README.md'))).toBe(true);
    expect(execFileSync('git', ['branch', '--list', t.branch], { cwd: a }).toString()).toContain(t.branch);
    expect(execFileSync('git', ['worktree', 'list'], { cwd: a }).toString().trim().split('\n')).toHaveLength(1);
  });

  it('deletes one task and its chat card, and shows only known folders', async () => {
    const a = repo(path.join(tmp, 'app'));
    const p = await api('POST', '/api/projects', { name: 'P', folders: [a] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Fix the header' });
    await app.orch.idle();
    let s = await api('GET', '/api/state');
    const t = s.tasks[0];
    expect(s.messages.some((m: any) => m.cardTaskId === t.id)).toBe(true);
    await expect(api('POST', `/api/projects/${p.id}/show`, { folder: '/etc' })).rejects.toMatchObject({ status: 400 });
    await api('DELETE', `/api/tasks/${t.id}`);
    s = await api('GET', '/api/state');
    expect(s.tasks).toEqual([]);
    expect(s.messages.some((m: any) => m.cardTaskId === t.id || m.taskId === t.id)).toBe(false);
    expect(s.projects).toHaveLength(1);
    await expect(api('DELETE', `/api/tasks/${t.id}`)).rejects.toMatchObject({ status: 404 });
  });

  it('works with no folders, and the task waits Ready with the file it made', async () => {
    const p = await api('POST', '/api/projects', { name: 'Ideas only' });
    expect(p.folders).toEqual([]);
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'design a feature' });
    await app.orch.idle();
    const t = (await api('GET', '/api/state')).tasks[0];
    expect(t.status).toBe('ready');
    expect(t.line).toBe('Made the fake change in no repo(s).');
    expect(t.worktrees).toEqual([]);
  });

  it('refuses to remove a folder a running task uses', async () => {
    const a = repo(path.join(tmp, 'app'));
    const b = repo(path.join(tmp, 'api'));
    const p = await api('POST', '/api/projects', { name: 'P', folders: [a, b] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    await expect(api('PATCH', `/api/projects/${p.id}`, { folders: [a] })).rejects.toThrow(/uses api/);
    const up = await api('PATCH', `/api/projects/${p.id}`, { model: 'Sonnet 5.5', effort: 'high' });
    expect([up.model, up.effort]).toEqual(['claude-sonnet-5-5', 'high']);
  });

  describe('Remove anyway', () => {
    /** The app again on a fake engine that keeps every task prompt, to see what the agent was told. */
    async function recording() {
      const prompts: string[] = [];
      class Rec extends FakeEngine {
        async run(req: Parameters<FakeEngine['run']>[0]) {
          if (req.role === 'task') prompts.push(req.prompt);
          return super.run(req);
        }
      }
      await app.close();
      const data = path.join(tmp, 'data');
      app = await startApp({ dataDir: data, port: 0, engine: new Rec(), secrets: new FileSecrets(data), token: 'tok' });
      return prompts;
    }
    const patchRaw = async (id: string, body: object) => {
      const r = await fetch(`http://127.0.0.1:${app.port}/api/projects/${id}`, { method: 'PATCH', headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };

    it('says which open tasks use the repo, and which of them have nothing else', async () => {
      const a = repo(path.join(tmp, 'app'));
      const b = repo(path.join(tmp, 'api'));
      const p = await api('POST', '/api/projects', { name: 'P', folders: [a, b] });
      await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
      await app.orch.idle();
      const t = (await api('GET', '/api/state')).tasks[0];
      const r = await patchRaw(p.id, { folders: [a] });
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: 'folder_in_use', tasks: [{ id: t.id, title: t.title, only: false }] });
      expect(r.body.error).toMatch(/remove it anyway/);
      const all = await patchRaw(p.id, { folders: [] });
      expect(all.body.tasks).toEqual([{ id: t.id, title: t.title, only: true }]);
    });

    it('takes the repo out of a task that has others: its copy goes, its work stays on the branch, and the agent is told once', async () => {
      const prompts = await recording();
      const a = repo(path.join(tmp, 'app'));
      const b = repo(path.join(tmp, 'api'));
      const p = await api('POST', '/api/projects', { name: 'P', folders: [a, b] });
      await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
      await app.orch.idle();
      const before = (await api('GET', '/api/state')).tasks[0];
      const copy = before.worktrees.find((w: { folderPath: string }) => w.folderPath === b);
      fs.writeFileSync(path.join(copy.path, 'unsaved.txt'), 'work in progress');

      const up = await api('PATCH', `/api/projects/${p.id}`, { folders: [a], removeAnyway: true });
      expect(up.folders.map((f: { path: string }) => f.path)).toEqual([a]);
      const s = await api('GET', '/api/state');
      const t = s.tasks.find((x: { id: string }) => x.id === before.id);
      expect(t.status).not.toBe('done');
      expect(t.folders).toEqual([a]);
      expect(t.worktrees.map((w: { folderPath: string }) => w.folderPath)).toEqual([a]);
      expect(fs.existsSync(copy.path)).toBe(false);
      // The work in the copy, uncommitted too, is on the task's branch in the repo.
      expect(execFileSync('git', ['show', `${copy.branch || before.branch}:unsaved.txt`], { cwd: b }).toString()).toBe('work in progress');
      expect(s.messages.some((m: { taskId?: string; role: string; text: string }) => m.taskId === t.id && m.role === 'system' && /api was removed from this crew member/.test(m.text))).toBe(true);

      prompts.length = 0;
      await api('POST', `/api/tasks/${t.id}/messages`, { text: 'carry on' });
      await app.orch.idle();
      expect(prompts[0]).toMatch(/^\[from the app\]\n- The owner removed api from this crew member/);
      expect(prompts[0]).toMatch(/carry on$/);
      prompts.length = 0;
      await api('POST', `/api/tasks/${t.id}/messages`, { text: 'and again' });
      await app.orch.idle();
      expect(prompts[0]).not.toMatch(/from the app/);
    });

    it('stops a working task, takes the repo out, and has it carry on at once', async () => {
      const prompts = await recording();
      const a = repo(path.join(tmp, 'app'));
      const b = repo(path.join(tmp, 'api'));
      const p = await api('POST', '/api/projects', { name: 'P', folders: [a, b] });
      await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
      await app.orch.idle();
      const t = (await api('GET', '/api/state')).tasks[0];
      // "long answer" keeps the fake writing for a few seconds.
      await api('POST', `/api/tasks/${t.id}/messages`, { text: 'long answer please' });
      await expect.poll(() => prompts.at(-1), { timeout: 3000 }).toBe('long answer please');
      await api('PATCH', `/api/projects/${p.id}`, { folders: [a], removeAnyway: true });
      await app.orch.idle();
      const after = (await api('GET', '/api/state')).tasks[0];
      expect(after.question).toBeUndefined();
      expect(after.worktrees.map((w: { folderPath: string }) => w.folderPath)).toEqual([a]);
      expect(prompts.at(-1)).toMatch(/^\[from the app\]\n- The owner removed api/);
      expect(prompts.at(-1)).toMatch(/Carry on where you stopped\.$/);
    });

    it('closes a task that had only that repo, with its work kept on its branch', async () => {
      const a = repo(path.join(tmp, 'app'));
      const b = repo(path.join(tmp, 'api'));
      const p = await api('POST', '/api/projects', { name: 'P', folders: [a, b] });
      await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
      await app.orch.idle();
      const t = (await api('GET', '/api/state')).tasks[0];
      await api('PATCH', `/api/projects/${p.id}`, { folders: [], removeAnyway: true });
      await app.orch.idle();
      const after = (await api('GET', '/api/state')).tasks.find((x: { id: string }) => x.id === t.id);
      expect(after.status).toBe('done');
      expect(after.line).toMatch(/^Closed: app and api were removed from the crew member/);
      // A closed task's copies go right after, with their work saved on the branch.
      await expect.poll(() => t.worktrees.some((w: { path: string }) => fs.existsSync(w.path)), { timeout: 4000 }).toBe(false);
    });
  });

  it('opens pull requests through the host and tracks them to merged', async () => {
    // A bare repo stands in for GitHub; the API is faked.
    const bare = path.join(tmp, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    const a = repo(path.join(tmp, 'app'), 'git@github.com:me/app.git');
    execFileSync('git', ['remote', 'set-url', '--push', 'origin', bare], { cwd: a });
    let merged = false;
    const fake: typeof fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.endsWith('/user')) return ok({ login: 'me' });
      if (u.endsWith('/pulls') && init?.method === 'POST') return ok({ number: 7, html_url: 'https://github.com/me/app/pull/7', head: { sha: 'abc' } });
      if (u.endsWith('/pulls/7')) return ok({ merged, state: merged ? 'closed' : 'open', head: { sha: 'abc' } });
      if (u.includes('/check-runs')) return ok({ check_runs: [{ status: 'completed', conclusion: 'success' }] });
      return new Response('{}', { status: 404 });
    }) as never;
    await app.close();
    const data = path.join(tmp, 'data');
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', fetch: fake, gh: ghVia(fake) });
    expect((await api('GET', '/api/accounts')).github).toMatchObject({ set: true, login: 'me' });
    const p = await api('POST', '/api/projects', { name: 'P', folders: [a] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const t = (await api('GET', '/api/state')).tasks[0];
    const prs = await api('POST', `/api/tasks/${t.id}/open-pr`);
    expect(prs[0]).toMatchObject({ number: 7, state: 'open' });
    expect(execFileSync('git', ['branch', '--list'], { cwd: bare }).toString()).toContain(t.branch);
    await api('POST', '/api/prs/refresh');
    let s = await api('GET', '/api/state');
    expect(s.prs[0].checks).toBe('pass');
    merged = true;
    await api('POST', '/api/prs/refresh');
    s = await api('GET', '/api/state');
    expect(s.prs[0].state).toBe('merged');
    expect(s.tasks[0]).toMatchObject({ status: 'ready', settled: { kind: 'merged' } });
    // Wait for settle()'s background worktree removal to finish so git isn't still writing to .git/objects during cleanup.
    await expect.poll(() => t.worktrees.some((w: { path: string }) => fs.existsSync(w.path)), { timeout: 4000 }).toBe(false);
  });

  it('tracks a draft pull request the agent opened and compares with its base', async () => {
    const bare = path.join(tmp, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    const a = repo(path.join(tmp, 'app'), 'git@github.com:me/app.git');
    const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd }).toString();
    const asked: string[] = [];
    const fake: typeof fetch = (async (url: string) => {
      const u = new URL(String(url));
      const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.pathname === '/user') return ok({ login: 'me' });
      if (u.pathname === '/repos/me/app/pulls') {
        asked.push(u.searchParams.get('head') || '');
        return ok(u.searchParams.get('head') === 'me:feature/child' ? [{ number: 9, state: 'open', draft: true, title: 'Child work', html_url: 'https://github.com/me/app/pull/9', base: { ref: 'feature/parent' }, head: { sha: 'abc' } }] : []);
      }
      return new Response('{}', { status: 404 });
    }) as never;
    await app.close();
    const data = path.join(tmp, 'data');
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', fetch: fake, gh: ghVia(fake) });
    const p = await api('POST', '/api/projects', { name: 'P', folders: [a] });
    // The remote is a bare repo from here on; the folder stays a GitHub one.
    g(a, 'remote', 'set-url', 'origin', bare);
    g(a, 'checkout', '-q', '-b', 'feature/parent');
    fs.writeFileSync(path.join(a, 'parent.txt'), 'parent\n');
    g(a, 'add', '.');
    g(a, 'commit', '-q', '-m', 'parent');
    g(a, 'push', '-q', 'origin', 'feature/parent');
    g(a, 'checkout', '-q', 'main');

    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const t = (await api('GET', '/api/state')).tasks[0];
    // The agent makes its own branch on top of the parent, pushes it and opens a draft PR.
    const wt = t.worktrees[0].path;
    g(wt, 'checkout', '-q', '-b', 'feature/child', 'origin/feature/parent');
    fs.writeFileSync(path.join(wt, 'child.txt'), 'child\n');
    g(wt, 'add', '.');
    g(wt, 'commit', '-q', '-m', 'child');
    g(wt, 'push', '-q', '-u', 'origin', 'feature/child');

    const rv = await api('GET', `/api/tasks/${t.id}/review`);
    expect(asked).toContain('me:feature/child');
    expect(rv.repos[0]).toMatchObject({ baseBranch: 'feature/parent', basePr: 9 });
    expect(rv.repos[0].files.map((f: any) => f.path)).toEqual(['child.txt']);
    const s = await api('GET', '/api/state');
    expect(s.prs).toHaveLength(1);
    expect(s.prs[0]).toMatchObject({ number: 9, draft: true, base: 'feature/parent', branch: 'feature/child', taskId: t.id });
    // Open pull request does not open a second one.
    await api('POST', `/api/tasks/${t.id}/open-pr`).catch(() => undefined);
    expect((await api('GET', '/api/state')).prs).toHaveLength(1);
    // Looked up once: a tracked PR is not searched for again.
    const n = asked.length;
    await api('GET', `/api/tasks/${t.id}/review`);
    expect(asked.length).toBe(n);
  });

  it('tracks every pull request a task opens, even after it switched branches', async () => {
    const bare = path.join(tmp, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    const a = repo(path.join(tmp, 'app'), 'git@github.com:me/app.git');
    const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd }).toString();
    const prs: Record<string, number> = { 'me:feature/one': 11, 'me:chore/two': 12 };
    const fake: typeof fetch = (async (url: string) => {
      const u = new URL(String(url));
      const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.pathname === '/user') return ok({ login: 'me' });
      if (u.pathname === '/repos/me/app/pulls') {
        const n = prs[u.searchParams.get('head') || ''];
        return ok(n ? [{ number: n, state: 'open', draft: false, title: 'PR ' + n, html_url: 'https://github.com/me/app/pull/' + n, base: { ref: 'main' }, head: { sha: 'abc' } }] : []);
      }
      return new Response('{}', { status: 404 });
    }) as never;
    await app.close();
    const data = path.join(tmp, 'data');
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', fetch: fake, gh: ghVia(fake) });
    const p = await api('POST', '/api/projects', { name: 'P', folders: [a] });
    g(a, 'remote', 'set-url', 'origin', bare);
    g(a, 'push', '-q', 'origin', 'main');

    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const t = (await api('GET', '/api/state')).tasks[0];
    // Two branches, each pushed with its own PR, and the worktree ends on the second one.
    const wt = t.worktrees[0].path;
    for (const b of ['feature/one', 'chore/two']) {
      g(wt, 'checkout', '-q', '-b', b, 'main');
      fs.writeFileSync(path.join(wt, b.replace('/', '-') + '.txt'), b + '\n');
      g(wt, 'add', '.');
      g(wt, 'commit', '-q', '-m', b);
      g(wt, 'push', '-q', '-u', 'origin', b);
    }

    await api('GET', `/api/tasks/${t.id}/review`);
    const s = await api('GET', '/api/state');
    expect(s.prs.map((r: any) => [r.number, r.branch]).sort()).toEqual([[11, 'feature/one'], [12, 'chore/two']]);
  });

  it('keeps secrets out of the state and the accounts view', async () => {
    await api('POST', '/api/accounts', { name: 'claude', value: 'sk-ant-secret' });
    const acc = await api('GET', '/api/accounts');
    expect(acc.claude).toEqual({ set: true, via: 'api-key' });
    expect(JSON.stringify(acc) + JSON.stringify(await api('GET', '/api/state'))).not.toContain('sk-ant-secret');
    await expect(api('POST', '/api/accounts', { name: 'claude', value: 'nope' })).rejects.toThrow(/sk-ant-/);
    const mode = fs.statSync(path.join(tmp, 'data', 'secrets.json')).mode & 0o777;
    // Windows has no such file modes; there secrets are sealed for your Windows account instead (secrets.ts).
    if (process.platform !== 'win32') expect(mode).toBe(0o600);
  });

  it('switches between the API key and your own Claude Code sign-in', async () => {
    expect((await api('POST', '/api/accounts/claude/via', { via: 'claude-code' })).claude.via).toBe('claude-code');
    expect((await api('GET', '/api/state')).settings).toEqual({ claudeVia: 'claude-code' });
    expect(await api('GET', '/api/accounts/claude-code')).toMatchObject({ signedIn: true });
    await expect(api('POST', '/api/accounts/claude/via', { via: 'token' })).rejects.toThrow(/Pick/);
    expect((await api('POST', '/api/accounts/claude/via', { via: 'api-key' })).claude.via).toBe('api-key');
  });

  it('offers a Claude Code update and runs it, in the state the gear and Settings share', async () => {
    expect(await api('GET', '/api/accounts/claude-code/update')).toMatchObject({ available: true, latest: '2.6.0', current: '2.5.3', canUpdate: true });
    expect((await api('GET', '/api/state')).claudeCode.update).toMatchObject({ available: true, latest: '2.6.0' });
    expect(await api('POST', '/api/accounts/claude-code/update/later', { version: '2.6.0' })).toMatchObject({ dismissed: '2.6.0' });
    expect(await api('POST', '/api/accounts/claude-code/update')).toEqual({ version: '2.6.0' });
    const cc = (await api('GET', '/api/state')).claudeCode;
    expect(cc).toMatchObject({ updating: false, result: { version: '2.6.0' }, update: { available: false, current: '2.6.0' } });
    expect(await api('GET', '/api/accounts/claude-code/update?fresh=1')).toMatchObject({ available: false });
    expect((await api('GET', '/api/accounts/claude-code')).version).toBe('2.6.0');
  });
});

describe('attachments', () => {
  const upload = async (pid: string, name: string, body: Buffer | string, type = 'application/octet-stream') => {
    const r = await fetch(`http://127.0.0.1:${app.port}/api/projects/${pid}/uploads`, { method: 'POST', headers: { 'x-surfers-token': 'tok', 'x-surfers-name': encodeURIComponent(name), 'Content-Type': type }, body });
    return { status: r.status, json: await r.json() };
  };

  it('still takes the x-ao- headers of phones and builds from before the rename', async () => {
    const a = repo(path.join(tmp, 'site'));
    const p = await api('POST', '/api/projects', { name: 'Site', folders: [a] });
    const r = await fetch(`http://127.0.0.1:${app.port}/api/projects/${p.id}/uploads`, { method: 'POST', headers: { 'x-ao-token': 'tok', 'x-ao-name': 'old.txt', 'Content-Type': 'text/plain' }, body: 'hi' });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ name: 'old.txt' });
  });

  it('saves files outside the repos, sends them with a message and serves them back', async () => {
    const a = repo(path.join(tmp, 'site'));
    const p = await api('POST', '/api/projects', { name: 'Site', folders: [a] });
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const img = await upload(p.id, 'shot.png', png, 'image/png');
    expect(img.status).toBe(200);
    expect(img.json).toMatchObject({ name: 'shot.png', size: 8, mime: 'image/png' });
    const doc = await upload(p.id, '../../evil name?.txt', 'hello');
    expect(doc.json.name).toBe('evil name_.txt');
    expect(doc.json.mime).toBe('text/plain');
    // Nothing lands in the repo.
    expect(fs.readdirSync(a).sort()).toEqual(['.git', 'README.md']);

    // A message can be files only.
    await api('POST', `/api/projects/${p.id}/messages`, { text: '', attachments: [img.json, doc.json] });
    await app.orch.idle();
    const s = await api('GET', '/api/state');
    const sent = s.messages.find((m: any) => m.role === 'user');
    expect(sent.attachments.map((f: any) => f.name)).toEqual(['shot.png', 'evil name_.txt']);
    expect(s.messages.at(-1).text).toContain('got 2 file(s)');

    // Images show inline; other files only download.
    const r1 = await fetch(`http://127.0.0.1:${app.port}/api/projects/${p.id}/files/${img.json.id}/shot.png?t=tok`);
    expect(r1.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await r1.arrayBuffer())).toEqual(png);
    const r2 = await fetch(`http://127.0.0.1:${app.port}/api/projects/${p.id}/files/${doc.json.id}/${encodeURIComponent('evil name_.txt')}?t=tok`);
    expect(r2.headers.get('content-type')).toBe('application/octet-stream');
    expect(r2.headers.get('content-disposition')).toMatch(/^attachment/);
    expect((await fetch(`http://127.0.0.1:${app.port}/api/projects/${p.id}/files/${img.json.id}/shot.png`)).status).toBe(401);
  });

  it("refuses another project's files, made-up ids and empty messages", async () => {
    const p1 = await api('POST', '/api/projects', { name: 'One', folders: [] });
    const p2 = await api('POST', '/api/projects', { name: 'Two', folders: [] });
    const f = (await upload(p1.id, 'a.txt', 'a')).json;
    await expect(api('POST', `/api/projects/${p2.id}/messages`, { text: 'hi', attachments: [f] })).rejects.toMatchObject({ status: 400 });
    await expect(api('POST', `/api/projects/${p1.id}/messages`, { text: 'hi', attachments: [{ id: '../x', name: 'a.txt' }] })).rejects.toMatchObject({ status: 400 });
    await expect(api('POST', `/api/projects/${p1.id}/messages`, { text: ' ', attachments: [] })).rejects.toMatchObject({ status: 400 });
    expect((await upload('nope', 'a.txt', 'a')).status).toBe(404);
  });
});

describe('unread badges', () => {
  it('counts finished replies and tasks until you look', async () => {
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [repo(path.join(tmp, 'kl-app'))] });
    let s = await api('GET', '/api/state');
    expect(totalUnread(s)).toBe(0);
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'what is this' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'design a feature' });
    await app.orch.idle();
    s = await api('GET', '/api/state');
    const proj = s.projects[0];
    // The answer counts; the turn that only started a task is quiet (its card under your message says so).
    expect(leadUnread(proj, s.messages)).toBe(1);
    expect(taskUnread(s.tasks[0])).toBe(true);
    expect(projectUnread(proj, s)).toBe(2);
    await api('POST', `/api/projects/${p.id}/seen`);
    s = await api('GET', '/api/state');
    expect(projectUnread(s.projects[0], s)).toBe(1);
    await api('POST', `/api/tasks/${s.tasks[0].id}/seen`);
    s = await api('GET', '/api/state');
    expect(totalUnread(s)).toBe(0);
  });

  it('never takes the last reply for part of a turn that starts in the same millisecond', async () => {
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [repo(path.join(tmp, 'kl-app'))] });
    // Every message in one millisecond: a turn told apart by time would take the first answer for part of the second
    // turn, which only started a task, and hide it as quiet (this test's flaky failure under a busy full run).
    const at = Date.now() + 5;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at);
    try {
      await api('POST', `/api/projects/${p.id}/messages`, { text: 'what is this' });
      await api('POST', `/api/projects/${p.id}/messages`, { text: 'design a feature' });
      await app.orch.idle();
    } finally {
      clock.mockRestore();
    }
    const s = await api('GET', '/api/state');
    const said = s.messages.filter((m: any) => m.projectId === p.id && !m.taskId && m.role === 'assistant' && !m.news);
    expect(said.map((m: any) => !!m.quiet)).toEqual([false, true]);
    expect(leadUnread(s.projects[0], s.messages)).toBe(1);
  });
});

describe('nothing to review', () => {
  it('goes back to Ready quietly when you only asked a finished task something', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Fix the bus fallback' });
    await app.orch.idle();
    let t = (await api('GET', '/api/state')).tasks[0];
    expect(t.hasChanges).toBe(true);
    const { readyAt, summary, line } = t;
    const pending = (await api('GET', '/api/state')).projects[0].pending.length;
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'what param should I put?' });
    await app.orch.idle();
    const s = await api('GET', '/api/state');
    t = s.tasks[0];
    expect(t.status).toBe('ready');
    expect([t.readyAt, t.summary, t.line]).toEqual([readyAt, summary, line]);
    expect(s.projects[0].pending.length).toBe(pending);
  });

  it('settles as finished straight away when a code task changed no files, with a plain-text summary', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix: which param should I put?' });
    await app.orch.idle();
    const t = (await api('GET', '/api/state')).tasks[0];
    expect(t).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
    expect(t.hasChanges).toBe(false);
    expect(t.summary).toBe('Run this: --group: the group it belongs to.');
  });

  it('has nothing to merge when a task only made a mock, even saved in the repo (nothing_to_merge), and waits Ready for the files', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Make a mock of the routing drawer' });
    await app.orch.idle();
    let t = (await api('GET', '/api/state')).tasks[0];
    expect(t.status).toBe('ready');
    expect(t.nextSteps.map((s: { label: string }) => s.label)).toEqual(['Save the files to Downloads', 'Mark it done']);
    // Mark it done closes it.
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Mark it done' });
    await app.orch.idle();
    t = (await api('GET', '/api/state')).tasks[0];
    expect(t.status).toBe('done');
    expect(t.hasChanges).toBe(false);
    expect(t.report.addedToRepo).toBe(2);
    expect(t.report.files.map((f: { path: string }) => f.path).sort()).toEqual(['mock.html', 'mock.md']);
    expect(t.line).not.toMatch(/files? changed/);
    // Done removes the copy; the copied files stay in the task's folder.
    expect(fs.readFileSync(path.join(t.dir, 'mock.html'), 'utf8')).toContain('Fake mock');
    for (let i = 0; i < 50 && !(await api('GET', '/api/state')).tasks[0].worktrees[0].removed; i++) await new Promise((r) => setTimeout(r, 50));
    expect((await api('GET', '/api/state')).tasks[0].worktrees[0].removed).toBe(true);
    expect(fs.existsSync(path.join(t.dir, 'mock.html'))).toBe(true);
  });

  it('still has Review when a mock task also edited an existing file', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    fs.mkdirSync(path.join(a, 'docs', 'mocks'), { recursive: true });
    fs.writeFileSync(path.join(a, 'docs', 'mocks', 'mock.md'), 'old\n');
    execFileSync('git', ['add', '-A'], { cwd: a });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'docs'], { cwd: a });
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    // The agent says nothing to merge, but mock.md was already yours and it rewrote it: that's a change, so Review stays.
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Make a mock of the routing drawer' });
    await app.orch.idle();
    const t = (await api('GET', '/api/state')).tasks[0];
    expect(t.hasChanges).toBe(true);
    expect(t.report.addedToRepo).toBeUndefined();
  });

  it('turns a markdown reply into a plain first sentence', () => {
    expect(plainSummary('Need the **group** name.\n\nRun `this`.')).toBe('Need the group name.');
    expect(plainSummary('# Title\n- [link](http://x) here')).toBe('Title link here');
  });
});

describe('tasks with no repo', () => {
  it('lists the files it wrote and its notes, opens only its own files, and waits Ready for them', async () => {
    const p = await api('POST', '/api/projects', { name: 'Research' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'design a feature' });
    await app.orch.idle();
    const t = (await api('GET', '/api/state')).tasks[0];
    expect(t.status).toBe('ready');
    expect(t.worktrees).toEqual([]);
    expect(t.report.files.map((f: { path: string }) => f.path)).toEqual(['results.md']);
    expect(t.report.notes).toBe(1);
    await expect(api('POST', `/api/tasks/${t.id}/files/reveal`, { path: '../../state.json' })).rejects.toMatchObject({ status: 400 });
    await expect(api('POST', `/api/tasks/${t.id}/files/reveal`, { path: 'gone.md' })).rejects.toMatchObject({ status: 404 });
  });

  it('serves its files to the viewer, shows only images and PDFs inline, and never reads outside its folder', async () => {
    const p = await api('POST', '/api/projects', { name: 'Research' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'design a feature' });
    await app.orch.idle();
    const t = (await api('GET', '/api/state')).tasks[0];
    const dir = app.store.task(t.id).dir;
    const md = await api('GET', `/api/tasks/${t.id}/files/text?path=results.md`);
    expect(md).toMatchObject({ truncated: false, binary: false });
    expect(md.text.length).toBe(md.size);
    fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([1, 0, 2, 3]));
    expect(await api('GET', `/api/tasks/${t.id}/files/text?path=blob.bin`)).toMatchObject({ binary: true, text: '' });
    await expect(api('GET', `/api/tasks/${t.id}/files/text?path=${encodeURIComponent('../../state.json')}`)).rejects.toMatchObject({ status: 400 });
    // A link the agent made that points outside its folder is refused too.
    fs.symlinkSync(path.join(tmp, 'data'), path.join(dir, 'out'));
    await expect(api('GET', `/api/tasks/${t.id}/files/text?path=out/state.json`)).rejects.toMatchObject({ status: 400 });

    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    fs.writeFileSync(path.join(dir, 'shot.png'), png);
    fs.writeFileSync(path.join(dir, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const raw = (q: string, tok = 'tok') => fetch(`http://127.0.0.1:${app.port}/api/tasks/${t.id}/files/raw?path=${encodeURIComponent(q)}&t=${tok}`);
    let r = await raw('shot.png');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await r.arrayBuffer()).equals(png)).toBe(true);
    r = await raw('pic.svg');
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    r = await raw('results.md');
    expect(r.headers.get('content-type')).toBe('application/octet-stream');
    expect(r.headers.get('content-disposition')).toMatch(/^attachment/);
    const coloured = await api('GET', `/api/tasks/${t.id}/files/text?path=results.md&colour=1`);
    expect(Array.isArray(coloured.lines)).toBe(true);
    fs.writeFileSync(path.join(dir, 'a.py'), 'def f():\n    return "<b>"\n');
    const py = await api('GET', `/api/tasks/${t.id}/files/text?path=a.py&colour=1`);
    expect(py.lines[0]).toBe('<span class="sx-kw">def</span> <span class="sx-fn">f</span>():');
    expect(py.lines[1]).toContain('<span class="sx-str">&quot;&lt;b&gt;&quot;</span>');
    expect((await raw('shot.png', 'nope')).status).toBe(401);
    expect((await raw('../../state.json')).status).toBe(400);
  });
});

describe('bots', () => {
  it('makes a bot with its job, keeps it on edit, and tells its lead the job', async () => {
    const b = await api('POST', '/api/projects', { name: 'Job search', kind: 'bot', job: '  Find frontend roles in KL  ' });
    expect(b.kind).toBe('bot');
    expect(b.job).toBe('Find frontend roles in KL');
    expect(b.folders).toEqual([]);
    // Everything is a bot now: a job given without kind is kept too.
    const p = await api('POST', '/api/projects', { name: 'Site', job: 'Keep the site up' });
    expect(p.kind).toBe('bot');
    expect(p.job).toBe('Keep the site up');
    await api('PATCH', `/api/projects/${b.id}`, { job: 'Find staff roles' });
    const s = await api('GET', '/api/state');
    const bot = s.projects.find((x: any) => x.id === b.id);
    expect(bot.job).toBe('Find staff roles');
    expect(leadSystem(bot, '')).toContain('Find staff roles');
    expect(leadSystem(bot, '')).toContain('a bot in Surfers');
    expect(leadSystem(p, '')).toContain('You are "Site", a bot in Surfers');
    // No job yet: the bot asks for one and saves it with set_job.
    expect(leadSystem({ ...p, job: undefined }, '')).toContain('save it with set_job');
    await expect(api('POST', '/api/projects', { name: ' ', kind: 'bot' })).rejects.toThrow('Give the bot a name');
  });

  it('tells the lead to route and report: thinking work goes to a task, answers about it go on with message_task', async () => {
    const p = await api('POST', '/api/projects', { name: 'Site' });
    const s = leadSystem(p, '');
    expect(s).toContain('How you work: you route and report.');
    expect(s).toContain('Do yourself only: quick answers, one or two file reads, one-off actions');
    expect(s).toContain('planning, design, mocks, research, investigations');
    expect(s).toContain("Don't explore, plan or mock here first.");
    expect(s).toContain('waits for their answer there and then builds it in the same session');
    expect(s).toContain("Keep the brief short: the owner's request in their words");
    expect(s).toContain('pass it on with message_task');
    // Mocks are a task's job, for every bot: the bot doesn't carry the page-making rule.
    expect(s).toContain('Mocks, pages, reports, slides and Apps are made in a task');
    expect(s).toContain("Ask with [!CHOOSE]: an App in Surfers, or one in their code");
    expect(s).not.toContain('make one self-contained HTML page');
    // It asks for folders and apps when the work needs them.
    expect(s).toContain('ask_access');
    // Short on purpose: every lead turn pays for it.
    expect(s.length).toBeLessThan(9000);
  });

  it('lets a bot save a note to memory when asked in chat', async () => {
    const b = await api('POST', '/api/projects', { name: 'Jobs', kind: 'bot', job: 'Find roles' });
    await api('POST', `/api/projects/${b.id}/messages`, { text: 'remember to use the sandbox computer for job sites' });
    await app.orch.idle();
    const s = await api('GET', '/api/state');
    const notes = s.notes.filter((n: any) => n.projectId === b.id);
    expect(notes.map((n: any) => [n.text, n.status])).toEqual([['To use the sandbox computer for job sites', 'kept']]);
    expect(notes[0].source).toMatch(/^From chat/);
    expect(s.messages.at(-1).text).toContain('Saved to memory');
    // It went into a file the agent picked (made, since it was the first), shown as a quiet step and a chat line.
    const file = s.memoryFiles.find((f: any) => f.id === notes[0].fileId);
    expect(file).toMatchObject({ projectId: b.id, path: 'notes.md' });
    expect(s.messages.find((m: any) => m.role === 'memory').memory).toMatchObject({ kind: 'saved', path: 'notes.md', newFile: file.id });
    expect(s.messages.find((m: any) => m.role === 'run').run.phases.flatMap((ph: any) => ph.steps)).toContain('Saved to memory notes.md');
    // The next turn sees the file in its index, not the note itself.
    const prompt = leadSystem(s.projects.find((x: any) => x.id === b.id), app.orch.memory.prompt(b.id));
    expect(prompt).toContain('- project · notes.md: Other things worth knowing about this project.');
    expect(prompt).not.toContain('To use the sandbox computer for job sites');
  });
});

describe('task memory', () => {
  it('lets a task save a note to memory when you ask it to', async () => {
    const dir = path.join(tmp, 'notes');
    fs.mkdirSync(dir);
    const p = await api('POST', '/api/projects', { name: 'Jobs', folders: [dir] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'start a task to fill the job forms' });
    await app.orch.idle();
    let s = await api('GET', '/api/state');
    const t = s.tasks[0];
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'remember that my notice period is two months' });
    await app.orch.idle();
    s = await api('GET', '/api/state');
    const kept = s.notes.filter((n: any) => n.status === 'kept' && n.text.includes('notice period'));
    expect(kept.map((n: any) => n.text)).toEqual(['My notice period is two months']);
    expect(kept[0].source).toMatch(/^From Start a task to fill the job forms, /);
    expect(s.messages.filter((m: any) => m.taskId === t.id).at(-1).text).toContain('Saved to memory');
    // It waits Ready for the file it made; saving a note changed nothing, so it went quietly back to Ready.
    expect(t.status).toBe('ready');
    expect(s.tasks[0].status).toBe('ready');
  });
});

describe('found things go to live data, not Results', () => {
  it('keeps what a bot finds in its live data, once, and a task adds to the same rows', async () => {
    const b = await api('POST', '/api/projects', { name: 'Job hunter', kind: 'bot', job: 'Find roles' });
    await api('POST', `/api/projects/${b.id}/messages`, { text: 'Find me 10 frontend jobs' });
    await app.orch.idle();
    let data = await api('GET', `/api/projects/${b.id}/data`);
    expect(data.collections.jobs.length).toBe(10);
    let s = await api('GET', '/api/state');
    expect(s.lists).toBeUndefined();
    expect(s.items).toBeUndefined();
    expect(s.messages.some((m: any) => m.role === 'saved')).toBe(false);
    // A task the bot starts writes to the same collection: rows are refreshed, not added twice.
    await api('POST', `/api/projects/${b.id}/messages`, { text: 'Start a task to find jobs on the other sites' });
    await app.orch.idle();
    s = await api('GET', '/api/state');
    expect(s.tasks.find((x: any) => x.projectId === b.id)).toBeTruthy();
    data = await api('GET', `/api/projects/${b.id}/data`);
    expect(data.collections.jobs.length).toBe(10);
    expect(data.collections.jobs.find((r: any) => r.id === 'job-1').status).toBe('Applied');
    await api('DELETE', `/api/projects/${b.id}`);
  });
});

describe('GitHub sign-in (through gh)', () => {
  /** A stand-in for `gh auth login --web`: prints a code like gh does, then exits with code after a moment. */
  const fakeGh = (code: number, said = '! One-time code (ABCD-1234) copied to clipboard\nOpen this URL to continue in your web browser: https://github.com/login/device\n') => {
    const runs: string[][] = [];
    const spawnFn = ((_bin: string, args: string[]) => {
      runs.push(args);
      const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: () => void };
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      let timer: NodeJS.Timeout;
      child.kill = () => (clearTimeout(timer), child.emit('close', null));
      setTimeout(() => child.stderr.write(said), 5);
      timer = setTimeout(() => child.emit('close', code), 40);
      return child;
    }) as never;
    return { runs, spawnFn };
  };

  it('signs gh in with its web flow and says who it is', async () => {
    const gh = fakeGh(0);
    const auth = new GhSignIn(async () => 'me', () => '/bin/gh', gh.spawnFn);
    const st = await auth.start();
    expect(st).toMatchObject({ status: 'waiting', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device' });
    expect(gh.runs[0]).toEqual(expect.arrayContaining(['auth', 'login', '--web', '--hostname', 'github.com']));
    await waitFor(async () => auth.state().status === 'done');
    expect(auth.state()).toEqual({ status: 'done', login: 'me' });
  });

  it('reports a failed or cancelled sign-in, and asks for gh when it is missing', async () => {
    const auth = new GhSignIn(async () => 'me', () => '/bin/gh', fakeGh(1, '! One-time code (ABCD-1234) copied\nhttps://github.com/login/device\nX the code expired\n').spawnFn);
    await auth.start();
    await waitFor(async () => auth.state().status === 'error');
    expect(auth.state()).toEqual({ status: 'error', error: 'The code expired. Start again.' });
    const cancelled = new GhSignIn(async () => 'me', () => '/bin/gh', fakeGh(0).spawnFn);
    await cancelled.start();
    cancelled.cancel();
    await new Promise((r) => setTimeout(r, 60));
    expect(cancelled.state()).toEqual({ status: 'idle' });
    await expect(new GhSignIn(async () => 'me', () => undefined).start()).rejects.toThrow(/cli\.github\.com/);
  });

  it('runs through the HTTP API on the fake engine', async () => {
    expect((await api('GET', '/api/accounts')).github).toEqual({ set: false, login: undefined, gh: true });
    const st = await api('POST', '/api/accounts/github/device');
    expect(st).toMatchObject({ status: 'waiting', userCode: 'DEMO-1234' });
    expect(await api('POST', '/api/accounts/github/open')).toEqual({ ok: true });
    await waitFor(async () => (await api('GET', '/api/accounts/github/device')).status === 'done');
    expect((await api('GET', '/api/accounts')).github).toEqual({ set: true, login: 'demo-user', gh: true });
    await expect(api('POST', '/api/accounts/github/open')).rejects.toThrow(/No sign-in/);
  });

  it('forgets a token the old GitHub sign-in saved', async () => {
    const data = path.join(tmp, 'data');
    await app.close();
    const secrets = new FileSecrets(data);
    await secrets.set('github', 'gho_old');
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets, token: 'tok' });
    await waitFor(async () => !(await secrets.get('github')));
  });
});

async function waitFor(fn: () => Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

describe('better memory', () => {
  it('replaces, forgets, skips repeats, edits and undoes', async () => {
    const p = await api('POST', '/api/projects', { name: 'Mem' });
    const orch = app.orch as any;
    const tools = () => Object.fromEntries(orch.memoryTools(app.store.project(p.id)).map((t: any) => [t.name, t]));
    const notes = async () => (await api('GET', '/api/state')).notes.filter((n: any) => n.projectId === p.id);
    const lines = async () => (await api('GET', '/api/state')).messages.filter((m: any) => m.projectId === p.id && m.role === 'memory');

    await tools().remember.run({ text: 'Use npm for installs.', path: 'tools.md', summary: 'Which tools to use.', library: 'project' });
    let [n] = await notes();
    expect(n).toMatchObject({ text: 'Use npm for installs.', status: 'kept', unseen: true });
    // Same words again (case, spaces, full stop) add nothing.
    expect(await tools().remember.run({ text: '  use NPM for installs ', path: 'tools.md' })).toContain('Already in memory');
    expect(await notes()).toHaveLength(1);
    // The prompt shows ids so the agent can change a note.
    expect(await tools().read_memory.run({ path: 'tools.md' })).toContain(`[${n.id}] Use npm for installs.`);

    await tools().remember.run({ text: 'Use pnpm, not npm.', replaces: n.id });
    [n] = await notes();
    expect(n).toMatchObject({ text: 'Use pnpm, not npm.', was: 'Use npm for installs.' });
    let ls = await lines();
    expect(ls.map((m: any) => m.memory.kind)).toEqual(['saved', 'updated']);

    // Undo the change puts the old words back.
    await api('POST', `/api/messages/${ls[1].id}/undo-memory`);
    [n] = await notes();
    expect(n.text).toBe('Use npm for installs.');
    expect(n.was).toBeUndefined();

    // You edit it in Memory.
    await api('PATCH', `/api/notes/${n.id}`, { text: 'Use pnpm everywhere' });
    [n] = await notes();
    expect(n).toMatchObject({ text: 'Use pnpm everywhere', unseen: false });
    await expect(api('POST', '/api/notes', { projectId: p.id, text: 'use pnpm everywhere.' })).rejects.toThrow();

    // Forget, then Undo brings it back.
    await tools().forget.run({ id: n.id });
    expect(await notes()).toHaveLength(0);
    ls = await lines();
    await api('POST', `/api/messages/${ls.at(-1).id}/undo-memory`);
    expect((await notes()).map((x: any) => x.text)).toEqual(['Use pnpm everywhere']);
    expect((await lines()).at(-1).memory.undone).toBe(true);

    // Opening Memory clears New.
    await tools().remember.run({ text: 'Branches are type/slug', path: 'tools.md' });
    expect((await notes()).some((x: any) => x.unseen)).toBe(true);
    await api('POST', `/api/projects/${p.id}/memory/seen`);
    expect((await notes()).some((x: any) => x.unseen)).toBe(false);
  });
});
