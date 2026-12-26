/**
 * Updates of the Mac app itself. The shell does the work (src-tauri/src/update.rs: Tauri's updater, the release's
 * latest.json, a signed Surfers.app.tar.gz); this decides when, from Settings' update choice, and keeps the state
 * in the snapshot (`appUpdate`) for the update card (shared/updates.ts) and Settings, About.
 *
 * They talk in lines: we write `Update: {"op":"check"|"download"|"install"}` on stdout, the shell answers with
 * `Update: {"state":…}` on our stdin. Checks run a little after the start, then every hour and after a wake,
 * like the AI tools' (updates.ts).
 *
 *   Auto            available -> download -> ready; installed when the app quits; "Updated" once after.
 *   Ask             available -> card: Update -> download -> restart.
 *   Download first  available -> download -> ready -> card: Restart, or Later (installs on quit).
 */
import { isWin } from './platform.js';
import { appUpdateMode, compareVersions, type AppUpdateMode, type AppUpdateState } from '../shared/types.js';
import { checkDue, RETRY_AFTER, TICK } from './updates.js';
import type { Store } from './store.js';

export type ShellOp = { op: 'check' | 'download' | 'install' };
export type ShellReport = {
  state: 'none' | 'available' | 'downloading' | 'ready' | 'installing' | 'error';
  version?: string;
  current?: string;
  notes?: string;
  progress?: number;
  error?: string;
};

export class AppUpdateWatch {
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private lastTick = 0;
  /** Checks in a row that got no answer. */
  private fails = 0;
  /** The update card follows it (updates.ts). */
  onSet?: () => void;

  /**
   * send: writes one op to the shell, or null outside the Mac app (the browser version can't update itself).
   * current: the running app's version (SURFERS_APP_VERSION from the shell).
   */
  constructor(
    private store: Store,
    private send: ((op: ShellOp) => void) | null,
    current: string | undefined,
    private now: () => number = Date.now,
  ) {
    const prev = this.state;
    if (!send || !current) {
      this.store.data.appUpdate = { shell: false, dismissed: prev.dismissed, lastRun: prev.lastRun };
      return;
    }
    // Nothing from the last run is still going; what's out there gets asked again.
    const next: AppUpdateState = { shell: true, current, dismissed: prev.dismissed, lastRun: current, updated: prev.updated };
    if (prev.lastRun && compareVersions(current, prev.lastRun) > 0) next.updated = { from: prev.lastRun, to: current };
    this.store.data.appUpdate = next;
  }

  get state(): AppUpdateState {
    return this.store.data.appUpdate || {};
  }

  get mode(): AppUpdateMode {
    return appUpdateMode(this.store.data.settings, isWin);
  }

  private set(patch: Partial<AppUpdateState>) {
    this.store.data.appUpdate = { ...this.state, ...patch };
    this.onSet?.();
    this.store.changed();
  }

  start(firstDelay = 20_000) {
    if (!this.send) return;
    this.lastTick = this.now();
    this.first = setTimeout(() => this.check(), firstDelay);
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
    // No answer (a Mac that just woke has no internet yet): soon again, a few times.
    const s = this.state;
    const wait = s.state === 'error' && !s.version ? RETRY_AFTER[this.fails - 1] : undefined;
    if (due || (wait !== undefined && now - (s.checkedAt || 0) >= wait)) this.check();
  }

  /** Asks the shell whether a newer version is out. asked: Check now in Settings, so a failure shows there. */
  check(asked = false) {
    if (!this.send) return;
    const s = this.state.state;
    if (s === 'downloading' || s === 'installing') return;
    this.set({ checkedAt: this.now(), ...(s === 'ready' ? {} : { state: 'checking' }), ...(asked ? { asked: true } : {}) });
    this.send({ op: 'check' });
  }

  /** A line from the shell, after "Update: ". */
  report(r: ShellReport) {
    if (!this.send) return;
    const s = this.state;
    this.fails = r.state === 'error' ? this.fails + 1 : 0;
    if (r.state === 'none') return this.set({ state: 'none', version: undefined, notes: undefined, progress: undefined, error: undefined, asked: false, current: r.current || s.current });
    if (r.state === 'error') return this.set({ state: 'error', error: r.error, progress: undefined });
    const patch: Partial<AppUpdateState> = { state: r.state, error: undefined };
    if (r.version) patch.version = r.version;
    if (r.current) patch.current = r.current;
    if (r.notes !== undefined) patch.notes = r.notes || undefined;
    patch.progress = r.state === 'downloading' ? r.progress || 0 : undefined;
    this.set(patch);
    // Auto and Download first fetch it straight away; Ask waits for Update.
    if (r.state === 'available' && this.mode !== 'ask') this.send({ op: 'download' });
  }

  /** Update (Ask) or Restart now (Download first): downloads if it isn't yet, then restarts into it. */
  install() {
    if (!this.send) return { ok: false };
    this.set({ asked: true, ...(this.state.state === 'error' ? { state: 'available' as const, error: undefined } : {}) });
    this.send({ op: 'install' });
    return { ok: true };
  }

  /** Update all: fetches it now, so only the restart is left to click. */
  download() {
    if (this.state.state === 'available') this.send?.({ op: 'download' });
  }

  /** Later on the card: no card for this version. put: sets it as given (Undo). */
  later(version?: string, put = false) {
    const v = put ? version : version || this.state.version;
    if (v || put) this.set({ dismissed: v, asked: false });
  }

  /** Close on "Couldn't update Surfers": the next check starts afresh. */
  closeError() {
    if (this.state.state === 'error') this.set({ state: 'none', error: undefined, asked: false });
  }

  /** The "Updated" note was shown. */
  seen() {
    const u = this.state.updated;
    if (u && !u.seen) this.set({ updated: { ...u, seen: true } });
  }

  /** The update choice changed in Settings: switching away from Ask fetches an update that's waiting. */
  modeChanged() {
    if (this.state.state === 'available' && this.mode !== 'ask') this.send?.({ op: 'download' });
  }
}

/**
 * A stand-in shell for the fake engine (SURFERS_FAKE_APP_UPDATE=1, or =fail for a failing download), so the demo and
 * e2e scripts can show the dot, the card and Settings without a real release. Restart reports installing and stops.
 */
export function fakeShell(report: (r: ShellReport) => void, opts: { version?: string; fail?: boolean; stepMs?: number } = {}) {
  const version = opts.version || '9.9.0';
  const step = opts.stepMs ?? 150;
  let ready = false;
  const download = (then?: () => void) => {
    let p = 0;
    const t = setInterval(() => {
      p += 0.2;
      if (opts.fail && p > 0.5) {
        clearInterval(t);
        return report({ state: 'error', error: `Couldn't download Surfers ${version}: the connection closed.` });
      }
      if (p < 1) return report({ state: 'downloading', version, progress: p });
      clearInterval(t);
      ready = true;
      report({ state: 'ready', version });
      then?.();
    }, step);
  };
  return (op: ShellOp) => {
    setTimeout(() => {
      if (op.op === 'check') report(ready ? { state: 'ready', version } : { state: 'available', version, notes: 'Faster replies and fixes.' });
      else if (op.op === 'download') ready ? report({ state: 'ready', version }) : download();
      else if (op.op === 'install') ready ? report({ state: 'installing', version }) : download(() => report({ state: 'installing', version }));
    }, step);
  };
}
