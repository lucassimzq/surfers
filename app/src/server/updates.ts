/**
 * Looks for newer versions of the AI tools on this computer, updates them, and makes the update card (shared/updates.ts).
 * Surfers' own update stays with app-update.ts; this only shows it on the same card and passes the buttons on.
 *
 * Checks run a little after the start, every hour and after a wake. One that gets no answer (a Mac that just woke has
 * no internet yet) is tried again after 1, 5 and 15 minutes. With automatic updates on (the default), a tool
 * that nothing runs on is updated by itself, at most once a day, and the card says so once. A tool whose update takes
 * the old files away (Homebrew, the app's own copies) waits until its turns are over, and new turns wait for it.
 */
import { QUIET_FOR, UPDATE_TOOLS, autoTools, appOffered, offeredTools, toolName, updateCard, type ToolHow, type ToolUpdate, type UpdateToolId, type UpdatesState } from '../shared/updates.js';
import type { AppUpdateWatch } from './app-update.js';
import { isWin } from './platform.js';
import type { Store } from './store.js';

export const CHECK_EVERY = 60 * 60 * 1000;
/** After a check that got no answer: how long until the next tries. */
export const RETRY_AFTER = [60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000];
/** An automatic update that didn't work is tried again after this long. */
export const AUTO_AGAIN = 6 * 60 * 60 * 1000;
/** How often the clock is looked at. A gap much longer than this means the computer was asleep. */
export const TICK = 60 * 1000;
const SLEPT = 5 * TICK;
/** After a wake, check only if the last check is at least this old. */
const WAKE_GAP = 30 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
/** An automatic update waits until the tool has been still this long, so it doesn't slip in between two turns. */
const STILL = 60 * 1000;
/** How long "Updated" stays after an update you asked for. */
const DONE_FOR = 5000;

/**
 * Is a check due now? `last` is when the last check ran (0: never), `lastTick` when the clock was last looked at.
 * Due every hour, and after the computer slept (the clock jumped) when the last check is half an hour old.
 */
export function checkDue(now: number, last: number, lastTick: number): boolean {
  if (!last || now - last >= CHECK_EVERY) return true;
  const woke = now - lastTick > SLEPT;
  return woke && now - last >= WAKE_GAP;
}

export interface ToolCheck {
  current?: string;
  latest?: string;
  available: boolean;
  canUpdate: boolean;
  notes?: string;
  error?: string;
  /** Updating takes the old version's files away, so running turns have to end first. */
  replaces?: boolean;
  how?: ToolHow;
  newest?: string;
  command?: string;
  held?: string;
  back?: string;
}

export interface UpdateTool {
  /** Nothing when the tool isn't on this computer, or isn't one Surfers may update. */
  check(): Promise<ToolCheck | undefined>;
  /**
   * testing: call it when the download is done and the new version is being tried. kept: it didn't pass, so the version
   * in use stays, and why.
   */
  update(testing: () => void): Promise<{ version?: string; error?: string; kept?: string }>;
  /** You'd rather have the version before this one. */
  back?(): { from: string; to: string } | undefined;
  /** Lets a version that is held back be tried again. */
  forgive?(version: string): void;
  /** After an update: what is wrong with the new version, if anything. */
  verify?(): Promise<string | undefined>;
}

export interface UpdateDeps {
  tools: Partial<Record<UpdateToolId, UpdateTool>>;
  app?: AppUpdateWatch;
  /** Restarting Surfers stops the work going on (Windows). */
  stops?: boolean;
  /** Turns going on now: on one AI, or all work. */
  jobs(id?: UpdateToolId): number;
  /** After a check, with the version that's installed. */
  onChecked?(id: UpdateToolId, current?: string): void;
  /** After an update that worked. needed: work was waiting for it. */
  onUpdated?(id: UpdateToolId, needed: boolean): void;
  now?(): number;
  doneFor?: number;
}

export class UpdateCenter {
  private timers: NodeJS.Timeout[] = [];
  private lastTick = 0;
  private checking = new Map<UpdateToolId, Promise<void>>();
  /** When a check last ran, whether or not anyone answered, and when to try again if not. */
  private triedAt: number;
  private fails = 0;
  private retryAt = 0;
  private still = new Map<UpdateToolId, number>();
  /** The update taking a tool's files away now: turns on that AI wait for it. */
  private gate = new Map<UpdateToolId, Promise<void>>();
  private wake: (() => void) | null = null;
  private cancelled = false;
  private lastLater: (() => void) | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(private store: Store, private d: UpdateDeps) {
    const was = store.data.updates;
    // Nothing from the last run is still going. An update that finished by itself is still news.
    store.data.updates = { tools: was?.tools || {}, checkedAt: was?.checkedAt, ...(was?.done?.auto ? { done: was.done } : {}), ...(was?.said ? { said: was.said } : {}) };
    delete (store.data as unknown as Record<string, unknown>).claudeCode;
    this.triedAt = was?.checkedAt || 0;
    this.refresh();
  }

