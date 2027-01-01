import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AppSent,
  AgentId,
  AgentModel,
  Effort,
  Group,
  Message,
  ModelStamp,
  PlanItem,
  Project,
  QueuedPrompt,
  SessionTokens,
  Snapshot,
  Task,
  Thread,
} from '../shared/types.js';
import { ALL_EFFORTS, STATUS_LABEL } from '../shared/types.js';
import { hasDirectChat } from '../shared/active-chats.js';
import { clip } from '../shared/format.js';
import { ALL_NOTE, MORE_STEPS, STEP_LIMIT, STOP_STEPS, fixMentions, membersOf, mentionsAll, mentionsIn, sharedNote, threadMessages, threadTasks, threadTitle } from '../shared/groups.js';
import { cleanPicks, modelWords, pickFor, type ModelPick, type ModelSource, type ModelWords } from '../shared/model-words.js';
import { replyLine } from '../shared/reply-text.js';
import type { MainAgents } from './agents.js';
import { attachmentNote, type Attachments } from './attachments.js';
import type { DataStores } from './data-store.js';
import type { ToolSpec, TurnRequest, TurnResult } from './engine.js';
import { shownText, type SendOpts } from './queue-manager.js';
import { FILES_NOTE_RE, attachedTo, filesLine, filesNote } from './orchestrator-helpers.js';
import { coordSystem } from './prompts.js';
import type { Secrets } from './secrets.js';
import { HttpError, newId, type Store } from './store.js';
import { addUse, turnUse } from './token-use.js';
import type { UsageLedger } from './usage-ledger.js';

export interface GroupHost {
  readonly store: Store;
  readonly data: Snapshot;
  readonly files: Attachments;
  readonly dataStores: DataStores;
  readonly usageLog: UsageLedger;
  readonly secrets: Secrets;
  readonly aborts: Map<string, AbortController>;
  readonly halted: Map<string, 'stopped' | 'deleted' | 'interjected'>;
  readonly agents?: MainAgents;
  addMessage(m: Omit<Message, 'id' | 'at'>): Message;
  enqueuePrompt(item: Omit<QueuedPrompt, 'id' | 'createdAt'>): QueuedPrompt;
  halt(key: string, why: 'stopped' | 'deleted' | 'interjected'): void;
  running(t: Task): boolean;
  loosely<T>(p: Promise<T>): Promise<T>;
  queue(key: string, fn: () => Promise<void>): void;
  removeDir(dir: string): void;
  deleteProject(id: string): Promise<void>;
  modelSources(): Promise<ModelSource[]>;
  modelsFor(a: AgentId): AgentModel[];
  chooseModel(a: AgentId, model: string | undefined, effort: string | undefined): { model: string; effort: Effort };
  stampOf(agent: AgentId, model: string, effort?: Effort): ModelStamp;
  coordPick(model?: string, effort?: string): Promise<ModelPick | undefined>;
  runEngine(where: { projectId: string; taskId?: string }, req: TurnRequest): Promise<TurnResult>;
  setTaskModel(taskId: string, model?: string, effort?: Effort, agent?: AgentId): Task;
  sendTask(taskId: string, text: string, from?: string, attachments?: unknown, opts?: SendOpts): void;
  startTask(p: Project, opts: { title: string; brief: string; threadId?: string; planItemId?: string; agent?: AgentId; model?: string; effort?: Effort }): Promise<Task>;
  stopTask(taskId: string): void;
  resolveTask(taskId: string): Promise<void>;
}

/**
 * Multi-bot group chats, threads, coordinator planning turns, @mention routing,
 * and bot-to-bot ask_bot handoffs extracted from Orchestrator.
 */
export class GroupOrchestrator {
  /** Thread tasks a bot asked something with ask_bot: the asking bots hear the answer when the turn ends. */
  private askedBy = new Map<string, string[]>();
  /** The models your latest message in each thread picked (words and taps), for the bots it wakes, by thread id. */
  private ownerPicks = new Map<string, { words: ModelWords; taps: Record<string, ModelPick> }>();
  /** The coordinator's session totals per thread, to count each turn's tokens. */
  private coordUse = new Map<string, SessionTokens>();

  constructor(private h: GroupHost) {}

  get groupList(): Group[] {
    return (this.h.data.groups ||= []);
  }

