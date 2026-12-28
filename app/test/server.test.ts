import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { ghVia } from './fake-gh';
import { isWebLink, moveOutOfAppBundle, startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { parseRemote } from '../src/server/git';
import { api, app, eachTest, repo, setApp, tmp, waitFor } from './server-kit';

eachTest();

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
      setApp(await startApp({ dataDir: data, port: 0, engine: new Rec(), secrets: new FileSecrets(data), token: 'tok' }));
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
    setApp(await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', fetch: fake, gh: ghVia(fake) }));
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
    setApp(await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', fetch: fake, gh: ghVia(fake) }));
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
    setApp(await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', fetch: fake, gh: ghVia(fake) }));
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

  it('has nothing to update on the fake engine, and says so', async () => {
    await expect(api('POST', '/api/updates/install')).rejects.toThrow(/nothing to update/);
    expect((await api('PATCH', '/api/settings', { toolUpdates: false })).toolUpdates).toBe(false);
    expect((await api('GET', '/api/state')).updateCard).toBeUndefined();
  });
});