  private now() {
    return (this.d.now || Date.now)();
  }

  get state(): UpdatesState {
    return this.store.data.updates!;
  }

  private set(patch: Partial<UpdatesState>) {
    this.store.data.updates = { ...this.state, ...patch };
    this.refresh(true);
  }

  private setTool(id: UpdateToolId, patch: Partial<ToolUpdate>) {
    const t = this.state.tools[id];
    if (t) this.set({ tools: { ...this.state.tools, [id]: { ...t, ...patch } } });
  }

  /** Makes the card again. Cheap, and quiet when nothing changed. */
  refresh(changed = false) {
    const s = this.store.data;
    const next = updateCard({ updates: s.updates, app: s.appUpdate, daemon: s.daemon, settings: s.settings, win: isWin, stops: this.d.stops, now: this.now(), jobs: this.d.jobs });
    if (JSON.stringify(next) !== JSON.stringify(s.updateCard)) {
      if (next) s.updateCard = next;
      else delete s.updateCard;
      changed = true;
    }
    if (changed) this.store.changed();
  }

  start(firstDelay = 20_000) {
    this.lastTick = this.now();
    const first = setTimeout(() => void this.check().then(() => this.auto()), firstDelay);
    const every = setInterval(() => this.tick(), TICK);
    first.unref?.();
    every.unref?.();
    this.timers.push(first, every);
  }

  stop() {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.wake?.();
  }

  /** One look at the clock. Public for tests. */
  tick() {
    const now = this.now();
    const due = checkDue(now, this.triedAt, this.lastTick);
    const again = !!this.retryAt && now >= this.retryAt;
    this.lastTick = now;
    if (due || again) void this.check(due ? UPDATE_TOOLS : UPDATE_TOOLS.filter((id) => this.state.tools[id]?.error)).then(() => this.auto());
    else void this.auto();
    this.refresh();
  }

  /** Asks the makers now, all of them or the ones named; one being asked already isn't asked twice. A failed check keeps what the last good one said. */
  async check(ids: readonly UpdateToolId[] = UPDATE_TOOLS): Promise<void> {
    this.triedAt = this.now();
    await Promise.all(ids.map((id) => this.ask(id)));
    if (!UPDATE_TOOLS.some((id) => this.state.tools[id]?.error)) this.fails = this.retryAt = 0;
    else if (!this.checking.size) {
      const wait = RETRY_AFTER[this.fails++];
      this.retryAt = wait ? this.now() + wait : 0;
      // Out of quick tries: the hourly check starts them over.
      if (!wait) this.fails = 0;
    }
  }

  private ask(id: UpdateToolId): Promise<void> {
    let p = this.checking.get(id);
    if (!p) {
      p = this.checkOne(id).finally(() => {
        this.checking.delete(id);
        this.set({ checking: this.checking.size ? [...this.checking.keys()] : undefined });
      });
      this.checking.set(id, p);
      this.set({ checking: [...this.checking.keys()] });
    }
    return p;
  }

  private async checkOne(id: UpdateToolId) {
    const got = await this.d.tools[id]?.check().catch((e): ToolCheck => ({ available: false, canUpdate: false, error: (e as Error).message }));
    const was = this.state.tools[id];
    const tools = { ...this.state.tools };
    if (!got) delete tools[id];
    else {
      const v = got;
      const kept = v.error && !v.latest && was ? { ...was, current: v.current || was.current, error: v.error } : { ...was, error: undefined, notes: undefined, replaces: undefined, how: undefined, newest: undefined, command: undefined, held: undefined, back: undefined, ...v };
      if (!v.error) kept.checkedAt = this.now();
      kept.since = kept.available ? was?.since || this.now() : undefined;
      if (!kept.available) kept.needed = undefined;
      tools[id] = kept;
    }
    this.set({ tools, ...(got && !got.error ? { checkedAt: this.now() } : {}) });
    this.d.onChecked?.(id, got?.current);
  }

  // ---------- turns ----------

  /** Before a turn starts: waits while the AI's program is being replaced. */
  async ready(agent: string): Promise<void> {
    await this.gate.get(agent as UpdateToolId);
  }

