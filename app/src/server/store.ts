import fs from 'node:fs';
import { renameOver } from './platform.js';
import path from 'node:path';
import crypto from 'node:crypto';
import type { BackgroundJob, Message, Snapshot } from '../shared/types.js';
import { giveFaces } from '../shared/avatars.js';
import { taskUnread } from '../shared/unread.js';
import { fillReplied } from '../shared/task-sections.js';
import { markOldProgress } from '../shared/progress.js';
import { markOldQuiet } from '../shared/bot-threads.js';
import { markOldReports } from '../shared/app-sent.js';
import { pickDataDir } from './data-move.js';
import { devDataDir, isDev } from './channel.js';
import { takeMemoryLines } from './memory-log.js';
import { archiveColdTasks, compactOldRuns, deleteTaskArchive, fileOlderNotes, pruneDoneTasks, restoreArchivedTask } from './state-compact.js';

/** Where the app keeps its state, worktrees and (off macOS) secrets: the Surfers folder (data-move.ts moves the old one), or Surfers Dev's own (channel.ts). */
export function defaultDataDir(): string {
  if (process.env.SURFERS_DATA_DIR) return path.resolve(process.env.SURFERS_DATA_DIR);
  return isDev() ? devDataDir() : pickDataDir();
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
/**
 * What changed since the delta last looked: everything (a reader's first look), or these ids per collection. With
 * `rest`, a change came without a hint, so other items may have changed too: the delta looks at the likely ones (the
 * newest and the ones that changed lately) and the store's own pass over the rest (sweep) tells it about any other.
 */
export type Dirty = 'all' | DirtyIds;
export type DirtyIds = Map<string, Set<string>> & { rest?: boolean };
/** Past this many hinted ids the delta just looks at everything (nobody asked for a while). */
const DIRTY_MAX = 2000;
/** Lists this short are always looked at whole (state-delta.ts) and never swept: they cost nothing. */
export const COLD_MIN = 400;
/** The newest items of a long list, looked at on every change without a hint. */
export const HOT_TAIL = 300;
/** How long after a change without a hint the pass over everything else starts, and the most one slice of it takes. */
const SWEEP_AFTER = 1500;
/**
 * The pass and the background save both cost time with the size of the history, so each waits at least this many
 * times what it last cost before it runs again: a few percent of one core at any size, instead of all of it at
 * 100,000 messages. (At the sizes people have today both still run as often as before.)
 */
const REST_TIMES = 25;
const SWEEP_SLICE_MS = 4;
/** How many items the background save turns into text between two breaths. */
const SAVE_CHUNK = 1000;

/** A small number that changes when the text does (FNV-1a with the length mixed in). */
function hashOf(text: string): number {
  let h = 0x811c9dc5 ^ text.length;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const breath = () => new Promise<void>((r) => setImmediate(r));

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
    this.readUrgent();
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
    this.lostJobs = (this.data.jobs || []).filter((j) => j.status === 'running');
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
    // Background job reports used to be saved as your own messages: old chats show them as the app's too, once.
    if (!(this.data.migrated || []).includes('job-reports')) {
      markOldReports(this.data.messages);
      this.data.migrated = [...(this.data.migrated || []), 'job-reports'];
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
    // Jobs count every reply you haven't seen now (taskNew). Opening a job used to be noted only when it was Ready, so an
    // old one would come up with a number for replies you read long ago: they start from now, or from its Ready mark.
    if (!(this.data.migrated || []).includes('job-counts')) {
      for (const t of this.data.tasks) t.seenAt = taskUnread(t) ? Math.max(t.seenAt!, t.readyAt! - 1) : now;
      this.data.migrated = [...(this.data.migrated || []), 'job-counts'];
    }
    // The task list says when each task last replied (shared/task-sections.ts): old tasks take it from their messages, once.
    if (!(this.data.migrated || []).includes('replied-at')) {
      fillReplied(this.data.tasks, this.data.messages);
      this.data.migrated = [...(this.data.migrated || []), 'replied-at'];
    }
    // Projects with large pre-library unsorted note piles (>10) move them into an indexed older-notes.md file once
    // so every turn stops paying thousands of tokens for them inline.
    if (!(this.data.migrated || []).includes('file-older-notes')) {
      fileOlderNotes(this.data);
      this.data.migrated = [...(this.data.migrated || []), 'file-older-notes'];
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
    if (this.tidy()) {
      this.dirty = true;
      this.arm();
    }
  }

  /**
   * Keeps hot state.json small: compact >7d finished run logs, prune stale Done worktree lists, and archive >14d Done task
   * chats. At start, and once a day while the server runs (Orchestrator.tidyDaily). True when anything went.
   */
  tidy(): boolean {
    return compactOldRuns(this.data) + pruneDoneTasks(this.data) + archiveColdTasks(this.dir, this.data) > 0;
  }

  /** What was running when the app last quit, found at start. */
  readonly cutOff: { leads: string[]; tasks: string[] };
  /** Background jobs that ran when the app quit or crashed: they ended with it, without a result. */
  readonly lostJobs: BackgroundJob[];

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
  private dirtyBy = new Map<string, { all: boolean; rest: boolean; ids: Map<string, Set<string>>; count: number }>();

  /**
   * Call after every mutation. Saves within saveEvery and tells listeners now. `hint`: the only items changed
   * since the last call (DirtyHint); without one, anything may have changed.
   */
  changed(hint?: DirtyHint): void {
    this.seq += 1;
    this.note(hint);
    if (hint) {
      // The sweep doesn't report these again: their readers already know.
      for (const [key, ids] of Object.entries(hint)) {
        let set = this.hintedSince.get(key);
        if (!set) this.hintedSince.set(key, (set = new Set()));
        for (const id of ids || []) set.add(id);
      }
    } else this.wantSweep();
    for (const fn of this.listeners) fn();
    if (this.closed) return;
    this.dirty = true;
    this.arm();
  }

  /** Tells every reader what changed (see changed). */
  private note(hint?: DirtyHint): void {
    for (const d of this.dirtyBy.values()) {
      if (d.all) continue;
      if (!hint) {
        d.rest = true;
        continue;
      }
      for (const [key, ids] of Object.entries(hint)) {
        let set = d.ids.get(key);
        if (!set) d.ids.set(key, (set = new Set()));
        for (const id of ids || []) set.add(id);
        d.count += ids?.length || 0;
      }
      if (d.count > DIRTY_MAX) d.all = true;
    }
  }

  // ---------- the pass over everything (sweep) ----------
  //
  // Most changes say what they touched (a hint). The rest could have touched anything, and looking at everything
  // costs time with the size of the history (150 ms at 100,000 messages), on the thread that serves the window. So a
  // reader looks at the likely items at once (state-delta.ts), and this pass goes over every long list a little later,
  // a few milliseconds at a time, and tells the readers about any other item it finds changed.

  /** Per long list: a number for each item's text as this pass last saw it. */
  private hashes = new Map<string, Map<string, number>>();
  /** Items hinted since the pass last started. */
  private hintedSince = new Map<string, Set<string>>();
  private sweepTimer: NodeJS.Timeout | null = null;
  private sweeping = false;
  private sweepAgain = false;
  /** Milliseconds of work the last pass took (not counting its breaths). */
  private sweepCost = 0;

  private wantSweep(): void {
    if (this.closed) return;
    if (this.sweeping) return void (this.sweepAgain = true);
    if (this.sweepTimer) return;
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      void this.sweep();
    }, Math.max(SWEEP_AFTER, this.sweepCost * REST_TIMES));
    this.sweepTimer.unref();
  }

  /** Goes over every long list now. Resolves when done; tests wait on it. */
  async sweep(): Promise<void> {
    if (this.sweeping || this.closed) return;
    this.sweeping = true;
    this.sweepAgain = false;
    const hinted = this.hintedSince;
    this.hintedSince = new Map();
    const found: DirtyHint = {};
    // Found among the newest items only: readers looked there already, so they are told without a new "changed".
    let old = false;
    let cost = 0;
    try {
      let t = performance.now();
      for (const [key, value] of Object.entries(this.data)) {
        if (!Array.isArray(value) || value.length <= COLD_MIN) {
          this.hashes.delete(key);
          continue;
        }
        const list = value.slice() as { id?: unknown }[];
        let seen = this.hashes.get(key);
        const first = !seen;
        if (!seen) this.hashes.set(key, (seen = new Map()));
        const next = new Map<string, number>();
        const known = hinted.get(key);
        for (let i = 0; i < list.length; i++) {
          if ((i & 63) === 0 && performance.now() - t > SWEEP_SLICE_MS) {
            cost += performance.now() - t;
            await breath();
            if (this.closed) return;
            t = performance.now();
          }
          const item = list[i];
          if (!item || typeof item.id !== 'string') continue;
          const h = hashOf(JSON.stringify(item));
          const was = seen.get(item.id);
          next.set(item.id, h);
          // New items are seen by every reader anyway (a list's ids are always compared); hinted ones too.
          if (first || was === undefined || was === h || known?.has(item.id)) continue;
          (found[key] ||= []).push(item.id);
          if (i < list.length - HOT_TAIL) old = true;
        }
        this.hashes.set(key, next);
      }
      this.sweepCost = cost + performance.now() - t;
    } finally {
      this.sweeping = false;
    }
    if (this.closed) return;
    if (Object.keys(found).length) {
      // A reader that was away (a phone) may not have had these among its newest when it comes back: it is told.
      this.note(found);
      if (old) {
        this.seq += 1;
        for (const fn of this.listeners) fn();
      }
    }
    if (this.sweepAgain) this.wantSweep();
  }

  private arm() {
    if (this.timer || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flushAsync();
    }, Math.max(this.saveEvery, this.saveCost * REST_TIMES));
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
   * Keeps one new item on disk at once, for what must survive a crash a moment later (a message you typed, one you
   * queued): a line added to a small file beside the state, read back at the next start if the state file doesn't
   * have the item. The state file itself is saved in the background as usual. Writing the whole state here instead
   * (saveNow) stops the server for as long as the history is big: 100 ms at 100,000 messages, on every message sent.
   */
  keepNow(list: 'messages' | 'queued', item: { id: string }): void {
    if (this.closed) return;
    try {
      fs.appendFileSync(this.urgentFile, JSON.stringify({ list, item }) + '\n', { mode: 0o600 });
      this.urgent++;
      this.dirty = true;
      this.arm();
    } catch {
      this.saveNow();
    }
  }

  /** Lines in the urgent file (keepNow) that no saved state file has yet. */
  private urgent = 0;
  private get urgentFile() {
    return this.file + '.urgent';
  }

  /** A state file was saved that has the first `n` urgent lines in it: they go. */
  private trimUrgent(n: number): void {
    if (!n) return;
    try {
      if (n >= this.urgent) fs.rmSync(this.urgentFile, { force: true });
      else fs.writeFileSync(this.urgentFile, fs.readFileSync(this.urgentFile, 'utf8').split('\n').filter(Boolean).slice(n).map((l) => l + '\n').join(''), { mode: 0o600 });
      this.urgent = Math.max(0, this.urgent - n);
    } catch {
      /* the lines stay: read again at the next start, where items the state file has are passed over */
    }
  }

  /** At start: items kept at once (keepNow) that the state file was not saved with since. */
  private readUrgent(): void {
    let lines: string[];
    try {
      lines = fs.readFileSync(this.urgentFile, 'utf8').split('\n').filter(Boolean);
    } catch {
      return;
    }
    this.urgent = lines.length;
    const have = { messages: new Set(this.data.messages.map((m) => m.id)), queued: new Set((this.data.queued || []).map((q) => q.id)) };
    for (const line of lines) {
      try {
        const { list, item } = JSON.parse(line) as { list: 'messages' | 'queued'; item: { id: string } };
        if (!item || typeof item.id !== 'string' || !have[list] || have[list].has(item.id)) continue;
        have[list].add(item.id);
        if (list === 'messages') this.data.messages.push(item as Snapshot['messages'][number]);
        else (this.data.queued ||= []).push(item as NonNullable<Snapshot['queued']>[number]);
      } catch {
        /* a line cut short by the crash */
      }
    }
  }

  /**
   * What changed since `reader` last called, and starts counting again for it (state-delta.ts: 'phone' for the
   * phone's delta, 'window' for the Mac window's). Each reader counts on its own.
   */
  takeDirty(reader = 'phone'): Dirty {
    const d = this.dirtyBy.get(reader);
    this.dirtyBy.set(reader, { all: false, rest: false, ids: new Map(), count: 0 });
    // A reader's first look: the pass sees everything once soon after, so it can tell what changes from here on.
    if (!d && !this.hashes.size) this.wantSweep();
    if (!d || d.all) return 'all';
    const ids: DirtyIds = d.ids;
    if (d.rest) ids.rest = true;
    return ids;
  }

  /** Saves now and stops saving later changes. */
  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.sweepTimer) clearTimeout(this.sweepTimer);
    this.sweepTimer = null;
    this.flush();
    this.closed = true;
  }

  private closed = false;
  /** Milliseconds of work the last background save took (not counting its breaths or the disk). */
  private saveCost = 0;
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
      const urgent = this.urgent;
      const bytes = await this.bytes(() => this.closed || this.syncs !== syncs);
      if (bytes) await fs.promises.writeFile(tmp, bytes, { mode: 0o600 });
      // Closed, or saved synchronously meanwhile (newer than this copy): leave the file as it is.
      if (!bytes || this.closed || this.syncs !== syncs) {
        await fs.promises.unlink(tmp).catch(() => undefined);
        return;
      }
      // Synchronous, so no saveNow can come between the check above and this.
      renameOver(tmp, this.file);
      this.trimUrgent(urgent);
    } catch {
      // If an async write failed while open, keep dirty so the next save retries.
      if (!this.closed) this.dirty = true;
    } finally {
      this.writing = false;
      // Changes made while writing: saved with the next round.
      if (this.dirty && !this.closed) this.arm();
    }
  }

  /**
   * The state as the bytes of its file, made a part at a time with a breath between parts, so a big history never
   * stops the server while it is saved (turning 45 MB into text in one go takes 100 ms). Long lists first, each as it
   * is when its turn comes; then everything else, as it is at the end. Null when `stop` says to give up.
   */
  private async bytes(stop: () => boolean): Promise<Buffer | null> {
    const parts: Buffer[] = [];
    const long: string[] = [];
    let cost = 0;
    let t = performance.now();
    for (const [key, value] of Object.entries(this.data)) if (Array.isArray(value) && value.length > SAVE_CHUNK) long.push(key);
    parts.push(Buffer.from('{'));
    for (const key of long) {
      const list = ((this.data as unknown as Record<string, unknown[]>)[key] || []).slice();
      parts.push(Buffer.from(JSON.stringify(key) + ':['));
      for (let i = 0; i < list.length; i += SAVE_CHUNK) {
        const text = list.slice(i, i + SAVE_CHUNK).map((x) => JSON.stringify(x) ?? 'null').join(',');
        parts.push(Buffer.from((i ? ',' : '') + text));
        cost += performance.now() - t;
        await breath();
        if (stop()) return null;
        t = performance.now();
      }
      parts.push(Buffer.from('],'));
    }
    const rest: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(this.data)) if (!long.includes(key)) rest[key] = value;
    const text = JSON.stringify(rest);
    // No other parts at all: the lists' last comma goes.
    if (text === '{}' && parts.length > 1) parts[parts.length - 1] = Buffer.from(']');
    parts.push(Buffer.from(text.slice(1)));
    const out = Buffer.concat(parts);
    this.saveCost = cost + performance.now() - t;
    return out;
  }

  /** Synchronous atomic save (used on shutdown and in tests). */
  flush(): void {
    if (this.closed) return;
    this.dirty = false;
    this.syncs++;
    const urgent = this.urgent;
    const tmp = this.file + '.sync.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameOver(tmp, this.file);
    this.trimUrgent(urgent);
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

  /** Restores a cold archived task's messages back into hot state on demand (when opened or messaged). */
  restoreArchived(taskId: string): boolean {
    const restored = restoreArchivedTask(this.dir, this.data, taskId);
    if (restored) this.changed();
    return restored;
  }

  /** Takes the memory lines older chats still hold out of them (memory-log.ts). `touched`: something went. */
  takeMemoryLines(): { lines: Snapshot['messages']; touched: boolean } {
    const { kept, lines } = takeMemoryLines(this.data.messages);
    const touched = kept !== this.data.messages;
    this.data.messages = kept;
    return { lines, touched };
  }

  /** Deletes an archived task's disk file when the task is removed. */
  deleteArchive(taskId: string): void {
    deleteTaskArchive(this.dir, taskId);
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
