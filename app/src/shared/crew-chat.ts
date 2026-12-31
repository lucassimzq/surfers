import type { BotThreads } from './bot-threads.js';
import { lastReply, needsNow, sectionOf } from './task-sections.js';
import type { Message, Project, Task } from './types.js';

/*
 * A crew's own chat reads like a friend talking to you:
 * - A project's chat (a crew with a repo) is only talk (owner's pick 2026-12-28): its tasks, their questions and their
 *   pull requests are in the Work column beside it, so what they report never lands between the words. One quiet line at
 *   the end says what waits there (workLine). What a message of yours started hangs under the crew's reply to it as a
 *   small branch, the task's mark and name, that opens it (owner's pick 2026-12-29): you find a task where you read
 *   that it started. With no reply it stands under your message.
 * - A plain chat (no repo) has no column: a piece of work is one quiet line inside the crew's reply, and what the work
 *   says and asks lands in the chat (Message.news, posted by the server).
 * - Routine runs speak as the crew: a run with news is a message of its own, quiet ones say nothing and fold into one
 *   digest for as long as nothing else is said in between (days of "nothing new" are one line, 2026-12-21), drawn
 *   where the last of them is.
 * The iPhone's Sources/Model/CrewChat.swift still draws a project's news as an updates card; it follows in its own step.
 */
export interface CrewChat {
  /** The crew's reply → the tasks drawn inside it, oldest first: the work it started from your message. */
  rows: Map<string, Task[]>;
  /** The reply in rows → your message it answers (for the Reopened and Sent words, sentKey). */
  hosts: Map<string, string>;
  /** Your message → tasks with no reply of the crew to sit in. They show in a crew bubble of their own after it. */
  loose: Map<string, Task[]>;
  /** The card of the last quiet routine run in a row of them → those runs, oldest first. The digest draws there. */
  digest: Map<string, Task[]>;
  /** Quiet routine run cards drawn inside a digest instead of on their own. */
  folded: Set<string>;
  /** Task id → its 'ask' news message that still waits on you. The task's row points down to it instead of asking twice. */
  asking: Map<string, string>;
  /** Work chats: news messages, which the Work column shows instead of the chat. */
  newsFolded: Set<string>;
}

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
  const out: CrewChat = { rows: new Map(), hosts: new Map(), loose: new Map(), digest: new Map(), folded: new Set(), asking: new Map(), newsFolded: new Set() };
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
    if (reply) (out.rows.set(reply, list), out.hosts.set(reply, id));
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
  if (shape === 'work') for (const m of msgs) if (m.news && m.fromTask) out.newsFolded.add(m.id);
  return out;
}

/** One thing the line at the end of a project's chat says, and the task it opens (the first, when it counts several). */
export interface WorkSaid {
  id: string;
  /** The task's own name, or "3 tasks". */
  what: string;
  /** "needs an answer", "are ready to merge". */
  says: string;
}

/** Tasks whose name is said in full in a reply: it opens the task there. The newest one, when several share a name. */
export function tasksNamed(text: string, tasks: Pick<Task, 'id' | 'title' | 'threadId'>[]): { id: string; title: string }[] {
  const by = new Map<string, string>();
  for (const t of tasks) {
    const title = t.title.trim();
    // One word, or a very short name, is too likely to be just a word of the sentence.
    if (!t.threadId && title.length >= 8 && /\s/.test(title) && text.includes(title)) by.set(title, t.id);
  }
  return [...by].map(([title, id]) => ({ id, title }));
}

/**
 * The one quiet line at the end of a project's chat: what waits on you in the Work column, and what became ready since
 * you last wrote here. canMerge: its pull request can go in now.
 */
export function workLine(tasks: Task[], since: number, now: number, canMerge: (t: Task) => boolean): WorkSaid[] {
  const mine = tasks.filter((t) => !t.threadId);
  const needs = mine.filter((t) => needsNow(t, now));
  const ready = mine.filter((t) => sectionOf(t, now) === 'ready' && lastReply(t) > since);
  const say = (list: Task[], one: string, many: string): WorkSaid[] =>
    list.length ? [{ id: list[0].id, what: list.length === 1 ? list[0].title : `${list.length} tasks`, says: list.length === 1 ? one : many }] : [];
  const asks = needs.every((t) => t.question?.kind === 'question' || t.question?.kind === 'form');
  return [
    ...say(needs, asks ? 'needs an answer' : 'needs you', asks ? 'need an answer' : 'need you'),
    ...say(ready.filter(canMerge), 'is ready to merge', 'are ready to merge'),
    ...say(ready.filter((t) => !canMerge(t)), 'is ready', 'are ready'),
  ];
}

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

/*
 * One crew, two chat shapes (owner's pick 2026-12-07, after studying Qoder's Projects and Bots): crew stay one kind,
 * and the app picks how a crew's own chat reads from its folders.
 * - 'plain', a crew with no repo: just replies. The work it started is one quiet line inside its reply, what that work
 *   says lands in the chat in full (Message.news 'said', posted by the server), and what it made (pages, images,
 *   forms) shows there too. No task to open, no task rows in the sidebar.
 * - 'work', a crew with a repo: only talk, with its tasks and pull requests in the Work column beside it.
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
