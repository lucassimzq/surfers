/**
 * Notifications, on the Mac and pushed to your iPhone. Fixed rules, no settings (docs/decisions.md, "Notifications"):
 *
 * - Needs you: a task asks to run a command or use a tool, asks a question or opens a form, a lead or bot opens a
 *   form, any of them ends a reply with a `> [!CHOOSE]` card, or its AI's sign-in expired. Also when a turn's AI has
 *   said nothing for ten minutes with no command running, and when a background job is still running past its limit.
 * - Ready: a task becomes Ready (and you haven't opened it since), once its turn has ended and its last reply is in.
 * - News, in its own words with no status word: a task's work is merged, a routine run has a result, or a lead or bot
 *   finished a reply you haven't seen (not one answering a request a task passed on, unless it ends in a choice card).
 *   A task being resolved or closed says nothing: you did that, or it tidied itself away (owner's pick, 2026-12-30).
 *
 * A plain crew (no repo, shared/crew-chat.ts chatShape) is one conversation with no tasks, so it notifies like a
 * person texting you: its name, then its words, with no "Ready:". You hear its replies, what its work
 * said in the chat, and what a routine or group job found; a job being closed or tidied away says nothing, and a
 * result that was told once isn't told again. These are the "Replies" switch in Settings. Needs you stays.
 *
 * Everything is read from the app's state on each change, so answering anywhere (the Mac window, the phone, the
 * notification itself) makes the thing go away, and its notification is taken back on both. Nothing is shown for
 * the chat you're looking at in a focused window. Things from one project that arrive within GROUP_MS are sent as
 * one ("3 tasks are ready"). The iPhone gets a push through the relay (phone-push.ts) only while you're away from
 * the Mac (away.ts); a notification
 * that went out while you were at the Mac is pushed once you've been away 5 minutes, if it's still open.
 * The Dock badge and the push badge are the number of things that need you.
 */
import type { Message, Project, Question, Snapshot, Task, TaskStatus } from '../shared/types.js';
import { needsNow } from '../shared/task-sections.js';
import { chooseQuestion, replyLines, replyText } from '../shared/reply-text.js';
import { chooseAnswers } from '../shared/choice.js';
import { steers } from '../shared/app-sent.js';
import { taskUnread } from '../shared/unread.js';
import { chatShape, plainSaid } from '../shared/crew-chat.js';
import type { PushNote } from './phone-push.js';
import { avatarOf } from '../shared/avatars.js';

export const GROUP_MS = 2500;
export const AWAY_CHECK_MS = 60_000;

/** One thing worth a notification, while it lasts. key is stable for as long as it's the same thing. */
export interface Thing extends Omit<PushNote, 'id'> {
  key: string;
  /** "t:<taskId>" or "p:<projectId>" (a lead or bot chat), to match what the window shows. */
  chat: string;
  projectName: string;
  /** From a plain crew: a group of them counts messages, not tasks. */
  plain?: true;
  /** When it began to wait on you (waits). 0: nothing you could be waiting for, like a routine that paused itself. */
  asked?: number;
}

/** The chat on screen in a focused window, as the window reports it. */
export interface Viewing {
  projectId: string;
  taskId?: string | null;
}

export interface PushSink {
  ready(): Promise<boolean>;
  alert(n: PushNote, badge: number): Promise<number>;
  clear(ids: string[], badge: number): Promise<number>;
}

export interface NotifySinks {
  /** Show one on the Mac. */
  show(n: PushNote): void;
  /** Take these back on the Mac. */
  hide(ids: string[]): void;
  /** The Dock badge: things that need you. */
  badge(n: number): void;
  push?: PushSink;
  /** You're away from the Mac (away.ts). */
  away(): Promise<boolean>;
}

export { chooseQuestion };

/** One line, at most n characters, ending in … when cut. */
export function shorten(s: string, n = 140): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1).trimEnd() + '…' : one;
}

/** "2h", "2h 30m" or "45m". */
function hours(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m < 60 ? `${m}m` : m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
}

