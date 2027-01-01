// Work on the phone's Lock Screen and Dynamic Island (owner's pick, 2027-01-01). When you leave the iPhone app while
// something you were in is being worked on, the phone shows it there and tells this computer which chat it is and how to
// reach it. From then on every step of the plan, a question and the end move it along, through the relay, which is told
// "step 2 of 3" and nothing else: names and words stay on the phone. Contract: docs/phone-api.md, "Work on the Lock Screen".
import fs from 'node:fs';
import type { Message, Run, Snapshot } from '../shared/types.js';
import { chatShape } from '../shared/crew-chat.js';
import { threadStatus } from '../shared/groups.js';

export type WorkState = 'working' | 'needs' | 'ready' | 'done' | 'stopped';

/** How one chat's work stands. step and of are left out when the crew member made no plan. */
export interface WorkLook {
  state: WorkState;
  step?: number;
  of?: number;
}

/** One message for the phone, as the relay takes it (POST /v1/push/live, docs/relay-api.md). */
export interface WorkPush extends WorkLook {
  token: string;
  environment: 'sandbox' | 'production';
  event: 'update' | 'end';
  took?: number;
  staleIn?: number;
  goneIn?: number;
  now?: boolean;
}

/** sent: Apple took it. gone: it is no longer on that phone. failed: tried again later. */
export type WorkSent = 'sent' | 'gone' | 'failed';

interface Watch {
  device: string;
  /** The phone's own id for what it shows. */
  id: string;
  key: string;
  token: string;
  environment: 'sandbox' | 'production';
  /** When the work started, as the phone's clock on it shows. */
  since: number;
  /** When the phone asked. iOS takes it away by itself after 8 hours. */
  at: number;
}

interface Going {
  sent?: WorkLook;
  sentAt: number;
  /** A step that came too soon after the last one, or work that looks over. */
  timer: NodeJS.Timeout | null;
  overSince?: number;
  /** One message at a time, so a step never overtakes the end. */
  sending: Promise<void>;
}

const KEY = /^(lead|task|thread):[\w-]{1,80}$/;
/** iOS ends one after 8 hours. */
const MOST_MS = 8 * 60 * 60_000;
/** Apple delivers only so many an hour at once: steps that fly by are sent as one. */
const STEP_GAP_MS = 10_000;
/** iOS keeps the newest by a time in whole seconds, so two in one second could drop the later. */
const SECOND_MS = 1100;
/** A turn that ends often has the next one right behind it (a queued message, a task it just started). */
const SETTLE_MS = 2500;
/** Said again while it goes on, so the phone can tell "still at it" from "the computer went to sleep". */
const BEAT_MS = 10 * 60_000;
const STALE_SEC = 25 * 60;
/** How long the end stays on the Lock Screen. Opening the app takes it away sooner. */
const GONE_SEC = 30 * 60;
/** How far back the running turn is looked for. It is always among the newest. */
const LOOK_BACK = 4000;

const over = (s: WorkState) => s === 'ready' || s === 'done' || s === 'stopped';
const same = (a: WorkLook | undefined, b: WorkLook) => !!a && a.state === b.state && a.step === b.step && a.of === b.of;

/** "step 2 of 3" from the plan the crew member made for this turn. Groups the app made by itself are not steps. */
export function stepsOf(run: Run | undefined): Pick<WorkLook, 'step' | 'of'> {
  const plan = run?.live ? run.phases.filter((p) => !p.auto) : [];
  if (!plan.length || plan.length > 99) return {};
  const live = plan.findIndex((p) => p.state === 'live');
  const done = plan.filter((p) => p.state === 'done').length;
  return { step: live >= 0 ? live + 1 : Math.min(done + 1, plan.length), of: plan.length };
}

function liveRun(msgs: Message[], mine: (m: Message) => boolean): Run | undefined {
  const from = Math.max(0, msgs.length - LOOK_BACK);
  for (let i = msgs.length - 1; i >= from; i--) if (msgs[i].run?.live && mine(msgs[i])) return msgs[i].run;
}

/**
 * How the work behind `key` stands: "task:<id>", "lead:<project>" (the crew chat itself, and what it started since) or
 * "thread:<id>" in a group. `asks`: whether that chat waits on you with something it asked since, as the notifications see
 * it: what it asked before has nothing to do with this work. null: it is gone. The phone's half is LockWork.swift.
 */
