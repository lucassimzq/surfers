import type { BotThreads } from './bot-threads.js';
import type { Message, Project, Task } from './types.js';

/*
 * A crew's own chat reads like a friend talking to you (owner's pick 2026-12-07, "B + C mix"):
 * - The crew's reply to you always shows, with its face, and the work it started sits inside that reply as rows that
 *   change in place (status, live step, question, done). Your bubble carries no thread stubs any more.
 * - It writes again only when that work is done or waits on you: Message.news, posted by the server. In a work chat
 *   (a crew with a repo) the news between two messages of yours folds into one updates card (owner's pick 2026-12-21,
 *   "the lead carries high-level information only"): one line per job at its latest state, drawn where the newest news
 *   is. A job whose own card sits right above, under that message of yours, isn't said twice (2026-12-22). What the job asked or did in full lives in the job.
 * - Routine runs speak as the crew: a run with news is a message of its own, quiet ones say nothing and fold into one
 *   digest for as long as nothing else is said in between (days of "nothing new" are one line, 2026-12-21), drawn
 *   where the last of them is.
 * Mirrored on the phone in Sources/Model/CrewChat.swift: keep both in step.
 */
export interface CrewChat {
  /** The crew's reply → the tasks drawn inside it, oldest first: the work it started from your message. */
  rows: Map<string, Task[]>;
  /** Your message → tasks with no reply of the crew to sit in. They show in a crew bubble of their own after it. */
  loose: Map<string, Task[]>;
  /** The card of the last quiet routine run in a row of them → those runs, oldest first. The digest draws there. */
  digest: Map<string, Task[]>;
  /** Quiet routine run cards drawn inside a digest instead of on their own. */
  folded: Set<string>;
  /** Task id → its 'ask' news message that still waits on you. The task's row points down to it instead of asking twice. */
  asking: Map<string, string>;
  /** Work chats: the newest news message of a burst (the news after one message of yours) → that burst's updates card. */
  updates: Map<string, UpdateLine[]>;
  /** Work chats: news folded into an updates card. Only the card's own message draws, as the card. */
  newsFolded: Set<string>;
}

/** One job on an updates card: the newest thing it said in the burst, and its ask while that still waits on you. */
export interface UpdateLine {
  task: Task;
  /** When it last spoke in the burst. */
  at: number;
  /** What it last said (a question, or a summary the job itself keeps in full). */
  text: string;
  /** Its 'ask' news message, while the job still waits on that question. */
  ask?: string;
}

/** Where a job's line sits on an updates card: what waits on you first, then work, then what's ready, then what's over. */
const UPDATE_ORDER: Record<string, number> = { needs: 0, working: 1, ready: 2, done: 3 };

/** What ends a row of quiet routine runs: anything said or shown in between, not the app's own quiet bookkeeping. */
const breaksQuiet = (m: Message): boolean => !hushed(m) && m.role !== 'memory' && m.role !== 'data';

/** A routine run that finished with nothing new (finish quiet: true): it never speaks up on its own. */
export const quietRun = (t: Task | undefined): boolean => !!t && !!t.routineId && !!t.quiet && t.status === 'done';

/** A routine run's card (role 'card', a task a routine started, outside any group thread). */
export const isRunCard = (m: Message, t: Task | undefined): boolean => m.role === 'card' && !!t && !!t.routineId && !t.threadId;

/** The day a time falls on, on this device's clock, as a key. */
export const localDay = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

/** Whether an 'ask' news message still matches what its task waits on. */
export function stillAsks(m: Message, t: Task | undefined): boolean {
  if (!t || m.news?.kind !== 'ask' || t.status !== 'needs') return false;
  return m.news.ask === 'pick' ? !t.question : t.question?.id === m.news.ask;
}

/**
 * How a crew chat draws its work, routine runs and news. msgs: the chat as drawn (quiet run rows already left out),
 * threads: botThreads for the same list.
 */