/** A reply as words, for the notification body. */
const firstLine = (text: string) => replyLines(text)[0] || 'Replied.';

/** A plain crew's reply as a text message preview: its words from the start, not only a heading. */
const plainBody = (text: string) => shorten(replyText(text)) || 'Replied.';

/** The app's own words about a stopped task, for a crew whose owner never sees a task. Anything else stays as it is. */
function plainAsk(text: string): string {
  if (text === 'You stopped this task.') return 'You stopped this. Continue whenever you like.';
  if (text.startsWith('Nothing is running on this task')) return 'I stopped before finishing. Continue picks it up from there.';
  return text.replace(/^The task stopped: /, 'Something went wrong: ');
}

/**
 * How a task's question can be answered from its notification: with one of its answers, or in words. A form, a sign-in
 * and a program that is too old have their own cards in the app. Allow and Deny are buttons of their own.
 */
function answersOf(q: Question): Pick<PushNote, 'answers' | 'reply'> {
  if (q.kind !== 'question' && q.kind !== 'error') return {};
  if (q.signIn || q.update) return {};
  return { ...(q.options.length ? { answers: q.options } : {}), reply: true };
}

/** The same for a choice card in a reply: a pick is said in the chat, as a tap there says it. */
function picksOf(text: string): Pick<PushNote, 'answers' | 'reply'> {
  const answers = chooseAnswers(text);
  return { ...(answers.length ? { answers } : {}), reply: true };
}

