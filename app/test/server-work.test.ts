import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { plainSummary } from '../src/server/orchestrator';
import { GhSignIn } from '../src/server/github-auth';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { leadSystem } from '../src/server/prompts';
import { leadUnread, projectUnread, taskUnread, totalUnread } from '../src/shared/unread';
import { api, app, eachTest, repo, setApp, tmp, waitFor } from './server-kit';

eachTest();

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
    setApp(await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets, token: 'tok' }));
    await waitFor(async () => !(await secrets.get('github')));
  });
});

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
