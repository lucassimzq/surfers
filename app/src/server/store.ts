import fs from 'node:fs';
import { renameOver } from './platform.js';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Message, Snapshot } from '../shared/types.js';
import { giveFaces } from '../shared/avatars.js';
import { markOldProgress } from '../shared/progress.js';
import { markOldQuiet } from '../shared/bot-threads.js';
import { pickDataDir } from './data-move.js';

/** Where the app keeps its state, worktrees and (off macOS) secrets: the Surfers folder (data-move.ts moves the old one). */
export function defaultDataDir(): string {
  if (process.env.SURFERS_DATA_DIR) return path.resolve(process.env.SURFERS_DATA_DIR);
  return pickDataDir();
}

export function newId(prefix: string): string {
  return prefix + '_' + crypto.randomBytes(6).toString('hex');
}

/** The most changed file names kept per task copy (Worktree.changed); the rest is a count. */
export const CHANGED_MAX = 300;

/** Keeps the first CHANGED_MAX names of a copy's changed files (overlaps use the whole list, kept in memory). */
export function capChanged(w: { changed?: string[] }, names = w.changed): void {
  if (!names) return;
  w.changed = names.slice(0, CHANGED_MAX);
}

/**
 * Which items a change touched, by collection (projects, tasks, messages…): a hint for the phone's delta
 * (state-delta.ts), so it re-reads only those. Give one only when every change since the last changed() is in it.
 */
export type DirtyHint = Partial<Record<string, string[]>>;
/** What changed since the delta last looked: everything (a change without a hint), or these ids per collection. */
export type Dirty = 'all' | Map<string, Set<string>>;
/** Past this many hinted ids the delta just looks at everything (nobody asked for a while). */
const DIRTY_MAX = 2000;

const EMPTY: Snapshot = { projects: [], tasks: [], messages: [], prs: [], notes: [] };

/**
 * One JSON file, written atomically. Plenty for one person on one Mac; swap for SQLite
 * if it ever gets slow (docs/architecture.md leaves the store open).
 */
export class Store {
  data: Snapshot;
  /** Monotonic revision bumped on every `changed()` call, for incremental phone sync (`/api/state/delta`). */
  seq = 1;
  private file: string;
  private timer: NodeJS.Timeout | null = null;
  private listeners = new Set<() => void>();