/** Everything that deserves a notification right now. doneAt: tasks seen turning Done, and when. */
export function thingsOf(data: Snapshot, doneAt: Map<string, number>): Thing[] {
  const out: Thing[] = [];
  const projects = new Map(data.projects.map((p) => [p.id, p]));
  const routines = new Map((data.routines || []).map((r) => [r.id, r]));
  const forms = new Map<string, Message>();
  const openLeadForms = new Map<string, Message[]>();
  const leadSignIn = new Map<string, Message>();
  // Per chat, the last message from you or the agent: a reply ending in a choice card needs you until you write.
  const last = new Map<string, Message>();
  // Plain crews: what each piece of work last said in the chat since you wrote there (by project, then task), and the
  // tasks that speak there at all. Kept apart from last, so a result never hides a reply or another result.
  const plain = new Set(data.projects.filter((p) => chatShape(p) === 'plain').map((p) => p.id));
  const said = new Map<string, Map<string, Message>>();
  const speaks = new Set<string>();
  for (const m of data.messages) {
    if (!m.taskId && plain.has(m.projectId)) {
      if (steers(m)) said.delete(m.projectId);
      if (m.news && m.fromTask) {
        if (plainSaid(m)) {
          const of = said.get(m.projectId) || new Map<string, Message>();
          said.set(m.projectId, of.set(m.fromTask.id, m));
          speaks.add(m.fromTask.id);
        }
        continue;
      }
    }
    // Progress notes and quiet replies never notify: only the answer counts as the agent's last word.
    if (steers(m) || (m.role === 'assistant' && !m.progress && !m.quiet && !m.react)) last.set(m.taskId ? 't:' + m.taskId : 'p:' + m.projectId, m);
    if (m.role === 'form') {
      forms.set(m.id, m);
      if (!m.taskId && m.form?.status === 'open') {
        const list = openLeadForms.get(m.projectId);
        if (list) list.push(m);
        else openLeadForms.set(m.projectId, [m]);
      }
    }
    if (!m.taskId && m.blocked?.why === 'signin' && !leadSignIn.has(m.projectId)) leadSignIn.set(m.projectId, m);
  }
  // Replies promised with an emoji (reactions.ts) that came: news, also in a task that was Ready all along.
  const promised = new Set(data.messages.flatMap((m) => (m.react?.later?.came ? [m.react.later.came] : [])));
  const lateJobsByTask = new Map<string, NonNullable<Snapshot['jobs']>>();
  for (const j of data.jobs || []) {
    if (j.status === 'running' && j.lateToldAt) {
      const list = lateJobsByTask.get(j.taskId);
      if (list) list.push(j);
      else lateJobsByTask.set(j.taskId, [j]);
    }
  }
  const base = (p: Project) => ({ projectId: p.id, projectName: p.name, sender: { name: p.name, avatar: avatarOf(p) }, ...(plain.has(p.id) ? { plain: true as const } : {}) });
  const tasks = new Map(data.tasks.map((t) => [t.id, t]));

  for (const t of data.tasks) {
    const p = projects.get(t.projectId);
    if (!p) continue;
    // A plain crew's work has no page: it is the crew speaking, in the crew's chat (or the group thread it works in).
    const isPlain = plain.has(p.id);
    const task = { ...base(p), taskId: t.id, title: isPlain ? p.name : t.title, chat: isPlain && !t.threadId ? 'p:' + p.id : 't:' + t.id, asked: t.updatedAt };
    const q = t.question;
    if (q && t.status !== 'done') {
      const what = q.kind === 'permission' ? q.detail || q.text : q.kind === 'form' ? forms.get(q.formId || '')?.form?.spec.title || q.text : q.text;
      out.push({ ...task, key: `needs:${t.id}:${q.id}`, kind: 'needs', category: q.kind === 'permission' ? 'NEEDS_PERMISSION' : 'NEEDS', askId: q.id, body: 'Needs you: ' + shorten(isPlain ? plainAsk(what) : what), ...answersOf(q) });
    } else if (t.status === 'needs' && !t.busy) {
      const m = last.get('t:' + t.id);
      const choose = m?.role === 'assistant' ? chooseQuestion(m.text) : null;
      if (m && choose) out.push({ ...task, key: `needs:choose:${m.id}`, kind: 'needs', category: 'NEEDS', body: 'Needs you: ' + shorten(choose), ...picksOf(m.text) });
      // It waits on a question asked in words (finish with waiting_on_owner): that needs you just as much.
      else if (t.line) out.push({ ...task, key: `needs:wait:${t.id}:${m?.id || ''}`, kind: 'needs', category: 'NEEDS', body: 'Needs you: ' + shorten(replyText(t.line)), reply: true });
    }
    // Its AI has said nothing for ten minutes and no command is running: it may never answer. Retry or stop it.
    if (t.liveHealth?.long && !q) out.push({ ...task, key: `stalled:${t.id}:${t.liveHealth.since}`, kind: 'needs', category: 'NEEDS', body: 'Needs you: no response for 10 minutes. Retry it or stop it.' });
    // A background job ran past its limit: the task was asked to look, and you hear of it once, until you open the task.
    for (const j of lateJobsByTask.get(t.id) || []) {
      if ((t.seenAt ?? 0) < j.lateToldAt!) {
        out.push({ ...task, key: `job:${j.id}:late`, kind: 'needs', category: 'NEEDS', body: 'Still running after ' + hours(j.lateToldAt! - j.startedAt) + ': ' + shorten(j.label, 80), reply: true });
      }
    }
    const routine = t.routineId ? routines.get(t.routineId) : undefined;
    const quietRoutine = t.quiet === true || routine?.notify === 'needs_only';
    // Ready and a routine's result wait for the turn to end: an agent often calls finish and then writes its last reply, and the
    // ping should come after that reply, not before it.
    if (t.busy || t.appStep) continue;
    if (isPlain) {
      // What it said in the crew's chat is told from there (below). Work with no word there (a routine run, a group
      // job) tells its result here, under one key from Ready to Resolved, so being closed later is no news.
      if (speaks.has(t.id) || quietRoutine) continue;
      const over = t.status === 'ready' || (t.status === 'done' && doneAt.has(t.id) && !t.autoResolved);
      const seen = Math.max(t.seenAt ?? 0, t.threadId ? 0 : (p.seenAt ?? 0));
      if (over && t.readyAt && t.readyAt > seen) out.push({ ...task, key: `ready:${t.id}:${t.readyAt}`, kind: 'done', category: 'DONE', body: shorten(replyText(t.summary || t.report?.incomplete || t.line || '')) || 'Finished.' });
      else {
        const m = last.get('t:' + t.id);
        if (m && promised.has(m.id) && t.status !== 'needs' && t.status !== 'done' && m.at > seen) out.push({ ...task, key: `done:reply:${m.id}`, kind: 'done', category: 'DONE', body: plainBody(m.text) });
      }
      continue;
    }
    // Merged (or closed) while it waited in Ready: one Merged ping, instead of Ready again.
    const shipped = t.status === 'ready' && t.settled && t.settled.kind !== 'finished' ? t.settled : undefined;
    if (shipped && (t.seenAt ?? 0) < shipped.at && !quietRoutine) out.push({ ...task, key: `merged:${t.id}:${shipped.at}`, kind: 'done', category: 'DONE', body: shorten(replyText(t.line || 'Merged.')) });
    else if (taskUnread(t) && !quietRoutine) out.push({ ...task, key: `ready:${t.id}:${t.readyAt}`, kind: 'ready', category: readyCategory(t), body: 'Ready: ' + shorten(replyText(t.summary || t.line || t.title)) });
    else {
      const m = last.get('t:' + t.id);
      if (m && promised.has(m.id) && t.status !== 'needs' && t.status !== 'done' && t.seenAt !== undefined && m.at > t.seenAt) out.push({ ...task, key: `done:reply:${m.id}`, kind: 'done', category: 'DONE', body: shorten(firstLine(m.text)) });
    }
    // A routine run resolves in its own turn: its result is the news. One that was Ready first keeps that key, so closing
    // it is no news. Any other task turning Resolved was closed by you, or by itself after its quiet days.
    if (t.status === 'done' && t.routineId && doneAt.has(t.id) && t.readyAt && t.readyAt > (t.seenAt ?? 0) && !quietRoutine && !t.autoResolved) out.push({ ...task, key: `ready:${t.id}:${t.readyAt}`, kind: 'done', category: 'DONE', body: shorten(replyText(t.summary || t.line || '')) || 'Finished.' });
  }

  for (const r of data.routines || []) {
    if (r.enabled || !r.pausedReason) continue;
    const p = projects.get(r.projectId);
    if (!p) continue;
    out.push({
      ...base(p),
      title: r.name,
      chat: 'p:' + p.id,
      key: `needs:routine:${r.id}:${r.updatedAt}`,
      asked: 0,
      kind: 'needs',
      category: 'NEEDS',
      body: 'Needs you: ' + shorten(r.pausedReason),
    });
  }

  for (const p of data.projects) {
    const lead = { ...base(p), title: p.name, chat: 'p:' + p.id };
    const open = openLeadForms.get(p.id) || [];
    for (const m of open) out.push({ ...lead, key: `needs:form:${m.id}`, asked: m.at, kind: 'needs', category: 'NEEDS', askId: m.id, body: 'Needs you: ' + shorten(m.form!.spec.title) });
    // Its AI's sign-in expired: your message waits for you to sign in again. Once per card, not per message.
    const signIn = leadSignIn.get(p.id);
    if (signIn) out.push({ ...lead, key: `needs:signin:${signIn.id}`, asked: signIn.at, kind: 'needs', category: 'NEEDS', body: 'Needs you: ' + shorten(signIn.text) });
    if (p.leadHealth?.long) out.push({ ...lead, key: `stalled:${p.id}:${p.leadHealth.since}`, asked: p.leadHealth.since, kind: 'needs', category: 'NEEDS', body: 'Needs you: no response for 10 minutes. Retry it or stop it.' });
    // What a plain crew's work said in the chat, each once its turn is over. While it waits on you, its question is
    // the news; while it goes on working (a job still runs), its result is still to come.
    for (const [id, m] of said.get(p.id) || []) {
      const t = tasks.get(id);
      if (t && (t.busy || t.appStep || t.status === 'needs' || t.status === 'working')) continue;
      const choose = chooseQuestion(m.text);
      if (choose) out.push({ ...lead, key: `needs:choose:${m.id}`, asked: m.at, kind: 'needs', category: 'NEEDS', body: 'Needs you: ' + shorten(choose), ...picksOf(m.text) });
      else if (p.seenAt !== undefined && m.at > p.seenAt) out.push({ ...lead, key: `done:reply:${m.id}`, kind: 'done', category: 'DONE', body: plainBody(m.text) });
    }
    const m = last.get('p:' + p.id);
    if (p.leadBusy || m?.role !== 'assistant') continue;
    const choose = chooseQuestion(m.text);
    if (choose) out.push({ ...lead, key: `needs:choose:${m.id}`, asked: m.at, kind: 'needs', category: 'NEEDS', body: 'Needs you: ' + shorten(choose), ...picksOf(m.text) });
    // A reply you haven't seen. Like the unread badge, a chat you never opened counts as seen. A reply to a request a
    // task passed on doesn't ping: you asked the task, and its chat says what the lead did. (A plain crew has no such
    // chat, so there it does.)
    else if (!open.length && (!m.fromTask || plain.has(p.id)) && p.seenAt !== undefined && m.at > p.seenAt) out.push({ ...lead, key: `done:reply:${m.id}`, kind: 'done', category: 'DONE', body: plain.has(p.id) ? plainBody(m.text) : shorten(firstLine(m.text)) });
  }
  return out;
}

