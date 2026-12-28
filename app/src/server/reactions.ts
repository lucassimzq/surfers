/*
 * Reactions (shared/reactions.ts): an agent whose whole reply is one emoji reacts to your message instead of
 * answering. The agent judges that itself (REACT_RULE in prompts.ts); this file keeps it honest:
 *
 * - A question, or work that waits on your answer, isn't settled by an emoji: the turn is sent back once for words.
 * - "👀 later: #178" promises a reply, so it must name something that will bring it: a job, a task, a pull request's
 *   checks or a scheduled prompt. Otherwise it is sent back too. The promise is saved with the message, so it holds
 *   after a restart. When what it waits for ends, is lost or takes too long, the agent is woken to answer in words;
 *   if it says nothing even then, your message says that no reply came.
 * - Turns the app started (a job's report, a note) have no message of yours, so an emoji there counts as silence.
 */
import type { Message, ReactLater, Snapshot, Task } from '../shared/types.js';
import { atLabel, parseReaction, splitPromise, stillWaits } from '../shared/reactions.js';
import { AsMarker } from './react-words.js';

const HOUR = 3_600_000;
/** How long a promise waits before the agent has to say where it stands. */
export const LATER_MAX_MS = 2 * HOUR;
/** A job's own report or a scheduled prompt gets this long to bring the reply before the app wakes the agent itself. */
export const LATER_GRACE_MS = 15_000;

/** The chat a turn runs in: a crew member's own, or a task's. threadId: its replies go to that group thread. */
export interface ReactChat {
  projectId: string;
  taskId?: string;
  threadId?: string;
}

export interface ReactHost {
  data(): Snapshot;
  changed(): void;
  addMessage(m: Omit<Message, 'id' | 'at'>): Message;
  /** Your messages the running turn has read and not answered, oldest first; answered() settles them. */
  readMidTurn(key: string): Message[];
  answered(key: string): void;
  /** Whether this chat has a turn running, queued or about to start. */
  busy(c: ReactChat): boolean;
  /** Starts a turn with these words from the app. False: it can't now (out of usage, waits on you), so ask again later. */
  wake(c: ReactChat, prompt: string): boolean;
}

export const keyOf = (c: Pick<ReactChat, 'projectId' | 'taskId'>) => (c.taskId ? 'task:' + c.taskId : 'lead:' + c.projectId);

export interface TurnEnd {
  /** Send the turn back with this: the emoji wasn't enough. */
  bounce?: string;
  /** It reacted, and that is all it had to say. */
  reacted?: Message;
}

/** One turn's emoji, until the turn ends and it is clear whether words came too. */
export class TurnReaction {
  private held?: { emoji: string; later?: string };
  private last?: Message;

  constructor(
    private r: Reactions,
    private chat: ReactChat,
    private to: Message | undefined,
    /** The emoji can't stand in for an answer: the work waits on your pick or your answer. */
    private needsWords: boolean,
    private prompt: string,
    /** A turn that answers another agent (a passed-on request): its emoji stays a plain reply. */
    private plain = false,
    private by?: Message['by'],
  ) {
    r.look();
  }

  /** The agent wrote this. Gives back what to show as a reply: nothing for a reaction, and never a promise's own line. */
  text(s: string): string {
    const { words, promise } = splitPromise(s);
    if (promise) {
      if (!this.plain) this.held = promise;
      return words;
    }
    const got = parseReaction(s);
    if (!got || this.plain) return s;
    const key = keyOf(this.chat);
    const mid = this.r.h.readMidTurn(key).at(-1);
    if (mid) {
      // Left unanswered when refused: the message is owed an answer and gets the next turn (live-chats.ts).
      const ok = this.r.judge(this.chat, mid, got, false);
      if (typeof ok !== 'string') {
        this.r.save(this.chat, mid, got.emoji, ok, this.by);
        this.r.h.answered(key);
      }
      return '';
    }
    this.held = got;
    return '';
  }

  /** The agent said this in words. */
  said(m: Message): void {
    this.last = m;
  }

