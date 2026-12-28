import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type LiveTurn, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { thingsOf } from '../src/server/notify';
import { laterLine, maybeReaction, oneEmoji, parseReaction } from '../src/shared/reactions';
import { leadUnread } from '../src/shared/unread';

describe('reading a reaction', () => {
  it('is one emoji and nothing else, with or without a promise', () => {
    for (const e of ['👍', '👍🏻', '❤️', '👀', '🇲🇾', '👨‍👩‍👧']) expect(oneEmoji(e)).toBe(e);
    for (const s of ['', 'ok', '👍👍', '👍 done', '1', '#', '👍\nMerged.']) expect(parseReaction(s)?.emoji && !parseReaction(s)?.later).toBeFalsy();
    expect(parseReaction(' 👍 ')).toEqual({ emoji: '👍' });
    expect(parseReaction('👀 later: #178')).toEqual({ emoji: '👀', later: '#178' });
    expect(parseReaction('`👀 later: #178`')).toEqual({ emoji: '👀', later: '#178' });
    expect(parseReaction('👀 later')).toEqual({ emoji: '👀', later: '' });
    expect(parseReaction('👀 later: #178\nAll good')).toBeUndefined();
  });
  it('holds back live words only while they may be a reaction', () => {
    for (const s of ['👍', '👀 la', '👀 later: #17']) expect(maybeReaction(s)).toBe(true);
    for (const s of ['H', '👍 Merged', '👀 looking']) expect(maybeReaction(s)).toBe(false);
  });
  it('says what it waits for, and nothing once the reply sits right under it', () => {
    const l = { what: 'checks' as const, id: 'x', line: 'Replies when the checks finish', until: 1 };
    expect(laterLine(l)?.text).toBe('Replies when the checks finish');
    expect(laterLine({ ...l, came: 'm2' }, 'm2')).toBeUndefined();
    expect(laterLine({ ...l, came: 'm2' }, 'm1')?.to).toBe('m2');
    expect(laterLine({ ...l, over: 'lost' })?.text).toBe('No reply came');
  });
});

class Scripted extends FakeEngine {
  prompts: string[] = [];
  live = false;
  script: (req: TurnRequest, n: number) => Promise<void> | void = (req) => req.onText('Ok.');
  takesMidTurn() {
    return this.live;
  }
  async run(req: TurnRequest): Promise<TurnResult> {
    this.prompts.push(req.prompt);
    await this.script(req, this.prompts.length);
    return { sessionId: 's' };
  }
}
const until = async (so: () => unknown) => {
  for (let i = 0; i < 400; i++) {
    if (so()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('It never came: ' + so);
};
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd });

let tmp: string;
let data: string;
let engine: Scripted;
let app: Awaited<ReturnType<typeof startApp>>;
const start = async () => (app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true }));
const api = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(j.error);
  return j;
};
const orch = () => (app as any).orch;
const all = (): any[] => orch().data.messages;
const reacts = () => all().filter((m) => m.react);
const words = () => all().filter((m) => m.role === 'assistant' && !m.react).map((m) => m.text);
let pid: string;
const crew = () => orch().data.projects.find((x: any) => x.id === pid);
const say = (text: string) => api('POST', `/api/projects/${pid}/messages`, { text });
const idle = () => until(() => !crew().leadBusy);
const pr = (over = {}) => ({ id: 'pr1', projectId: pid, taskId: 'x', folderName: 'repo', title: 'Fix', url: 'https://github.com/a/b/pull/178', number: 178, host: 'github', state: 'open', checks: 'pending', createdAt: 1, updatedAt: 1, ...over });

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-re-'));
  data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  engine = new Scripted();
  await start();
  pid = (await api('POST', '/api/projects', { name: 'Dev' })).id;
});
afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('an emoji instead of a reply', { timeout: 30_000 }, () => {
  it('goes on your message, with no bubble, warning, unread count or notification', async () => {
    engine.script = (req) => req.onText('👍');
    crew().seenAt = 1;
    await say('thanks!');
    await until(() => reacts().length);
    await idle();
    expect(reacts()[0].react.to).toBe(all().find((m) => m.text === 'thanks!').id);
    expect(engine.prompts).toHaveLength(1);
    expect(all().some((m) => m.role === 'system')).toBe(false);
    expect(leadUnread(crew(), all())).toBe(0);
    expect(thingsOf(orch().data, new Map())).toEqual([]);
  });

  it('goes back once for words after a question, and never leaves you with nothing', async () => {
    engine.script = (req, n) => req.onText(n === 1 ? '👍' : 'Not yet.');
    await say('is it live yet?');
    await until(() => words().includes('Not yet.'));
    expect(engine.prompts[1]).toContain('The owner asked a question');
    expect(reacts()).toHaveLength(0);
    engine.script = (req) => req.onText('👍');
    await say('and now?');
    await until(() => all().some((m) => /stopped without replying/.test(m.text)));
    expect(reacts()).toHaveLength(0);
  });

  it('is dropped when words follow it', async () => {
    engine.script = (req) => (req.onText('👍'), req.onText('Merged.'));
    await say('ship it');
    await until(() => words().includes('Merged.'));
    await idle();
    expect(reacts()).toHaveLength(0);
  });

  it('answers a message sent while it works', async () => {
    engine.live = true;
    let end!: () => void;
    const shut = new Promise<void>((r) => (end = r));
    engine.script = async (req) => {
      const live: LiveTurn = { say: async (m) => (req.onHeard?.(m.id), req.onText('👍'), true) };
      req.onLive?.(live);
      await shut;
      req.onText('Done.');
    };
    await say('start');
    await until(() => engine.prompts.length);
    await say('take your time');
    await until(() => reacts().length);
    const mine = all().find((m) => m.text === 'take your time');
    expect(reacts()[0].react.to).toBe(mine.id);
    expect(mine.midTurn).toBeUndefined();
    end();
    await idle();
    expect(engine.prompts).toHaveLength(1);
  });

  it('tells an earlier session about reacting once', async () => {
    crew().leadSessionId = 'old';
    await say('one');
    await until(() => words().length === 1);
    await idle();
    await say('two');
    await until(() => words().length === 2);
    expect(engine.prompts[0]).toContain('new rule from the app');
    expect(engine.prompts[1]).not.toContain('new rule from the app');
  });
});

describe('a reply promised with an emoji', { timeout: 30_000 }, () => {
  it('comes when the pull request’s checks finish, also after a restart', async () => {
    orch().data.prs.push(pr());
    engine.script = (req) => req.onText(req.prompt.includes('your reply is due') ? 'All passed on #178.' : '👀 later: #178');
    await say('update the ci status to me');
    await until(() => reacts().length);
    await idle();
    expect(reacts()[0].react.later.line).toBe('Replies when #178’s checks finish');
    orch().reactions.check();
    expect(engine.prompts).toHaveLength(1);
    await app.close();
    await start();
    orch().data.prs.find((r: any) => r.id === 'pr1').checks = 'pass';
    orch().reactions.check();
    await until(() => words().includes('All passed on #178.'));
    await idle();
    expect(engine.prompts[1]).toContain('all passed');
    expect(reacts()[0].react.later.came).toBe(all().find((m) => m.text === 'All passed on #178.').id);
  });

  it('is kept when words come with it, without its line', async () => {
    orch().data.prs.push(pr());
    engine.script = (req) => req.onText('I’ll watch it.\n\n👀 later: #178');
    await say('tell me when ci is done');
    await until(() => reacts().length);
    await idle();
    expect(words()).toContain('I’ll watch it.');
    expect(words().join()).not.toContain('later:');
    expect(reacts()[0].react.later).toBeTruthy();
  });

  it('is refused when nothing would bring it', async () => {
    engine.script = (req, n) => req.onText(n === 1 ? '👀 later' : 'I can’t see your email.');
    await say('let me know if Apple writes');
    await until(() => words().includes('I can’t see your email.'));
    expect(engine.prompts[1]).toContain('Nothing is running or scheduled');
    expect(reacts()).toHaveLength(0);
  });

  it('has the agent say where it stands when it takes too long, and shows when none came', async () => {
    orch().data.prs.push(pr());
    orch().reactions.maxMs = 0;
    engine.script = (req) => (req.prompt.includes('your reply is due') ? undefined : req.onText('👀 later: #178'));
    await say('tell me when ci is done');
    await until(() => reacts().length);
    await idle();
    orch().reactions.check();
    await until(() => reacts()[0].react.later.over === 'lost');
    expect(engine.prompts[1]).toContain('Say where it stands');
    await until(() => all().some((m) => /stopped without replying/.test(m.text)));
  });

  it('is kept by the scheduled prompt itself', async () => {
    engine.script = async (req, n) => {
      if (n > 1) return req.onText('Checked: fine.');
      const out = (await req.tools.find((t) => t.name === 'schedule_prompt')!.run({ text: 'check it', in_minutes: 30 })) as string;
      req.onText('👀 later: ' + out.match(/\((\w+)\)/)![1]);
    };
    await say('look again in half an hour');
    await until(() => reacts().length);
    await idle();
    orch().data.queued[0].runAt = 1;
    orch().checkScheduled();
    await until(() => words().includes('Checked: fine.'));
    await idle();
    expect(engine.prompts).toHaveLength(2);
    expect(reacts()[0].react.later.came).toBeTruthy();
  });
});