/** "3 tasks are ready", "2 things need you", "2 need you, 1 is ready". A plain crew: "2 new messages", "1 needs you, 1 new message". */
export function groupBody(things: Pick<Thing, 'kind' | 'taskId' | 'plain'>[]): string {
  const n = (k: Thing['kind']) => things.filter((t) => t.kind === k).length;
  if (things.every((t) => t.plain)) {
    const asks = n('needs');
    const news = things.length - asks;
    if (!news) return `${asks} things need you`;
    const said = `${news} new ${news === 1 ? 'message' : 'messages'}`;
    return asks ? `${asks} ${asks === 1 ? 'needs' : 'need'} you, ${said}` : said;
  }
  const [needs, ready, done] = [n('needs'), n('ready'), n('done')];
  const parts = [needs && `${needs} ${needs === 1 ? 'needs' : 'need'} you`, ready && `${ready} ${ready === 1 ? 'is' : 'are'} ready`, done && `${done} ${done === 1 ? 'update' : 'updates'}`].filter(Boolean) as string[];
  if (parts.length > 1) return parts.join(', ');
  const all = things.length;
  if (needs) return `${all} things need you`;
  if (!ready) return `${all} updates`;
  return `${all} ${things.every((t) => t.taskId) ? 'tasks' : 'things'} are ready`;
}

