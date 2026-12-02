import type { Group, Message, Project, PullRequest, Task, TaskStatus, Thread } from './types.js';

/** How many bot-to-bot steps a thread takes before it asks you to keep going, and how many more each yes allows. */
export const STEP_LIMIT = 8;
export const MORE_STEPS = 'Keep going';
export const STOP_STEPS = 'Stop here';

/** The bots of a group that still exist, in the group's order. */
export function membersOf(g: Pick<Group, 'members'>, projects: Project[]): Project[] {
  return g.members.map((id) => projects.find((p) => p.id === id)).filter((p): p is Project => !!p);
}

/** The tasks bots run for a thread, oldest first. */
export function threadTasks(th: Pick<Thread, 'id'>, tasks: Task[]): Task[] {
  return tasks.filter((t) => t.threadId === th.id).sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * The pull requests that go under a bot's latest reply in a thread: open ones (or not opened yet), and ones that
 * changed, like a merge, since your last message before that reply. A pull request merged rounds ago belongs to that
 * old work, so it isn't brought back under every new reply. The thread's PR pill still lists them all.
 */
export function replyPrs(prs: PullRequest[], msgs: Pick<Message, 'id' | 'role' | 'at'>[], replyId: string): PullRequest[] {
  const at = msgs.findIndex((m) => m.id === replyId);
  let since = 0;
  for (let i = at - 1; i >= 0; i--) {
    if (msgs[i].role === 'user') {
      since = msgs[i].at;
      break;
    }
  }
  return prs.filter((r) => r.state === 'open' || r.state === 'untracked' || (r.state === 'merged' && r.updatedAt >= since));
}

/**
 * A thread's one status, from its bots' tasks: Needs you when any asks (or the group asks to keep going), Working
 * while any works or the group is planning, Ready when one has something for you, Resolved when everything is done.
 */
export function threadStatus(th: Thread, tasks: Task[]): TaskStatus {
  const mine = threadTasks(th, tasks);
  if (th.question || mine.some((t) => t.status === 'needs')) return 'needs';
  if (th.coordBusy || mine.some((t) => t.status === 'working' || t.busy || t.appStep)) return 'working';
  if (th.plan?.some((i) => i.state !== 'done') && !th.stopped) return 'working';
  if (mine.some((t) => t.status === 'ready')) return 'ready';
  if (!mine.length && !th.plan?.length && !th.summarized) return th.coordSessionId ? 'done' : 'working';
  return 'done';
}

/** A thread's status in the group's terms for the sidebar row: the worst of its threads that aren't Resolved. */
export function groupNeeds(g: Pick<Group, 'id'>, threads: Thread[], tasks: Task[]): boolean {
  return threads.some((th) => th.groupId === g.id && threadStatus(th, tasks) === 'needs');
}

/** "Launch the pricing page" from "Let's launch the new pricing page on Friday. We need…": the first sentence, short. */
export function threadTitle(text: string, names: string[] = []): string {
  let t0 = text;
  for (const n of [...names].sort((a, b) => b.length - a.length)) t0 = t0.replace(new RegExp('@' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s_-]+') + '\\b', 'gi'), ' ');
  const first = t0.replace(/@\[[^\]]+\]|@\S+/g, ' ').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s|\n/)[0] || 'New thread';
  const t = first.replace(/^(let'?s|can you|could you|please|hey team,?|team,?)\s+/i, '').replace(/[.!?]+$/, '');
  const cap = t.charAt(0).toUpperCase() + t.slice(1);
  return cap.length > 60 ? cap.slice(0, 57).replace(/\s+\S*$/, '') + '…' : cap || 'New thread';
}

/** "@all" in the "@" list: not a bot, it stands for every bot in the group. */
export const ALL_ID = '@all';
export const ALL_NAME = 'all';
/** What counts as @all: "@all" or "@everyone", not "@allison". */
const ALL_WORD = /^(?:all|everyone)(?![a-z0-9])/;
/** What the bots are told when you write @all, so they don't all pile in. */
export const ALL_NOTE = 'This went to every bot in the group with @all. If it has nothing for you, reply in one short line (like "Nothing from me") and stop.';

/** Told to each bot when the group hands your message to several of them (no @mention): each answers for itself. */
export const sharedNote = (names: string[]) =>
  `The group handed this to ${names.join(', ')}; each of you answers it yourself, in your own words (a greeting gets your own greeting). If it has nothing for you, reply in one short line (like "Nothing from me") and stop.`;

/** True when you wrote "@all" or "@everyone" for every bot (a bot really called "All…" is just that bot). */
export function mentionsAll(text: string, bots: Pick<Project, 'id' | 'name'>[]): boolean {
  return scanMentions(text, bots).all;
}

/**
 * The bots a message @mentions, by name. "@Surfers dev" and "@surfers-dev" both match "Surfers dev"; the longest
 * name wins, so "@Surfers dev ops" picks "Surfers dev ops" over "Surfers dev". An @ inside a word (an email) is skipped.
 * "@all" or "@everyone" names every bot, unless a bot is called that. Each bot once, in order.
 */
export function mentionsIn(text: string, bots: Pick<Project, 'id' | 'name'>[]): string[] {
  return scanMentions(text, bots).ids;
}

function scanMentions(text: string, bots: Pick<Project, 'id' | 'name'>[]): { ids: string[]; all: boolean } {
  const out: string[] = [];
  let all = false;
  const real = bots.filter((b) => b.id !== ALL_ID);
  const names = [...real].sort((a, b) => b.name.length - a.name.length);
  const norm = (s: string) => s.toLowerCase().replace(/[-_]+/g, ' ');
  const lower = norm(text);
  let i = lower.indexOf('@');
  while (i >= 0) {
    // An @ inside a word ("me@designer.com") is an email, not a mention.
    if (i > 0 && /[a-z0-9]/.test(lower.charAt(i - 1))) {
      i = lower.indexOf('@', i + 1);
      continue;
    }
    const rest = lower.slice(i + 1);
    const hit = names.find((b) => {
      const n = norm(b.name);
      return rest.startsWith(n) && !/[a-z0-9]/.test(rest.charAt(n.length));
    });
    if (hit) {
      if (!out.includes(hit.id)) out.push(hit.id);
    } else if (real.length && ALL_WORD.test(rest)) {
      all = true;
      for (const b of real) if (!out.includes(b.id)) out.push(b.id);
    }
    i = lower.indexOf('@', i + 1);
  }
  return { ids: out, all };
}

/**
 * Puts the real name back in a bot's @mention it got wrong: "@Surfers Social Murf, v8 is ready" becomes
 * "@Surfers Social Media Manager, v8 is ready". Only a stretch from "@" to the next punctuation or line end is
 * looked at, it must start with the same words as exactly one bot's name (two words, or all of a short stretch),
 * and it may not run longer than that name, so ordinary sentences after a mention are never eaten.
 */
export function fixMentions(text: string, bots: Pick<Project, 'id' | 'name'>[]): string {
  const words = (s: string) => s.toLowerCase().replace(/[-_]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const names = bots.map((b) => ({ name: b.name, w: words(b.name) })).filter((b) => b.w.length);
  return text.replace(/(^|[^\w@])@([^\n,.:;!?@()]+?)(?=[,.:;!?)\n]|$)/g, (all, pre: string, stretch: string) => {
    const got = words(stretch);
    if (!got.length || names.some((b) => b.w.join(' ') === got.join(' '))) return all;
    let best = 0;
    let hits: typeof names = [];
    for (const b of names) {
      let k = 0;
      while (k < b.w.length && k < got.length && b.w[k] === got[k]) k++;
      if (k > best) (best = k), (hits = [b]);
      else if (k && k === best) hits.push(b);
    }
    if (hits.length !== 1) return all;
    const b = hits[0];
    if (got.length > b.w.length || best === b.w.length) return all;
    if (best < 2 && best !== got.length) return all;
    return `${pre}@${b.name}${stretch.match(/\s*$/)?.[0] || ''}`;
  });
}

/** What a thread has cost so far: the group's planning plus every bot task in it, in dollars. */
export function threadCost(th: Thread, tasks: Task[]): number {
  return (th.coordTokens?.cost || 0) + threadTasks(th, tasks).reduce((n, t) => n + (t.tokens?.cost || 0), 0);
}

/** The group's own messages and the bots' posts in one thread, oldest first. */
export function threadMessages(th: Pick<Thread, 'id'>, messages: Message[]): Message[] {
  return messages.filter((m) => m.threadId === th.id);
}

/** Thread replies after you last opened it, from the group or its bots. Counts the same things as "5 replies" (plan cards and the like aren't replies), so the badge never outnumbers it. */
export function threadUnread(th: Thread, messages: Message[]): number {
  return messages.filter((m) => m.threadId === th.id && m.role === 'assistant' && m.at > (th.seenAt || 0)).length;
}

export function groupUnread(g: Group, threads: Thread[], messages: Message[]): number {
  return threads.filter((th) => th.groupId === g.id).reduce((n, th) => n + threadUnread(th, messages), 0);
}

/*
 * A thread is the only place you see a bot's work: the task each bot runs for it stays hidden. What the task makes
 * (pages, images, forms) shows under that bot's reply in the thread, its pull requests and Next steps too.
 * Keep threadLayout and threadNext in step with Sources/Model/Groups.swift on the iPhone.
 */

/** Roles from a hidden task's own chat that show in the thread. */
export const THREAD_EXTRA_ROLES: Message['role'][] = ['artifact', 'image', 'form'];

export interface ThreadLayout {
  /** The thread's own messages to show, oldest first (the old "started a task" cards are left out). */
  items: Message[];
  /** What a bot's task made, keyed by the thread reply it goes under: that bot's first reply posted after it. */
  under: Map<string, Message[]>;
  /** What came after a bot's last reply (it's still working, or it made something and is waiting on you), by bot id, oldest first. */
  tail: { botId: string; msgs: Message[] }[];
  /** Older versions of an artifact that's shown again later in the thread: show it as updated, or leave it out. */
  older: Set<string>;
  /** v1, v2… for each artifact, counted per bot and title. */
  version: Map<string, number>;
}

/**
 * Lays out a thread: its own messages, plus each hidden task's artifacts, images and forms placed under the reply that
 * task's bot posted next in the thread. An artifact shown again with the same title shows once, at its newest version.
 */
export function threadLayout(th: Pick<Thread, 'id'>, messages: Message[], tasks: Task[]): ThreadLayout {
  const items = messages.filter((m) => m.threadId === th.id && !(m.role === 'card' && m.cardTaskId));
  const mine = threadTasks(th, tasks);
  const botOf = new Map(mine.map((t) => [t.id, t.projectId]));
  const extras = messages.filter((m) => m.taskId && botOf.has(m.taskId) && THREAD_EXTRA_ROLES.includes(m.role) && (m.role !== 'artifact' || m.attachments?.length)).sort((a, b) => a.at - b.at);
  const version = new Map<string, number>();
  const newest = new Map<string, string>();
  const count = new Map<string, number>();
  for (const m of extras) {
    if (m.role !== 'artifact') continue;
    const k = botOf.get(m.taskId!) + '\n' + m.text;
    const v = (count.get(k) || 0) + 1;
    count.set(k, v);
    version.set(m.id, v);
    newest.set(k, m.id);
  }
  const older = new Set(extras.filter((m) => m.role === 'artifact' && newest.get(botOf.get(m.taskId!) + '\n' + m.text) !== m.id).map((m) => m.id));
  const under = new Map<string, Message[]>();
  const tails = new Map<string, Message[]>();
  for (const m of extras) {
    const bot = botOf.get(m.taskId!)!;
    // Older versions shown again under the same reply go; one under an earlier reply stays, marked as updated.
    const reply = items.find((x) => x.role === 'assistant' && x.botId === bot && x.at >= m.at);
    const list = reply ? under.get(reply.id) || [] : tails.get(bot) || [];
    if (m.role === 'artifact') {
      const same = list.findIndex((x) => x.role === 'artifact' && x.text === m.text);
      if (same >= 0) list.splice(same, 1);
    }
    list.push(m);
    if (reply) under.set(reply.id, list);
    else tails.set(bot, list);
  }
  return { items, under, tail: [...tails.entries()].map(([botId, msgs]) => ({ botId, msgs })), older, version };
}

/** A bot's suggested next steps in a thread: under which reply, whether they still take taps, and which one you sent. */
export interface ThreadNext {
  task: Task;
  /** The thread reply they go under. Empty: after that bot's last message (it finished without a reply in the thread). */
  replyId: string;
  open: boolean;
  picked: number;
}

/** "@Surfers Dev merge it" → "merge it": a step you tapped is posted with the bot's name first. */
const stripMention = (text: string, name: string) => text.replace(new RegExp('^\\s*@' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*', 'i'), '');
const normStep = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Next steps for each bot task in the thread that finished with some. Like a task's own Next card: they go under the
 * bot's last reply before your first message after it finished, and go quiet once you write in the thread.
 */
export function threadNext(th: Pick<Thread, 'id'>, messages: Message[], tasks: Task[], bots: Pick<Project, 'id' | 'name'>[]): ThreadNext[] {
  const items = messages.filter((m) => m.threadId === th.id);
  const out: ThreadNext[] = [];
  for (const t of threadTasks(th, tasks)) {
    if (!t.nextSteps?.length) continue;
    const since = t.readyAt ?? 0;
    const firstOwner = items.find((m) => m.role === 'user' && m.at > since);
    const before = items.filter((m) => !firstOwner || m.at < firstOwner.at);
    const reply = [...before].reverse().find((m) => m.role === 'assistant' && m.botId === t.projectId && m.text.trim());
    const name = bots.find((b) => b.id === t.projectId)?.name || '';
    const answer = firstOwner ? normStep(name ? stripMention(firstOwner.text, name) : firstOwner.text) : '';
    out.push({
      task: t,
      replyId: reply?.id || '',
      open: !firstOwner && !t.busy && (t.status === 'ready' || t.status === 'done'),
      picked: answer ? t.nextSteps.findIndex((s) => normStep(s.label) === answer) : -1,
    });
  }
  return out;
}

/**
 * Of a thread's open Next cards, the one under the latest reply (cards after a bot's last message count as latest):
 * only its recommended step is filled, so a thread has one filled button at a time, as a chat does. The others still
 * take taps.
 */
export function filledNext(next: ThreadNext[], items: Pick<Message, 'id'>[]): string | null {
  const at = (n: ThreadNext) => (n.replyId ? items.findIndex((m) => m.id === n.replyId) : Infinity);
  let best: ThreadNext | null = null;
  for (const n of next) if (n.open && (!best || at(n) >= at(best))) best = n;
  return best ? best.task.id : null;
}

/** "@Surfers Dev Merge PR #42": what a tapped next step posts in the thread, so it goes to that bot. */
export function stepMessage(botName: string, label: string): string {
  return '@' + botName + ' ' + label;
}

/** How long after its last computer step a bot still counts as using the computer. */
export const COMPUTER_LIVE_MS = 90_000;

/**
 * True while a task is really on its computer: it's working and used a computer tool in the last COMPUTER_LIVE_MS.
 * A bot that only has a computer, or used it earlier in a long turn, doesn't count.
 */
export function usingComputer(t: Pick<Task, 'status' | 'computerAt'>, now = Date.now()): boolean {
  return t.status === 'working' && !!t.computerAt && now - t.computerAt < COMPUTER_LIVE_MS;
}
