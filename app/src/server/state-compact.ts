import { markOldReports } from '../shared/app-sent.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MemoryFile, Message, Snapshot } from '../shared/types.js';
import { renameOver } from './platform.js';

/** Finished run messages older than this drop verbose step lists (keeping phase titles, durations and stepCount). */
export const COMPACT_RUN_AGE_MS = 7 * 86400_000;
/** Resolved non-thread tasks older than this archive their messages to `<dataDir>/archive/<taskId>.json`. */
export const ARCHIVE_AGE_MS = 14 * 86400_000;

const archivePath = (dir: string, taskId: string) => path.join(dir, 'archive', `${taskId}.json`);

/**
 * Compacts finished `run` messages older than `maxAgeMs`: drops raw step strings and thinking text while preserving
 * phase titles, durations, stepCount, and token totals so the UI still renders accurate summaries.
 */
export function compactOldRuns(data: Snapshot, now = Date.now(), maxAgeMs = COMPACT_RUN_AGE_MS): number {
  const cutoff = now - maxAgeMs;
  let compacted = 0;
  for (const m of data.messages) {
    if (m.role !== 'run' || !m.run || m.run.live) continue;
    const at = m.run.endedAt || m.at || 0;
    if (at >= cutoff) continue;
    let touched = false;
    for (const ph of m.run.phases) {
      if (ph.steps.length) {
        ph.stepCount = ph.steps.length;
        ph.steps = [];
        touched = true;
      }
      if (ph.thinking) {
        delete ph.thinking;
        touched = true;
      }
    }
    if (touched) compacted++;
  }
  return compacted;
}

/**
 * Prunes stale per-task history on Resolved (`done`) tasks whose worktrees are already gone (merged or removed):
 * drops `worktrees[].changed` file lists and verbose `setup[].output` logs.
 */
export function pruneDoneTasks(data: Snapshot): number {
  let pruned = 0;
  for (const t of data.tasks) {
    if (t.status !== 'done') continue;
    let touched = false;
    for (const w of t.worktrees || []) {
      if ((w.removed || w.merged) && w.changed?.length) {
        delete w.changed;
        touched = true;
      }
    }
    for (const s of t.setup || []) {
      if (s.output) {
        delete s.output;
        touched = true;
      }
    }
    if (touched) pruned++;
  }
  return pruned;
}

/**
 * Moves message histories of cold Resolved non-thread tasks (older than `maxAgeMs`) out of `state.json` into
 * per-task JSON files under `<dir>/archive/<taskId>.json`. Bot App artifacts (`m.artifact?.app`) stay in hot state
 * so the Apps pill is never missing an App. Writes each archive atomically before removing messages from memory.
 */
export function archiveColdTasks(dir: string, data: Snapshot, now = Date.now(), maxAgeMs = ARCHIVE_AGE_MS): number {
  const cutoff = now - maxAgeMs;
  const eligible = new Map<string, (typeof data.tasks)[number]>();
  for (const t of data.tasks) {
    if (t.status !== 'done' || t.archived || t.threadId) continue;
    // Opened lately counts too: one you came back to keeps its chat here for another two weeks.
    const at = Math.max(t.settled?.at || t.updatedAt || t.createdAt || 0, t.seenAt || 0);
    if (at >= cutoff) continue;
    eligible.set(t.id, t);
  }
  if (!eligible.size) return 0;

  const byTask = new Map<string, Message[]>();
  for (const m of data.messages) {
    if (!m.taskId || !eligible.has(m.taskId) || m.artifact?.app) continue;
    let list = byTask.get(m.taskId);
    if (!list) byTask.set(m.taskId, (list = []));
    list.push(m);
  }
  if (!byTask.size) return 0;

  const archiveDir = path.join(dir, 'archive');
  fs.mkdirSync(archiveDir, { recursive: true, mode: 0o700 });
  const archivedIds = new Set<string>();
  for (const [taskId, msgs] of byTask) {
    const dest = archivePath(dir, taskId);
    const tmp = dest + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(msgs), { mode: 0o600 });
      renameOver(tmp, dest);
      eligible.get(taskId)!.archived = true;
      archivedIds.add(taskId);
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
  if (!archivedIds.size) return 0;

  data.messages = data.messages.filter((m) => !m.taskId || !archivedIds.has(m.taskId) || !!m.artifact?.app);
  return archivedIds.size;
}

/**
 * Restores an archived task's messages back into `data.messages` (in chronological order) when the owner opens or
 * messages it. Safe and idempotent: clears `t.archived` even if the archive file was already removed.
 */
export function restoreArchivedTask(dir: string, data: Snapshot, taskId: string): boolean {
  const t = data.tasks.find((x) => x.id === taskId);
  if (!t?.archived) return false;
  const file = archivePath(dir, taskId);
  let restored = false;
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed) && parsed.length) {
        const seen = new Set(data.messages.map((m) => m.id));
        const add = parsed.filter((m: Message) => m && typeof m.id === 'string' && !seen.has(m.id));
        if (add.length) {
          // Put away before job reports stopped being saved as your messages.
          markOldReports(add);
          data.messages.push(...add);
          data.messages.sort((a, b) => (a.at || 0) - (b.at || 0));
          restored = true;
        }
      }
    } catch {
      // Corrupt archive: clear flag rather than getting stuck.
    }
    fs.rmSync(file, { force: true });
  }
  delete t.archived;
  return restored;
}

/** Removes an archived task's disk file when the task itself is deleted. */
export function deleteTaskArchive(dir: string, taskId: string): void {
  fs.rmSync(archivePath(dir, taskId), { force: true });
}

const normNote = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!\s]+$/, '');

/**
 * Projects with many pre-library unsorted notes (> threshold) dump thousands of tokens verbatim into every single turn.
 * Moves those unsorted notes into an indexed `older-notes.md` memory file (deduplicating exact repeats) so agents
 * open or search them on demand instead of paying for them every turn.
 */
export function fileOlderNotes(data: Snapshot, threshold = 10): number {
  const byProject = new Map<string, (typeof data.notes)[number][]>();
  for (const n of data.notes) {
    if (n.status !== 'kept' || n.fileId) continue;
    let list = byProject.get(n.projectId);
    if (!list) byProject.set(n.projectId, (list = []));
    list.push(n);
  }
  const files = (data.memoryFiles ??= []);
  const dropIds = new Set<string>();
  let moved = 0;
  const now = Date.now();

  for (const [projectId, notes] of byProject) {
    if (notes.length <= threshold) continue;
    let file: MemoryFile | undefined = files.find((f) => f.projectId === projectId && f.path === 'older-notes.md');
    if (!file) {
      file = {
        id: 'mf_' + crypto.randomBytes(6).toString('hex'),
        projectId,
        path: 'older-notes.md',
        title: 'Older notes',
        summary: 'Earlier project notes from before the memory library; read or search when older quirks or history come up.',
        createdAt: now,
        updatedAt: now,
      };
      files.push(file);
    }
    const seen = new Set(data.notes.filter((n) => n.fileId === file!.id).map((n) => normNote(n.text)));
    for (const n of notes) {
      const k = normNote(n.text);
      if (seen.has(k)) {
        dropIds.add(n.id);
        continue;
      }
      seen.add(k);
      n.fileId = file.id;
      moved++;
    }
    file.updatedAt = now;
  }

  if (dropIds.size) data.notes = data.notes.filter((n) => !dropIds.has(n.id));
  return moved + dropIds.size;
}