interface Shown {
  note: PushNote;
  covers: Set<string>;
  pushed: boolean;
}

export class Notifier {
  /** The chat on screen in a focused window. Nothing is shown for it. */
  viewing: Viewing | null = null;
  private live = new Map<string, Thing>();
  private shown = new Map<string, Shown>();
  private byThing = new Map<string, string>();
  private waiting = new Map<string, { things: Thing[]; timer: NodeJS.Timeout }>();
  private doneAt = new Map<string, number>();
  private status = new Map<string, TaskStatus>();
  private started = false;
  private quiet: (t: Thing) => boolean = () => false;
  private needs = 0;
  private badgeSent = -1;
  private awayTimer: NodeJS.Timeout | null = null;
  private pushing: Promise<void> | null = null;

  constructor(
    private sinks: NotifySinks,
    private groupMs = GROUP_MS,
  ) {}

  /** Called after every change to the app's state. The first call only learns what is already there. */
  check(data: Snapshot) {
    const now = Date.now();
    const ids = new Set<string>();
    // Done while its turn is still ending (a routine run resolves inside finish): its ping waits for the turn
    // (thingsOf skips busy tasks), so when it turned Done must be kept until then, not dropped as already over.
    const held = new Set<string>();
    for (const t of data.tasks) {
      if (t.status === 'done' && (t.busy || t.appStep)) held.add(t.id);
      const was = this.status.get(t.id);
      if (this.started && was && was !== 'done' && t.status === 'done') this.doneAt.set(t.id, now);
      this.status.set(t.id, t.status);
      ids.add(t.id);
    }
    for (const id of this.status.keys()) if (!ids.has(id)) this.status.delete(id);
    // Kinds you turned off in Settings and crew members you muted never notify. They still count for the Dock.
    const off = data.settings?.notify || {};
    const muted = new Set(data.projects.filter((p) => p.muted).map((p) => p.id));
    this.quiet = (t) => off[t.kind] === false || muted.has(t.projectId);
    const things = thingsOf(data, this.doneAt);
    const keys = new Set(things.map((t) => t.key));
    const told = new Set(things.flatMap((t) => (t.kind !== 'needs' && t.taskId ? [t.taskId] : [])));
    for (const id of this.doneAt.keys()) if (!told.has(id) && !held.has(id)) this.doneAt.delete(id);
    const gone = [...this.live.keys()].filter((k) => !keys.has(k));
    const fresh = things.filter((t) => !this.live.has(t.key));
    this.live = new Map(things.map((t) => [t.key, t]));
    // A task that has waited for weeks rests in Idle (shared/task-sections.ts): still yours to answer, but not counted.
    const old = new Set(data.tasks.filter((t) => t.status === 'needs' && !needsNow(t, now)).map((t) => t.id));
    this.needs = things.filter((t) => t.kind === 'needs' && !(t.taskId && old.has(t.taskId))).length;
    if (this.started) for (const t of fresh) this.queue(t);
    this.started = true;
    this.takeBack(gone);
    if (this.needs !== this.badgeSent) {
      this.badgeSent = this.needs;
      this.sinks.badge(this.needs);
    }
  }