export function workLook(data: Snapshot, key: string, since: number, asks: (chat: string, since: number) => boolean): WorkLook | null {
  const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  const task = (t: Snapshot['tasks'][number]): WorkLook => {
    if (t.status === 'needs') return { state: t.question?.kind === 'error' && t.question.text === 'You stopped this task.' ? 'stopped' : 'needs' };
    if (t.status === 'working' || t.busy || t.appStep) return { state: 'working', ...stepsOf(liveRun(data.messages, (m) => m.taskId === t.id)) };
    return { state: t.status === 'ready' ? 'ready' : 'done' };
  };
  if (kind === 'task') {
    const t = data.tasks.find((x) => x.id === id);
    return t ? task(t) : null;
  }
  if (kind === 'thread') {
    const th = data.threads?.find((x) => x.id === id);
    if (!th) return null;
    const state = threadStatus(th, data.tasks);
    if (state !== 'working') return { state: th.stopped && state === 'done' ? 'stopped' : state };
    if (th.plan?.length) return { state, step: Math.min(th.plan.filter((i) => i.state === 'done').length + 1, th.plan.length), of: th.plan.length };
    return { state, ...stepsOf(liveRun(data.messages, (m) => m.threadId === id || data.tasks.some((t) => t.id === m.taskId && t.threadId === id))) };
  }
  const p = data.projects.find((x) => x.id === id);
  if (!p) return null;
  if (p.leadBusy) return { state: 'working', ...stepsOf(liveRun(data.messages, (m) => m.projectId === id && !m.taskId)) };
  if (asks('p:' + id, since)) return { state: 'needs' };
  // A crew member with no repo is one conversation: its tasks never show by themselves, so they all count.
  const plain = chatShape(p) === 'plain';
  const started = data.tasks.filter((t) => t.projectId === id && !t.threadId && (t.createdAt >= since || (plain && t.status === 'working')));
  const looks = started.map(task);
  return looks.find((l) => l.state === 'needs') || looks.find((l) => l.state === 'working') || looks.find((l) => l.state === 'ready') || { state: 'done' };
}

