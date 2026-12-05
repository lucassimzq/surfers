/**
 * Per-bot / per-project lightweight JSON data store, separate from state.json so chat sync stays fast.
 *
 * Stored atomically at `<dataDir>/stores/<projectId>/data.json` with a bounded undo log at `history.jsonl`.
 * Agents read and write named collections/documents (e.g. expenses, budgets, settings) via `data_read` and
 * `data_write`; HTML artifacts read and optionally mutate the same store safely through `window.surfers.data`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { DataMutation, DataStoreSnapshot, Project } from '../shared/types.js';
import type { ToolSpec } from './engine.js';
import { HttpError, newId } from './store.js';
import { RM_TREE, renameOver } from './platform.js';

export const MAX_COLLECTIONS = 20;
export const MAX_STORE_BYTES = 5 * 1024 * 1024;
export const MAX_ITEMS_PER_CALL = 200;
export const MAX_HISTORY = 50;
const MAX_IDEMPOTENCY_KEYS = 200;

const COLLECTION_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/;

interface StoredFile {
  rev: number;
  updatedAt: number;
  collections: Record<string, unknown>;
  /** Recent client idempotency keys (e.g. from iPhone offline queue) so retries never double-apply. */
  keys?: string[];
}

export interface DataHistoryEntry {
  id: string;
  rev: number;
  at: number;
  collection: string;
  summary: string;
  /** True when the collection existed before this write. */
  hadBefore: boolean;
  before?: unknown;
}

export interface MutateOutcome {
  snapshot: DataStoreSnapshot;
  entryId: string;
  collection: string;
  summary: string;
  /** True when this mutation was skipped because its idempotencyKey was already applied. */
  deduped?: boolean;
}

export interface UndoOutcome {
  snapshot: DataStoreSnapshot;
  collection: string;
  summary: string;
}

const emptyFile = (): StoredFile => ({ rev: 0, updatedAt: 0, collections: {} });

