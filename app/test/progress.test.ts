import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TurnNotes, canBeNote, lastAnswer, markOldProgress, progressLayout, updatesLabel } from '../src/shared/progress';
import { forwardMessage, type Engine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { stepOf } from '../src/server/codex-engine';
import { acpStep } from '../src/server/acp-engine';
import { Orchestrator } from '../src/server/orchestrator';
import { Store } from '../src/server/store';
import { FileSecrets } from '../src/server/secrets';
import { thingsOf } from '../src/server/notify';
import { leadUnread } from '../src/shared/unread';
import { nextCardPlace } from '../src/shared/next-steps';
import type { Message, Project, Run, Snapshot, Task } from '../src/shared/types';

let at = 1000;
const msg = (o: Partial<Message>): Message => ({ id: 'm' + at, projectId: 'p', role: 'assistant', text: '', at: at++, ...o });
const run = (o: Partial<Run> = {}): Run => ({ live: false, startedAt: at, endedAt: at + 5000, phases: [{ title: 'Looked around', state: 'done', steps: ['Read a.ts'], auto: true, startedAt: at, endedAt: at + 10 }], ...o });

/** A turn as the orchestrator sees it: texts become messages, steps tell TurnNotes. Returns 'P' or 'A' per text. */
function turn(drive: (req: Pick<TurnRequest, 'onText' | 'onStep'>) => void): string[] {
  const notes = new TurnNotes();
  const texts: Message[] = [];
  drive({
    onText: (t) => {
      const m = msg({ text: t });
      texts.push(m);
      notes.text(m);
    },
    onStep: (_s, tool) => void notes.step(tool),
  });
  return texts.map((m) => (m.progress ? 'P' : 'A'));
}

describe('which texts are progress notes', () => {
  it('text then a tool call is a note; text at the end is the answer', () => {
    expect(turn((r) => (r.onText('Now writing the server side.'), r.onStep('Edited a.ts', 'Edit')))).toEqual(['P']);
    expect(turn((r) => (r.onStep('Read a.ts', 'Read'), r.onText('Done.')))).toEqual(['A']);
    expect(turn((r) => r.onText('Just an answer.'))).toEqual(['A']);
  });

  it('text, tool, text, tool, text: note, note, answer', () => {
    const got = turn((r) => {
      r.onText('Looking.');
      r.onStep('Read a.ts', 'Read');
      r.onText('Now the pane UI.');
      r.onStep('Edited b.tsx', 'Edit');
      r.onText('All done, tests pass.');
    });
    expect(got).toEqual(['P', 'P', 'A']);
  });

  it('text right before a question, a form or finish stays a reply', () => {
    expect(turn((r) => (r.onText('Two ways to do it.'), r.onStep('Asked you a question', 'mcp__ao__ask_user')))).toEqual(['A']);
    expect(turn((r) => (r.onText('A few things first.'), r.onStep('Asked you to fill in a form', 'mcp__ao__ask_form')))).toEqual(['A']);
    expect(turn((r) => (r.onText('Fixed it. Tests pass.'), r.onStep('Wrapped up', 'mcp__ao__finish')))).toEqual(['A']);
    // …and a later step doesn't reach back past the question.
    expect(turn((r) => (r.onText('Which one?'), r.onStep('Asked you a question', 'mcp__ao__ask_user'), r.onStep('Read a.ts', 'Read'), r.onText('Done.')))).toEqual(['A', 'A']);
  });

  it('choice cards, next steps and warnings always show', () => {
    expect(canBeNote('> [!CHOOSE] Which way?\n> - A · One\n> - B · Two')).toBe(false);
    expect(canBeNote('Careful.\n\n> [!WARNING] This deletes data\n> Really.')).toBe(false);
    expect(canBeNote('> [!NEXT]\n> - Merge it')).toBe(false);
    expect(canBeNote('Now running the tests.')).toBe(true);
    expect(turn((r) => (r.onText('> [!WARNING] Heads up\n> The build is slow.'), r.onStep('Ran make', 'Bash')))).toEqual(['A']);
  });
});

describe('every engine gives the same notes', () => {
  it('Claude Code and the Agent SDK (one message with text and a tool, then the answer)', () => {
    const got = turn((req) => {
      const r = req as TurnRequest;
      forwardMessage({ type: 'assistant', message: { content: [{ type: 'text', text: 'Checking the routes.' }, { type: 'tool_use', name: 'Read', input: { file_path: '/a/routes.ts' } }] } }, r);
      forwardMessage({ type: 'assistant', message: { content: [{ type: 'text', text: 'Now writing the fix.' }] } }, r);
      forwardMessage({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/a/routes.ts' } }] } }, r);
      // A helper's message doesn't count.
      forwardMessage({ type: 'assistant', parent_tool_use_id: 'x', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } }, r);
      forwardMessage({ type: 'assistant', message: { content: [{ type: 'text', text: 'Fixed.' }] } }, r);
    });
    expect(got).toEqual(['P', 'P', 'A']);
  });

  it('Codex (agent messages complete, then the next item starts)', () => {
    const items = [
      { done: { type: 'agentMessage', text: 'Looking at the tests.' } },
      { started: { type: 'commandExecution', command: 'npm test', commandActions: [] } },
      { done: { type: 'agentMessage', text: 'One fails; fixing it.' } },
      { started: { type: 'fileChange', changes: [{ path: 'src/a.ts' }] } },
      { done: { type: 'agentMessage', text: 'Tests pass now.' } },
    ];
    const got = turn((r) => {
      for (const it of items) {
        if ('started' in it) {
          const s = stepOf(it.started);
          if (s) r.onStep(s.text, s.tool);
        } else r.onText(it.done.text);
      }
    });
    expect(got).toEqual(['P', 'P', 'A']);
  });

  it('ACP agents, Grok and Gemini (text chunks flush when a tool call starts)', () => {
    const updates = [
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reading ' } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'the config.' } },
      { sessionUpdate: 'tool_call', kind: 'read', title: 'Read config.json', rawInput: { path: 'config.json' } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Which port?' } },
      { sessionUpdate: 'tool_call', kind: 'other', title: 'ask_user', rawInput: { question: 'Which port?' } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Set it to 8080.' } },
    ];
    const got = turn((r) => {
      // The same flush as AcpEngine.run.
      let text = '';
      const flush = () => (text.trim() && r.onText(text.trim()), (text = ''));
      for (const u of updates) {
        if (u.sessionUpdate === 'agent_message_chunk') text += u.content!.text;
        else {
          flush();
          const s = acpStep(u, ['ask_user']);
          if (s) r.onStep(s.text, s.tool);
        }
      }
      flush();
    });
    expect(got).toEqual(['P', 'A', 'A']);
  });
});

class ScriptEngine implements Engine {
  kind = 'fake' as const;
  constructor(private script: (req: TurnRequest) => Promise<TurnResult> | TurnResult) {}
  run(req: TurnRequest) {
    return Promise.resolve(this.script(req));
  }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-progress-'));

describe('the orchestrator marks notes as the turn goes', () => {
  it('marks a lead note when the next step starts, and the sidebar line keeps the answer', async () => {
    let o!: Orchestrator;
    const seen: (true | undefined)[] = [];
    const lines: string[] = [];
    const engine = new ScriptEngine(async (req) => {
      req.onText('Checking the routes.');
      lines.push(o.data.projects[0].lastLine);
      seen.push(o.data.messages.find((m) => m.text === 'Checking the routes.')!.progress);
      req.onStep('Read routes.ts', 'Read');
      seen.push(o.data.messages.find((m) => m.text === 'Checking the routes.')!.progress);
      req.onText('Now the fix.');
      req.onStep('Searched for stops', 'Grep');
      req.onText('The **stop list** is sorted now.');
      return {};
    });
    o = new Orchestrator(new Store(tmp()), engine, new FileSecrets(tmp()));
    const p = await o.createProject({ name: 'P' });
    o.sendLead(p.id, 'fix the stop list order');
    await o.idle();
    // Known as soon as the next tool call starts, not only at the end.
    expect(seen).toEqual([undefined, true]);
    const said = o.data.messages.filter((m) => m.role === 'assistant').map((m) => [m.text, !!m.progress]);
    expect(said).toEqual([
      ['Checking the routes.', true],
      ['Now the fix.', true],
      ['The **stop list** is sorted now.', false],
    ]);
    // Mid-turn the sidebar keeps your message: the text might still turn out to be a note.
    expect(lines).toEqual(['fix the stop list order']);
    expect(o.data.projects[0].lastLine).toBe('The stop list is sorted now.');
  });

  it('a lead turn that ends on a tool call leaves the sidebar on your message', async () => {
    const engine = new ScriptEngine(async (req) => {
      req.onText('Looking it up.');
      req.onStep('Searched the web for trains', 'WebSearch');
      return {};
    });
    const o = new Orchestrator(new Store(tmp()), engine, new FileSecrets(tmp()));
    const p = await o.createProject({ name: 'P' });
    o.sendLead(p.id, 'trains to Ipoh');
    await o.idle();
    expect(o.data.messages.find((m) => m.text === 'Looking it up.')?.progress).toBe(true);
    expect(o.data.projects[0].lastLine).toBe('trains to Ipoh');
  });

  it("a task's Ready summary is its answer, not a note", async () => {
    const engine = new ScriptEngine(async (req) => {
      if (req.role === 'lead') return {};
      req.onText('Unit tests pass. Now trying it on real containers.');
      req.onStep('Ran docker run', 'Bash');
      req.onText('Fixed: the screen heals itself now.');
      return {};
    });
    const o = new Orchestrator(new Store(tmp()), engine, new FileSecrets(tmp()));
    const p = await o.createProject({ name: 'P' });
    const t = await o.startTask(o.data.projects.find((x) => x.id === p.id)!, { title: 'Look into it', brief: 'Look into it' });
    await o.idle();
    const task = o.data.tasks.find((x) => x.id === t.id)!;
    expect(task.summary).toBe('Fixed: the screen heals itself now.');
    expect(o.data.messages.filter((m) => m.taskId === t.id && m.role === 'assistant').map((m) => !!m.progress)).toEqual([true, false]);
  });

  it('a task turn that ends on a step has no answer to sum up', async () => {
    const engine = new ScriptEngine(async (req) => {
      if (req.role === 'lead') return {};
      req.onText('Now running the tests.');
      req.onStep('Ran npm test', 'Bash');
      return {};
    });
    const o = new Orchestrator(new Store(tmp()), engine, new FileSecrets(tmp()));
    const p = await o.createProject({ name: 'P' });
    const t = await o.startTask(o.data.projects.find((x) => x.id === p.id)!, { title: 'Run it', brief: 'Run it' });
    await o.idle();
    // Nothing to sum up and no finish: it isn't Ready, you decide whether it carries on.
    const task = o.data.tasks.find((x) => x.id === t.id)!;
    expect(task.status).toBe('needs');
    expect(task.question).toMatchObject({ kind: 'error', options: ['Continue'] });
    expect(task.summary).toBeUndefined();
  });
});

describe('old chats', () => {
  it('marks the texts before a turn’s run as notes, and leaves answers and quick replies alone', () => {
    const m = [
      msg({ id: 'u1', role: 'user', text: 'fix it' }),
      msg({ id: 'n1', text: 'Looking.' }),
      msg({ id: 'n2', text: 'Now the fix.' }),
      msg({ id: 'r1', role: 'run', run: run() }),
      msg({ id: 'a1', text: 'Fixed.' }),
      msg({ id: 'u2', role: 'user', text: 'thanks' }),
      msg({ id: 'a2', text: 'Any time.' }),
      msg({ id: 'u3', role: 'user', text: 'which?' }),
      msg({ id: 'c1', text: '> [!CHOOSE] Which way?\n> - A · One\n> - B · Two' }),
      msg({ id: 'r2', role: 'run', run: run() }),
      // A thinking-only run claims nothing.
      msg({ id: 'u4', role: 'user', text: 'think' }),
      msg({ id: 't1', text: 'Hmm.' }),
      msg({ id: 'r3', role: 'run', run: run({ phases: [{ title: 'Thought it over', state: 'done', steps: [], thinking: 'x' }] }) }),
      msg({ id: 'a3', text: 'Here is why.' }),
      // Another chat in between doesn't mix in.
      msg({ id: 'x1', taskId: 't', text: 'In a task.' }),
      msg({ id: 'xr', taskId: 't', role: 'run', run: run() }),
    ];
    expect(markOldProgress(m)).toBe(3);
    expect(m.filter((x) => x.progress).map((x) => x.id)).toEqual(['n1', 'n2', 'x1']);
    // Running it again changes nothing.
    expect(markOldProgress(m)).toBe(0);
  });

  it('runs once when the app loads saved state', () => {
    const dir = tmp();
    const state: Partial<Snapshot> = {
      projects: [{ id: 'p', name: 'P', folders: [], model: 'm', effort: 'medium', leadBusy: false, pending: [], lastActivity: 0, lastLine: '' } as unknown as Project],
      tasks: [],
      messages: [msg({ id: 'u', role: 'user', text: 'go' }), msg({ id: 'n', text: 'Looking.' }), msg({ id: 'r', role: 'run', run: run() }), msg({ id: 'a', text: 'Done.' })],
    };
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
    const s = new Store(dir);
    expect(s.data.messages.find((m) => m.id === 'n')?.progress).toBe(true);
    expect(s.data.messages.find((m) => m.id === 'a')?.progress).toBeUndefined();
    expect(s.data.migrated).toContain('progress-notes');
  });
});

const project = (o: Partial<Project> = {}): Project => ({ id: 'p', name: 'P', folders: [], model: 'm', effort: 'medium', leadBusy: false, pending: [], createdAt: 1, lastActivity: 1, lastLine: '', seenAt: 1, ...o }) as unknown as Project;

describe('notifications and unread counts skip notes', () => {
  it('a lead reply notifies with its answer, never a note', () => {
    const msgs = [msg({ role: 'user', text: 'go' }), msg({ id: 'ans', text: 'Fixed: the screen heals itself now.' }), msg({ text: 'Later note.', progress: true })];
    const things = thingsOf({ projects: [project()], tasks: [], messages: msgs, prs: [], notes: [] } as Snapshot, new Map());
    expect(things.map((t) => t.body)).toEqual(['Fixed: the screen heals itself now.']);
    // Only notes since you wrote: nothing to tell.
    const quiet = thingsOf({ projects: [project()], tasks: [], messages: [msg({ role: 'user', text: 'go' }), msg({ text: 'Looking.', progress: true })], prs: [], notes: [] } as Snapshot, new Map());
    expect(quiet).toEqual([]);
  });

  it('a task waiting on a choice card is found past later notes', () => {
    const task = { id: 't', projectId: 'p', title: 'T', status: 'needs', busy: false, question: undefined } as unknown as Task;
    const msgs = [msg({ taskId: 't', id: 'ch', text: '> [!CHOOSE] Which way?\n> - A · One\n> - B · Two' })];
    const things = thingsOf({ projects: [project()], tasks: [task], messages: msgs, prs: [], notes: [] } as Snapshot, new Map());
    expect(things[0]?.body).toBe('Needs you: Which way?');
  });

  it('notes never count as unread, and a running turn counts once it ends', () => {
    const msgs = [msg({ role: 'user', text: 'go' }), msg({ text: 'Looking.', progress: true }), msg({ role: 'run', run: run() }), msg({ text: 'Done.' })];
    expect(leadUnread(project(), msgs)).toBe(1);
    expect(leadUnread(project(), msgs.slice(0, 3))).toBe(0);
    const live = msg({ role: 'run', run: run({ live: true, startedAt: at }) });
    const busy = [msg({ role: 'user', text: 'go' }), live, msg({ text: 'Maybe a note.' })];
    expect(leadUnread(project({ leadBusy: true }), busy)).toBe(0);
    expect(leadUnread(project({ leadBusy: false }), busy)).toBe(1);
  });

  it('the Next card goes under the answer, not a note', () => {
    const t = { nextSteps: [{ label: 'Merge it' }], readyAt: 0, status: 'ready', busy: false } as unknown as Task;
    const msgs = [msg({ id: 'ans', text: 'Done.' }), msg({ id: 'note', text: 'Checking once more.', progress: true })];
    expect(nextCardPlace(t, msgs)?.replyId).toBe('ans');
    expect(lastAnswer(msgs)?.id).toBe('ans');
  });
});

describe('the chat folds notes into their turn', () => {
  it('groups a finished turn’s notes under its run and keeps them out of the list', () => {
    const msgs = [msg({ id: 'u', role: 'user', text: 'go' }), msg({ id: 'n1', text: 'Looking.', progress: true }), msg({ id: 'n2', text: 'Now the fix.', progress: true }), msg({ id: 'r', role: 'run', run: run() }), msg({ id: 'a', text: 'Fixed.' })];
    const l = progressLayout(msgs, false);
    expect(l.notes.get('r')?.map((m) => m.id)).toEqual(['n1', 'n2']);
    expect([...l.hidden]).toEqual(['n1', 'n2']);
    expect(l.live).toBeUndefined();
  });

  it('while working, the newest note is the live line and fresh text waits instead of becoming a bubble', () => {
    const start = at;
    const u = msg({ id: 'u', role: 'user', text: 'go' });
    const n1 = msg({ id: 'n1', text: 'Looking.', progress: true });
    const r = msg({ id: 'r', role: 'run', run: run({ live: true, startedAt: start, endedAt: undefined }) });
    expect(progressLayout([u, n1, r], true).live?.id).toBe('n1');
    // Text since the last step may still become a note: hidden, and it's the live line now.
    const t2 = msg({ id: 't2', text: 'Now the pane UI.' });
    const l = progressLayout([u, n1, r, t2], true);
    expect(l.live?.id).toBe('t2');
    expect(l.hidden.has('t2')).toBe(true);
    // When the turn ends it's the answer, a bubble.
    expect(progressLayout([u, n1, r, t2], false).hidden.has('t2')).toBe(false);
    // A choice card shows at once.
    const ch = msg({ id: 'ch', text: '> [!CHOOSE] Which?\n> - A · One\n> - B · Two' });
    expect(progressLayout([u, n1, r, ch], true).hidden.has('ch')).toBe(false);
    // Text you've answered since (a question mid-turn) stays shown.
    const q = msg({ id: 'q', text: 'Which port?' });
    const ans = msg({ id: 'ans', role: 'user', text: '8080' });
    expect(progressLayout([u, n1, q, ans, r], true).hidden.has('q')).toBe(false);
  });

  it('the worked row counts updates, and open it mixes notes with the phases in time order', async () => {
    expect(updatesLabel(1)).toBe('1 update');
    expect(updatesLabel(9)).toBe('9 updates');
    const r = run({ startedAt: 0, endedAt: 27 * 60_000 });
    const notes = [msg({ text: 'One.', progress: true }), msg({ text: 'Two.', progress: true }), msg({ text: 'Three.', progress: true })];
    // The chat's modules read the window's address for the app's token; enough of one for rendering here.
    const g = globalThis as Record<string, unknown>;
    g.location ??= { href: 'http://localhost/' };
    const mem = new Map<string, string>();
    g.localStorage ??= { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    g.sessionStorage ??= g.localStorage;
    const { RunBlock, interleave, runsUnder } = await import('../src/ui/runs');
    const html = renderToStaticMarkup(createElement(RunBlock, { run: r, notes }));
    expect(html.replace(/<[^>]+>/g, '')).toBe('Worked for 27m 0s');
    expect(html).toContain('aria-label="Worked for 27m 0s, 3 updates"');
    // Folded by default: the notes aren't shown until you open it.
    expect(html).not.toContain('One.');
    // With a reply under it, that reply says how long it took and the row is gone.
    expect(renderToStaticMarkup(createElement(RunBlock, { run: r, notes, under: true }))).toBe('');
    const turn = [msg({ id: 'u', role: 'user', text: 'Go' }), msg({ id: 'r', role: 'run', run: r }), msg({ id: 'a1', text: 'First part.' }), msg({ id: 'a2', text: 'Done.' })];
    expect([...runsUnder(turn)].map(([reply, m]) => [reply, m.id])).toEqual([['a2', 'r']]);
    const phases = [{ startedAt: 10 }, { startedAt: 30 }, {}];
    const order = interleave([{ at: 5 }, { at: 20 }, { at: 25 }, { at: 40 }], phases).map((x) => ('note' in x ? 'n' + x.note.at : 'p' + x.phase));
    expect(order).toEqual(['n5', 'p0', 'n20', 'n25', 'p1', 'n40', 'p2']);
  });

  it('live RunBlock renders a single collapsed shimmer line with humanized title', async () => {
    const g = globalThis as Record<string, unknown>;
    g.location ??= { href: 'http://localhost/' };
    const mem = new Map<string, string>();
    g.localStorage ??= { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    g.sessionStorage ??= g.localStorage;
    const { RunBlock, liveRunTitle } = await import('../src/ui/runs');
    const live = {
      live: true,
      startedAt: 0,
      phases: [{ title: 'Ran commands', state: 'live' as const, auto: true, steps: ["Running cmd='cd /Users/a && npm test'"] }],
    };
    expect(liveRunTitle(live)).toBe('Running tests');
    expect(liveRunTitle(live, 'Checking other cards.')).toBe('Checking other cards');
    const html = renderToStaticMarkup(createElement(RunBlock, { run: live }));
    expect(html).toContain('class="shimmer-row"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Running tests');
    // Raw command stays hidden until the user expands the shimmer row.
    expect(html).not.toContain('cd /Users/a');
  });
});

describe('words Claude gives back as a thinking block', () => {
  const play = (...replies: Record<string, unknown>[][]) => {
    const got: string[] = [];
    const req = { onText: (t: string) => got.push('text: ' + t), onThinking: (t: string) => got.push('thought: ' + t), onStep: (s: string) => got.push('step: ' + s) } as unknown as TurnRequest;
    replies.forEach((blocks, i) => blocks.forEach((b) => forwardMessage({ type: 'assistant', message: { id: 'm' + i, content: [b] } }, req)));
    forwardMessage({ type: 'result' }, req);
    return got;
  };
  const th = (thinking: string) => ({ type: 'thinking', thinking });
  const call = { type: 'tool_use', name: 'Read', input: { file_path: '/a/b.ts' } };

  it('the second block in a row before a tool call is a text', () => {
    expect(play([th('Hm.'), th('Half way there.'), call])).toEqual(['thought: Hm.', 'text: Half way there.', 'step: Read b.ts']);
    expect(play([th(''), th('Half way there.'), call])).toEqual(['text: Half way there.', 'step: Read b.ts']);
  });
  it('anything else stays thinking', () => {
    expect(play([th('Hm.'), call])).toEqual(['thought: Hm.', 'step: Read b.ts']);
    expect(play([th('Hm.'), th('Well.'), { type: 'text', text: 'Hi.' }])).toEqual(['thought: Hm.', 'thought: Well.', 'text: Hi.']);
    expect(play([th('Hm.')], [th('Well.'), call])).toEqual(['thought: Hm.', 'thought: Well.', 'step: Read b.ts']);
    expect(play([th('Hm.'), th('Well.')])).toEqual(['thought: Hm.', 'thought: Well.']);
    expect(play([th('Hm.'), th('This part of the response was interrupted before it finished.'), call])).toEqual(['thought: Hm.', 'step: Read b.ts']);
  });
});
