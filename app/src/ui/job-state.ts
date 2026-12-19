import { useSyncExternalStore } from 'react';

/*
 * An open job (a task) on the Mac: the notes you left on lines of its changes that haven't been sent yet (shared by
 * the diff and the message box), replying to a job from its crew's chat, and the job tabs' memory.
 */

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

/*
 * Job tabs (owner's pick, 2026-12-19): which jobs you opened lately and which tabs you closed, per crew, kept on this
 * Mac so the tabs come back the same after a restart.
 */
const TABS_KEY = 'surfers-job-tabs';
type TabMemory = Record<string, { recent: string[]; hidden: string[] }>;
const readTabs = (): TabMemory => {
  try {
    const v = JSON.parse(localStorage.getItem(TABS_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
};
let tabMem: TabMemory = typeof localStorage === 'undefined' ? {} : readTabs();
const tabMemSubs = new Set<() => void>();
const subTabMem = (f: () => void) => (tabMemSubs.add(f), () => void tabMemSubs.delete(f));
const saveTabs = (next: TabMemory) => {
  tabMem = next;
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify(next));
  } catch {}
  tabMemSubs.forEach((f) => f());
};
const NO_TABS = { recent: [] as string[], hidden: [] as string[] };

/** You opened a job: it goes first among the recent ones and gets its tab back if you had closed it. */
export function touchJob(projectId: string, taskId: string) {
  const m = tabMem[projectId] || NO_TABS;
  if (m.recent[0] === taskId && !m.hidden.includes(taskId)) return;
  saveTabs({ ...tabMem, [projectId]: { recent: [taskId, ...m.recent.filter((x) => x !== taskId)].slice(0, 30), hidden: m.hidden.filter((x) => x !== taskId) } });
}

/** You closed a job's tab: it moves behind +N. The job itself carries on. */
export function hideJob(projectId: string, taskId: string) {
  const m = tabMem[projectId] || NO_TABS;
  saveTabs({ ...tabMem, [projectId]: { recent: m.recent.filter((x) => x !== taskId), hidden: [taskId, ...m.hidden.filter((x) => x !== taskId)].slice(0, 100) } });
}

export function useJobTabMemory(projectId: string): { recent: string[]; hidden: string[] } {
  return useSyncExternalStore(subTabMem, () => tabMem[projectId] || NO_TABS);
}
