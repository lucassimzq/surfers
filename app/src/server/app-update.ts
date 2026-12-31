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
 *   Download first  available -> download -> ready -> card: Restart now, or Later (installs on quit).
 *
 * Settings has Restart now in all three once it's downloaded. On a Mac the server and its agents live through the
 * restart (daemon.ts). Where they don't (Windows), Restart now with work going on asks first (hold), and what is cut
 * off anyway picks up by itself after (cut, a restart intent).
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
  /** The app has just opened. With an error: its last update didn't go in. */
  opened?: boolean;
};

/** What a restart does to the work going on. */
export interface RestartFacts {
  /** The server stops with the window, and its agents with it. */
  stops: boolean;
  jobs: () => number;
  /** Called right before a restart that stops them: notes what to pick up again. */
  cut?: () => void;
}
/** The work has to be over this long before a restart that waited for it: one turn can follow another at once. */
const OVER_FOR = 1500;
/** A restart nobody heard back from. Putting an app in can wait for a password, so not soon. */
const RESTART_LOST = 5 * 60 * 1000;

const NO_HOLD = { hold: undefined, jobs: undefined };

export class AppUpdateWatch {
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private lastTick = 0;
  /** Checks in a row that got no answer. */
  private fails = 0;
  /** Update pressed before it was downloaded: restart when it is. */
  private wanted = false;
  private restartedAt = 0;
  private over: NodeJS.Timeout | null = null;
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
    private facts: RestartFacts = { stops: false, jobs: () => 0 },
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
    if (this.over) clearTimeout(this.over);
  }

  /** One look at the clock. Public for tests. */
  tick() {
    const now = this.now();
    const due = checkDue(now, this.state.checkedAt || 0, this.lastTick);
    this.lastTick = now;
    // No answer (a Mac that just woke has no internet yet): soon again, a few times.
    const s = this.state;
    if (s.state === 'installing' && now - this.restartedAt > RESTART_LOST) return this.set({ state: 'error', error: 'The restart didn’t finish.' });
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
    // An answer to an earlier check doesn't take the restart back.
    if (s.state === 'installing' && !r.opened && r.state !== 'error' && r.state !== 'installing') return;
    this.fails = r.state === 'error' ? this.fails + 1 : 0;
    if (r.state === 'none') {
      this.wanted = false;
      this.set({ state: 'none', version: undefined, notes: undefined, progress: undefined, error: undefined, asked: false, current: r.current || s.current, ...NO_HOLD });
      if (r.opened) this.soon();
      return;
    }
    if (r.state === 'error') {
      this.wanted = false;
      return this.set({ state: 'error', error: r.error, progress: undefined, ...NO_HOLD, ...(r.opened ? { asked: true, version: r.version, current: r.current || s.current } : {}) });
    }
    const patch: Partial<AppUpdateState> = { state: r.state, error: undefined, ...(r.state === 'ready' ? {} : NO_HOLD) };
    if (r.version) patch.version = r.version;
    if (r.current) patch.current = r.current;
    if (r.notes !== undefined) patch.notes = r.notes || undefined;
    patch.progress = r.state === 'downloading' ? r.progress || 0 : undefined;
    this.set(patch);
    // Auto and Download first fetch it straight away; Ask waits for Update.
    if (r.state === 'available' && this.mode !== 'ask') this.send({ op: 'download' });
    if (r.state === 'ready' && this.wanted) this.restart();
  }

  /**
   * Update (Ask), Restart now or Try again: downloads if it isn't yet, then restarts into it. Pressed again on the
   * question (hold) it means "when they finish"; anyway: Restart anyway. A press too many does nothing.
   */
  install(anyway = false) {
    if (!this.send) return { ok: false };
    const s = this.state;
    if (s.state === 'installing') return { ok: true };
    if (s.hold && !anyway) {
      if (s.hold === 'ask') this.set({ hold: 'wait' });
      this.worked();
      return { ok: true };
    }
    this.set({ asked: true, ...(s.state === 'error' ? { state: 'available' as const, error: undefined } : {}) });
    if (s.state === 'ready') this.restart(anyway);
    else {
      this.wanted = true;
      this.send({ op: 'download' });
    }
    return { ok: true };
  }

  /** Cancel, on the question or while it waits. */
  cancel() {
    if (this.state.hold) this.set(NO_HOLD);
  }

  private restart(anyway = false) {
    this.wanted = false;
    const n = this.facts.stops ? this.facts.jobs() : 0;
    if (n && !anyway) return this.set({ hold: 'ask', jobs: n });
    if (this.facts.stops) this.facts.cut?.();
    this.restartedAt = this.now();
    this.set({ state: 'installing', ...NO_HOLD });
    this.send?.({ op: 'install' });
  }

  /** Something changed in the app: is the work a restart waits for done? */
  worked() {
    const s = this.state;
    if (!s.hold) return;
    const n = this.facts.jobs();
    if (n) return n === s.jobs ? undefined : this.set({ jobs: n });
    if (s.hold === 'ask') return this.set(NO_HOLD);
    if (this.over) return;
    this.over = setTimeout(() => {
      this.over = null;
      if (this.state.hold === 'wait' && !this.facts.jobs()) this.restart();
    }, OVER_FOR);
    this.over.unref?.();
  }

  /** A restart waits for the work to end: nothing new starts by itself meanwhile. */
  get waiting() {
    return this.state.hold === 'wait';
  }

  /** The app opened onto a server that was already running: a look at what's out, once it has settled. */
  private soon() {
    if (this.first) clearTimeout(this.first);
    this.first = setTimeout(() => this.check(), 5000);
    this.first.unref?.();
  }

  /** Update all: fetches it now, so only the restart is left to click. */
  download() {
    if (this.state.state === 'available') this.send?.({ op: 'download' });
  }

  /** Later on the card: no card for this version. put: sets it as given (Undo). */
  later(version?: string, put = false) {
    const v = put ? version : version || this.state.version;
    this.wanted = false;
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
 * A stand-in shell for the fake engine (SURFERS_FAKE_APP_UPDATE=1, =fail for a failing download, =fail-install for a
 * first install that fails), so the demo and e2e scripts can show the card and Settings without a real release.
 * Restart reports installing and stops.
 */
export function fakeShell(report: (r: ShellReport) => void, opts: { version?: string; fail?: boolean; failInstall?: boolean; stepMs?: number } = {}) {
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
      else if (op.op === 'install' && opts.failInstall) {
        opts.failInstall = ready = false;
        setTimeout(() => report({ state: 'error', error: 'It couldn’t be put in: there is no room on the disk.' }), step * 5);
      } else if (op.op === 'install') ready ? report({ state: 'installing', version }) : download(() => report({ state: 'installing', version }));
    }, step);
  };
}
