import fs from 'node:fs';
import { renameOver } from './platform.js';
import type { Snapshot } from '../shared/types.js';
import { COLD_MIN, type Dirty, HOT_TAIL, newId } from './store.js';

/** Collections on Snapshot that are arrays of objects with an `id: string` field, sent to the phone. */
export const DELTA_COLLECTIONS = [
  'projects',
  'tasks',
  'messages',
  'prs',
  'notes',
  'mcpServers',
  'workflows',
  'queued',
  'jobs',
  'groups',
  'threads',
] as const;

export type DeltaCollectionKey = (typeof DELTA_COLLECTIONS)[number];

export interface CollectionDelta<T = unknown> {
  upsert?: T[];
  remove?: string[];
  /** Existing IDs moved to the end after applying remove + upsert (e.g. a live run staying last in messages). */
  moveToEnd?: string[];
  /** Full ID order when items were reordered in a way other than simple appends/removals/moveToEnd. */
  order?: string[];
}

export interface StateDeltaResponse {
  full: boolean;
  cursor: string;
  /** Window only: `state` is a first, small copy (recentState); the window asks again for everything. */
  partial?: boolean;
  unchanged?: boolean;
  state?: Snapshot;
  collections?: Partial<Record<DeltaCollectionKey, CollectionDelta>>;
  settings?: Snapshot['settings'] | null;
  usage?: Snapshot['usage'] | null;
  sideOrder?: string[] | null;
  updateCard?: Snapshot['updateCard'] | null;
  /** Window only (TrackerOptions.window): every other top-level part that changed, null when it is gone. */
  values?: Record<string, unknown>;
  /** Window only: how many items each list has now, so the window can tell when its copy went wrong. */
  sizes?: Record<string, number>;
}

/**
 * The state with each chat cut to its newest `keep` messages, for a window's first paint (/api/state/window?recent=).
 * A chat is a lead's or bot's own, one task's, or one group thread's.
 */
export function recentState(data: Snapshot, keep: number): Snapshot {
  const left = new Map<string, number>();
  const kept: Snapshot['messages'] = [];
  for (let i = data.messages.length - 1; i >= 0; i--) {
    const m = data.messages[i];
    const chat = m.threadId ? 'th:' + m.threadId : m.taskId ? 't:' + m.taskId : 'p:' + m.projectId;
    const n = left.get(chat) ?? keep;
    if (n <= 0) continue;
    left.set(chat, n - 1);
    kept.push(m);
  }
  kept.reverse();
  return { ...data, messages: kept };
}

/** Messages of each chat in firstState: enough to fill the first screen and scroll a little. */
const FIRST_CHAT = 30;
const FIRST_TASK = 8;
/** Below this many messages the whole state is small enough to send as it is. */
export const FIRST_FROM = 400;

/**
 * What the first screen of a window on another computer needs, and no more: it all crosses the internet before anything
 * can be drawn (/api/state/window?first=). The crew, their chats' newest messages, the open tasks and the ones those
 * messages show. Resolved tasks, memory and older messages come right after, with everything. recentState keeps up to
 * 200 messages of every chat, resolved tasks too, which on a well-used Surfers is nearly all of it.
 */
export function firstState(data: Snapshot): Snapshot {
  const open = new Set<string>();
  for (const t of data.tasks) if (t.status !== 'done') open.add(t.id);
  const left = new Map<string, number>();
  const shown = new Set(open);
  const kept: Snapshot['messages'] = [];
  for (let i = data.messages.length - 1; i >= 0; i--) {
    const m = data.messages[i];
    if (m.taskId && !m.threadId && !open.has(m.taskId)) continue;
    const chat = m.threadId ? 'th:' + m.threadId : m.taskId ? 't:' + m.taskId : 'p:' + m.projectId;
    const n = left.get(chat) ?? (m.taskId ? FIRST_TASK : FIRST_CHAT);
    if (n <= 0) continue;
    left.set(chat, n - 1);
    kept.push(m);
    for (const id of [m.cardTaskId, m.fromTask?.id, m.taskId]) if (id) shown.add(id);
  }
  kept.reverse();
  return { ...data, messages: kept, tasks: data.tasks.filter((t) => shown.has(t.id)), prs: data.prs.filter((p) => !p.taskId || shown.has(p.taskId)), notes: [] };
}