  end(ok: boolean): TurnEnd {
    const words = this.last && !this.last.progress && this.last.text.trim() ? this.last : undefined;
    this.r.settle(this.chat, ok ? words : undefined, AsMarker.isWake(this.prompt));
    if (!ok || !this.held || !this.to) return {};
    if (words && !this.held.later) return {};
    const got = this.r.judge(this.chat, this.to, this.held, this.needsWords);
    if (words) {
      // Words and a promise: both stand, when something will bring the reply. The words answered you either way.
      if (typeof got !== 'string') this.r.save(this.chat, this.to, this.held.emoji, got, this.by);
      return {};
    }
    if (typeof got !== 'string') return { reacted: this.r.save(this.chat, this.to, this.held.emoji, got, this.by) };
    // Sent back once. The same again counts as saying nothing, which the chat never leaves at that.
    return AsMarker.isBounce(this.prompt) ? {} : { bounce: AsMarker.bounce(this.held.emoji, got) };
  }
}

export class Reactions {
  /** Tests shorten them. */
  graceMs = LATER_GRACE_MS;
  maxMs = LATER_MAX_MS;

  constructor(readonly h: ReactHost) {}

  /** What a reaction promises (nothing, or a later reply), or why it won't do. */
  judge(c: ReactChat, to: Message, got: { emoji: string; later?: string }, needsWords: boolean): ReactLater | undefined | string {
    if (got.later !== undefined) return this.source(c, got.later);
    if (needsWords) return 'The owner still has to pick or answer something here, and an emoji does not tell them that.';
    if (/[?？]/.test(to.text.replace(/https?:\/\/\S+/g, ''))) return 'The owner asked a question.';
    return undefined;
  }

  save(c: ReactChat, to: Message, emoji: string, later: ReactLater | undefined, by?: Message['by']): Message {
    // One emoji per message from each agent: a newer one takes its place.
    const d = this.h.data();
    const place = c.threadId ? { projectId: to.projectId, groupId: to.groupId, threadId: to.threadId, botId: c.projectId } : { projectId: c.projectId, ...(c.taskId ? { taskId: c.taskId } : {}) };
    d.messages = d.messages.filter((m) => !(m.react?.to === to.id && m.botId === place.botId));
    return this.h.addMessage({ ...place, role: 'assistant', text: emoji, react: { to: to.id, ...(later ? { later } : {}) }, ...(by ? { by } : {}) });
  }

