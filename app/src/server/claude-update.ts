/**
 * Checks for a newer Claude Code in the background, so you notice without opening Settings: a little after the app
 * starts, then every 6 hours, and once more when the Mac wakes from sleep. The answer goes into the snapshot
 * (`claudeCode`), where the gear's yellow dot and card and Settings' Claude Code row all read it. Updating runs here
 * too, so both places show the same progress. Decided 2026-11-22 (decisions.md, "How the owner learns about
 * Claude Code updates").
 */
import type { ClaudeCodeState, ClaudeCodeUpdateView } from '../shared/types.js';
import type { Store } from './store.js';

export const CHECK_EVERY = 6 * 60 * 60 * 1000;
/** How often the clock is looked at. A gap much longer than this means the Mac was asleep. */
export const TICK = 60 * 1000;
const SLEPT = 5 * TICK;
/** After a wake, check only if the last check is at least this old. */
const WAKE_GAP = 30 * 60 * 1000;

/**
 * Is a check due now? `last` is when the last check ran (0: never), `lastTick` when the clock was last looked at.
 * Due every 6 hours, and after the Mac slept (the clock jumped) when the last check is half an hour old.
 */
export function checkDue(now: number, last: number, lastTick: number): boolean {
  if (!last || now - last >= CHECK_EVERY) return true;
  const woke = now - lastTick > SLEPT;
  return woke && now - last >= WAKE_GAP;
}

export interface UpdateDeps {
  /** Asks whether a newer Claude Code is out (claudeCodeUpdate); fresh skips its one-hour memory. */
  check(fresh: boolean): Promise<ClaudeCodeUpdateView>;
  /** Updates Claude Code the way it was installed (updateClaudeCode). */
  update(): Promise<{ version?: string; error?: string }>;
  /** After a check: Claude Code's version, so its model list can follow a version change. */
  onChecked?(v: ClaudeCodeUpdateView): void;
  /** After an update that worked: refresh what depends on the version (Claude's model list). */
  onUpdated?(version: string): void;
  now?: () => number;
}

export class ClaudeUpdateWatch {
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private lastTick = 0;
  private checking: Promise<ClaudeCodeUpdateView | undefined> | null = null;
  private updating: Promise<{ version?: string; error?: string }> | null = null;

  constructor(
    private store: Store,
    private d: UpdateDeps,
  ) {
    // An update can't still be running right after a start.
    if (this.state.updating) this.set({ updating: false });
  }

  private now() {
    return (this.d.now || Date.now)();
  }

  get state(): ClaudeCodeState {
    return this.store.data.claudeCode || {};
  }

  private set(patch: Partial<ClaudeCodeState>) {
    this.store.data.claudeCode = { ...this.state, ...patch };
    this.store.changed();
  }

  /** Checks a little after the start, then looks at the clock every minute for the next check or a wake. */
  start(firstDelay = 20_000) {
    this.lastTick = this.now();
    this.first = setTimeout(() => void this.check(true), firstDelay);
    this.first.unref?.();
    this.timer = setInterval(() => this.tick(), TICK);
    this.timer.unref?.();
  }

  stop() {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  /** One look at the clock. Public for tests. */
  tick() {
    const now = this.now();
    const due = checkDue(now, this.state.checkedAt || 0, this.lastTick);
    this.lastTick = now;
    if (due) void this.check(true);
  }

  /** Asks again (one at a time) and keeps the answer. A failed check keeps what the last good one said. */
  check(fresh = false): Promise<ClaudeCodeUpdateView | undefined> {
    if (this.checking) return this.checking;
    this.checking = this.d
      .check(fresh)
      .then((v) => {
        const keep = v.error && !v.latest && this.state.update?.latest;
        this.set({ update: keep ? { ...this.state.update!, current: v.current || this.state.update!.current } : v, checkedAt: this.now() });
        this.d.onChecked?.(v);
        return v;
      })
      .catch(() => undefined)
      .finally(() => (this.checking = null));
    return this.checking;
  }

  /** Later: no dot until a version newer than this one is out. */
  dismiss(version?: string) {
    const v = version || this.state.update?.latest;
    if (v) this.set({ dismissed: v });
  }

  /** Runs the update (one at a time), then checks again. The result stays in the state for the card and Settings. */
  update(): Promise<{ version?: string; error?: string }> {
    if (this.updating) return this.updating;
    this.set({ updating: true });
    this.updating = this.d
      .update()
      .catch((e): { version?: string; error?: string } => ({ error: (e as Error).message || "The update didn't finish." }))
      .then(async (r) => {
        if (!r.error) {
          const u = this.state.update;
          // Shown at once; the fresh check below confirms it.
          if (u) this.set({ update: { ...u, current: r.version || u.latest, available: false } });
          this.d.onUpdated?.(r.version || '');
        }
        this.set({ updating: false, result: { at: this.now(), ...(r.error ? { error: r.error } : { version: r.version || this.state.update?.current }) } });
        if (!r.error) await this.check(true);
        return r;
      })
      .finally(() => (this.updating = null));
    return this.updating;
  }
}