  /** The number of things that need you: the Dock and the phone's badge. */
  get badge() {
    return this.needs;
  }

  /** Whether a chat ("t:<task>" or "p:<project>") waits on you, with something it asked since then. */
  waits(chat: string, since = 0): boolean {
    for (const t of this.live.values()) if (t.kind === 'needs' && t.chat === chat && (t.asked ?? Infinity) >= since) return true;
    return false;
  }

  /** What a notification on screen stands for, for its buttons. */
  note(id: string): PushNote | undefined {
    return this.shown.get(id)?.note;
  }

  stop() {
    for (const w of this.waiting.values()) clearTimeout(w.timer);
    this.waiting.clear();
    if (this.awayTimer) clearInterval(this.awayTimer);
    this.awayTimer = null;
  }

  private viewed(t: Thing) {
    const v = this.viewing;
    if (!v) return false;
    return t.chat === (v.taskId ? 't:' + v.taskId : 'p:' + v.projectId);
  }

  private queue(t: Thing) {
    if (this.viewed(t) || this.quiet(t)) return;
    const w = this.waiting.get(t.projectId);
    if (w) return void w.things.push(t);
    const timer = setTimeout(() => this.flush(t.projectId), this.groupMs);
    timer.unref?.();
    this.waiting.set(t.projectId, { things: [t], timer });
  }

  /** Sends what one project gathered in the last few seconds: one notification, or one for the lot. */
  private flush(projectId: string) {
    const w = this.waiting.get(projectId);
    this.waiting.delete(projectId);
    const things = (w?.things || []).filter((t) => this.live.has(t.key) && !this.viewed(t));
    if (!things.length) return;
    let note: PushNote;
    if (things.length === 1) {
      const { key, chat: _chat, projectName: _name, plain: _plain, asked: _asked, ...t } = things[0];
      note = { id: key, ...t, ...(t.kind !== 'needs' ? { reply: true } : {}) };
    } else {
      const kind = things.some((t) => t.kind === 'needs') ? 'needs' : things.some((t) => t.kind === 'ready') ? 'ready' : 'done';
      // Several at once get no buttons: Allow or Merge would be a guess about which one.
      note = { id: `group:${projectId}:${Date.now().toString(36)}`, kind, category: kind === 'needs' ? 'NEEDS' : 'DONE', projectId, title: things[0].projectName, body: groupBody(things), ...(things[0].sender ? { sender: things[0].sender } : {}) };
    }
    this.shown.set(note.id, { note, covers: new Set(things.map((t) => t.key)), pushed: false });
    for (const t of things) this.byThing.set(t.key, note.id);
    this.sinks.show(note);
    void this.pushWhenAway();
  }