  /** What will bring the reply, from the name the agent gave ('#178', a job, task or prompt id), or the only thing it can be. */
  private source(c: ReactChat, name: string): ReactLater | string {
    const d = this.h.data();
    const until = Date.now() + this.maxMs;
    const prs = d.prs.filter((r) => r.projectId === c.projectId && r.number && r.state === 'open');
    const jobs = (d.jobs || []).filter((j) => j.projectId === c.projectId && (j.taskId || '') === (c.taskId || ''));
    const prompts = (d.queued || []).filter((q) => q.projectId === c.projectId && (q.taskId || '') === (c.taskId || '') && !q.paused && (q.kind === 'scheduled' || q.kind === 'after_task'));
    // Only the crew's own chat hears of its tasks; a task that waits for another one schedules a prompt.
    const tasks = c.taskId ? [] : d.tasks.filter((t) => t.projectId === c.projectId);
    const job = (j: (typeof jobs)[number]): ReactLater | string =>
      j.status === 'running' ? { what: 'job', id: j.id, line: `Replies when “${short(j.label)}” ends`, until: Math.max(until, j.startedAt + (j.maxMinutes || 0) * 60_000 + 60_000) } : `The job "${j.label}" has already ended.`;
    const checks = (r: (typeof prs)[number]): ReactLater | string => (r.checks === 'pending' ? { what: 'checks', id: r.id, line: `Replies when #${r.number}’s checks finish`, until } : `Pull request #${r.number} has no checks running (they are: ${r.checks}).`);
    const prompt = (q: (typeof prompts)[number]): ReactLater => ({ what: 'schedule', id: q.id, ...(q.runAt ? { when: q.runAt } : {}), line: q.runAt ? `Replies ${atLabel(q.runAt)}` : 'Replies when the task it waits for is done', until: q.runAt ? q.runAt + 15 * 60_000 : until });
    const task = (t: Task): ReactLater | string => (t.status === 'working' ? { what: 'task', id: t.id, line: `Replies when “${short(t.title)}” is done`, until } : `The task "${t.title}" isn't running.`);

    if (name) {
      const j = jobs.find((x) => name.includes(x.id));
      if (j) return job(j);
      const q = prompts.find((x) => name.includes(x.id));
      if (q) return prompt(q);
      const t = tasks.find((x) => name.includes(x.id));
      if (t) return task(t);
      const n = Number(name.match(/#\s*(\d+)/)?.[1] ?? name.match(/\/pull(?:-requests)?\/(\d+)/)?.[1]);
      const r = n ? prs.filter((x) => x.number === n) : [];
      // The same number in two repos: the one whose checks run.
      if (r.length) return checks(r.find((x) => x.checks === 'pending') || r[0]);
    }
    const all = [...jobs.filter((j) => j.status === 'running').map(job), ...prs.filter((r) => r.checks === 'pending').map(checks), ...prompts.map(prompt), ...tasks.filter((t) => t.status === 'working').map(task)].filter((x): x is ReactLater => typeof x !== 'string');
    if (all.length === 1 && !name) return all[0];
    if (!all.length) return 'Nothing is running or scheduled that would bring your reply, so the owner would wait for nothing.';
    return `You didn't name what will bring your reply. It can be: ${all.map((l) => this.nameOf(l)).join(', ')}.`;
  }

  private nameOf(l: ReactLater): string {
    const r = l.what === 'checks' ? this.h.data().prs.find((x) => x.id === l.id) : undefined;
    return r ? '#' + r.number : l.id;
  }

  private waiting(): { m: Message; l: ReactLater; c: ReactChat }[] {
    const out = [];
    const d = this.h.data();
    for (const m of d.messages) {
      const l = m.react?.later;
      if (!stillWaits(l)) continue;
      const task = m.threadId ? d.tasks.filter((t) => t.threadId === m.threadId && t.projectId === m.botId).pop() : undefined;
      out.push({ m, l, c: m.threadId ? { projectId: m.botId!, taskId: task?.id, threadId: m.threadId } : { projectId: m.projectId, ...(m.taskId ? { taskId: m.taskId } : {}) } });
    }
    return out;
  }

  /** A promise in this chat that hasn't been kept yet: its task is still at work. */
  waitsIn(taskId: string): ReactLater | undefined {
    return this.waiting().find((w) => w.c.taskId === taskId)?.l;
  }

  /** What each promise waits for: notes the ones that are over. */
  look(now = Date.now()): void {
    const d = this.h.data();
    let changed = false;
    for (const { l } of this.waiting()) {
      if (l.endedAt) continue;
      const going =
        l.what === 'job'
          ? (d.jobs || []).some((j) => j.id === l.id && j.status === 'running')
          : l.what === 'schedule'
          ? (d.queued || []).some((q) => q.id === l.id && !q.paused)
          : l.what === 'task'
          ? d.tasks.some((t) => t.id === l.id && t.status === 'working')
          : d.prs.some((r) => r.id === l.id && r.state === 'open' && r.checks === 'pending');
      if (going && now < l.until) continue;
      l.endedAt = now;
      changed = true;
    }
    if (changed) this.h.changed();
  }

  /** Every few seconds, and as soon as a pull request was checked: has the agent answer for what is over. */
  check(now = Date.now()): void {
    this.look(now);
    for (const { m, l, c } of this.waiting()) {
      if (!l.endedAt || l.wokeAt) continue;
      const d = this.h.data();
      const task = c.taskId ? d.tasks.find((t) => t.id === c.taskId) : undefined;
      if ((m.threadId || m.taskId) && (!task || task.status === 'done')) {
        l.over = 'closed';
        this.h.changed();
        continue;
      }
      if (this.h.busy(c)) continue;
      // A job reports by itself, and a scheduled prompt is the wake: give those a moment first.
      if ((l.what === 'job' || l.what === 'schedule') && now < l.until && now - l.endedAt < this.graceMs) continue;
      const about = d.messages.find((x) => x.id === m.react!.to);
      if (this.h.wake(c, AsMarker.wake(m.text, about?.text || '', this.happened(l, now)))) {
        l.wokeAt = now;
        this.h.changed();
      }
    }
  }

  private happened(l: ReactLater, now: number): string {
    const d = this.h.data();
    const late = now >= l.until;
    if (l.what === 'checks') {
      const r = d.prs.find((x) => x.id === l.id);
      if (!r) return 'That pull request is no longer tracked here.';
      if (r.state !== 'open') return `Pull request #${r.number} was ${r.state} before its checks finished.`;
      if (r.checks === 'pending') return `Its checks (pull request #${r.number}) are still running after ${span(l, now, this.maxMs)}. Say where it stands.`;
      return `The checks on pull request #${r.number} have finished: ${r.checks === 'pass' ? 'all passed' : r.checks === 'fail' ? 'some failed' : 'none are left'}.`;
    }
    if (l.what === 'task') {
      const t = d.tasks.find((x) => x.id === l.id);
      if (!t) return 'That task was deleted.';
      if (t.status === 'working') return `The task "${t.title}" is still working after ${span(l, now, this.maxMs)}. Say where it stands.`;
      return `The task "${t.title}" (${t.id}) ${t.status === 'needs' ? 'now waits on the owner' : 'has finished'}: ${t.summary || t.line || ''}`;
    }
    if (l.what === 'job') {
      const j = (d.jobs || []).find((x) => x.id === l.id);
      if (j?.status === 'running' && late) return `The job "${j.label}" is still running after ${span(l, now, this.maxMs)}. Say where it stands.`;
      return j && j.status !== 'stopped' ? `The job "${j.label}" has ended (${j.status}).` : 'The job you waited for was stopped or cut off, so there is no result from it.';
    }
    return 'The follow-up you scheduled is gone or brought no reply.';
  }

  /** A turn ended. Words after what a promise waited for is over are the promised reply. */
  settle(c: ReactChat, words: Message | undefined, wake: boolean): void {
    this.look();
    for (const { l, c: w } of this.waiting()) {
      if (keyOf(w) !== keyOf(c) || !l.endedAt) continue;
      // Nobody but the app tells the agent that checks or a task are over, so only the turn that did can answer.
      const own = l.wokeAt ? wake : l.what === 'job' || l.what === 'schedule';
      if (!own) continue;
      if (words && words.at >= l.endedAt) l.came = words.id;
      else if (l.wokeAt) l.over = 'lost';
      else continue;
      this.h.changed();
    }
  }

  /** In a group, the reply you see is the thread's copy of it. */
  shownAs(was: string, is: string): void {
    for (const m of this.h.data().messages) if (m.react?.later?.came === was) m.react.later.came = is;
  }

  /** What you put on this agent's messages since it last heard, for its next turn. */
  yours(c: ReactChat): string {
    const lines: string[] = [];
    for (const m of this.h.data().messages) {
      if (m.role !== 'assistant' || !m.yours || m.yoursTold) continue;
      if (c.threadId ? m.threadId !== c.threadId || m.botId !== c.projectId : m.projectId !== c.projectId || (m.taskId || '') !== (c.taskId || '')) continue;
      m.yoursTold = true;
      lines.push(`[The owner reacted ${m.yours} to your message "${short(m.text, 100)}"]`);
    }
    return lines.length ? lines.join('\n') + '\n\n' : '';
  }
}

const span = (l: ReactLater, now: number, max: number) => `${Math.max(1, Math.round((now - l.until + max) / HOUR))} hours`;
const short = (s: string, n = 32) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1).trimEnd() + '…' : one;
};