export function crewChat(msgs: Message[], tasks: Task[], threads: BotThreads, shape: ChatShape = 'work'): CrewChat {
  const out: CrewChat = { rows: new Map(), loose: new Map(), digest: new Map(), folded: new Set(), asking: new Map(), updates: new Map(), newsFolded: new Set() };
  const byId = new Map(tasks.map((t) => [t.id, t]));
  // The crew's last reply to each message of yours, before your next one. News and replies to a task's request aren't
  // that reply: they are about other work.
  const replyTo = new Map<string, string>();
  let yours = '';
  for (const m of msgs) {
    if (m.role === 'user') yours = m.id;
    else if (yours && m.role === 'assistant' && !m.progress && !m.news && !m.fromTask && m.text.trim()) replyTo.set(yours, m.id);
  }
  for (const [id, list] of threads.under) {
    const reply = replyTo.get(id);
    if (reply) out.rows.set(reply, [...(out.rows.get(reply) || []), ...list]);
    else out.loose.set(id, list);
  }
  // Quiet routine runs in a row (nothing else said between them, whatever the day), drawn once where the last one is.
  let row: { card: string; runs: Task[] } | null = null;
  for (const m of msgs) {
    const t = m.cardTaskId ? byId.get(m.cardTaskId) : undefined;
    if (!isRunCard(m, t) || !quietRun(t)) {
      if (row && breaksQuiet(m)) ((out.digest.set(row.card, row.runs)), (row = null));
      continue;
    }
    out.folded.add(m.id);
    if (row) ((row.card = m.id), row.runs.push(t!));
    else row = { card: m.id, runs: [t!] };
  }
  if (row) out.digest.set(row.card, row.runs);
  // The newest 'ask' of each task, while the task still waits on it.
  for (const m of msgs) {
    if (m.news?.kind !== 'ask' || !m.fromTask) continue;
    const t = byId.get(m.fromTask.id);
    if (stillAsks(m, t)) out.asking.set(t!.id, m.id);
    else out.asking.delete(m.fromTask.id);
  }
  // A work chat's news, a burst at a time: one card where the burst's newest news is, one line per job.
  if (shape === 'work') {
    let burst: Message[] = [];
    // The jobs already on a card under the message that began this burst: that card is live, so they say it there.
    let shown = new Set<string>();
    const flush = () => {
      if (!burst.length) return;
      const jobs = new Map<string, UpdateLine>();
      for (const m of burst) {
        out.newsFolded.add(m.id);
        const t = byId.get(m.fromTask!.id);
        if (!t || shown.has(t.id)) continue;
        const line: UpdateLine = { task: t, at: m.at, text: m.text };
        const ask = m.news!.kind === 'ask' ? m.id : jobs.get(t.id)?.ask;
        if (ask && out.asking.get(t.id) === ask) line.ask = ask;
        jobs.set(t.id, line);
      }
      const lines = [...jobs.values()].sort((a, b) => (UPDATE_ORDER[a.task.status] ?? 9) - (UPDATE_ORDER[b.task.status] ?? 9) || a.at - b.at);
      if (lines.length) out.updates.set(burst[burst.length - 1].id, lines);
      burst = [];
    };
    for (const m of msgs) {
      if (m.role === 'user' && !m.taskId) {
        flush();
        shown = new Set((threads.under.get(m.id) || []).map((t) => t.id));
      }
      if (m.news && m.fromTask) burst.push(m);
    }
    flush();
  }
  return out;
}

/** What an updates card says on top: "Updates · 3 jobs". */
export const updatesTitle = (lines: UpdateLine[]): string => `Updates · ${lines.length} ${lines.length === 1 ? 'job' : 'jobs'}`;

/**
 * What a quiet routine digest says on top: "4 quiet checks, nothing new". One routine says its own name, as a
 * friend would ("Daily email check ran 3 times, nothing new"); runs over several days say so ("…for 3 days").
 */
export function digestLine(runs: Task[], routineName: (id: string) => string | undefined, dayOf: (at: number) => string = localDay): string {
  const names = [...new Set(runs.map((t) => t.routineId!))];
  const days = new Set(runs.map((t) => dayOf(t.createdAt || 0))).size;
  if (names.length === 1) {
    const name = routineName(names[0]) || runs[0].title;
    if (runs.length === 1) return `${name}: nothing new.`;
    return days > 1 && days === runs.length ? `${name}: nothing new for ${days} days.` : `${name} ran ${runs.length} times, nothing new.`;
  }
  return `${runs.length} routine runs, nothing new.`;
}

/** What a routine run found, in its own words: its finish summary, or its last line when it has none. */
export function runSaid(t: Task): string {
  return (t.summary || t.line || '').trim();
}