/** Top-level parts sent field by field, or as their own fields above; the window gets the rest in `values`. */
const OWN_FIELDS = new Set<string>([...DELTA_COLLECTIONS, 'settings', 'usage', 'sideOrder', 'updateCard']);

export interface TrackerOptions {
  /**
   * For the Mac window (/api/state/window): also send every other top-level part (memory files, routines, the
   * Claude Code check…) in `values`, and the list sizes. The phone's tracker leaves these out, as before.
   */
  window?: boolean;
}

interface CollectionBaseline {
  ids: string[];
  json: Map<string, string>;
  /** Where each id sits in `ids`, made when first needed and kept while items are only added at the end. */
  at?: Map<string, number>;
}

/** How many items that changed lately each list remembers, to look at them again on a change without a hint. */
const RECENT_MAX = 400;

interface Baseline {
  collections: Record<DeltaCollectionKey, CollectionBaseline>;
  settings: string;
  usage: string;
  sideOrder: string;
  updateCard: string;
  /** Window only: JSON of every other top-level part. */
  values?: Map<string, string>;
}

interface StepDelta {
  fromSeq: number;
  toSeq: number;
  collections: Partial<Record<DeltaCollectionKey, CollectionDelta>>;
  settings?: { value: Snapshot['settings'] | null };
  usage?: { value: Snapshot['usage'] | null };
  sideOrder?: { value: string[] | null };
  updateCard?: { value: Snapshot['updateCard'] | null };
  values?: Record<string, unknown>;
}

const MAX_HISTORY = 60;
/**
 * The window's tracker looks back much further: a window on another computer of yours lets this one be for minutes or
 * hours (ui/profiles.ts) and should then get what changed, not everything again across the internet. A step holds
 * references to the items that changed, not copies, so a long history costs little.
 */
const MAX_WINDOW_HISTORY = 3000;
const EMPTY_SET: ReadonlySet<string> = new Set();

/** What save() keeps for the next launch. */
interface SavedCursor {
  v: 1;
  epoch: string;
  lastSeq: number;
  /** The state file this cursor stands for. */
  state: { size: number; mtimeMs: number };
  history: StepDelta[];
}
const MAX_MOVE_TO_END = 8;

type IdItem = { id: string };

function itemsOf(data: Snapshot, key: DeltaCollectionKey): IdItem[] {
  const arr = data[key];
  return Array.isArray(arr) ? (arr as IdItem[]) : [];
}

function otherValues(data: Snapshot): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(data)) if (!OWN_FIELDS.has(k) && v !== undefined) out.set(k, JSON.stringify(v));
  return out;
}

function captureBaseline(data: Snapshot, window = false): Baseline {
  const collections = {} as Record<DeltaCollectionKey, CollectionBaseline>;
  for (const key of DELTA_COLLECTIONS) {
    const arr = itemsOf(data, key);
    const ids: string[] = [];
    const json = new Map<string, string>();
    for (const item of arr) {
      ids.push(item.id);
      json.set(item.id, JSON.stringify(item));
    }
    collections[key] = { ids, json };
  }
  return {
    collections,
    settings: JSON.stringify(data.settings ?? null),
    usage: JSON.stringify(data.usage ?? null),
    sideOrder: JSON.stringify(data.sideOrder ?? null),
    updateCard: JSON.stringify(data.updateCard ?? null),
    ...(window ? { values: otherValues(data) } : {}),
  };
}

/**
 * The usual change, at a cost that doesn't grow with the list: nothing removed or moved, items only added at the
 * end, and only `dirty` items may read differently. Looks at those and the new ones, and brings `prev` up to date in
 * place. Null when the list was reordered or lost items: the full compare (diffCollection) handles that.
 */