  constructor(public dir: string) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = path.join(dir, 'state.json');
    this.data = structuredClone(EMPTY);
    if (fs.existsSync(this.file)) {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<Snapshot>;
      this.data = { ...structuredClone(EMPTY), ...raw };
    }
    // Nothing is running right after a start. Work that was running when the app quit or crashed
    // was cut off: remember which, so the orchestrator can say so and offer Continue (recoverCut).
    this.cutOff = {
      leads: this.data.projects.filter((p) => p.leadBusy).map((p) => p.id),
      tasks: this.data.tasks.filter((t) => t.busy).map((t) => t.id),
    };
    for (const p of this.data.projects) {
      p.leadBusy = false;
      delete p.leadHealth;
    }
    for (const t of this.data.tasks) {
      t.busy = false;
      delete t.liveHealth;
      delete t.appStep;
    }
    for (const r of this.data.prs) delete r.checking;
    delete this.data.jobs;
    delete this.data.daemon;
    // Results (saved lists and items) were replaced by Apps; old lists, items and "Saved 10 to Jobs" cards go.
    const old = this.data as Snapshot & { lists?: unknown; items?: unknown };
    delete old.lists;
    delete old.items;
    this.data.messages = this.data.messages.filter((m) => (m.role as string) !== 'saved');
    // Unread badges start from now for chats and tasks made before they existed.
    const now = Date.now();
    for (const p of this.data.projects) p.seenAt ??= now;
    // Projects made before the Surfers faces (an old open-bot-avatar shape, a Mochi or nothing) get the least used
    // face, saved so the Mac and the phone show the same one. The old colour and Mochi fields go.
    giveFaces(this.data.projects);
    for (const p of this.data.projects as (Snapshot['projects'][number] & { mochi?: unknown; mochiTint?: unknown; avatarColor?: unknown })[]) {
      delete p.mochi;
      delete p.mochiTint;
      delete p.avatarColor;
    }
    for (const t of this.data.tasks) t.seenAt ??= now;
    // Commands used to start on Auto (or Safe ones, in older projects). Run everything is the default now; Ask every time stays.
    const done = this.data.migrated || [];
    if (!done.includes('commands-all')) {
      for (const p of this.data.projects) if (p.commands !== 'ask') delete p.commands;
      this.data.migrated = [...done, 'commands-all'];
    }
    // Progress notes (shared/progress.ts) were plain replies before the flag: old chats fold them too, once.
    if (!(this.data.migrated || []).includes('progress-notes')) {
      markOldProgress(this.data.messages);
      this.data.migrated = [...(this.data.migrated || []), 'progress-notes'];
    }
    // Lead turns that only started tasks under your message go quiet (shared/bot-threads.ts): old chats too, once.
    if (!(this.data.migrated || []).includes('quiet-turns')) {
      markOldQuiet(this.data.messages, this.data.tasks);
      this.data.migrated = [...(this.data.migrated || []), 'quiet-turns'];
    }
    // Resolved tasks drop the history nobody is shown: their step list (every step is in their runs) and file lists
    // past CHANGED_MAX. Once; running it again would change nothing.
    if (!(this.data.migrated || []).includes('trim-resolved')) {
      trimResolved(this.data);
      this.data.migrated = [...(this.data.migrated || []), 'trim-resolved'];
    }
    // Task notes used to wait for Keep. They're kept by themselves now: ones still waiting become kept, marked New.
    for (const n of this.data.notes) if (n.status === 'new') Object.assign(n, { status: 'kept', unseen: true });
    for (const m of this.data.messages) {
      if (!m.run?.live) continue;
      // It ended when the app last heard from it, not now: the time the app was closed doesn't count.
      const last = lastHeard(m, this.data.messages);
      m.run.live = false;
      m.run.cut = 'closed';
      m.run.endedAt = last;
      for (const ph of m.run.phases) {
        if (ph.state !== 'live') continue;
        ph.state = 'done';
        ph.endedAt ??= last;
      }
    }
  }

  /** What was running when the app last quit, found at start. */
  readonly cutOff: { leads: string[]; tasks: string[] };

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * How long after a change the file is saved, at most. Every save serializes and writes the whole file (tens of ms
   * and heavy V8 GC at 9+ MB), so streaming updates coalesce into at most one write every 5 seconds while agents work.
   * Your own messages and shutdown don't wait (saveNow / close).
   */
  saveEvery = 5000;

  /** What changed since each reader (the phone's delta, the window's) last looked; a new reader starts at "all". */
  private dirtyBy = new Map<string, { all: boolean; ids: Map<string, Set<string>>; count: number }>();

  /**
   * Call after every mutation. Saves within saveEvery and tells listeners now. `hint`: the only items changed
   * since the last call (DirtyHint); without one, anything may have changed.
   */
  changed(hint?: DirtyHint): void {
    this.seq += 1;
    for (const d of this.dirtyBy.values()) {
      if (!hint) d.all = true;
      if (d.all) continue;
      for (const [key, ids] of Object.entries(hint!)) {
        let set = d.ids.get(key);
        if (!set) d.ids.set(key, (set = new Set()));
        for (const id of ids || []) set.add(id);
        d.count += ids?.length || 0;
      }
      if (d.count > DIRTY_MAX) d.all = true;
    }
    for (const fn of this.listeners) fn();
    if (this.closed) return;
    this.dirty = true;
    this.arm();
  }

  private arm() {
    if (this.timer || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flushAsync();
    }, this.saveEvery);
  }

  /**
   * Saves now, synchronously, for what must survive a crash a moment later (a message you typed). A background save
   * under way then drops its older copy instead of putting it in place (see syncs).
   */
  saveNow(): void {
    if (this.closed) return;
    this.dirty = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    try {
      this.flush();
    } catch {
      this.dirty = true;
      this.arm();
    }
  }

  /**
   * What changed since `reader` last called, and starts counting again for it (state-delta.ts: 'phone' for the
   * phone's delta, 'window' for the Mac window's). Each reader counts on its own.
   */
  takeDirty(reader = 'phone'): Dirty {
    const d = this.dirtyBy.get(reader);
    this.dirtyBy.set(reader, { all: false, ids: new Map(), count: 0 });
    return !d || d.all ? 'all' : d.ids;
  }

  /** Saves now and stops saving later changes. */
  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.flush();
    this.closed = true;
  }

  private closed = false;
  private dirty = false;
  private writing = false;
  /** Synchronous saves so far: a background save that sees this change while writing has an older copy. */
  private syncs = 0;

  /** Background save: serializes and writes asynchronously with a single in-flight lock. */
  private async flushAsync(): Promise<void> {
    if (this.closed || this.writing || !this.dirty) return;
    this.writing = true;
    const tmp = this.file + '.tmp';
    try {
      this.dirty = false;
      const syncs = this.syncs;
      const json = JSON.stringify(this.data);
      await fs.promises.writeFile(tmp, json, { mode: 0o600 });
      // Closed, or saved synchronously meanwhile (newer than this copy): leave the file as it is.
      if (this.closed || this.syncs !== syncs) {
        await fs.promises.unlink(tmp).catch(() => undefined);
        return;
      }
      // Synchronous, so no saveNow can come between the check above and this.
      renameOver(tmp, this.file);
    } catch {
      // If an async write failed while open, keep dirty so the next save retries.
      if (!this.closed) this.dirty = true;
    } finally {
      this.writing = false;
      // Changes made while writing: saved with the next round.
      if (this.dirty && !this.closed) this.arm();
    }
  }

  /** Synchronous atomic save (used on shutdown and in tests). */
  flush(): void {
    if (this.closed) return;
    this.dirty = false;
    this.syncs++;
    const tmp = this.file + '.sync.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameOver(tmp, this.file);
  }

  project(id: string) {
    const p = this.data.projects.find((x) => x.id === id);
    if (!p) throw new HttpError(404, 'No such project');
    return p;
  }

  task(id: string) {
    const t = this.data.tasks.find((x) => x.id === id);
    if (!t) throw new HttpError(404, 'No such task');
    return t;
  }
}

/** For resolved tasks with runs: no step list (the runs have every step), and file lists capped at CHANGED_MAX. */
export function trimResolved(data: Snapshot): void {
  const withRuns = new Set<string>();
  for (const m of data.messages) if (m.role === 'run' && m.taskId) withRuns.add(m.taskId);
  for (const t of data.tasks) {
    if (t.status !== 'done') continue;
    if (withRuns.has(t.id) && t.steps?.length) t.steps = [];
    for (const w of t.worktrees || []) if (w.changed && w.changed.length > CHANGED_MAX) capChanged(w);
  }
}

/** The last time a run's turn showed any sign of life: a phase starting or ending, or a message in the same chat. */
function lastHeard(run: Message, all: Message[]): number {
  const r = run.run!;
  let last = r.startedAt;
  for (const ph of r.phases) last = Math.max(last, ph.startedAt || 0, ph.endedAt || 0);
  for (const m of all) {
    if (m.projectId === run.projectId && (m.taskId || '') === (run.taskId || '') && m.role !== 'run' && m.at >= r.startedAt) last = Math.max(last, m.at);
  }
  return last;
}

export class HttpError extends Error {
  /** extra: more fields for the reply, next to error, like what a 409 is about so the window can offer a way through. */
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}