  /** Things that are over: their notification goes from the Mac, and from the phone if it got one. */
  private takeBack(gone: string[]) {
    const hide: string[] = [];
    const clear: string[] = [];
    for (const k of gone) {
      const id = this.byThing.get(k);
      this.byThing.delete(k);
      const s = id ? this.shown.get(id) : undefined;
      if (!id || !s) continue;
      s.covers.delete(k);
      if (s.covers.size) continue;
      this.shown.delete(id);
      hide.push(id);
      if (s.pushed) clear.push(id);
    }
    if (hide.length) this.sinks.hide(hide);
    if (clear.length && this.sinks.push) void this.sinks.push.clear(clear, this.needs).catch(() => 0);
  }

  /**
   * Pushes notifications the phone hasn't had, if you're away from the Mac. While some wait, it looks again every
   * minute, so walking away from an open question still reaches your phone.
   */
  pushWhenAway(): Promise<void> {
    if (!this.pushing) this.pushing = this.pushNow().finally(() => (this.pushing = null));
    return this.pushing;
  }

  private async pushNow() {
    const push = this.sinks.push;
    const waiting = () => [...this.shown.values()].filter((s) => !s.pushed);
    if (!push || !waiting().length || !(await push.ready())) return this.idle();
    if (!(await this.sinks.away())) {
      if (!this.awayTimer) {
        this.awayTimer = setInterval(() => void this.pushWhenAway(), AWAY_CHECK_MS);
        this.awayTimer.unref?.();
      }
      return;
    }
    for (const s of waiting()) {
      if (!this.shown.has(s.note.id)) continue;
      s.pushed = true;
      await push.alert(s.note, this.needs).catch(() => 0);
    }
    this.idle();
  }

  private idle() {
    if (this.awayTimer && ![...this.shown.values()].some((s) => !s.pushed)) {
      clearInterval(this.awayTimer);
      this.awayTimer = null;
    }
  }
}

/** A button pressed on a Mac notification, as the app's shell passes it on. */
export interface NoteAction {
  id: string;
  action: 'open' | 'allow' | 'deny' | 'review' | 'merge';
  projectId?: string;
  taskId?: string;
  askId?: string;
}

/**
 * Does what a notification button says. Allow and Deny answer the permission prompt, Merge merges the task like
 * merge_task (nothing more is asked: you pressed Merge), and Open, Review or a click open the chat in the window.
 */
export async function noteAction(
  a: NoteAction,
  to: { answer(taskId: string, askId: string, answer: string): void; merge(taskId: string): Promise<unknown>; open(projectId: string, taskId?: string): void },
) {
  if ((a.action === 'allow' || a.action === 'deny') && a.taskId && a.askId) {
    try {
      to.answer(a.taskId, a.askId, a.action === 'allow' ? 'Allow' : 'Deny');
    } catch {
      /* already answered somewhere else */
    }
    return;
  }
  if (a.action === 'merge' && a.taskId) return void (await to.merge(a.taskId).catch((e) => console.error('[notify] merge', e)));
  if (a.projectId) to.open(a.projectId, a.taskId);
}

/** Review and Merge buttons only when there is something to merge; files to look at, or changes still coming, get Open. */
export function readyCategory(t: Pick<Task, 'worktrees' | 'hasChanges'>): 'READY' | 'NEEDS' {
  return t.worktrees.length && t.hasChanges !== false ? 'READY' : 'NEEDS';
}