describe('in a task', { timeout: 30_000 }, () => {
  const task = () => orch().data.tasks[0];
  const write = (text: string) => api('POST', `/api/tasks/${task().id}/messages`, { text });
  beforeEach(async () => {
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    pid = (await api('POST', '/api/projects', { name: 'P', folders: [repo] })).id;
    await orch().startTask(crew(), { title: 'T', brief: 'do it' });
    await until(() => task() && engine.prompts.length && !orch().turnsLeft.size);
    await orch().idle();
  });

  it('leaves a Ready task as it was', async () => {
    task().status = 'ready';
    task().line = 'As it was.';
    engine.script = (req) => req.onText('❤️');
    await write('thanks!');
    await until(() => reacts().length && !orch().turnsLeft.size);
    expect([task().status, task().question?.text]).toEqual(['ready', undefined]);
    expect(task().line).toBe('As it was.');
  });

  it('wants words while it waits on your pick', async () => {
    task().status = 'needs';
    engine.script = (req) => req.onText(/that needs words/.test(req.prompt) ? 'I still need your pick: A or B?' : '👍');
    await write('ok cool');
    await until(() => words().includes('I still need your pick: A or B?'));
    expect(reacts()).toHaveLength(0);
  });

  it('notifies you of the promised reply on a Ready task', async () => {
    task().status = 'ready';
    orch().data.prs.push(pr());
    engine.script = (req) => req.onText(req.prompt.includes('your reply is due') ? 'CI passed.' : '👀 later: #178');
    await write('update the ci status to me');
    await until(() => reacts().length && task().status === 'ready' && !orch().turnsLeft.size);
    // Its copy goes again after the emoji: with seconds in between, that is over long before the reply is due.
    await until(() => task().worktrees.every((w: any) => w.removed));
    task().seenAt = Date.now();
    task().readyAt = 1;
    await new Promise((r) => setTimeout(r, 5));
    orch().data.prs.find((r: any) => r.id === 'pr1').checks = 'pass';
    orch().reactions.check();
    await until(() => reacts()[0]?.react.later.came && task().status === 'ready' && !orch().turnsLeft.size);
    expect(thingsOf(orch().data, new Map()).map((t) => t.body)).toContain('CI passed.');
  });
});

it('tells the agent about your emoji with your next message, and starts nothing by itself', async () => {
  await say('hello');
  await until(() => words().length === 1);
  await idle();
  const reply = all().find((m) => m.text === 'Ok.');
  await api('POST', `/api/messages/${reply.id}/react`, { emoji: '🎉' });
  expect(engine.prompts).toHaveLength(1);
  await expect(api('POST', `/api/messages/${reply.id}/react`, { emoji: 'yes' })).rejects.toThrow('Pick one emoji');
  await say('more');
  await until(() => engine.prompts.length === 2);
  expect(engine.prompts[1]).toContain('The owner reacted 🎉 to your message "Ok."');
});
