import fs from 'node:fs';
import path from 'node:path';
import type { MemoryEntry, Message, Task } from '../shared/types.js';
import { looksSecret } from './looks-secret.js';
import { renameOver } from './platform.js';

/**
 * What was added to, changed in and removed from memory, for Recent changes on the Memory screen. The chats don't show
 * it (owner, 2026-12-31: "I actually don't even read it"), so this is where a wrong one is found and undone.
 *
 * Its own file next to state.json, so it never travels to the window or the phone with every change. Written at once:
 * a removed note is only here.
 */

/** The newest ones kept. */
export const MEMORY_LOG_MAX = 1000;

export class MemoryLog {
  private list: MemoryEntry[] = [];
  /** The weekly clean-up (memory-tidy.ts): when each file was last read by it, and when each library is next due. */
  private tidied: Record<string, number> = {};
  private next: Record<string, number> = {};
  private file?: string;

  /** Without a folder it is kept in memory only (tests). */
  constructor(dir?: string) {
    if (!dir) return;
    this.file = path.join(dir, 'memory-changes.json');
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (j?.tidied && typeof j.tidied === 'object') this.tidied = j.tidied;
      if (j?.next && typeof j.next === 'object') this.next = j.next;
      if (Array.isArray(j?.changes)) this.list = j.changes.filter((e: MemoryEntry) => e && typeof e.id === 'string' && typeof e.noteId === 'string');
    } catch {
      // No file yet.
    }
  }

  /** Oldest first. */
  all(): readonly MemoryEntry[] {
    return this.list;
  }

  get(id: string): MemoryEntry | undefined {
    return this.list.find((e) => e.id === id);
  }

  add(...entries: MemoryEntry[]): void {
    const known = new Set(this.list.map((e) => e.id));
    const fresh = entries.filter((e) => !known.has(e.id));
    if (!fresh.length) return;
    const inOrder = !this.list.length || fresh[0].at >= this.list[this.list.length - 1].at;
    this.list.push(...fresh);
    if (!inOrder) this.list.sort((a, b) => a.at - b.at);
    if (this.list.length > MEMORY_LOG_MAX) this.list = this.list.slice(-MEMORY_LOG_MAX);
    this.save();
  }

  tidiedAt(fileId: string): number {
    return this.tidied[fileId] || 0;
  }

  tidyNext(owner: string): number {
    return this.next[owner] || 0;
  }

  /** A clean-up of a library ended (`fileIds`: what it read), or failed (none): not again before `next`. */
  tidyDone(owner: string, next: number, fileIds: string[] = [], at = Date.now()): void {
    this.next[owner] = next;
    for (const id of fileIds) this.tidied[id] = at;
    this.save();
  }

  dropProject(projectId: string): void {
    delete this.next[projectId];
    const kept = this.list.filter((e) => e.projectId !== projectId);
    if (kept.length === this.list.length) return;
    this.list = kept;
    this.save();
  }

  save(): void {
    if (!this.file) return;
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ changes: this.list, tidied: this.tidied, next: this.next }), { mode: 0o600 });
      renameOver(tmp, this.file);
    } catch (e) {
      console.error('[memory] could not save the recent changes', e);
    }
  }
}

/** The steps a run used to show for a note saved, changed or removed. Reading memory still shows. */
const NOTE_STEP = /^(?:Saved to memory\b|Saved a note to memory$|Changed a note in memory$|Removed a note from memory$)/;

/**
 * Takes the memory lines, and the steps that said the same, out of chats saved before 2026-12-31. `kept` is the list
 * without them (the very same list when there were none), `lines` what goes to the log.
 */
export function takeMemoryLines(messages: Message[]): { kept: Message[]; lines: Message[] } {
  const lines: Message[] = [];
  let emptied = false;
  const gone = new Set<Message>();
  for (const m of messages) {
    if (m.role === 'memory') {
      lines.push(m);
      gone.add(m);
      continue;
    }
    if (m.role !== 'run' || !m.run || m.run.live || !m.run.phases.some((p) => p.steps.some((s) => NOTE_STEP.test(s)))) continue;
    for (const p of m.run.phases) p.steps = p.steps.filter((s) => !NOTE_STEP.test(s));
    m.run.phases = m.run.phases.filter((p) => !p.auto || p.steps.length || p.thinking || p.stepCount);
    // A turn that did nothing else has no "Worked for …" row, as a new one like it hasn't.
    if (!m.run.phases.length) gone.add(m);
    emptied = true;
  }
  return { kept: gone.size || emptied ? messages.filter((m) => !gone.has(m)) : messages, lines };
}

/** Old memory lines as log entries, under the ids they had in the chat (older phones undo by that id). */
export function entriesOf(lines: Message[], tasks: Pick<Task, 'id' | 'title'>[]): MemoryEntry[] {
  return lines.flatMap((m) => {
    const c = m.memory;
    if (!c || looksSecret(c.text) || looksSecret(c.was || '')) return [];
    const task = m.taskId ? tasks.find((t) => t.id === m.taskId)?.title : undefined;
    return [{ ...c, id: m.id, projectId: m.projectId, ...(m.taskId ? { taskId: m.taskId } : {}), from: task ? 'From ' + task : m.taskId ? 'From a task' : 'From chat', at: m.at }];
  });
}