  get threadList(): Thread[] {
    return (this.h.data.threads ||= []);
  }

  group(id: string): Group {
    const g = this.groupList.find((x) => x.id === id);
    if (!g) throw new HttpError(404, 'No such group');
    return g;
  }

  /** True when this id is a group's (its chat takes files the way a bot's does). */
  hasGroup(id: string): boolean {
    return this.groupList.some((x) => x.id === id);
  }

  private thread(id: string): Thread {
    const th = this.threadList.find((x) => x.id === id);
    if (!th) throw new HttpError(404, 'No such thread');
    return th;
  }

  private cleanMembers(raw: unknown): string[] {
    if (!Array.isArray(raw)) throw new HttpError(400, 'members is a list of bot ids');
    const ids = [...new Set(raw.map(String))];
    for (const id of ids) if (!this.h.data.projects.some((p) => p.id === id)) throw new HttpError(400, 'Unknown bot');
    if (!ids.length) throw new HttpError(400, 'Pick at least one bot');
    return ids;
  }

  createGroup(input: { name?: string; about?: string; members?: unknown }): Group {
    const name = String(input.name || '').trim();
    if (!name) throw new HttpError(400, 'Give the group a name');
    const g: Group = {
      id: newId('g'),
      name: name.slice(0, 80),
      ...(String(input.about || '').trim() ? { about: String(input.about).trim().slice(0, 500) } : {}),
      members: this.cleanMembers(input.members),
      createdAt: Date.now(),
      lastActivity: Date.now(),
      lastLine: 'No threads yet',
      seenAt: Date.now(),
    };
    this.groupList.unshift(g);
    this.h.store.changed();
    return g;
  }

  updateGroup(id: string, patch: { name?: string; about?: string; members?: unknown; pinned?: boolean }): Group {
    const g = this.group(id);
    if (patch.pinned !== undefined) {
      if (!patch.pinned) delete g.pinnedAt;
      else if (!g.pinnedAt) g.pinnedAt = Date.now();
    }
    if (patch.name !== undefined) {
      if (!String(patch.name).trim()) throw new HttpError(400, 'Give the group a name');
      g.name = String(patch.name).trim().slice(0, 80);
    }
    if (patch.about !== undefined) {
      const a = String(patch.about || '').trim();
      if (a) g.about = a.slice(0, 500);
      else delete g.about;
    }
    if (patch.members !== undefined) g.members = this.cleanMembers(patch.members);
    this.h.store.changed();
    return g;
  }

  /**
   * Deletes the group and its threads. Crew members stay independent unless explicitly listed in `deleteCrew`.
   * When `keepHidden` is true, former unassigned crew (only in this group, no direct chat) stay tucked away from the sidebar
   * while remaining reachable in + New, Add crew, and ⌘K.
   */
  async deleteGroup(id: string, opts?: { deleteCrew?: string[]; keepHidden?: boolean }): Promise<void> {
    const g = this.group(id);
    const formerMembers = [...g.members];
    const otherGroups = this.groupList.filter((x) => x.id !== g.id);
    const unassignedIds = new Set<string>();
    for (const pid of formerMembers) {
      const p = this.h.data.projects.find((x) => x.id === pid);
      if (!p) continue;
      const inOther = otherGroups.some((o) => o.members.includes(pid));
      if (!inOther && !hasDirectChat(p, this.h.data.messages, this.h.data.tasks)) unassignedIds.add(pid);
    }
    const toDelete = new Set((opts?.deleteCrew || []).filter((pid) => formerMembers.includes(pid)));

    for (const th of this.threadList.filter((x) => x.groupId === g.id)) {
      this.h.halt('coord:' + th.id, 'deleted');
      for (const t of this.h.data.tasks.filter((x) => x.threadId === th.id)) {
        delete t.threadId;
        delete t.planItemId;
      }
    }
    this.h.data.threads = this.threadList.filter((x) => x.groupId !== g.id);
    this.h.data.groups = this.groupList.filter((x) => x.id !== g.id);
    this.h.data.messages = this.h.data.messages.filter((m) => m.groupId !== g.id);
    // The group's Apps go with it: their pages stay as plain artifacts in the chats that made them, without data.
    for (const m of this.h.data.messages) if (m.artifact?.groupId === g.id) m.artifact = { ...m.artifact, app: undefined, groupId: undefined };
    this.h.dataStores.dropProject(g.id);
    this.h.removeDir(path.join(this.h.store.dir, 'groups', g.id));
    this.h.files.remove(g.id);

    for (const pid of toDelete) {
      if (this.h.data.projects.some((x) => x.id === pid)) await this.h.deleteProject(pid);
    }
    if (opts?.keepHidden) {
      for (const pid of unassignedIds) {
        if (toDelete.has(pid)) continue;
        const p = this.h.data.projects.find((x) => x.id === pid);
        if (p) p.hiddenFromSidebar = true;
      }
    }
    this.h.store.changed();
  }

