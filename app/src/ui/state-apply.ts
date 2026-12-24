// Turns the server's small changes (/api/state/window, same shape as the phone's /api/state/delta) into the next
// snapshot without touching what did not change: every message, task, project… not in the change keeps the very same
// object, and a list with nothing changed in it keeps the same array. So React can skip whatever did not change.
// Pure: no fetching, no React (the window's feed is in api.ts).
import type { Snapshot } from '../shared/types';

export interface CollectionDelta {
  upsert?: { id: string }[];
  remove?: string[];
  /** Existing ids moved to the end after remove + upsert. */
  moveToEnd?: string[];
  /** The whole id order, when it changed in another way. */
  order?: string[];
}

/** What the server answers (state-delta.ts StateDeltaResponse; `values` and `sizes` only on the window's route). */
export interface StateDelta {
  full: boolean;
  cursor: string;
  /** A first, small copy (each chat's newest messages): shown at once, then everything is asked for. */
  partial?: boolean;
  unchanged?: boolean;
  state?: Snapshot;
  collections?: Record<string, CollectionDelta | undefined>;
  settings?: Snapshot['settings'] | null;
  usage?: Snapshot['usage'] | null;
  sideOrder?: string[] | null;
  updateCard?: Snapshot['updateCard'] | null;
  /** Any other top-level part that changed (null: gone). */
  values?: Record<string, unknown>;
  /** How many items each list has after the change, to catch a copy that went wrong. */
  sizes?: Record<string, number>;
}

/** The change does not fit the snapshot it was applied to: get a full copy. */
export class DeltaMismatch extends Error {}

type Item = { id: string };
type Loose = Record<string, unknown>;

/** Deep equality for JSON values (what the server sends). */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!same((a as Loose)[k], (b as Loose)[k])) return false;
  }
  return true;
}

function isItems(v: unknown): v is Item[] {
  return Array.isArray(v) && v.every((x) => x !== null && typeof x === 'object' && typeof (x as Item).id === 'string');
}

/** `next`, but reusing every part of `prev` that is equal to it (by id for lists of items). */
function shareValue<T>(prev: unknown, next: T): T {
  if (prev === next) return next;
  if (isItems(prev) && isItems(next)) return shareItems(prev, next) as T;
  return same(prev, next) ? (prev as T) : next;
}

function shareItems(prev: Item[], next: Item[]): Item[] {
  const old = new Map<string, Item>();
  for (const x of prev) old.set(x.id, x);
  let all = prev.length === next.length;
  const out = next.map((x, i) => {
    const o = old.get(x.id);
    const kept = o && same(o, x) ? o : x;
    if (kept !== prev[i]) all = false;
    return kept;
  });
  return all ? prev : out;
}

/**
 * A full copy, keeping every object of `prev` that is equal to its new self: after a reconnect or a server restart
 * only what really changed redraws. Returns `prev` itself when nothing changed.
 */
export function shareSnapshot(prev: Snapshot | null, next: Snapshot): Snapshot {
  if (!prev) return next;
  const p = prev as unknown as Loose;
  const n = next as unknown as Loose;
  const out: Loose = {};
  let changed = Object.keys(p).length !== Object.keys(n).length;
  for (const k of Object.keys(n)) {
    out[k] = shareValue(p[k], n[k]);
    if (out[k] !== p[k]) changed = true;
  }
  return changed ? (out as unknown as Snapshot) : prev;
}

/** One list after its change: same array when nothing in it changed, same objects for items not upserted. */
export function applyCollection<T extends Item>(arr: readonly T[], d: CollectionDelta): readonly T[] {
  const removed = d.remove?.length ? new Set(d.remove) : null;
  const upsert = new Map<string, T>();
  for (const x of (d.upsert || []) as T[]) upsert.set(x.id, x);
  let out: T[] = [];
  for (const x of arr) {
    if (removed?.has(x.id)) continue;
    const u = upsert.get(x.id);
    if (u) {
      out.push(same(x, u) ? x : u);
      upsert.delete(x.id);
    } else out.push(x);
  }
  for (const u of upsert.values()) out.push(u);
  if (d.moveToEnd?.length) {
    const byId = new Map(out.map((x) => [x.id, x]));
    const moving = new Set(d.moveToEnd);
    out = out.filter((x) => !moving.has(x.id));
    for (const id of d.moveToEnd) {
      const x = byId.get(id);
      if (!x) throw new DeltaMismatch('moveToEnd: no ' + id);
      out.push(x);
    }
  }
  if (d.order) {
    if (d.order.length !== out.length) throw new DeltaMismatch('order: wrong length');
    const byId = new Map(out.map((x) => [x.id, x]));
    out = d.order.map((id) => {
      const x = byId.get(id);
      if (!x) throw new DeltaMismatch('order: no ' + id);
      return x;
    });
  }
  if (out.length === arr.length && out.every((x, i) => x === arr[i])) return arr;
  return out;
}

/**
 * The snapshot after one answer from the server. Returns `prev` itself when nothing changed. Throws DeltaMismatch when
 * the change can't be right for `prev` (the caller then asks for a full copy).
 */
export function applyDelta(prev: Snapshot | null, d: StateDelta): Snapshot {
  if (d.full) {
    if (!d.state) throw new DeltaMismatch('full answer without state');
    return shareSnapshot(prev, d.state);
  }
  if (!prev) throw new DeltaMismatch('a change without a snapshot');
  if (d.unchanged) return prev;
  const p = prev as unknown as Loose;
  const out: Loose = { ...p };
  let changed = false;
  for (const [k, cd] of Object.entries(d.collections || {})) {
    if (!cd) continue;
    const before = (Array.isArray(p[k]) ? p[k] : []) as Item[];
    const after = applyCollection(before, cd);
    if (after !== p[k]) (out[k] = after), (changed = true);
  }
  const values: Loose = { ...(d.values || {}) };
  if (d.settings !== undefined) values.settings = d.settings;
  if (d.usage !== undefined) values.usage = d.usage;
  if (d.sideOrder !== undefined) values.sideOrder = d.sideOrder;
  if (d.updateCard !== undefined) values.updateCard = d.updateCard;
  for (const [k, v] of Object.entries(values)) {
    if (v === null || v === undefined) {
      if (k in out) delete out[k], (changed = true);
    } else {
      const kept = shareValue(p[k], v);
      if (kept !== p[k]) (out[k] = kept), (changed = true);
    }
  }
  for (const [k, n] of Object.entries(d.sizes || {})) {
    const have = Array.isArray(out[k]) ? (out[k] as unknown[]).length : 0;
    if (have !== n) throw new DeltaMismatch(`${k}: ${have} items, server has ${n}`);
  }
  return changed ? (out as unknown as Snapshot) : prev;
}
