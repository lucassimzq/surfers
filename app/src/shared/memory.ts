import type { MemoryFile, MemoryFileView, MemoryTree, Note, Snapshot } from './types.js';
import { SHARED_MEMORY } from './types.js';

/**
 * The memory library, worked out from the saved state alone, so the server, the Mac window and the
 * phone API agree on what a project sees. Two libraries: the project's own and the shared one.
 * A project file wins over a shared file at the same path.
 */

/** Folders and a name, lower case, with .md at the end: " Design/Rules " is "design/rules.md". null when nothing is left. */
export function cleanPath(raw: unknown): string | null {
  const parts = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\\/g, '/')
    .split('/')
    .map((s) =>
      s
        .trim()
        .replace(/\s+/g, '-')
        .replace(/[^a-z0-9._-]/g, '')
        .replace(/^\.+/, ''),
    )
    .filter(Boolean);
  if (!parts.length) return null;
  let name = parts.pop()!.replace(/\.md$/, '');
  if (!name) return null;
  name = name.replace(/\.+$/, '');
  return [...parts.slice(0, 4), name + '.md'].join('/').slice(0, 120);
}

/** The folder part of a path, '' at the top. */
export function folderOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

const GENERIC = new Set(['rules', 'notes', 'general', 'index', 'readme', 'misc', 'other', 'decisions']);

/** A title for a new file: "product/mochi.md" is "Mochi", "git/rules.md" is "Git rules". */
export function titleFromPath(path: string): string {
  const parts = path.replace(/\.md$/, '').split('/');
  const name = parts.pop()!.replace(/[-_]+/g, ' ').trim();
  const words = GENERIC.has(name) && parts.length ? parts[parts.length - 1].replace(/[-_]+/g, ' ') + ' ' + name : name;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** The files and notes one project sees. */
export interface Library {
  /** The project's own files, by path. */
  own: MemoryFile[];
  shared: MemoryFile[];
  /** Shared files a project file at the same path replaces here. */
  replaced: Set<string>;
  /** Older notes of the project, not in a file yet. */
  unsorted: Note[];
  notesOf(fileId: string): Note[];
  /** Files sessions here get: the project's, then the shared ones not replaced. */
  used: MemoryFile[];
}

export function libraryOf(snap: Pick<Snapshot, 'notes' | 'memoryFiles'>, projectId: string): Library {
  const files = snap.memoryFiles || [];
  const byPath = (a: MemoryFile, b: MemoryFile) => a.path.localeCompare(b.path);
  const own = files.filter((f) => f.projectId === projectId).sort(byPath);
  const shared = files.filter((f) => f.projectId === SHARED_MEMORY).sort(byPath);
  const paths = new Set(own.map((f) => f.path));
  const replaced = new Set(shared.filter((f) => paths.has(f.path)).map((f) => f.id));
  const byFile = new Map<string, Note[]>();
  for (const n of snap.notes) {
    if (!n.fileId) continue;
    const list = byFile.get(n.fileId) || [];
    list.push(n);
    byFile.set(n.fileId, list);
  }
  return {
    own,
    shared,
    replaced,
    unsorted: snap.notes.filter((n) => n.projectId === projectId && !n.fileId && n.status === 'kept'),
    notesOf: (id) => byFile.get(id) || [],
    used: [...own, ...shared.filter((f) => !replaced.has(f.id))],
  };
}

/** One project's memory for the Memory screen and the phone. */
export function memoryTree(snap: Pick<Snapshot, 'notes' | 'memoryFiles' | 'projects'>, projectId: string): MemoryTree {
  const lib = libraryOf(snap, projectId);
  const view = (f: MemoryFile): MemoryFileView => ({
    ...f,
    shared: f.projectId === SHARED_MEMORY,
    notes: lib.notesOf(f.id).length,
    ...(lib.replaced.has(f.id) ? { replaced: true } : {}),
  });
  const sort = snap.projects.find((p) => p.id === projectId)?.memorySort;
  return {
    project: lib.own.map(view),
    shared: lib.shared.map(view),
    unsorted: lib.unsorted,
    ...(sort ? { sort } : {}),
  };
}

/** Whether a project's Memory has anything New: a note an agent saved, or a file it saved into, that you haven't opened. */
export function memoryUnseen(snap: Pick<Snapshot, 'notes' | 'memoryFiles'>, projectId: string): boolean {
  const lib = libraryOf(snap, projectId);
  if (lib.unsorted.some((n) => n.unseen)) return true;
  return [...lib.own, ...lib.shared].some((f) => f.unseen || lib.notesOf(f.id).some((n) => n.unseen));
}

/** A file and its notes as plain Markdown, for Export and for agents. */
export function fileMarkdown(f: MemoryFile, notes: Note[]): string {
  return `## ${f.title}\n\n${f.summary ? f.summary + '\n\n' : ''}Path: ${f.projectId === SHARED_MEMORY ? 'shared/' : ''}${f.path}\n\n${notes.map((n) => '- ' + n.text.replace(/\n+/g, ' ')).join('\n') || '(no notes)'}\n`;
}