  seenGroup(id: string): void {
    this.group(id).seenAt = Date.now();
    delete this.group(id).unread;
    this.h.store.changed();
  }

  seenThread(id: string): void {
    const th = this.thread(id);
    th.seenAt = Date.now();
    this.group(th.groupId).seenAt = Date.now();
    this.h.store.changed();
  }

  /** You posted in a group: a new thread, sent to the bots you @mentioned, or to the coordinator to plan. */
  postInGroup(groupId: string, text: string, attachments?: unknown, models?: unknown, key?: string): Thread {
    const g = this.group(groupId);
    const files = this.h.files.resolve(g.id, attachments);
    const words = String(text || '').trim() || (files.length ? filesLine(files) : '');
    if (!words) throw new HttpError(400, 'Type a message first');
    if (!membersOf(g, this.h.data.projects).length) throw new HttpError(400, 'Add a bot to this group first');
    const th: Thread = { id: newId('th'), groupId: g.id, title: threadTitle(words, membersOf(g, this.h.data.projects).map((b) => b.name)), createdAt: Date.now(), lastActivity: Date.now(), lastLine: replyLine(words), seenAt: Date.now(), steps: 0, stepLimit: STEP_LIMIT };
    this.threadList.push(th);
    this.h.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, role: 'user', text: words, ...attachedTo(files), ...(key ? { idempotencyKey: key } : {}) });
    this.touchThread(g, th, 'You: ' + words);
    void this.routeOwner(g, th, words + filesNote(files), true, models);
    return th;
  }

  /** You wrote in a thread: to the bots you @mentioned, straight to the one bot working on it, or to the coordinator. */
  postInThread(threadId: string, text: string, attachments?: unknown, models?: unknown, key?: string): Message {
    const th = this.thread(threadId);
    const g = this.group(th.groupId);
    const files = this.h.files.resolve(g.id, attachments);
    const words = String(text || '').trim() || (files.length ? filesLine(files) : '');
    if (!words) throw new HttpError(400, 'Type a message first');
    const msg = this.h.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, role: 'user', text: words, ...attachedTo(files), ...(key ? { idempotencyKey: key } : {}) });
    th.stopped = false;
    th.seenAt = Date.now();
    this.touchThread(g, th, 'You: ' + words);
    void this.routeOwner(g, th, words + filesNote(files), false, models);
    return msg;
  }

  private routeOwner(g: Group, th: Thread, text: string, first: boolean, models?: unknown): Promise<void> {
    return this.h.loosely(this.routeOwnerInner(g, th, text, first, models));
  }

  private async routeOwnerInner(g: Group, th: Thread, text: string, first: boolean, models?: unknown) {
    const members = membersOf(g, this.h.data.projects);
    // The model you picked for each bot, by words ("@Dev on Opus") or by a tap on its tag; words win.
    const words = modelWords(text.replace(FILES_NOTE_RE, ''), members, await this.h.modelSources());
    const taps = cleanPicks(models);
    if (Object.keys(words.picks).length || words.all || Object.keys(taps).length) this.ownerPicks.set(th.id, { words, taps });
    else this.ownerPicks.delete(th.id);
    const named = mentionsIn(text, members);
    if (named.length) {
      // @all wakes every bot, each told it went to everyone so the ones with nothing to add stay brief.
      const note = mentionsAll(text, members) ? ALL_NOTE : undefined;
      for (const id of named) void this.wakeBot(g, th, id, text, undefined, undefined, undefined, note);
      return;
    }
    // One bot in the group: no need for the router. Otherwise it picks who answers, even when one bot is already on the
    // thread: "Say hi to everyone" in a thread Dev started still goes to the whole crew.
    if (members.length === 1) return void this.wakeBot(g, th, members[0].id, text);
    const on = threadTasks(th, this.h.data.tasks).filter((t) => members.some((b) => b.id === t.projectId));
    const crew = [...new Map(on.map((t) => [t.projectId, t])).values()].map((t) => `${this.h.data.projects.find((p) => p.id === t.projectId)?.name} (${STATUS_LABEL[t.status]}: ${clip(t.title, 60)})`);
    const context = !first && crew.length ? `\n\n(Crew already on this thread: ${crew.join('; ')}.)` : '';
    this.queueCoord(g, th, (first ? `[new request] ${text}` : `[owner] ${text}`) + context, text);
  }

  private touchThread(g: Group, th: Thread, line: string) {
    th.lastActivity = Date.now();
    th.lastLine = replyLine(line);
    g.lastActivity = th.lastActivity;
    g.lastLine = th.lastLine;
  }

  /** The thread's first message: what the owner asked for. */
  private threadAsk(th: Thread): string {
    return this.h.data.messages.find((m) => m.threadId === th.id && m.role === 'user')?.text || th.title;
  }

  /**
   * Gives a bot its part in a thread: starts its task for this thread (or this plan step), or sends the message to the
   * one it already has. A bot's ask names the bot, so the receiving task knows who wants what.
   */
  private wakeBot(g: Group, th: Thread, botId: string, text: string, from?: Project, item?: PlanItem, said?: ModelPick, note?: string): Promise<Task | undefined> {
    return this.h.loosely(this.wakeBotInner(g, th, botId, text, from, item, said, note));
  }

  private async wakeBotInner(g: Group, th: Thread, botId: string, text: string, from?: Project, item?: PlanItem, said?: ModelPick, note?: string): Promise<Task | undefined> {
    const bot = this.h.data.projects.find((p) => p.id === botId);
    if (!bot) return undefined;
    // Your pick for this bot: your words for it, then the coordinator's reading of them, then words for everyone, then your tap.
    const mine = this.ownerPicks.get(th.id);
    const pick = mine?.words.picks[bot.id] || said || item?.model || pickFor(bot.id, mine?.words, mine?.taps);
    // Files you attached in this thread that this bot hasn't got yet go along, copied into its own uploads.
    const files = this.h.files.share(g.id, bot.id, threadMessages(th, this.h.data.messages).flatMap((m) => (m.role === 'user' && m.attachments) || []));
    const plain = text.replace(FILES_NOTE_RE, '');
    const ask = (from ? `[from ${from.name} in the thread] ${plain}` : plain) + (note ? `\n\n(${note})` : '');
    // Another bot asks, not you: a note in this one's own chat.
    const app: AppSent | undefined = from ? { kind: 'note', from: from.name, words: plain } : undefined;
    const open = item ? undefined : threadTasks(th, this.h.data.tasks).filter((t) => t.projectId === bot.id).pop();
    if (open) {
      // A pick moves its open work, only when it comes from you (not another bot's ask) and differs.
      if (pick && !from && (pick.agent !== (open.agent || 'claude') || (pick.model && pick.model !== open.model) || (pick.effort && pick.effort !== open.effort)))
        this.h.setTaskModel(open.id, pick.model || undefined, pick.effort, pick.agent);
      // Waiting on the owner's answer: the ask waits behind it instead of being taken as the answer.
      if (open.question || this.h.running(open)) this.h.enqueuePrompt({ projectId: open.projectId, taskId: open.id, text: shownText(ask, app), ...(app ? { app, prompt: ask } : {}), ...attachedTo(files), kind: 'next' });
      else this.h.sendTask(open.id, ask, undefined, files, { app });
      if (from) this.askedBy.set(open.id, [...(this.askedBy.get(open.id) || []), from.id]);
      return open;
    }
    const before = (th.plan || []).filter((i) => item?.after?.includes(i.id) && i.taskId).map((i) => {
      const t = this.h.data.tasks.find((x) => x.id === i.taskId);
      const who = this.h.data.projects.find((p) => p.id === i.botId)?.name || 'A bot';
      return `- ${who} did "${i.text}": ${t?.summary || t?.line || 'done'}`;
    });
    const root = this.threadAsk(th);
    const brief = [
      `The owner wrote in the group "${g.name}":`,
      `"${root}"`,
      item ? `\nYour step: ${item.text}` : '',
      before.length ? `\nWhat was done before your step:\n${before.join('\n')}` : '',
      from ? `\n${from.name} asks you: ${plain}` : plain !== root ? `\nThen the owner wrote: ${plain}` : '',
      note ? `\n${note}` : '',
    ].filter(Boolean).join('\n') + attachmentNote(files);
    const title = clip(item?.text || (from ? text : th.title), 70);
    const t = await this.h.startTask(bot, { title, brief, threadId: th.id, ...(item ? { planItemId: item.id } : {}), ...(pick ? { agent: pick.agent, model: pick.model, ...(pick.effort ? { effort: pick.effort } : {}) } : {}) });
    if (item) item.taskId = t.id;
    if (pick) this.h.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, role: 'system', text: `${bot.name} started on ${this.h.stampOf(t.agent || 'claude', t.model, t.effort).label}${t.effort && this.h.modelsFor(t.agent || 'claude').find((x) => x.id === t.model)?.efforts.length ? ' · ' + (ALL_EFFORTS.find((e) => e.id === t.effort)?.label || t.effort) : ''}.` });
    if (from) this.askedBy.set(t.id, [from.id]);
    this.touchThread(g, th, `${bot.name} is on it`);
    this.h.store.changed();
    return t;
  }

  /** Counts one bot-to-bot step. Past the limit the step is held and the thread asks you whether to keep going. */
  takeStep(th: Thread, held: { from?: string; to: string; text: string }): boolean {
    if (th.steps < th.stepLimit) {
      th.steps++;
      this.h.store.changed({ threads: [th.id] });
      return true;
    }
    (th.held ||= []).push(held);
    th.question = { text: `The team has used its ${th.stepLimit} steps on this thread. Keep going?`, options: [MORE_STEPS, STOP_STEPS] };
    this.h.store.changed();
    return false;
  }

  /** Your answer to "keep going?": more steps (and the held asks go out), or stop here. */
  answerThread(threadId: string, answer: string): Thread {
    const th = this.thread(threadId);
    const g = this.group(th.groupId);
    if (!th.question) throw new HttpError(409, 'Nothing to answer');
    th.question = undefined;
    const held = th.held || [];
    th.held = [];
    if (answer === STOP_STEPS) {
      th.stopped = true;
      this.h.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, role: 'system', text: 'Stopped here. Write in the thread to start again.' });
    } else {
      th.stepLimit = th.steps + STEP_LIMIT;
      for (const h of held) {
        if (!this.takeStep(th, h)) break;
        void this.wakeBot(g, th, h.to, h.text, h.from ? this.h.data.projects.find((p) => p.id === h.from) : undefined);
      }
    }
    this.h.store.changed();
    return th;
  }

  /** Stops everything working on a thread: the coordinator and every bot's task in it. */
  stopThread(threadId: string): void {
    const th = this.thread(threadId);
    this.h.halt('coord:' + th.id, 'stopped');
    for (const t of threadTasks(th, this.h.data.tasks)) if (this.h.running(t)) this.h.stopTask(t.id);
    th.stopped = true;
    th.question = undefined;
    th.held = [];
    this.h.store.changed();
  }

  /** Mark done, from the thread's ⋯ menu: every bot's part is closed (stopped first if working), the way a task's Mark as resolved is. */
  async resolveThread(threadId: string): Promise<void> {
    const th = this.thread(threadId);
    this.h.halt('coord:' + th.id, 'stopped');
    th.question = undefined;
    th.held = [];
    th.stopped = true;
    for (const t of threadTasks(th, this.h.data.tasks)) await this.h.resolveTask(t.id);
    for (const i of th.plan || []) if (i.state !== 'done') i.state = 'done';
    this.h.store.changed();
  }

  /** A bot asked another bot in its thread (ask_bot). */
  askBot(t: Task, name: string, ask: string): string {
    const th = t.threadId ? this.threadList.find((x) => x.id === t.threadId) : undefined;
    const g = th && this.groupList.find((x) => x.id === th.groupId);
    if (!th || !g) return 'This task is not in a group thread any more.';
    const members = membersOf(g, this.h.data.projects);
    const want = String(name || '').replace(/^@/, '').trim().toLowerCase().replace(/[-_]+/g, ' ');
    const target = members.find((b) => b.name.toLowerCase() === want) || members.find((b) => b.name.toLowerCase().startsWith(want));
    if (!target) return `No bot called "${name}" in this group. The bots: ${members.map((b) => b.name).join(', ')}.`;
    if (target.id === t.projectId) return 'That is you. Do it yourself.';
    if (th.stopped) return 'The owner stopped this thread. Finish your own part and stop.';
    const words = String(ask || '').trim();
    if (!words) return 'Say what you need from them.';
    const self = this.h.store.project(t.projectId);
    this.h.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, botId: self.id, role: 'assistant', text: `@${target.name} ${words}`, by: this.h.stampOf(t.agent || 'claude', t.model, t.effort) });
    this.touchThread(g, th, `${self.name}: @${target.name} ${words}`);
    if (!this.takeStep(th, { from: self.id, to: target.id, text: words })) return 'Held: this thread used its steps, so the owner decides whether it goes on. Carry on with your own part.';
    void this.wakeBot(g, th, target.id, words, self);
    return `Asked ${target.name}. Carry on with your own part; their answer comes back to you here.`;
  }

  /** owner: your message, which goes to the whole crew if the router hands it to nobody. */
  private queueCoord(g: Group, th: Thread, prompt: string, owner: string) {
    th.coordBusy = true;
    this.h.store.changed();
    this.h.queue('coord:' + th.id, () => this.coordTurn(g, th, prompt, owner));
  }

  /**
   * One turn of the group's router on a thread. It never speaks in the thread: only crew reply (owner's pick,
   * 2026-12-02). It plans or hands your message to one, several or all of the crew; anything it writes is dropped. If
   * it hands it to nobody (or fails), the whole crew gets it, so you always hear from the crew. Whatever goes wrong,
   * the thread never stays looking busy.
   */
  private async coordTurn(g: Group, th: Thread, prompt: string, owner: string) {
    const key = 'coord:' + th.id;
    const routed = { n: 0 };
    try {
      if (!this.groupList.includes(g) || !this.threadList.includes(th)) return;
      th.coordBusy = true;
      const members = membersOf(g, this.h.data.projects);
      const agent: AgentId = this.h.agents?.default || 'claude';
      const pick = this.h.chooseModel(agent, undefined, 'low');
      const dir = path.join(this.h.store.dir, 'groups', g.id);
      fs.mkdirSync(dir, { recursive: true });
      const abort = new AbortController();
      this.h.aborts.set(key, abort);
      const res = await this.h.runEngine({ projectId: g.id }, {
        role: 'lead',
        agent,
        agentKey: await this.h.agents?.key(agent),
        prompt,
        attachments: [],
        sessionId: th.coordSessionId,
        cwd: dir,
        extraDirs: [],
        model: pick.model,
        effort: pick.effort,
        system: coordSystem(g, members),
        tools: this.coordTools(g, th, routed),
        disallowedTools: [],
        mcpServers: {},
        apiKey: await this.h.secrets.get('claude'),
        canUseTool: async () => ({ allow: false, message: 'The group only plans and hands out work. The bots do it.' }),
        // The router has no voice in the thread: only the crew reply.
        onText: () => undefined,
        onStep: () => undefined,
        onTokens: (sessionId, total) => {
          const used = turnUse(this.coordUse.get(th.id), sessionId, total);
          th.coordTokens = addUse(th.coordTokens, used);
          this.h.usageLog.add(Date.now(), agent, g.id, undefined, used);
          if (sessionId) this.coordUse.set(th.id, { ...total, sessionId });
          this.h.store.changed();
        },
        signal: abort.signal,
      });
      if (res.sessionId) th.coordSessionId = res.sessionId;
      const halted = this.h.halted.get(key);
      this.h.halted.delete(key);
      if (res.error && !halted) console.error('[group turn]', th.id, res.error);
      if (halted) routed.n = -1;
    } catch (e) {
      console.error('[group turn]', th.id, e);
    } finally {
      this.h.aborts.delete(key);
      th.coordBusy = false;
      // Handed to nobody, or it failed: your message goes to the whole crew, so someone always answers.
      // A held step (th.question asks you to keep going) isn't nobody.
      if (routed.n === 0 && !th.question && this.threadList.includes(th) && this.groupList.includes(g) && !th.stopped) {
        const members = membersOf(g, this.h.data.projects);
        const note = members.length > 1 ? sharedNote(members.map((b) => b.name)) : undefined;
        for (const b of members) await this.wakeBot(g, th, b.id, owner, undefined, undefined, undefined, note);
      }
      this.h.store.changed();
      if (this.threadList.includes(th)) this.settleThread(th.id);
    }
  }

  /** routed counts the bots it handed work to this turn. */
  private coordTools(g: Group, th: Thread, routed: { n: number }): ToolSpec[] {
    const members = () => membersOf(g, this.h.data.projects);
    const botNamed = (name: string) => {
      const want = String(name || '').replace(/^@/, '').trim().toLowerCase();
      const b = members().find((x) => x.name.toLowerCase() === want) || members().find((x) => x.name.toLowerCase().startsWith(want));
      if (!b) throw new Error(`No bot called "${name}" in this group. The bots: ${members().map((x) => x.name).join(', ')}.`);
      return b;
    };
    const stepShape = z.object({
      bot: z.string().describe('The bot that owns this step, by its name'),
      step: z.string().describe('What it does, in a short line, like "Pricing page with the new Pro tier, as a PR"'),
      after: z.array(z.number()).optional().describe('Step numbers (from 1) that must be done first. Leave out to start at once.'),
      model: z.string().optional().describe('Only when the owner named a model for this part, like "Sonnet 5.5" or "ChatGPT". Leave out otherwise.'),
      effort: z.string().optional().describe('Only when the owner named an effort for this part, like "high".'),
    });
    return [
      {
        name: 'make_plan',
        description: 'Plan a new request: the fewest steps that get it done, each owned by one bot. Steps without "after" start at once. Shows as a card in the thread.',
        shape: { steps: z.array(stepShape).min(1).max(8) },
        run: async (a) => {
          if (th.plan?.length) return 'This thread has a plan already. Use add_step for new work.';
          const items: PlanItem[] = [];
          for (const [i, s] of (a.steps as { bot: string; step: string; model?: string; effort?: string }[]).entries()) {
            const model = await this.h.coordPick(s.model, s.effort);
            items.push({ id: 'i' + (i + 1), botId: botNamed(s.bot).id, text: String(s.step).trim().slice(0, 200), state: 'todo' as const, ...(model ? { model } : {}) });
          }
          a.steps.forEach((s: { after?: number[] }, i: number) => {
            const after = (s.after || []).filter((n) => n >= 1 && n <= items.length && n !== i + 1).map((n) => 'i' + n);
            if (after.length) items[i].after = after;
          });
          th.plan = items;
          routed.n += items.length;
          this.h.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, role: 'card', text: 'plan' });
          this.h.store.changed();
          this.settleThread(th.id);
          return `Planned ${items.length} step${items.length === 1 ? '' : 's'}; the bots are starting. You're done: stop here.`;
        },
      },
      {
        name: 'add_step',
        description: 'Add a step to this thread\'s plan for new work the owner asked for. Counts toward the thread\'s step limit.',
        shape: { step: stepShape },
        run: async (a) => {
          const b = botNamed(a.step.bot);
          const plan = (th.plan ||= []);
          const model = await this.h.coordPick(a.step.model, a.step.effort);
          const item: PlanItem = { id: 'i' + (plan.length + 1), botId: b.id, text: String(a.step.step).trim().slice(0, 200), state: 'todo', ...(model ? { model } : {}) };
          const after = (a.step.after || []).filter((n: number) => n >= 1 && n <= plan.length).map((n: number) => 'i' + n);
          if (after.length) item.after = after;
          if (!this.takeStep(th, { to: b.id, text: item.text })) return 'Held: this thread used its steps; the owner decides whether it goes on.';
          plan.push(item);
          routed.n++;
          if (!this.h.data.messages.some((m) => m.threadId === th.id && m.role === 'card' && m.text === 'plan')) this.h.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, role: 'card', text: 'plan' });
          this.h.store.changed();
          this.settleThread(th.id);
          return `Added step ${plan.length} for ${b.name}.`;
        },
      },
      {
        name: 'tell_bots',
        description: 'Hand the owner\'s message to the bots who should answer it: one, several, or ["all"] for every bot. Each answers in the thread under its own name. Counts toward the thread\'s step limit.',
        shape: {
          bots: z.array(z.string()).min(1).describe('Bot names, or ["all"] for every bot in the group'),
          text: z.string().describe('The owner\'s message, in their words'),
          model: z.string().optional().describe('Only when the owner named a model, like "Opus 5.5". Leave out otherwise.'),
          effort: z.string().optional().describe('Only when the owner named an effort, like "high".'),
        },
        run: async (a) => {
          const names = (a.bots as string[]).map((x) => String(x).replace(/^@/, '').trim().toLowerCase());
          const all = names.some((x) => x === 'all' || x === 'everyone');
          const list = all ? members() : [...new Map(names.map((x) => botNamed(x)).map((b) => [b.id, b])).values()];
          const pick = await this.h.coordPick(a.model, a.effort);
          const told: string[] = [];
          const note = list.length > 1 ? sharedNote(list.map((b) => b.name)) : undefined;
          for (const b of list) {
            if (!this.takeStep(th, { to: b.id, text: a.text })) break;
            await this.wakeBot(g, th, b.id, String(a.text), undefined, undefined, pick, note);
            routed.n++;
            told.push(b.name);
          }
          if (!told.length) return 'Held: this thread used its steps; the owner decides whether it goes on.';
          return `Told ${told.join(', ')}. You're done: stop here.`;
        },
      },
    ];
  }

  /**
   * After any change on a thread's work: marks plan steps done when their task is Ready or Resolved, starts steps whose
   * earlier steps are done, and marks the plan finished once every step is done.
   */
  settleThread(threadId: string) {
    const th = this.threadList.find((x) => x.id === threadId);
    const g = th && this.groupList.find((x) => x.id === th.groupId);
    if (!th || !g) return;
    const plan = th.plan || [];
    for (const i of plan) {
      const t = i.taskId ? this.h.data.tasks.find((x) => x.id === i.taskId) : undefined;
      if (t && i.state !== 'done' && (t.status === 'ready' || t.status === 'done')) i.state = 'done';
      if (i.taskId && !t && i.state !== 'done') i.state = 'done';
    }
    if (!th.stopped) {
      for (const i of plan) {
        if (i.state !== 'todo') continue;
        if ((i.after || []).some((id) => plan.find((x) => x.id === id)?.state !== 'done')) continue;
        i.state = 'live';
        void this.wakeBot(g, th, i.botId, i.text, undefined, i);
      }
    }
    // Every step done: each bot already said what it did under its own name, so there is no group summary on top
    // (only the crew reply in a thread).
    if (plan.length && plan.every((i) => i.state === 'done')) th.summarized = true;
    this.h.store.changed();
  }

  /** A thread task's turn ended: its reply goes in the thread under its bot and a bot that asked hears back. */
  threadReply(t: Task, reply?: Message) {
    const th = t.threadId ? this.threadList.find((x) => x.id === t.threadId) : undefined;
    const g = th && this.groupList.find((x) => x.id === th.groupId);
    if (!th || !g) return;
    const bot = this.h.data.projects.find((p) => p.id === t.projectId);
    if (reply && !reply.progress && reply.text.trim()) {
      // Bots sometimes mistype another bot's name ("@Surfers Social Murf"); put the real one back.
      const said = fixMentions(reply.text, membersOf(g, this.h.data.projects));
      this.h.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, botId: t.projectId, role: 'assistant', text: said, ...(reply.by ? { by: reply.by } : {}) });
      this.touchThread(g, th, `${bot?.name || 'A bot'}: ${said}`);
      // Bots that asked this one get its answer, unless they're done.
      const askers = this.askedBy.get(t.id) || [];
      this.askedBy.delete(t.id);
      for (const id of askers) {
        const theirs = threadTasks(th, this.h.data.tasks).filter((x) => x.projectId === id).pop();
        if (!theirs || theirs.status === 'done' || !bot) continue;
        const text = `[from ${bot.name} in the thread] ${said}`;
        const app: AppSent = { kind: 'note', from: bot.name, words: said };
        if (theirs.question || this.h.running(theirs)) this.h.enqueuePrompt({ projectId: theirs.projectId, taskId: theirs.id, text: shownText(text, app), app, prompt: text, kind: 'next' });
        else this.h.sendTask(theirs.id, text, undefined, undefined, { app });
      }
    }
  }
}
