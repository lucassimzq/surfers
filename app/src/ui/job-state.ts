import { useSyncExternalStore } from 'react';

/*
 * An open job (a task) on the Mac: which of its three views shows (Overview, Changes, Talk), and the notes you left on
 * lines of its changes that haven't been sent yet. Both live outside React so the chat's work card can open a job at
 * Changes, and the diff and the message box can share the notes.
 */

export type JobTab = 'overview' | 'changes' | 'talk';

const tabs = new Map<string, JobTab>();
const tabSubs = new Set<() => void>();
const subTabs = (f: () => void) => (tabSubs.add(f), () => void tabSubs.delete(f));

export function setJobTab(taskId: string, tab: JobTab) {
  if (tabs.get(taskId) === tab) return;
  tabs.set(taskId, tab);
  tabSubs.forEach((f) => f());
}

/** The view a job shows: the last one picked, else Overview. */
export function useJobTab(taskId: string): JobTab {
  return useSyncExternalStore(subTabs, () => tabs.get(taskId) || 'overview');
}

/** A note on one line of a job's changes. */
export type LineNote = { id: string; path: string; line: number; code: string; body: string };

const notes = new Map<string, LineNote[]>();
const noteSubs = new Set<() => void>();
const subNotes = (f: () => void) => (noteSubs.add(f), () => void noteSubs.delete(f));
const EMPTY: LineNote[] = [];
const changed = () => noteSubs.forEach((f) => f());

export function addNote(taskId: string, n: Omit<LineNote, 'id'>) {
  const list = notes.get(taskId) || [];
  notes.set(taskId, [...list, { ...n, id: Math.random().toString(36).slice(2, 10) }]);
  changed();
}

export function dropNote(taskId: string, id: string) {
  notes.set(taskId, (notes.get(taskId) || []).filter((n) => n.id !== id));
  changed();
}

export function clearNotes(taskId: string) {
  notes.delete(taskId);
  changed();
}

export function useNotes(taskId: string | undefined): LineNote[] {
  return useSyncExternalStore(subNotes, () => (taskId && notes.get(taskId)) || EMPTY);
}

/** The notes as one message to the crew: each with its file, line and the code it is about. */
export function notesMessage(list: LineNote[], extra = ''): string {
  const parts = list.map((n, i) => `${i + 1}. ${n.path}, line ${n.line}${n.code.trim() ? ` (\`${n.code.trim().slice(0, 120).replace(/`/g, "'")}\`)` : ''}: ${n.body.trim()}`);
  const head = list.length === 1 ? 'A note on your changes:' : `${list.length} notes on your changes:`;
  return [extra.trim(), head, ...parts, 'Please make these changes and update the pull request.'].filter(Boolean).join('\n');
}

/**
 * Replying to a job from its crew's chat: the chat's message box then writes to that job (a chip above it says so),
 * until you send, cancel, or pick another. One per crew chat.
 */
const replies = new Map<string, string>();
const replySubs = new Set<() => void>();
const subReplies = (f: () => void) => (replySubs.add(f), () => void replySubs.delete(f));

export function setReplyTo(projectId: string, taskId: string) {
  if (taskId) replies.set(projectId, taskId);
  else replies.delete(projectId);
  replySubs.forEach((f) => f());
}

export function useReplyTo(projectId: string): string {
  return useSyncExternalStore(subReplies, () => replies.get(projectId) || '');
}
