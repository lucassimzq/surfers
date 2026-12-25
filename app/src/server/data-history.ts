/**
 * The undo log of a live-data store (data-store.ts): `changes.jsonl` beside its data.json, one line for each write.
 *
 * A line keeps how to get from the value after the write back to the value before it, and only the rows the write
 * changed, so saving one row of a big list adds one row to the log. (Before, each write kept the whole list as it was
 * and wrote all fifty of those again: 175 ms of standstill for one change in a list of 1,200 rows.) Undo walks back
 * from the value now, so every write has a line, undos too, and their revisions say when one is missing.
 *
 * `history.jsonl` is the log from before that, with whole values. It is only read, and goes once enough newer changes
 * are here; the new log has its own name so an older Surfers never takes a line for one of its own.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { renameOver } from './platform.js';

/** How many changes can be undone, the newest ones. */
export const MAX_HISTORY = 50;

export interface DataHistoryEntry {
  id: string;
  /** The store's revision after this write. */
  rev: number;
  at: number;
  collection: string;
  summary: string;
}

/** A stretch of the value after the write, as [from, how many], or rows as they were before it. */
type Piece = [number, number] | { was: unknown[] };

/** How to get from a collection's value after a write back to the one before. */
type Back =
  /** It wasn't there. */
  | { none: true }
  /** All of it: the write removed it, or made a list of an object. */
  | { all: unknown }
  | { list: Piece[] }
  /** An object, as its [key, value] pairs in order. */
  | { doc: Piece[] };

interface Change extends DataHistoryEntry {
  back: Back;
}
/** An undo's own line. Nobody undoes an undo; it is here so the way back past it is known. */
interface Undone {
  undo: true;
  rev: number;
  at: number;
  collection: string;
  back: Back;
}
/** A line of the log from before this one. */
interface OldChange extends DataHistoryEntry {
  hadBefore: boolean;
  before?: unknown;
}

/** An undo's line starts like this (add() writes `undo` first), so it is told from a change without reading it all. */
const UNDO_LINE = Buffer.from('{"undo":true,');

const isDoc = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `count` items as pieces: `at` says where each is in the value after the write, or that it isn't there as it was. */
function pieces(count: number, at: (i: number) => number | undefined, was: (i: number) => unknown): Piece[] {
  const out: Piece[] = [];
  for (let i = 0; i < count; i++) {
    const last = out[out.length - 1];
    const from = at(i);
    if (from === undefined) {
      if (last && !Array.isArray(last)) last.was.push(was(i));
      else out.push({ was: [was(i)] });
    } else if (Array.isArray(last) && last[0] + last[1] === from) last[1]++;
    else out.push([from, 1]);
  }
  return out;
}

/** What to keep of a write so it can be undone. Undefined stands for a collection that isn't there. */
export function backOf(after: unknown, before: unknown): Back {
  if (before === undefined) return { none: true };
  if (Array.isArray(before) && Array.isArray(after)) {
    // A write keeps the rows it doesn't touch, the very same objects, so most are found without reading them.
    const same = new Map<unknown, number>(after.map((r, i) => [r, i]));
    let texts: Map<string, number> | undefined;
    const byText = (row: unknown): number | undefined => {
      if (!texts) {
        // "set" puts a whole new list in: rows that say the same count as untouched too.
        const known = new Set(before);
        texts = new Map();
        for (const [i, r] of after.entries()) if (!known.has(r)) texts.set(JSON.stringify(r), i);
      }
      return texts.size ? texts.get(JSON.stringify(row)) : undefined;
    };
    return { list: pieces(before.length, (i) => same.get(before[i]) ?? byText(before[i]), (i) => before[i]) };
  }
  if (isDoc(before) && isDoc(after)) {
    const at = new Map(Object.keys(after).map((k, i) => [k, i]));
    const was = Object.entries(before);
    const kept = ([k, v]: [string, unknown]) => (at.has(k) && (after[k] === v || JSON.stringify(after[k]) === JSON.stringify(v)) ? at.get(k) : undefined);
    return { doc: pieces(was.length, (i) => kept(was[i]), (i) => was[i]) };
  }
  return { all: before };
}

/** The value before a write, from the one after it. */
export function stepBack(after: unknown, back: Back): unknown {
  const put = (now: unknown[], list: Piece[]) => list.flatMap((p) => (Array.isArray(p) ? now.slice(p[0], p[0] + p[1]) : p.was));
  if ('none' in back) return undefined;
  if ('all' in back) return back.all;
  if ('list' in back) return put(Array.isArray(after) ? after : [], back.list);
  return Object.fromEntries(put(isDoc(after) ? Object.entries(after) : [], back.doc) as [string, unknown][]);
}

/**
 * A log's lines, the newest first, with where each starts. As bytes: a log of whole lists replaced again and again can
 * be longer than the longest string there is.
 */