function cleanCollection(raw: unknown): string {
  const name = String(raw || '').trim();
  if (!COLLECTION_RE.test(name)) {
    throw new HttpError(400, 'Collection name must start with a letter or number and use only letters, numbers, - or _ (max 60 chars).');
  }
  return name;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function clone<T>(v: T): T {
  return v === undefined ? v : JSON.parse(JSON.stringify(v));
}

function rowId(v: unknown): string {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : '';
}

function summarize(collection: string, op: DataMutation['op'], count: number, custom?: string): string {
  const c = String(custom || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  if (c) return c;
  if (op === 'upsert') return count === 1 ? `Saved 1 item in ${collection}` : `Saved ${count} items in ${collection}`;
  if (op === 'patch') return `Updated ${collection}`;
  if (op === 'delete') return count === 1 ? `Removed 1 item from ${collection}` : `Removed ${count} items from ${collection}`;
  if (op === 'set') return `Updated ${collection}`;
  return `Removed ${collection}`;
}

export class DataStores {
  private cache = new Map<string, StoredFile>();

  constructor(private dataDir: string) {}

  private dirOf(projectId: string): string {
    return path.join(this.dataDir, 'stores', projectId);
  }

  private fileOf(projectId: string): string {
    return path.join(this.dirOf(projectId), 'data.json');
  }

  private historyOf(projectId: string): string {
    return path.join(this.dirOf(projectId), 'history.jsonl');
  }

  private load(projectId: string): StoredFile {
    const cached = this.cache.get(projectId);
    if (cached) return cached;
    const f = this.fileOf(projectId);
    if (!fs.existsSync(f)) {
      const e = emptyFile();
      this.cache.set(projectId, e);
      return e;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(f, 'utf8')) as Partial<StoredFile>;
      const loaded: StoredFile = {
        rev: typeof parsed.rev === 'number' && parsed.rev >= 0 ? parsed.rev : 0,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
        collections: isPlainObject(parsed.collections) ? parsed.collections : {},
        ...(Array.isArray(parsed.keys) ? { keys: parsed.keys.filter((k): k is string => typeof k === 'string').slice(-MAX_IDEMPOTENCY_KEYS) } : {}),
      };
      this.cache.set(projectId, loaded);
      return loaded;
    } catch {
      const e = emptyFile();
      this.cache.set(projectId, e);
      return e;
    }
  }

  private save(projectId: string, file: StoredFile): void {
    const json = JSON.stringify(file);
    if (Buffer.byteLength(json, 'utf8') > MAX_STORE_BYTES) {
      throw new HttpError(400, `This store reached its ${MAX_STORE_BYTES / (1024 * 1024)} MB limit. Remove old rows before adding more.`);
    }
    const dir = this.dirOf(projectId);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const target = this.fileOf(projectId);
    const tmp = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, json, { mode: 0o600 });
    renameOver(tmp, target);
    this.cache.set(projectId, file);
  }

  private appendHistory(projectId: string, entry: DataHistoryEntry): void {
    const dir = this.dirOf(projectId);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const list = this.readHistory(projectId);
    list.push(entry);
    const trimmed = list.slice(-MAX_HISTORY);
    const f = this.historyOf(projectId);
    const tmp = `${f}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, trimmed.map((e) => JSON.stringify(e)).join('\n') + '\n', { mode: 0o600 });
    renameOver(tmp, f);
  }

  readHistory(projectId: string): DataHistoryEntry[] {
    const f = this.historyOf(projectId);
    if (!fs.existsSync(f)) return [];
    const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
    const out: DataHistoryEntry[] = [];
    for (const line of lines) {
      try {
        const e = JSON.parse(line) as DataHistoryEntry;
        if (e && typeof e.id === 'string' && typeof e.collection === 'string') out.push(e);
      } catch {
        /* ignore corrupt trailing line */
      }
    }
    return out;
  }

  /** Full snapshot for the UI / artifact bridge. */
  get(projectId: string): DataStoreSnapshot {
    const f = this.load(projectId);
    return { rev: f.rev, updatedAt: f.updatedAt, collections: clone(f.collections) };
  }

  /** Whether this project has any collections saved. */
  hasData(projectId: string): boolean {
    const f = this.load(projectId);
    return f.rev > 0 || Object.keys(f.collections).length > 0;
  }

  /** Applies one mutation atomically and appends a bounded undo record. */
  mutate(projectId: string, m: DataMutation): MutateOutcome {
    if (!m || typeof m !== 'object') throw new HttpError(400, 'Send a data change.');
    const collection = cleanCollection(m.collection);
    const f = this.load(projectId);

    const idem = typeof m.idempotencyKey === 'string' && m.idempotencyKey.trim() ? m.idempotencyKey.trim().slice(0, 120) : '';
    if (idem && f.keys?.includes(idem)) {
      return {
        snapshot: this.get(projectId),
        entryId: '',
        collection,
        summary: summarize(collection, m.op, 0, m.summary),
        deduped: true,
      };
    }

    const next: StoredFile = clone(f);
    const hadBefore = Object.prototype.hasOwnProperty.call(next.collections, collection);
    const before = hadBefore ? clone(next.collections[collection]) : undefined;
    if (!hadBefore && m.op !== 'remove' && Object.keys(next.collections).length >= MAX_COLLECTIONS) {
      throw new HttpError(400, `A bot can keep at most ${MAX_COLLECTIONS} collections. Reuse or remove an existing one.`);
    }

    const now = Date.now();
    let count = 0;

    if (m.op === 'upsert') {
      const rawItems = Array.isArray(m.items) ? m.items : isPlainObject(m.items) ? [m.items] : [];
      if (!rawItems.length) throw new HttpError(400, 'Pass at least one item in items.');
      if (rawItems.length > MAX_ITEMS_PER_CALL) throw new HttpError(400, `Send at most ${MAX_ITEMS_PER_CALL} items at a time.`);
      const cur = next.collections[collection];
      if (cur !== undefined && !Array.isArray(cur)) {
        throw new HttpError(400, `"${collection}" is an object document, not a list. Use op "patch" or "set".`);
      }
      const rows: Record<string, unknown>[] = Array.isArray(cur) ? [...(cur as Record<string, unknown>[])] : [];
      const index = new Map<string, number>();
      rows.forEach((r, idx) => {
        const id = isPlainObject(r) ? rowId(r.id) : '';
        if (id) index.set(id, idx);
      });
      for (const raw of rawItems) {
        if (!isPlainObject(raw)) throw new HttpError(400, 'Each item must be a JSON object.');
        const id = rowId(raw.id) || newId('row');
        const existingIdx = index.get(id);
        if (existingIdx !== undefined) {
          rows[existingIdx] = { ...rows[existingIdx], ...clone(raw), id, updatedAt: now };
        } else {
          const added = { ...clone(raw), id, createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : now, updatedAt: now };
          rows.unshift(added);
          // Re-index after prepend so subsequent items in the same batch match accurately.
          index.clear();
          rows.forEach((r, i) => {
            const rid = isPlainObject(r) ? rowId(r.id) : '';
            if (rid) index.set(rid, i);
          });
        }
        count++;
      }
      next.collections[collection] = rows;
    } else if (m.op === 'patch') {
      if (!isPlainObject(m.patch)) throw new HttpError(400, 'Pass an object in patch.');
      const patchObj = clone(m.patch);
      const id = rowId(m.id);
      const cur = next.collections[collection];
      if (id) {
        if (!Array.isArray(cur)) throw new HttpError(404, `No list called "${collection}".`);
        const idx = cur.findIndex((r) => isPlainObject(r) && rowId(r.id) === id);
        if (idx < 0) throw new HttpError(404, `No item "${id}" in "${collection}".`);
        const updated: Record<string, unknown> = { ...(cur[idx] as Record<string, unknown>), ...patchObj, id, updatedAt: now };
        for (const [k, v] of Object.entries(patchObj)) if (v === null) delete updated[k];
        cur[idx] = updated;
        count = 1;
      } else {
        if (cur !== undefined && !isPlainObject(cur)) {
          throw new HttpError(400, `"${collection}" is a list. Pass id to patch one item, or use op "set".`);
        }
        const doc: Record<string, unknown> = { ...(isPlainObject(cur) ? cur : {}), ...patchObj };
        for (const [k, v] of Object.entries(patchObj)) if (v === null) delete doc[k];
        next.collections[collection] = doc;
        count = 1;
      }
    } else if (m.op === 'delete') {
      const cur = next.collections[collection];
      if (cur === undefined) throw new HttpError(404, `No collection called "${collection}".`);
      const ids = new Set<string>();
      const single = rowId(m.id);
      if (single) ids.add(single);
      if (Array.isArray(m.items)) {
        for (const it of m.items) {
          const rid = isPlainObject(it) ? rowId(it.id) : rowId(it);
          if (rid) ids.add(rid);
        }
      }
      if (!ids.size) throw new HttpError(400, 'Pass id (or items with id) to delete.');
      if (Array.isArray(cur)) {
        const kept = cur.filter((r) => !(isPlainObject(r) && ids.has(rowId(r.id))));
        count = cur.length - kept.length;
        if (!count) throw new HttpError(404, `Nothing matched in "${collection}".`);
        next.collections[collection] = kept;
      } else if (isPlainObject(cur)) {
        for (const k of ids) {
          if (Object.prototype.hasOwnProperty.call(cur, k)) {
            delete cur[k];
            count++;
          }
        }
        if (!count) throw new HttpError(404, `Nothing matched in "${collection}".`);
      } else {
        throw new HttpError(400, `Cannot delete an id from "${collection}".`);
      }
    } else if (m.op === 'set') {
      if (m.value === undefined) throw new HttpError(400, 'Pass value for op "set".');
      if (Array.isArray(m.value)) {
        if (m.value.length > 5000) throw new HttpError(400, 'Too many items in one set call.');
        next.collections[collection] = m.value.map((r) => (isPlainObject(r) ? { ...clone(r), id: rowId(r.id) || newId('row') } : clone(r)));
        count = m.value.length;
      } else if (isPlainObject(m.value)) {
        next.collections[collection] = clone(m.value);
        count = 1;
      } else {
        throw new HttpError(400, 'Collection value must be an array of objects or a JSON object.');
      }
    } else if (m.op === 'remove') {
      if (!hadBefore) throw new HttpError(404, `No collection called "${collection}".`);
      delete next.collections[collection];
      count = 1;
    } else {
      throw new HttpError(400, `Unknown operation "${String(m.op)}". Use upsert, patch, delete, set or remove.`);
    }

    next.rev += 1;
    next.updatedAt = now;
    if (idem) next.keys = [...(next.keys || []), idem].slice(-MAX_IDEMPOTENCY_KEYS);
    this.save(projectId, next);

    const summary = summarize(collection, m.op, count, m.summary);
    const entryId = newId('dh');
    this.appendHistory(projectId, { id: entryId, rev: next.rev, at: now, collection, summary, hadBefore, ...(hadBefore ? { before } : {}) });
    return {
      snapshot: { rev: next.rev, updatedAt: next.updatedAt, collections: clone(next.collections) },
      entryId,
      collection,
      summary,
    };
  }

  /** Reverts the collection touched by a history entry back to its previous value. */
  undo(projectId: string, entryId: string): UndoOutcome {
    const list = this.readHistory(projectId);
    const entry = list.find((e) => e.id === entryId);
    if (!entry) throw new HttpError(404, 'That change is too old to undo.');
    const next: StoredFile = clone(this.load(projectId));
    if (entry.hadBefore) next.collections[entry.collection] = clone(entry.before);
    else delete next.collections[entry.collection];
    next.rev += 1;
    next.updatedAt = Date.now();
    this.save(projectId, next);
    return {
      snapshot: { rev: next.rev, updatedAt: next.updatedAt, collections: clone(next.collections) },
      collection: entry.collection,
      summary: entry.summary,
    };
  }

  /** Removes a deleted project's store folder from disk and cache. */
  dropProject(projectId: string): void {
    this.cache.delete(projectId);
    try {
      fs.rmSync(this.dirOf(projectId), RM_TREE);
    } catch {
      /* already gone */
    }
  }

  /** Compact schema summary for system prompts (empty string if this bot has no store yet). */
  promptLines(projectId: string, label = 'this bot'): string {
    const f = this.load(projectId);
    const names = Object.keys(f.collections);
    if (!names.length) return '';
    const lines = names.map((name) => {
      const val = f.collections[name];
      if (Array.isArray(val)) {
        const sample = val.find((x) => isPlainObject(x)) as Record<string, unknown> | undefined;
        const keys = sample ? Object.keys(sample).filter((k) => k !== 'createdAt' && k !== 'updatedAt').slice(0, 8) : [];
        return `- ${name}: list (${val.length} items${keys.length ? `; fields: ${keys.join(', ')}` : ''})`;
      }
      if (isPlainObject(val)) {
        const keys = Object.keys(val).slice(0, 10);
        return `- ${name}: object (${keys.length ? `keys: ${keys.join(', ')}` : 'empty'})`;
      }
      return `- ${name}`;
    });
    return `\n\nLive data store for ${label} (rev #${f.rev}, read by artifacts via window.surfers.data):\n${lines.join('\n')}`;
  }

  /** Query helper for the agent's data_read tool. */
  readForAgent(projectId: string, a: { collection?: string; filter?: Record<string, unknown>; limit?: number }): string {
    const f = this.load(projectId);
    if (!a.collection) {
      const summary = this.promptLines(projectId).trim();
      return summary || 'Live data store is empty. Use data_write to create a collection (e.g. expenses, budgets, settings).';
    }
    const name = cleanCollection(a.collection);
    if (!Object.prototype.hasOwnProperty.call(f.collections, name)) {
      const existing = Object.keys(f.collections);
      return `No collection called "${name}". Existing: ${existing.join(', ') || 'none yet'}.`;
    }
    const val = f.collections[name];
    if (!Array.isArray(val)) {
      return JSON.stringify({ rev: f.rev, collection: name, value: val }, null, 2);
    }
    let rows = val;
    if (isPlainObject(a.filter) && Object.keys(a.filter).length) {
      const entries = Object.entries(a.filter);
      rows = val.filter((r) => {
        if (!isPlainObject(r)) return false;
        return entries.every(([k, want]) => {
          const got = r[k];
          if (typeof want === 'string' && typeof got === 'string') return got.toLowerCase() === want.toLowerCase();
          return got === want;
        });
      });
    }
    const lim = Math.min(500, Math.max(1, typeof a.limit === 'number' ? Math.floor(a.limit) : 100));
    const sliced = rows.slice(0, lim);
    return JSON.stringify({ rev: f.rev, collection: name, total: rows.length, shown: sliced.length, items: sliced }, null, 2);
  }

  /**
   * Agent tools: data_read and data_write. Without `scope` they use the bot's own store. In a group thread `scope`
   * lists the stores the task may use (the group's, its own, its teammates'), picked with the `store` argument.
   */
  tools(p: Project, onMutated: (out: MutateOutcome, storeId: string) => void, scope?: DataScope): ToolSpec[] {
    const pick = (name: unknown): DataStoreChoice => {
      if (!scope) return { name: '', id: p.id, label: 'this bot' };
      const want = String(name ?? '').trim().toLowerCase();
      if (!want) return scope.stores.find((s) => s.name === scope.default) || scope.stores[0];
      const found = scope.stores.find((s) => s.name.toLowerCase() === want);
      if (!found) throw new HttpError(400, `No store called "${String(name)}". Use one of: ${scope.stores.map((s) => s.name).join(', ')}.`);
      return found;
    };
    const storeArg: Record<string, z.ZodType> = scope
      ? { store: z.string().optional().describe(`Whose data: ${scope.stores.map((s) => `"${s.name}" (${s.label})`).join(', ')}. Default "${scope.default}".`) }
      : {};
    return [
      {
        name: 'data_read',
        description:
          "Read this bot/project's live JSON data store (the backing data for live artifacts via window.surfers.data). " +
          'Leave collection empty to list collections and schemas; pass a collection name (and optional filter/limit) to read rows or an object document.',
        shape: {
          ...storeArg,
          collection: z.string().optional().describe('Collection name, like "expenses", "budgets", or "settings". Omit to list all collections.'),
          filter: z.record(z.string(), z.unknown()).optional().describe('Optional exact/case-insensitive field filter for list collections, like { "category": "Dining" }.'),
          limit: z.number().int().min(1).max(500).optional().describe('Max rows to return (default 100, max 500).'),
        },
        run: async (a) => {
          const s = pick(a.store);
          if (!a.collection) return this.promptLines(s.id, s.label).trim() || `The live data store of ${s.label} is empty. Use data_write to create a collection (e.g. expenses, budgets, settings).`;
          return this.readForAgent(s.id, a);
        },
      },
      {
        name: 'data_write',
        description:
          "Write to this bot/project's live JSON data store. Any open artifact reading window.surfers.data updates live automatically — do NOT regenerate the artifact HTML just for data updates. " +
          'Supports lists of objects (upsert/patch/delete by id) and key-value documents like budgets or settings (patch/set). Every write is undoable by the owner.',
        shape: {
          ...storeArg,
          collection: z.string().describe('Collection name (letters, numbers, - or _), like "expenses", "budgets", or "settings".'),
          op: z.enum(['upsert', 'patch', 'delete', 'set', 'remove']).describe('upsert: add or update rows in a list (auto-assigns id). patch: merge fields into one row (with id) or an object doc (without id). delete: remove row(s) by id. set: replace an entire list or object doc. remove: delete the whole collection.'),
          items: z.array(z.record(z.string(), z.unknown())).optional().describe('For upsert (or multi-id delete): array of JSON objects.'),
          id: z.string().optional().describe('For patch or delete on a list collection: the row id.'),
          patch: z.record(z.string(), z.unknown()).optional().describe('For patch: fields to merge (set a field to null to delete it).'),
          value: z.unknown().optional().describe('For set: full array of objects or plain JSON object.'),
          summary: z.string().optional().describe('Short plain summary shown in chat, like "+1 expense · Ramen ($14.50)" or "Dining budget → $500".'),
        },
        run: async (a) => {
          const s = pick(a.store);
          const { store: _store, ...m } = a as DataMutation & { store?: string };
          const out = this.mutate(s.id, m as DataMutation);
          onMutated(out, s.id);
          return `Saved to "${out.collection}"${scope ? ` in ${s.label}'s data` : ''} (data rev #${out.snapshot.rev}): ${out.summary}. Open artifacts refreshed automatically.`;
        },
      },
    ];
  }
}

/** One store a task in a group thread may use: the group's, its own, or a teammate's. */
export interface DataStoreChoice {
  /** What the agent passes as `store`: "group", "mine" or a teammate's name. */
  name: string;
  /** The store's id: a group or a bot id. */
  id: string;
  /** How prompts and replies name it, like 'the group "Launch"' or "Scout". */
  label: string;
}

export interface DataScope {
  stores: DataStoreChoice[];
  /** The name used when the agent passes no store. */
  default: string;
}