/** A finish summary as the crew's chat line: its words without choice, next-step or warning blocks (they belong to the task). */
export function stripBlocks(text: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of text.split('\n')) {
    if (/^[ \t]*>[ \t]*\[!(?:CHOOSE|CHOICE|NEXT|WARNING)\]/i.test(line)) skipping = true;
    else if (skipping && !/^[ \t]*>/.test(line)) skipping = false;
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** Rows of a quiet turn (Message.quiet) that stay out of the chat: its "Worked for …" row and notes. Its reply shows. */
export const hushed = (m: Message): boolean => !!m.quiet && (m.role === 'run' || !!m.progress);

/**
 * Where the crew's face goes: on the first thing it says after you, or after a break (a time stamp, the "N new" line).
 * What it says: its replies and news, routine runs and the day's digest, and work rows of their own. A run's steps,
 * memory and data lines, cards and artifacts neither carry the face nor end the burst.
 * order: the chat as drawn; hidden: cards it leaves out (botThreads.hidden). Returns message ids, and 'work-<your message id>' for work drawn after your message.
 */
export function crewHeads(order: Message[], crew: CrewChat, tasks: Task[], hidden: Set<string>, breakBefore: (m: Message, i: number) => boolean): Set<string> {
  const heads = new Set<string>();
  const byId = new Map(tasks.map((t) => [t.id, t]));
  let open = true;
  order.forEach((m, i) => {
    if (breakBefore(m, i)) open = true;
    if (m.role === 'user') {
      open = true;
      if (crew.loose.has(m.id)) ((heads.add('work-' + m.id), (open = false)));
      return;
    }
    const t = m.cardTaskId ? byId.get(m.cardTaskId) : undefined;
    if (hidden.has(m.id)) return;
    // News folded into an updates card says nothing by itself: the card does, where it draws.
    if (crew.newsFolded.has(m.id) && !crew.updates.has(m.id)) return;
    const says = (m.role === 'assistant' && !m.progress && !!m.text.trim()) || (isRunCard(m, t) && (!crew.folded.has(m.id) || crew.digest.has(m.id)));
    if (!says) return;
    if (open) heads.add(m.id);
    open = false;
  });
  return heads;
}

/*
 * One crew, two chat shapes (owner's pick 2026-12-07, after studying Qoder's Projects and Bots): crew stay one kind,
 * and the app picks how a crew's own chat reads from its folders.
 * - 'plain', a crew with no repo: just replies. The work it started is one quiet line inside its reply, what that work
 *   says lands in the chat in full (Message.news 'said', posted by the server), and what it made (pages, images,
 *   forms) shows there too. No task to open, no task rows in the sidebar.
 * - 'work', a crew with a repo: rows that open the task in the chat's place, pull requests and the board.
 * Give a crew a repo and it gets tasks; take it away and its chat is plain again. Nobody picks a kind.
 * Mirrored on the phone in Sources/Model/CrewChat.swift: keep both in step.
 */
export type ChatShape = 'plain' | 'work';

/** How a crew's own chat reads: 'work' once it has a repo to change, 'plain' otherwise. */
export const chatShape = (p: Pick<Project, 'folders'> | undefined): ChatShape => ((p?.folders || []).some((f) => f.isGit) ? 'work' : 'plain');

/**
 * Whether a task's work shows in its crew's own chat only: a plain chat, and work that speaks there (started from a
 * message of yours, or a routine run). Opening such a task opens the chat. Group thread work stays in its thread.
 */
export const plainTask = (t: Pick<Task, 'threadId' | 'fromMessageId' | 'routineId'> | undefined, p: Pick<Project, 'folders'> | undefined): boolean =>
  !!t && !t.threadId && (!!t.fromMessageId || !!t.routineId) && chatShape(p) === 'plain';

/** Roles from a task's own chat that show in a plain crew chat: what the work made for you. As in a group thread. */
export const PLAIN_EXTRA_ROLES: Message['role'][] = ['artifact', 'image', 'form'];

/** What a crew's work made, from its tasks' own chats, oldest first (group thread work stays in its thread). */
export function plainExtras(tasks: Task[], messagesOf: (taskId: string) => Message[]): Message[] {
  const out: Message[] = [];
  for (const t of tasks) {
    if (t.threadId) continue;
    for (const m of messagesOf(t.id)) if (PLAIN_EXTRA_ROLES.includes(m.role) && (m.role !== 'artifact' || m.attachments?.length)) out.push(m);
  }
  return out.sort((a, b) => a.at - b.at);
}

/** A plain chat as one list: the crew's own chat with what its work made put in by time. The chat's order is kept. */
export function withExtras(chat: Message[], extras: Message[]): Message[] {
  if (!extras.length) return chat;
  const out: Message[] = [];
  let i = 0;
  for (const m of chat) {
    while (i < extras.length && extras[i].at < m.at) out.push(extras[i++]);
    out.push(m);
  }
  while (i < extras.length) out.push(extras[i++]);
  return out;
}

/** The crew's plain speech about its work: what a task said ('said'), or its summary when it finished without a word ('done'). */
export const plainSaid = (m: Pick<Message, 'news' | 'fromTask'>): boolean => !!m.fromTask && (m.news?.kind === 'said' || m.news?.kind === 'done');

/** What a task said last, in full: its newest reply that isn't a progress note. A plain chat shows a routine run by it. */
export function lastSaid(taskMsgs: Message[]): string {
  for (let i = taskMsgs.length - 1; i >= 0; i--) {
    const m = taskMsgs[i];
    if (m.role === 'assistant' && !m.progress && !m.react && m.text.trim()) return m.text.trim();
  }
  return '';
}

/** Next steps that only make sense with a task to look at ("Mark it done"): a plain chat leaves them out. */
export const plainSteps = <T extends { label: string }>(steps: T[] | undefined): T[] => (steps || []).filter((s) => !/^mark (it |this )?(as )?(done|resolved)$/i.test(s.label.trim()));