function* newestFirst(log: Buffer): Generator<{ line: Buffer; at: number }> {
  for (let end = log.length; end > 0; ) {
    // The newline that ends the line before this one (this line's own is at end - 1).
    const at = end > 1 ? log.lastIndexOf(10, end - 2) + 1 : 0;
    yield { line: log.subarray(at, end), at };
    end = at;
  }
}

const isUndo = (line: Buffer) => line.subarray(0, UNDO_LINE.length).equals(UNDO_LINE);

function readBytes(file: string): Buffer {
  try {
    return fs.readFileSync(file);
  } catch {
    return Buffer.alloc(0);
  }
}

function parse<T>(line: Buffer | string): T | undefined {
  try {
    return JSON.parse(line.toString()) as T;
  } catch {
    return undefined; // cut off by a crash while it was written
  }
}

export class DataHistory {
  /** How many changes each store's log holds, counted once and kept up from there. */
  private counts = new Map<string, number>();

  constructor(private dirOf: (storeId: string) => string) {}

  private fileOf(storeId: string): string {
    return path.join(this.dirOf(storeId), 'changes.jsonl');
  }

  private oldFileOf(storeId: string): string {
    return path.join(this.dirOf(storeId), 'history.jsonl');
  }

  /** Writes down a change, or an undo. Called just before the data itself is saved, so no saved change lacks its line. */
  add(storeId: string, line: Change | Undone): void {
    const file = this.fileOf(storeId);
    let count = this.counts.get(storeId);
    let start = '';
    if (count === undefined) {
      const log = readBytes(file);
      count = 0;
      for (const { line: l } of newestFirst(log)) if (!isUndo(l)) count++;
      // The last line was cut off by a crash: the next one doesn't go on behind it.
      if (log.length && log[log.length - 1] !== 10) start = '\n';
    }
    fs.appendFileSync(file, start + JSON.stringify(line) + '\n', { mode: 0o600 });
    if (!('undo' in line)) count++;
    this.counts.set(storeId, count);
    // Twice as many as anyone can undo: the older half goes in one go, so this happens once in fifty changes.
    if (count > 2 * MAX_HISTORY) this.trim(storeId);
  }

  private trim(storeId: string): void {
    const file = this.fileOf(storeId);
    const log = readBytes(file);
    let from = 0;
    let changes = 0;
    for (const { line, at } of newestFirst(log)) {
      if (isUndo(line)) continue;
      from = at;
      if (++changes === MAX_HISTORY) break;
    }
    const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, log.subarray(from), { mode: 0o600 });
    renameOver(tmp, file);
    this.counts.set(storeId, changes);
    // Everything in the old log is older than the fifty kept here.
    fs.rmSync(this.oldFileOf(storeId), { force: true });
  }

  private oldList(storeId: string): OldChange[] {
    return readBytes(this.oldFileOf(storeId))
      .toString()
      .split('\n')
      .map((l) => (l ? parse<OldChange>(l) : undefined))
      .filter((e): e is OldChange => typeof e?.id === 'string' && typeof e.collection === 'string');
  }

  /** The changes that can be undone, oldest first. */
  list(storeId: string): DataHistoryEntry[] {
    const out: DataHistoryEntry[] = [];
    for (const { line } of newestFirst(readBytes(this.fileOf(storeId)))) {
      const e = isUndo(line) ? undefined : parse<Change>(line);
      if (e) out.push({ id: e.id, rev: e.rev, at: e.at, collection: e.collection, summary: e.summary });
      if (out.length === MAX_HISTORY) break;
    }
    return [...this.oldList(storeId).map(({ id, rev, at, collection, summary }) => ({ id, rev, at, collection, summary })), ...out.reverse()].slice(-MAX_HISTORY);
  }

  /**
   * A change, with the value its collection had before it (undefined: it wasn't there), worked back from the store as
   * it is now. Nothing when the change is no longer in the log, or a write between it and now isn't.
   */
  before(storeId: string, id: string, now: { rev: number; collections: Record<string, unknown> }): { entry: DataHistoryEntry; value: unknown } | undefined {
    const since: (Change | Undone)[] = [];
    let rev = now.rev;
    for (const { line } of newestFirst(readBytes(this.fileOf(storeId)))) {
      const e = parse<Change | Undone>(line);
      // A line whose data was never saved (a crash, a full disk): the write after it has the same revision.
      if (!e || e.rev > rev) continue;
      if (e.rev < rev) break;
      rev--;
      since.push(e);
      if ('undo' in e || e.id !== id) continue;
      let value = Object.prototype.hasOwnProperty.call(now.collections, e.collection) ? now.collections[e.collection] : undefined;
      for (const s of since) if (s.collection === e.collection) value = stepBack(value, s.back);
      return { entry: e, value };
    }
    const old = this.oldList(storeId).find((e) => e.id === id);
    return old && { entry: old, value: old.hadBefore ? old.before : undefined };
  }

  /** The store's folder is gone. */
  forget(storeId: string): void {
    this.counts.delete(storeId);
  }
}
