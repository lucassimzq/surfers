import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import {
  groupLiveSummary,
  hasDirectChat,
  liveActivityItems,
  showInSidebar,
  unassignedOnGroupDelete,
} from '../src/shared/active-chats';
import type { Group, Message, Project, Task, Thread } from '../src/shared/types';

function makeProject(over: Partial<Project> & { id: string; name: string }): Project {
  return {
    kind: 'bot',
    face: 'a',
    folders: [],
    agent: 'claude',
    model: '',
    leadBusy: false,
    pending: [],
    createdAt: 1000,
    lastActivity: 1000,
    lastLine: 'Nothing running',
    ...over,
  };
}

function makeGroup(over: Partial<Group> & { id: string; name: string; members: string[] }): Group {
  return {
    createdAt: 1000,
    lastActivity: 1000,
    lastLine: 'No threads yet',
    ...over,
  };
}

function makeTask(over: Partial<Task> & { id: string; projectId: string; title: string }): Task {
  return {
    brief: '',
    status: 'working',
    busy: true,
    folders: [],
    steps: [],
    createdAt: 2000,
    ...over,
  };
}

describe('active-chats helpers (Model 1)', () => {
  it('distinguishes direct chats from group-only crew', () => {
    const dev = makeProject({ id: 'p_dev', name: 'Surfers Dev' });
    const pm = makeProject({ id: 'p_pm', name: 'Surfers PM' });
    const solo = makeProject({ id: 'p_solo', name: 'Finance' });
    const hidden = makeProject({ id: 'p_hid', name: 'Tucked', hiddenFromSidebar: true });
    const g = makeGroup({ id: 'g_team', name: 'Surfers team', members: [dev.id, pm.id] });

    const messages: Message[] = [
      // Group message does NOT count as a direct chat
      { id: 'm1', projectId: g.id, groupId: g.id, threadId: 'th1', role: 'user', text: 'Ship it', at: 2000 },
      // Direct message to pm counts as a direct chat
      { id: 'm2', projectId: pm.id, role: 'user', text: 'Quick check', at: 3000 },
    ];
    const tasks: Task[] = [
      // Group thread task does NOT count as a direct chat
      makeTask({ id: 't1', projectId: dev.id, threadId: 'th1', title: 'Group work' }),
    ];
    const snap = { groups: [g], messages, tasks };

    expect(hasDirectChat(dev, messages, tasks)).toBe(false);
    expect(hasDirectChat(pm, messages, tasks)).toBe(true);
    expect(hasDirectChat(solo, messages, tasks)).toBe(false);

    // Group-only crew with 0 DMs stays out of the sidebar unless currently open
    expect(showInSidebar(dev, snap, null)).toBe(false);
    expect(showInSidebar(dev, snap, dev.id)).toBe(true);
    // Group crew WITH a direct chat shows in sidebar
    expect(showInSidebar(pm, snap, null)).toBe(true);
    // Standalone crew (0 groups) stays visible unless hidden
    expect(showInSidebar(solo, snap, null)).toBe(true);
    // Explicitly hidden crew stays tucked away unless open
    expect(showInSidebar(hidden, snap, null)).toBe(false);
    expect(showInSidebar(hidden, snap, hidden.id)).toBe(true);
  });

  it('splits safe vs unassigned crew on group deletion', () => {
    const shared = makeProject({ id: 'p_shared', name: 'Shared Dev' });
    const dmed = makeProject({ id: 'p_dmed', name: 'DMed PM' });
    const onlyHere = makeProject({ id: 'p_only', name: 'Launch Copy' });
    const g1 = makeGroup({ id: 'g1', name: 'Launch', members: [shared.id, dmed.id, onlyHere.id] });
    const g2 = makeGroup({ id: 'g2', name: 'Core', members: [shared.id] });
    const messages: Message[] = [
      { id: 'm1', projectId: dmed.id, role: 'user', text: 'Hey PM', at: 2000 },
    ];
    const snap = { projects: [shared, dmed, onlyHere], groups: [g1, g2], messages, tasks: [] };

    const { safe, unassigned } = unassignedOnGroupDelete(g1, snap);
    expect(safe.map((p) => p.id)).toEqual([shared.id, dmed.id]);
    expect(unassigned.map((p) => p.id)).toEqual([onlyHere.id]);
  });

  it('summarizes live group threads and sorts live activity with Needs-you first', () => {
    const dev = makeProject({ id: 'p_dev', name: 'Surfers Dev', leadBusy: true, leadStep: 'Checking PRs', lastActivity: 5000 });
    const pm = makeProject({ id: 'p_pm', name: 'Surfers PM' });
    const g = makeGroup({ id: 'g1', name: 'Surfers team', members: [dev.id, pm.id] });
    const thWork: Thread = { id: 'th_w', groupId: g.id, title: 'Redesign UI', createdAt: 1000, lastActivity: 4000, lastLine: '', steps: 1, stepLimit: 10 };
    const thNeeds: Thread = { id: 'th_n', groupId: g.id, title: 'Pick palette', createdAt: 1000, lastActivity: 3000, lastLine: '', steps: 1, stepLimit: 10 };
    const tWork = makeTask({ id: 't_w', projectId: dev.id, threadId: thWork.id, title: 'Edit CSS', status: 'working', busy: true, line: 'Editing styles.css', createdAt: 3500 });
    const tNeeds = makeTask({
      id: 't_n',
      projectId: pm.id,
      threadId: thNeeds.id,
      title: 'Ask captain',
      status: 'needs',
      busy: false,
      question: { id: 'q1', kind: 'ask', text: 'Dark or light default?', options: ['Dark', 'Light'] },
      createdAt: 2500,
    });
    const tDirect = makeTask({ id: 't_d', projectId: pm.id, title: 'Weekly digest', status: 'working', busy: true, line: 'Drafting notes', createdAt: 4500 });

    const snap = {
      projects: [dev, pm],
      groups: [g],
      threads: [thWork, thNeeds],
      tasks: [tWork, tNeeds, tDirect],
      messages: [],
    };

    const summary = groupLiveSummary(g, snap);
    expect(summary.workingCount).toBe(1);
    expect(summary.needsCount).toBe(1);
    expect(summary.liveLine).toContain('Surfers Dev');
    expect(summary.liveLine).toContain('Editing styles.css');

    const activity = liveActivityItems(snap, 60_000);
    expect(activity.length).toBe(4);
    // Needs-you comes first
    expect(activity[0].status).toBe('needs');
    expect(activity[0].threadId).toBe(thNeeds.id);
    // Remaining working items are newest-first
    expect(activity.slice(1).every((x) => x.status === 'working')).toBe(true);
    expect(activity[1].kind).toBe('lead'); // sinceAt 5000
    expect(activity[2].kind).toBe('task'); // sinceAt 4500
    expect(activity[3].kind).toBe('thread'); // sinceAt 3500
  });
});