  /** A turn on this AI began or ended. */
  turned(agent: string) {
    this.still.set(agent as UpdateToolId, this.now());
    this.wake?.();
    if (this.store.data.updateCard) this.refresh();
  }

  /**
   * A turn failed because the AI's program is too old. True when Surfers has an update for it: the work waits and goes
   * on after it (onUpdated). With automatic updates on it starts at once, since nothing can run on it anyway.
   */
  async needed(agent: string): Promise<boolean> {
    const id = agent as UpdateToolId;
    if (!this.d.tools[id]) return false;
    if (!this.state.tools[id]?.available) await this.ask(id);
    const t = this.state.tools[id];
    if (!t?.available || !t.canUpdate) return false;
    if (!t.needed) this.setTool(id, { needed: true });
    if (autoTools(this.store.data.settings) && !this.running && !this.state.failed) void this.run([id]);
    return true;
  }

  // ---------- updating ----------

  /** The card's main button, or one tool's in Settings. */
  install(id?: UpdateToolId, anyway = false): { ok: boolean; error?: string } {
    // Pressed twice, or an answer to "2 jobs are working".
    const at = this.store.data.appUpdate;
    if (!id && (at?.hold || at?.state === 'installing')) return this.d.app?.install(anyway) || { ok: false };
    if (this.running) return { ok: true };
    // Only looked up, never installed: copies you installed yourself.
    if (id && !this.state.tools[id]?.canUpdate) return { ok: false };
    const s = this.store.data;
    const failed = this.state.failed?.ids;
    const ids = id ? [id] : failed || offeredTools({ updates: this.state, settings: s.settings, now: this.now() });
    if (ids.length) {
      // Update all with Surfers in it: its download can go on meanwhile; the restart stays a click of its own.
      if (!id && !failed && appOffered(s.appUpdate, s.settings, isWin)) this.d.app?.download();
      void this.run(ids);
      return { ok: true };
    }
    const app = s.appUpdate;
    if (!appOffered(app, s.settings, isWin) && !(app?.state === 'error' && app.asked && app.version)) return { ok: false };
    return this.d.app?.install() || { ok: false };
  }

  /** Goes back to the version before this one, from its menu in Settings. */
  async back(id: UpdateToolId): Promise<{ ok: boolean; to?: string }> {
    if (this.running) return { ok: false };
    const b = this.d.tools[id]?.back?.();
    if (!b) return { ok: false };
    this.d.onUpdated?.(id, false);
    await this.check([id]);
    return { ok: true, to: b.to };
  }

  /** Tries a version again that was held back. */
  async again(id: UpdateToolId): Promise<{ ok: boolean; error?: string }> {
    const v = this.state.tools[id]?.newest;
    if (!v || !this.state.tools[id]?.held || this.running) return { ok: false };
    this.d.tools[id]?.forgive?.(v);
    await this.check([id]);
    return this.install(id);
  }

  /** A tool went back to its last working version by itself: the card says so once. */
  wentBack(id: UpdateToolId, from: string, to: string) {
    this.set({ said: { id, title: `${toolName(id)} is back on ${to}`, note: `${from} stopped working.` } });
    this.d.onUpdated?.(id, false);
    void this.check([id]);
  }

  /** Later: the tools on the card keep quiet for a week, Surfers until its next version. */
  later() {
    const s = this.store.data;
    const ids = offeredTools({ updates: this.state, settings: s.settings, now: this.now() }).filter((id) => !this.state.tools[id]?.needed);
    const app = appOffered(s.appUpdate, s.settings, isWin);
    const before = ids.map((id) => [id, this.state.tools[id]?.quietUntil] as const);
    const dismissed = s.appUpdate?.dismissed;
    for (const id of ids) this.setTool(id, { quietUntil: this.now() + QUIET_FOR });
    if (app) this.d.app?.later();
    this.lastLater = () => {
      for (const [id, q] of before) this.setTool(id, { quietUntil: q });
      if (app) this.d.app?.later(dismissed, true);
    };
    this.refresh();
  }

  undoLater() {
    this.lastLater?.();
    this.lastLater = null;
    this.refresh();
  }

  /** Close, OK or Cancel on the card. */
  close() {
    if (this.state.run?.waiting) {
      this.cancelled = true;
      return this.wake?.();
    }
    if (this.store.data.appUpdate?.hold) return this.d.app?.cancel();
    const failed = this.state.failed;
    if (failed) {
      // Closing it puts the offer off too, or it would take the card's place at once. Tomorrow is soon enough.
      this.set({ failed: undefined });
      for (const id of failed.ids) if (!this.state.tools[id]?.needed) this.setTool(id, { quietUntil: this.now() + DAY });
      return;
    }
    if (this.state.said) return this.set({ said: undefined });
    if (this.state.done) return this.set({ done: undefined });
    this.d.app?.closeError();
    this.refresh();
  }