export class LiveWork {
  private watches = new Map<Watch, Going>();
  private beat: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private opts: {
      data: () => Snapshot;
      send: (device: string, push: WorkPush) => Promise<WorkSent>;
      /** Whether a chat ("p:<project>") waits on you with something it asked since then. */
      asks?: (chat: string, since: number) => boolean;
      /** Kept here, so work that outlives a restart of Surfers still ends on the phone. */
      file?: string;
      stepGapMs?: number;
      secondMs?: number;
      settleMs?: number;
      beatMs?: number;
      retryMs?: number;
    },
  ) {
    for (const w of this.read()) if (Date.now() - w.at < MOST_MS) this.watches.set(w, this.going());
    if (this.watches.size) this.keepBeat();
  }

  /**
   * A phone shows this work now. One at a time per phone: what it showed before is forgotten. Answers how it stands, or
   * null when there is nothing to follow (400 and 404 in RelayLink.answer).
   */
  start(device: string, v: Record<string, unknown>): WorkLook | null {
    const { id, key, environment, since } = v;
    const token = typeof v.token === 'string' ? v.token.toLowerCase() : '';
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id) || typeof key !== 'string' || !KEY.test(key)) return null;
    if (!/^[0-9a-f]{64,400}$/.test(token) || (environment !== 'sandbox' && environment !== 'production')) return null;
    const now = Date.now();
    const from = typeof since === 'number' && since > now - 24 * 60 * 60_000 ? Math.min(since, now) : now;
    const look = workLook(this.opts.data(), key, from, this.asks);
    if (!look) return null;
    // The same one again is its token renewed: iOS still counts its hours from the start.
    const was = [...this.watches.keys()].find((w) => w.device === device && w.id === id);
    this.forget(device);
    const w: Watch = { device, id, key, token, environment, since: from, at: was?.at ?? now };
    const g = this.going();
    // The phone draws the answer itself, so the first message is the next change. Work that is over ends it below.
    if (!over(look.state)) {
      g.sent = look;
      g.sentAt = now;
    }
    this.watches.set(w, g);
    this.save();
    this.keepBeat();
    this.look(w, g);
    return look;
  }

  /** The phone shows nothing of it any more. */
  stop(device: string) {
    if (this.forget(device)) this.save();
  }

  /** Called after every change to the app's state. */
  check() {
    if (!this.stopped) for (const [w, g] of this.watches) this.look(w, g);
  }

  close() {
    this.stopped = true;
    if (this.beat) clearInterval(this.beat);
    for (const g of this.watches.values()) if (g.timer) clearTimeout(g.timer);
  }

  get count() {
    return this.watches.size;
  }

  private asks = (chat: string, since: number) => this.opts.asks?.(chat, since) ?? false;

  private going(): Going {
    return { sentAt: 0, timer: null, sending: Promise.resolve() };
  }

  private look(w: Watch, g: Going) {
    if (this.stopped || this.watches.get(w) !== g) return;
    const now = Date.now();
    const look = workLook(this.opts.data(), w.key, w.since, this.asks) || { state: 'done' as const };
    if (now - w.at >= MOST_MS) return this.end(w, g, over(look.state) ? look.state : 'stopped');
    if (over(look.state)) {
      g.overSince ??= now;
      const wait = g.overSince + (this.opts.settleMs ?? SETTLE_MS) - now;
      return wait > 0 ? this.later(w, g, wait) : this.end(w, g, look.state);
    }
    g.overSince = undefined;
    if (same(g.sent, look)) {
      // Nothing new. Said again now and then, but not while it waits on you: that stays true with the computer asleep.
      if (look.state === 'working' && now - g.sentAt >= (this.opts.beatMs ?? BEAT_MS)) this.update(w, g, look, false);
      return;
    }
    const gap = g.sent && g.sent.state !== look.state ? (this.opts.secondMs ?? SECOND_MS) : (this.opts.stepGapMs ?? STEP_GAP_MS);
    const wait = g.sentAt + gap - now;
    if (wait > 0) return this.later(w, g, wait);
    this.update(w, g, look, true);
  }

  private later(w: Watch, g: Going, ms: number) {
    if (g.timer) clearTimeout(g.timer);
    g.timer = setTimeout(() => {
      g.timer = null;
      this.look(w, g);
    }, ms);
    g.timer.unref?.();
  }

  private update(w: Watch, g: Going, look: WorkLook, now: boolean) {
    g.sent = look;
    g.sentAt = Date.now();
    this.push(w, g, { ...look, event: 'update', ...(look.state === 'working' ? { staleIn: STALE_SEC } : {}), ...(now ? { now } : {}) });
  }

  private end(w: Watch, g: Going, state: WorkState) {
    if (g.timer) clearTimeout(g.timer);
    this.watches.delete(w);
    this.save();
    const took = Math.max(0, Math.round((Date.now() - w.since) / 1000));
    const p: WorkPush = { token: w.token, environment: w.environment, event: 'end', state, took, goneIn: GONE_SEC, now: true };
    // Offline just then: tried again for a while, or the phone would say "working" until it goes stale.
    const go = async (left: number): Promise<void> => {
      const r = await this.opts.send(w.device, p).catch((): WorkSent => 'failed');
      if (r === 'failed' && left && !this.stopped) setTimeout(() => void go(left - 1), this.opts.retryMs ?? 30_000).unref?.();
    };
    g.sending = g.sending.then(() => go(20));
  }

  private push(w: Watch, g: Going, p: Omit<WorkPush, 'token' | 'environment'>) {
    g.sending = g.sending
      .then(() => this.opts.send(w.device, { token: w.token, environment: w.environment, ...p }))
      .catch((): WorkSent => 'failed')
      .then((r) => {
        if (this.watches.get(w) !== g) return;
        if (r === 'gone') this.stop(w.device);
        // Said again with the next beat.
        else if (r === 'failed') g.sent = undefined;
      });
  }

  private forget(device: string): boolean {
    let any = false;
    for (const [w, g] of this.watches) {
      if (w.device !== device) continue;
      if (g.timer) clearTimeout(g.timer);
      this.watches.delete(w);
      any = true;
    }
    return any;
  }

  /** Runs only while a phone shows something. */
  private keepBeat() {
    if (this.beat || this.stopped) return;
    this.beat = setInterval(() => {
      this.check();
      if (this.watches.size || !this.beat) return;
      clearInterval(this.beat);
      this.beat = null;
    }, Math.min(60_000, this.opts.beatMs ?? BEAT_MS));
    this.beat.unref?.();
  }

  private read(): Watch[] {
    if (!this.opts.file) return [];
    try {
      const list = JSON.parse(fs.readFileSync(this.opts.file, 'utf8')) as unknown;
      return Array.isArray(list) ? (list as Watch[]).filter((w) => w && typeof w.device === 'string' && typeof w.token === 'string' && KEY.test(w.key) && typeof w.at === 'number') : [];
    } catch {
      return [];
    }
  }

  private save() {
    if (!this.opts.file) return;
    try {
      if (!this.watches.size) return fs.rmSync(this.opts.file, { force: true });
      fs.writeFileSync(this.opts.file, JSON.stringify([...this.watches.keys()]), { mode: 0o600 });
    } catch (e) {
      console.error('[live-work]', (e as Error).message);
    }
  }
}