describe('Model 1 server lifecycle', { timeout: 30_000 }, () => {
  let tmp: string;
  let app: Awaited<ReturnType<typeof startApp>>;

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-active-chats-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok' });
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const req = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(new URL(p, app.url), {
      method,
      headers: { 'x-surfers-token': 'tok', 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    expect(r.ok).toBe(true);
    return r.json();
  };

  it('creates inline hidden crew, unhides on direct message, and toggles hiddenFromSidebar via HTTP', async () => {
    const dev = await req('POST', '/api/projects', { name: 'Inline Dev', job: 'Build', hiddenFromSidebar: true });
    expect(dev.hiddenFromSidebar).toBe(true);

    // Direct message automatically unhides it in the active-chats sidebar
    await req('POST', `/api/projects/${dev.id}/messages`, { text: 'Hey directly!' });
    await app.orch.idle();
    const state1 = await req('GET', '/api/state');
    expect(state1.projects.find((p: Project) => p.id === dev.id)?.hiddenFromSidebar).toBeUndefined();

    // Hiding again tucks it away cleanly without deleting history
    await req('PATCH', `/api/projects/${dev.id}`, { hiddenFromSidebar: true });
    const state2 = await req('GET', '/api/state');
    expect(state2.projects.find((p: Project) => p.id === dev.id)?.hiddenFromSidebar).toBe(true);
    expect(state2.messages.some((m: Message) => m.projectId === dev.id && m.role === 'user')).toBe(true);
  });

  it('supports keepHidden and selective deleteCrew on DELETE /api/groups/:id (ignoring non-members)', async () => {
    const shared = await app.orch.createProject({ name: 'Shared Dev', job: 'Core' });
    const onlyA = await app.orch.createProject({ name: 'Only A', job: 'Temp' });
    const onlyB = await app.orch.createProject({ name: 'Only B', job: 'Keep me' });
    const outsider = await app.orch.createProject({ name: 'Outsider', job: 'Unrelated' });

    const g1 = app.orch.createGroup({ name: 'Team 1', members: [shared.id, onlyA.id, onlyB.id] });
    const g2 = app.orch.createGroup({ name: 'Team 2', members: [shared.id] });

    // Delete Team 1 via HTTP: delete onlyA, try sneaking outsider (must be ignored!), keep onlyB hidden
    await req('DELETE', `/api/groups/${g1.id}`, { deleteCrew: [onlyA.id, outsider.id], keepHidden: true });

    const snap = await req('GET', '/api/state');
    expect(snap.groups?.map((g: Group) => g.id)).toEqual([g2.id]);
    expect(snap.projects.some((p: Project) => p.id === onlyA.id)).toBe(false);
    expect(snap.projects.some((p: Project) => p.id === outsider.id)).toBe(true);
    // onlyB was unassigned and kept hidden
    expect(snap.projects.find((p: Project) => p.id === onlyB.id)?.hiddenFromSidebar).toBe(true);
    // shared belongs to Team 2 so stays untouched
    expect(snap.projects.find((p: Project) => p.id === shared.id)?.hiddenFromSidebar).toBeUndefined();
  });
});