  /** Updates by itself what nothing runs on. Public for tests. */
  async auto(): Promise<void> {
    if (this.running || this.stopped || !autoTools(this.store.data.settings)) return;
    const now = this.now();
    const ids = UPDATE_TOOLS.filter((id) => {
      const t = this.state.tools[id];
      if (!t?.available || !t.canUpdate || this.state.failed?.ids.includes(id)) return false;
      if (t.needed) return true;
      if ((t.quietUntil || 0) > now || this.d.jobs(id)) return false;
      if (now - (this.still.get(id) ?? 0) < STILL) return false;
      return now - (t.autoAt ?? 0) >= (t.autoFailed ? AUTO_AGAIN : DAY);
    });
    if (ids.length) await this.run(ids, true);
  }

  private run(ids: UpdateToolId[], auto = false): Promise<void> {
    return (this.running ||= this.runAll(ids, auto).finally(() => {
      this.running = null;
      this.refresh();
    }));
  }

  private async runAll(ids: UpdateToolId[], auto: boolean) {
    this.cancelled = false;
    this.set({ run: { ids, at: 0, auto: auto || undefined }, failed: undefined, done: auto ? this.state.done : undefined, said: auto ? this.state.said : undefined });
    let kept = false;
    const done: NonNullable<UpdatesState['done']>['items'] = [];
    const bad: { id: UpdateToolId; error: string }[] = [];
    let needed = false;
    for (let at = 0; at < ids.length && !this.stopped; at++) {
      const id = ids[at];
      const t = this.state.tools[id];
      this.set({ run: { ...this.state.run!, at, testing: undefined } });
      // Its old files go away: let the turns on it end first. By itself, it just tries again another time.
      if (t?.replaces && !t.needed && this.d.jobs(id)) {
        if (auto) continue;
        this.set({ run: { ...this.state.run!, waiting: true } });
        while (this.d.jobs(id) && !this.cancelled && !this.stopped) await new Promise<void>((r) => (this.wake = r));
        this.wake = null;
        if (this.stopped) return;
        this.set({ run: { ...this.state.run!, waiting: undefined } });
        if (this.cancelled) break;
      }
      let open = () => {};
      if (t?.replaces) this.gate.set(id, new Promise((r) => (open = r)));
      let r: { version?: string; error?: string; kept?: string };
      try {
        r = await this.d.tools[id]!.update(() => this.set({ run: { ...this.state.run!, testing: true } }));
      } catch (e) {
        r = { error: (e as Error).message || 'The update didn’t finish.' };
      } finally {
        this.gate.delete(id);
        open();
      }
      const broken = r.error ? undefined : await this.d.tools[id]!.verify?.().catch(() => undefined);
      if (auto) this.setTool(id, { autoAt: this.now(), autoFailed: r.error ? true : undefined });
      if (r.error) {
        // By itself: tried again at the next check, and the card offers it once it has waited a day.
        if (!auto) bad.push({ id, error: r.error });
        continue;
      }
      if (r.kept) {
        kept = true;
        this.setTool(id, { available: false, since: undefined, needed: undefined, error: undefined, held: r.kept, newest: t?.latest });
        // You pressed Update, so you hear why nothing changed. By itself, Settings says it.
        if (!auto) this.set({ said: { id, title: `${toolName(id)} stays on ${r.version || t?.current}`, note: r.kept } });
        continue;
      }
      const version = r.version || t?.latest;
      this.setTool(id, { current: version, available: false, since: undefined, needed: undefined, quietUntil: undefined, error: undefined });
      if (broken) bad.push({ id, error: `${toolName(id)} ${version || ''} is in, but it doesn’t answer: ${broken}` });
      else done.push({ id, version, notes: t?.notes });
      if (t?.needed) needed = true;
      this.d.onUpdated?.(id, !!t?.needed);
    }
    this.set({
      run: undefined,
      failed: bad.length ? { ids: bad.map((b) => b.id), error: bad[0].error } : undefined,
      done: done.length ? { items: done, auto: auto || undefined, needed: needed || undefined } : auto ? this.state.done : undefined,
    });
    if (done.length && !auto) {
      const said = this.state.done;
      const t = setTimeout(() => this.state.done === said && this.set({ done: undefined }), this.d.doneFor ?? DONE_FOR);
      t.unref?.();
    }
    if (done.length || kept) await this.check();
  }
}