function diffInPlace(prev: CollectionBaseline, nextArr: IdItem[], dirty: ReadonlySet<string>): { delta: CollectionDelta | null; next: CollectionBaseline } | null {
  const n = prev.ids.length;
  if (nextArr.length < n) return null;
  for (let i = 0; i < n; i++) if (nextArr[i].id !== prev.ids[i]) return null;
  if (!dirty.size && nextArr.length === n) return { delta: null, next: prev };
  let at = prev.at;
  if (!at) {
    at = new Map();
    for (let i = 0; i < n; i++) at.set(prev.ids[i], i);
    // The same id twice: places by id would be wrong.
    if (at.size !== n) return null;
    prev.at = at;
  }
  // An id that is there twice: places by id would be wrong. Checked before anything is brought up to date.
  if (nextArr.length > n) {
    const fresh = new Set<string>();
    for (let i = n; i < nextArr.length; i++) {
      const id = nextArr[i].id;
      if (at.has(id) || fresh.has(id)) return null;
      fresh.add(id);
    }
  }
  const upsert: IdItem[] = [];
  // In the list's own order, as the full compare gives them.
  const places: number[] = [];
  for (const id of dirty) {
    const i = at.get(id);
    if (i !== undefined) places.push(i);
  }
  places.sort((a, b) => a - b);
  for (const i of places) {
    const item = nextArr[i];
    const raw = JSON.stringify(item);
    if (raw === prev.json.get(item.id)) continue;
    prev.json.set(item.id, raw);
    upsert.push(item);
  }
  for (let i = n; i < nextArr.length; i++) {
    const item = nextArr[i];
    prev.ids.push(item.id);
    at.set(item.id, i);
    prev.json.set(item.id, JSON.stringify(item));
    upsert.push(item);
  }
  return { delta: upsert.length ? { upsert } : null, next: prev };
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Computes the minimal CollectionDelta from `prev` to `nextArr`, and returns the new baseline.
 * Guarantees that applying `remove`, then updating existing / appending new `upsert` items,
 * then applying `moveToEnd` (or `order`) reproduces `nextArr` identically.
 */
function diffCollection(prev: CollectionBaseline, nextArr: IdItem[], dirty: ReadonlySet<string> | 'all' = 'all'): { delta: CollectionDelta | null; next: CollectionBaseline } {
  if (dirty !== 'all') {
    const quick = diffInPlace(prev, nextArr, dirty);
    if (quick) return quick;
  }
  const nextIds: string[] = [];
  const nextJson = new Map<string, string>();
  const upsert: IdItem[] = [];
  const addedIds: string[] = [];

  for (const item of nextArr) {
    const id = item.id;
    // Only items that may have changed are turned into text again; the rest are as they were (Store.changed hints).
    const kept = dirty === 'all' || dirty?.has(id) ? undefined : prev.json.get(id);
    const raw = kept ?? JSON.stringify(item);
    nextIds.push(id);
    nextJson.set(id, raw);
    const oldRaw = prev.json.get(id);
    if (oldRaw === undefined) {
      upsert.push(item);
      addedIds.push(id);
    } else if (oldRaw !== raw) {
      upsert.push(item);
    }
  }

  const remove: string[] = [];
  for (const id of prev.ids) {
    if (!nextJson.has(id)) remove.push(id);
  }
  const removedSet = new Set(remove);

  // Simulate default client order: prev without removed, plus newly added items appended in their nextArr order.
  const baseOrder = prev.ids.filter((id) => !removedSet.has(id));
  const defaultOrder = baseOrder.concat(addedIds);

  let moveToEnd: string[] | undefined;
  let order: string[] | undefined;

  if (!arraysEqual(defaultOrder, nextIds)) {
    // Check if moving a small tail of existing IDs to the end reproduces nextIds (e.g. live run staying last).
    const moved = detectMoveToEnd(defaultOrder, nextIds);
    if (moved) {
      moveToEnd = moved;
    } else {
      order = nextIds;
    }
  }

  const next: CollectionBaseline = { ids: nextIds, json: nextJson };
  if (upsert.length === 0 && remove.length === 0 && !moveToEnd && !order) {
    return { delta: null, next };
  }
  const delta: CollectionDelta = {};
  if (upsert.length > 0) delta.upsert = upsert;
  if (remove.length > 0) delta.remove = remove;
  if (moveToEnd) delta.moveToEnd = moveToEnd;
  if (order) delta.order = order;
  return { delta, next };
}

/**
 * Checks whether moving up to MAX_MOVE_TO_END items from `defaultOrder` to the end reproduces `nextIds`.
 */
function detectMoveToEnd(defaultOrder: string[], nextIds: string[]): string[] | null {
  if (defaultOrder.length !== nextIds.length || nextIds.length === 0) return null;
  // Walk both arrays in lockstep; any element in defaultOrder that doesn't match nextIds[j] must have moved later.
  const moved: string[] = [];
  let i = 0;
  let j = 0;
  while (i < defaultOrder.length && j < nextIds.length) {
    if (defaultOrder[i] === nextIds[j]) {
      i++;
      j++;
    } else {
      moved.push(defaultOrder[i]);
      i++;
      if (moved.length > MAX_MOVE_TO_END) return null;
    }
  }
  while (i < defaultOrder.length) {
    moved.push(defaultOrder[i++]);
    if (moved.length > MAX_MOVE_TO_END) return null;
  }
  if (moved.length === 0) return null;
  // Verify the tail of nextIds matches `moved` (in any order — take nextIds' tail order as moveToEnd).
  const tail = nextIds.slice(j);
  if (tail.length !== moved.length) return null;
  const movedSet = new Set(moved);
  for (const id of tail) if (!movedSet.has(id)) return null;
  return tail;
}

/**
 * Tracks incremental Snapshot deltas lazily on demand (only when a client asks `/api/state/delta`),
 * so rapid `store.changed()` bursts cost nothing when no phone is polling.
 */
export class StateDeltaTracker {
  readonly epoch: string;
  private baseline: Baseline | null = null;
  private lastSeq = 0;
  private history: StepDelta[] = [];
  /**
   * Added to Store.seq for cursors. Store.seq starts again at 1 each launch; after a restore (restore()) the
   * cursors carry on from the last launch's, so a phone's cursor from before the restart still means something.
   */
  private seqOffset = 0;

  private readonly window: boolean;

  constructor(epoch = newId('ep'), opts: TrackerOptions = {}) {
    this.epoch = epoch;
    this.window = !!opts.window;
  }

  /**
   * Keeps the cursor across a restart: on quit (after the state file's last save), writes the epoch, the last
   * cursor and the recent steps next to it, with the state file's size and time. restore() at the next start
   * takes them back only if the state file is still exactly that one; otherwise phones get a full copy, as before.
   */
  save(file: string, data: Snapshot, seq: number, stateFile: string): void {
    try {
      // No phone asked in this launch (and none is waiting from the last): nothing worth keeping.
      if (!this.baseline && !this.pendingRaw) return void fs.rmSync(file, { force: true });
      if (!this.baseline && this.pendingRaw) this.response(data, seq, null);
      // Always a full compare, as one more step: the next launch's baseline is the state file, so anything a hinted
      // look passed over would otherwise never reach a phone.
      if (this.baseline) {
        const at = Math.max(seq + this.seqOffset, this.lastSeq + 1);
        this.seqOffset = at - seq;
        this.advance(data, at, 'all');
      }
      if (!this.baseline) this.capture(data, seq + this.seqOffset);
      const st = fs.statSync(stateFile);
      const out: SavedCursor = { v: 1, epoch: this.epoch, lastSeq: this.lastSeq, state: { size: st.size, mtimeMs: st.mtimeMs }, history: this.history };
      fs.writeFileSync(file + '.tmp', JSON.stringify(out), { mode: 0o600 });
      renameOver(file + '.tmp', file);
    } catch {
      fs.rmSync(file, { force: true });
    }
  }

  /**
   * Picks up where the last launch left off (see save). The state the last cursor stood for is the state file as it
   * was written, before this launch's start-up fixes; those come to phones as the first step. Returns the tracker
   * to use: this one when there was nothing (or nothing usable) to restore.
   */
  static restore(file: string, stateFile: string, seq: number): StateDeltaTracker {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as SavedCursor;
      fs.rmSync(file, { force: true });
      const st = fs.statSync(stateFile);
      if (saved?.v !== 1 || typeof saved.epoch !== 'string' || !Number.isInteger(saved.lastSeq) || !Array.isArray(saved.history)) return new StateDeltaTracker();
      if (saved.state?.size !== st.size || saved.state?.mtimeMs !== st.mtimeMs) return new StateDeltaTracker();
      const t = new StateDeltaTracker(saved.epoch);
      // Read now (the file is rewritten after the first change), turned into the baseline when a phone first asks,
      // so start-up doesn't wait on it. Nobody asked in two minutes: dropped, and phones get a full copy.
      t.pendingRaw = fs.readFileSync(stateFile, 'utf8');
      setTimeout(() => (t.pendingRaw = null), 120_000).unref();
      t.lastSeq = saved.lastSeq;
      t.history = saved.history.slice(-MAX_HISTORY);
      // The current state (start-up fixes made) is one step past the saved cursor.
      t.seqOffset = saved.lastSeq + 1 - seq;
      return t;
    } catch {
      fs.rmSync(file, { force: true });
      return new StateDeltaTracker();
    }
  }

  /** The state file as the last launch left it, until the first answer turns it into the baseline (restore). */
  private pendingRaw: string | null = null;

  private capture(data: Snapshot, at: number) {
    this.baseline = captureBaseline(data, this.window);
    this.lastSeq = at;
    // A new starting point: older steps no longer lead here (a cursor from before gets a full copy).
    this.history = [];
  }

  private cursor(seq: number): string {
    return `${this.epoch}:${seq}`;
  }

  /**
   * Produces a full snapshot or an incremental delta from `since` to the current `data` at `seq`.
   */
  response(data: Snapshot, storeSeq: number, since?: string | null, dirty?: () => Dirty): StateDeltaResponse {
    const out = this.answer(data, storeSeq, since, dirty);
    if (this.window && !out.full) {
      const sizes: Record<string, number> = {};
      for (const key of DELTA_COLLECTIONS) sizes[key] = itemsOf(data, key).length;
      out.sizes = sizes;
    }
    return out;
  }

  private answer(data: Snapshot, storeSeq: number, since?: string | null, dirty?: () => Dirty): StateDeltaResponse {
    const seq = storeSeq + this.seqOffset;
    if (!this.baseline && this.pendingRaw) {
      try {
        this.baseline = captureBaseline(JSON.parse(this.pendingRaw) as Snapshot, this.window);
      } catch {
        /* unreadable: a full copy below */
      }
      this.pendingRaw = null;
    }
    if (!this.baseline) {
      dirty?.();
      this.capture(data, seq);
      return { full: true, cursor: this.cursor(seq), state: data };
    }

    if (seq > this.lastSeq) {
      this.advance(data, seq, dirty ? dirty() : 'all');
    }

    const cur = this.cursor(this.lastSeq);
    if (!since) {
      return { full: true, cursor: cur, state: data };
    }

    const parsed = this.parseCursor(since);
    if (!parsed || parsed.epoch !== this.epoch || parsed.seq > this.lastSeq) {
      return { full: true, cursor: cur, state: data };
    }

    if (parsed.seq === this.lastSeq) {
      return { full: false, cursor: cur, unchanged: true };
    }

    const idx = this.history.findIndex((h) => h.fromSeq === parsed.seq);
    if (idx === -1) {
      return { full: true, cursor: cur, state: data };
    }

    return this.buildDelta(idx, cur);
  }

  private parseCursor(raw: string): { epoch: string; seq: number } | null {
    const colon = raw.lastIndexOf(':');
    if (colon <= 0) return null;
    const epoch = raw.slice(0, colon);
    const seq = Number(raw.slice(colon + 1));
    if (!Number.isInteger(seq) || seq < 0) return null;
    return { epoch, seq };
  }

  /** Per list: ids that changed lately, newest last. An agent at work keeps changing the same few items. */
  private recent = new Map<string, Set<string>>();

  /**
   * What to look at in one list. A change without a hint (`rest`) could be anywhere: a short list is looked at
   * whole; in a long one, the hinted items, its newest and the ones that changed lately. Whatever else changed, the
   * store's own pass finds a moment later (Store.sweep) and hints.
   */
  private looksAt(key: DeltaCollectionKey, items: IdItem[], dirty: Dirty): ReadonlySet<string> | 'all' {
    if (dirty === 'all') return 'all';
    const hinted = dirty.get(key) || EMPTY_SET;
    if (!dirty.rest) return hinted;
    if (items.length <= COLD_MIN) return 'all';
    const look = new Set(hinted);
    for (let i = Math.max(0, items.length - HOT_TAIL); i < items.length; i++) look.add(items[i].id);
    for (const id of this.recent.get(key) || EMPTY_SET) look.add(id);
    return look;
  }

  private advance(data: Snapshot, seq: number, dirty: Dirty): void {
    const prev = this.baseline!;
    let nextCollections = {} as Record<DeltaCollectionKey, CollectionBaseline>;
    const collections: Partial<Record<DeltaCollectionKey, CollectionDelta>> = {};

    for (const key of DELTA_COLLECTIONS) {
      const items = itemsOf(data, key);
      const { delta, next } = diffCollection(prev.collections[key], items, this.looksAt(key, items, dirty));
      nextCollections[key] = next;
      if (delta) collections[key] = delta;
    }
    const remember = () => {
    for (const [key, d] of Object.entries(collections)) {
      if (!d.upsert?.length) continue;
      let set = this.recent.get(key);
      if (!set) this.recent.set(key, (set = new Set()));
      for (const item of d.upsert as IdItem[]) {
        set.delete(item.id);
        set.add(item.id);
      }
      for (const id of set) {
        if (set.size <= RECENT_MAX) break;
        set.delete(id);
      }
    }
    };

    const step: StepDelta = { fromSeq: this.lastSeq, toSeq: seq, collections };

    const nextSettings = JSON.stringify(data.settings ?? null);
    if (nextSettings !== prev.settings) step.settings = { value: data.settings ?? null };

    const nextUsage = JSON.stringify(data.usage ?? null);
    if (nextUsage !== prev.usage) step.usage = { value: data.usage ?? null };

    const nextSideOrder = JSON.stringify(data.sideOrder ?? null);
    if (nextSideOrder !== prev.sideOrder) step.sideOrder = { value: data.sideOrder ?? null };

    const nextUpdateCard = JSON.stringify(data.updateCard ?? null);
    if (nextUpdateCard !== prev.updateCard) step.updateCard = { value: data.updateCard ?? null };

    let nextValues: Map<string, string> | undefined;
    if (this.window) {
      nextValues = otherValues(data);
      const changed: Record<string, unknown> = {};
      const before = prev.values || new Map<string, string>();
      for (const [k, raw] of nextValues) if (before.get(k) !== raw) changed[k] = (data as unknown as Record<string, unknown>)[k];
      for (const k of before.keys()) if (!nextValues.has(k)) changed[k] = null;
      if (Object.keys(changed).length) step.values = changed;
    }

    // Something changed without a hint and nothing likely did: it is one of the other items (you ticked a box in an
    // old chat, say). Looked for now, so the window shows it at once; nothing was brought up to date above.
    if (dirty !== 'all' && dirty.rest && !Object.keys(collections).length && !step.settings && !step.usage && !step.sideOrder && !step.updateCard && !step.values) {
      nextCollections = {} as Record<DeltaCollectionKey, CollectionBaseline>;
      for (const key of DELTA_COLLECTIONS) {
        const { delta, next } = diffCollection(prev.collections[key], itemsOf(data, key), 'all');
        nextCollections[key] = next;
        if (delta) collections[key] = delta;
      }
    }
    remember();

    this.baseline = {
      collections: nextCollections,
      settings: nextSettings,
      usage: nextUsage,
      sideOrder: nextSideOrder,
      updateCard: nextUpdateCard,
      ...(nextValues ? { values: nextValues } : {}),
    };
    this.lastSeq = seq;
    this.history.push(step);
    if (this.history.length > (this.window ? MAX_WINDOW_HISTORY : MAX_HISTORY)) this.history.shift();
  }

  private buildDelta(startIndex: number, cur: string): StateDeltaResponse {
    const steps = this.history.slice(startIndex);
    if (steps.length === 1) {
      const s = steps[0];
      const hasCollections = Object.keys(s.collections).length > 0;
      if (!hasCollections && !s.settings && !s.usage && !s.sideOrder && !s.updateCard && !s.values) {
        return { full: false, cursor: cur, unchanged: true };
      }
      const out: StateDeltaResponse = { full: false, cursor: cur };
      if (hasCollections) out.collections = s.collections;
      if (s.settings) out.settings = s.settings.value;
      if (s.usage) out.usage = s.usage.value;
      if (s.sideOrder) out.sideOrder = s.sideOrder.value;
      if (s.updateCard) out.updateCard = s.updateCard.value;
      if (s.values) out.values = s.values;
      return out;
    }

    // Merge multiple steps cleanly for a client that is a few cursors behind.
    const mergedCollections: Partial<Record<DeltaCollectionKey, CollectionDelta>> = {};
    let settings: { value: Snapshot['settings'] | null } | undefined;
    let usage: { value: Snapshot['usage'] | null } | undefined;
    let sideOrder: { value: string[] | null } | undefined;
    let updateCard: { value: Snapshot['updateCard'] | null } | undefined;

    for (const key of DELTA_COLLECTIONS) {
      const upserted = new Map<string, IdItem>();
      const removed = new Set<string>();
      let reordered = false;

      for (const s of steps) {
        const d = s.collections[key];
        if (!d) continue;
        if (d.remove) {
          for (const id of d.remove) {
            upserted.delete(id);
            removed.add(id);
          }
        }
        if (d.upsert) {
          for (const item of d.upsert as IdItem[]) {
            // Taken out, then back in: it is at the end now, not where the client still has it.
            if (removed.delete(item.id)) reordered = true;
            upserted.set(item.id, item);
          }
        }
        if (d.moveToEnd || d.order) reordered = true;
      }

      if (upserted.size === 0 && removed.size === 0 && !reordered) continue;
      const delta: CollectionDelta = {};
      if (upserted.size > 0) delta.upsert = [...upserted.values()];
      if (removed.size > 0) delta.remove = [...removed];
      if (reordered) delta.order = this.baseline!.collections[key].ids;
      mergedCollections[key] = delta;
    }

    let values: Record<string, unknown> | undefined;
    for (const s of steps) {
      if (s.settings) settings = s.settings;
      if (s.usage) usage = s.usage;
      if (s.sideOrder) sideOrder = s.sideOrder;
      if (s.updateCard) updateCard = s.updateCard;
      if (s.values) values = { ...values, ...s.values };
    }

    const hasCollections = Object.keys(mergedCollections).length > 0;
    if (!hasCollections && !settings && !usage && !sideOrder && !updateCard && !values) {
      return { full: false, cursor: cur, unchanged: true };
    }
    const out: StateDeltaResponse = { full: false, cursor: cur };
    if (hasCollections) out.collections = mergedCollections;
    if (settings) out.settings = settings.value;
    if (usage) out.usage = usage.value;
    if (sideOrder) out.sideOrder = sideOrder.value;
    if (updateCard) out.updateCard = updateCard.value;
    if (values) out.values = values;
    return out;
  }
}
