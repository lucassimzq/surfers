import { z } from 'zod';
import type { MemoryChange, MemoryFile, Note, Project, Snapshot, SortedFile, Task } from '../shared/types.js';
import { SHARED_MEMORY } from '../shared/types.js';
import { cleanPath, fileMarkdown, libraryOf, memoryTree, titleFromPath, type Library } from '../shared/memory.js';
import type { ToolSpec } from './engine.js';
import { HttpError, newId } from './store.js';
import { MAC } from './platform.js';

/**
 * Memory as a library of short files (docs/spec.md, Memory). Each project has its own library and every
 * project shares one more. Sessions start with a one-line index of the files (path and summary), and
 * agents decide which to open with read_memory; nobody sets when a file loads. Notes not sorted into a file yet (from before the library) still load
 * in full, as before, until the owner accepts "Sort into files".
 */

const short = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Two notes are the same when their words match, ignoring case, spacing and a full stop at the end. */
export function noteKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!\s]+$/, '');
}

/** The words of a note, each once, "tests" and "test" as one. */
const wordsOf = (text: string) => new Set(text.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter((w) => w.length > 1).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)));

/**
 * How much of an older note a new one must say to count as the same fact again (MemoryLibrary.saidBefore). Tried on a
 * real library of 884 notes, of which one file had said two facts 35 times: from here up, every pair was a repeat.
 */
const SAID_AGAIN = 0.65;

/** "shared:git/rules.md" or "shared/git/rules.md" names a shared file; anything else, the project's (or shared, if only there). */
function splitRef(ref: unknown, library?: unknown): { path: string | null; shared?: boolean } {
  let raw = String(ref ?? '').trim();
  let shared: boolean | undefined = library === 'shared' ? true : library === 'project' ? false : undefined;
  const m = raw.match(/^(shared|project)\s*(?::|\/|·)\s*(.+)$/i);
  if (m) {
    shared = m[1].toLowerCase() === 'shared';
    raw = m[2];
  }
  return { path: cleanPath(raw), shared };
}

const libWord = (f: MemoryFile) => (f.projectId === SHARED_MEMORY ? 'shared' : 'project');
const fileRef = (f: MemoryFile) => `${libWord(f)} · ${f.path}`;
const day = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

export interface FileInput {
  path?: string;
  shared?: boolean;
  title?: string;
  summary?: string;
}

export class MemoryLibrary {
  constructor(private data: () => Snapshot, private changed: () => void) {}

  private get files(): MemoryFile[] {
    const d = this.data();
    return (d.memoryFiles ??= []);
  }

  lib(projectId: string): Library {
    return libraryOf(this.data(), projectId);
  }

  tree(projectId: string) {
    return memoryTree(this.data(), projectId);
  }

  file(id: string): MemoryFile {
    const f = this.files.find((x) => x.id === id);
    if (!f) throw new HttpError(404, 'That memory file was deleted');
    return f;
  }

  notesOf(fileId: string): Note[] {
    return this.data().notes.filter((n) => n.fileId === fileId);
  }

  /** A file a project sees at a path: its own first, then the shared one, unless the library is named. */
  find(projectId: string, path: string, shared?: boolean): MemoryFile | undefined {
    const at = (owner: string) => this.files.find((f) => f.projectId === owner && f.path === path);
    if (shared === true) return at(SHARED_MEMORY);
    if (shared === false) return at(projectId);
    return at(projectId) || at(SHARED_MEMORY);
  }

  /** The same words (ignoring case, spaces and a full stop at the end) already in what this project sees: its own notes and the shared library. */
  same(projectId: string, text: string): Note | undefined {
    const key = noteKey(text);
    return this.data().notes.find((n) => (n.projectId === projectId || n.projectId === SHARED_MEMORY) && noteKey(n.text) === key);
  }

  /**
   * The note in a file that these words say again: most of its own words are in them, a rare one (a test's name) counting
   * for more than one that is in every note. Very short notes are left out: their few words turn up by chance.
   */
  saidBefore(file: MemoryFile, text: string, except?: string): Note | undefined {
    const all = this.data().notes.filter((n) => n.projectId === file.projectId && n.id !== except).map((n) => ({ n, words: wordsOf(n.text) }));
    const seen = new Map<string, number>();
    for (const { words } of all) for (const w of words) seen.set(w, (seen.get(w) || 0) + 1);
    const weight = (words: Iterable<string>) => [...words].reduce((sum, w) => sum + Math.log((all.length + 1) / ((seen.get(w) || 0) + 1)) + 0.1, 0);
    const now = wordsOf(text);
    let best: { n: Note; share: number } | undefined;
    for (const { n, words } of all) {
      if (n.fileId !== file.id || words.size < 8) continue;
      const share = weight([...words].filter((w) => now.has(w))) / weight(words);
      if (share >= SAID_AGAIN && share > (best?.share ?? 0)) best = { n, share };
    }
    return best?.n;
  }

  /** A note this project may change: one of its own, or one in the shared library. Ids may come in brackets. */
  visibleNote(projectId: string, id: string): Note | undefined {
    const clean = String(id || '').replace(/^\[|\]$/g, '').trim();
    return this.data().notes.find((n) => n.id === clean && (n.projectId === projectId || (n.projectId === SHARED_MEMORY && !!n.fileId)));
  }

  // ---------- files ----------

  createFile(projectId: string, a: FileInput): MemoryFile {
    const owner = a.shared ? SHARED_MEMORY : projectId;
    const path = cleanPath(a.path);
    if (!path) throw new HttpError(400, 'Give the file a name, like design/rules.md');
    if (this.find(projectId, path, !!a.shared)) throw new HttpError(409, `There is already a ${path} in ${a.shared ? 'the shared library' : 'this project'}`);
    const now = Date.now();
    const f: MemoryFile = {
      id: newId('mf'),
      projectId: owner,
      path,
      title: short(a.title, 80) || titleFromPath(path),
      summary: short(a.summary, 200),
      createdAt: now,
      updatedAt: now,
    };
    this.files.push(f);
    this.changed();
    return f;
  }

  /** Rename, move to the other library, retitle or change the summary. projectId says which project a shared file moves into. */
  updateFile(id: string, a: FileInput & { projectId?: string }): MemoryFile {
    const f = this.file(id);
    const toShared = a.shared ?? f.projectId === SHARED_MEMORY;
    let owner = f.projectId;
    if (toShared) owner = SHARED_MEMORY;
    else if (f.projectId === SHARED_MEMORY) {
      if (!a.projectId || !this.data().projects.some((p) => p.id === a.projectId)) throw new HttpError(400, 'Say which project it moves into');
      owner = a.projectId;
    }
    const path = a.path !== undefined ? cleanPath(a.path) : f.path;
    if (!path) throw new HttpError(400, 'Give the file a name, like design/rules.md');
    if ((path !== f.path || owner !== f.projectId) && this.files.some((x) => x.id !== f.id && x.projectId === owner && x.path === path)) {
      throw new HttpError(409, `There is already a ${path} in ${owner === SHARED_MEMORY ? 'the shared library' : 'this project'}`);
    }
    if (owner !== f.projectId) for (const n of this.notesOf(f.id)) n.projectId = owner;
    f.projectId = owner;
    f.path = path;
    if (a.title !== undefined) f.title = short(a.title, 80) || titleFromPath(path);
    if (a.summary !== undefined) f.summary = short(a.summary, 200);
    f.updatedAt = Date.now();
    this.changed();
    return f;
  }

  /** Deletes a file with its notes. Returns them, so Undo can put them back. */
  deleteFile(id: string): { file: MemoryFile; notes: Note[] } {
    const file = this.file(id);
    const d = this.data();
    const notes = this.notesOf(id);
    d.memoryFiles = this.files.filter((f) => f.id !== id);
    d.notes = d.notes.filter((n) => n.fileId !== id);
    this.changed();
    return { file, notes };
  }

  /** Undo after deleting files: puts them back as they were, unless the path was taken since. */
  restore(files: { file: MemoryFile; notes: Note[] }[]): void {
    const d = this.data();
    for (const { file, notes } of files) {
      if (!file?.id || !file.path) throw new HttpError(400, 'Nothing to put back');
      if (this.files.some((f) => f.id === file.id)) continue;
      if (this.files.some((f) => f.projectId === file.projectId && f.path === file.path)) throw new HttpError(409, `${file.path} was made again since`);
      if (file.projectId !== SHARED_MEMORY && !d.projects.some((p) => p.id === file.projectId)) throw new HttpError(404, 'That project was deleted');
      this.files.push(file);
      for (const n of notes || []) if (!d.notes.some((x) => x.id === n.id)) d.notes.push({ ...n, fileId: file.id, projectId: file.projectId });
    }
    this.changed();
  }

  /** Files in a folder (and its subfolders) of one library. */
  inFolder(projectId: string, shared: boolean, folder: string): MemoryFile[] {
    const owner = shared ? SHARED_MEMORY : projectId;
    const pre = folder.replace(/^\/+|\/+$/g, '').toLowerCase() + '/';
    return this.files.filter((f) => f.projectId === owner && f.path.startsWith(pre));
  }

  /** Renames or moves a folder: every file in it gets the new folder, in the library asked for. */
  moveFolder(projectId: string, a: { shared: boolean; folder: string; to: string; toShared?: boolean }): MemoryFile[] {
    const list = this.inFolder(projectId, a.shared, a.folder);
    if (!list.length) throw new HttpError(404, 'That folder is empty');
    const from = a.folder.replace(/^\/+|\/+$/g, '').toLowerCase();
    const to = (cleanPath(a.to + '/x') || '').replace(/\/?x\.md$/, '');
    const toShared = a.toShared ?? a.shared;
    const owner = toShared ? SHARED_MEMORY : projectId;
    const next = list.map((f) => ({ f, path: (to ? to + '/' : '') + f.path.slice(from.length + 1) }));
    for (const { path } of next) {
      if (this.files.some((x) => !list.includes(x) && x.projectId === owner && x.path === path)) throw new HttpError(409, `There is already a ${path} ${toShared ? 'in the shared library' : 'in this project'}`);
    }
    for (const { f, path } of next) {
      if (owner !== f.projectId) for (const n of this.notesOf(f.id)) n.projectId = owner;
      Object.assign(f, { path, projectId: owner, updatedAt: Date.now() });
    }
    this.changed();
    return list;
  }

  deleteFolder(projectId: string, shared: boolean, folder: string): { file: MemoryFile; notes: Note[] }[] {
    const list = this.inFolder(projectId, shared, folder);
    if (!list.length) throw new HttpError(404, 'That folder is empty');
    return list.map((f) => this.deleteFile(f.id));
  }

  /** You opened a file in Memory: its New marks go. */
  seenFile(id: string): void {
    const f = this.file(id);
    let changed = !!f.unseen;
    f.unseen = false;
    for (const n of this.notesOf(id)) if (n.unseen) (n.unseen = false), (changed = true);
    if (changed) this.changed();
  }

  /** A note into a file. Throws 409 when the same words are already there. */
  addNote(fileId: string, text: string, source: string, unseen = false): Note {
    const f = this.file(fileId);
    const words = text.trim();
    if (!words) throw new HttpError(400, 'Type a note first');
    const same = this.same(f.projectId, words);
    if (same) throw new HttpError(409, 'That’s already in memory');
    const n: Note = { id: newId('n'), projectId: f.projectId, fileId: f.id, text: words, source, status: 'kept', at: Date.now(), ...(unseen ? { unseen: true } : {}) };
    this.data().notes.push(n);
    if (unseen) f.unseen = true;
    f.updatedAt = Date.now();
    this.changed();
    return n;
  }

  /** Moves a note to another file this project sees, or out of files (fileId null). */
  moveNote(projectId: string, noteId: string, fileId: string | null): Note {
    const n = this.data().notes.find((x) => x.id === noteId);
    if (!n) throw new HttpError(404, 'That note was deleted');
    if (fileId === null) {
      if (n.projectId === SHARED_MEMORY) n.projectId = projectId;
      delete n.fileId;
    } else {
      const f = this.file(fileId);
      n.fileId = f.id;
      n.projectId = f.projectId;
    }
    this.changed();
    return n;
  }

  dropProject(projectId: string): void {
    const d = this.data();
    d.memoryFiles = this.files.filter((f) => f.projectId !== projectId);
  }

  // ---------- what sessions get ----------

  /**
   * The memory part of a lead's or task's prompt: for a task, the files the lead attached in full; then one line
   * per file (agents decide which to open); then older notes not in a file yet.
   */
  prompt(projectId: string, t?: Pick<Task, 'memory'>): string {
    const lib = this.lib(projectId);
    const full: MemoryFile[] = [];
    for (const ref of t?.memory || []) {
      const r = splitRef(ref);
      const f = r.path ? this.find(projectId, r.path, r.shared) : undefined;
      if (f && !full.includes(f)) full.push(f);
    }
    if (!lib.used.length && !lib.replaced.size && !lib.unsorted.length) return '';
    const notes = (f: MemoryFile) => lib.notesOf(f.id).map((n) => `- [${n.id}] ${n.text}`).join('\n') || '(no notes yet)';
    const blocks = full.map((f) => `${f.title} (${fileRef(f)}, attached by the lead):\n${notes(f)}`);
    const index = [...lib.own, ...lib.shared].map((f) => {
      if (lib.replaced.has(f.id)) return `- ${fileRef(f)}: replaced here by this project's ${f.path}`;
      return `- ${fileRef(f)}: ${f.summary || f.title}${full.includes(f) ? ' (in full above)' : ''}`;
    });
    const parts = [
      "Memory: the owner's library of short files, kept across sessions. Ids in brackets are for remember (replaces) and forget; never show ids to the owner.",
      ...blocks,
      index.length
        ? 'Index (library · path: summary):\n' + index.join('\n') + '\nUse read_memory to open a file; search_memory to find something. Open the files that bear on the work before you start it.'
        : 'The library has no files yet.',
    ];
    if (lib.unsorted.length) {
      // Cap inline unsorted notes so legacy piles never bloat every turn; older ones remain searchable via search_memory.
      const MAX_INLINE = 12;
      const shown = lib.unsorted.length > MAX_INLINE ? lib.unsorted.slice(-10) : lib.unsorted;
      const hidden = lib.unsorted.length - shown.length;
      const more = hidden ? `\n(${hidden} more older notes omitted — use search_memory to look them up)` : '';
      parts.push('Older notes, not sorted into files yet:\n' + shown.map((n) => `- [${n.id}] ${n.text}`).join('\n') + more);
    }
    return '\n\n' + parts.join('\n\n');
  }

  /** Attached memory refs from start_task, checked: the ones that exist, and the ones that don't. */
  attach(projectId: string, refs: unknown): { ok: string[]; missing: string[] } {
    const ok: string[] = [];
    const missing: string[] = [];
    for (const ref of Array.isArray(refs) ? refs.slice(0, 20) : []) {
      const r = splitRef(ref);
      const f = r.path ? this.find(projectId, r.path, r.shared) : undefined;
      if (!f) missing.push(String(ref));
      else {
        const key = (f.projectId === SHARED_MEMORY ? 'shared:' : '') + f.path;
        if (!ok.includes(key)) ok.push(key);
      }
    }
    return { ok, missing };
  }

  /**
   * Saves a note into the file at path (making the file when summary is given), or, without a path, among the older notes.
   * `fold`: these are a finished task's notes, saved without anyone looking. One that says an older note of its file again
   * takes its place (Memory shows the old words for a day), so a file doesn't grow by the same fact with every task.
   * Never in place of your own words, or of a note about what you decided.
   */
  save(p: Project, a: { text: string; path?: string; library?: string; summary?: string; title?: string; source: string; unseen?: boolean; fold?: boolean }): { note: Note; file?: MemoryFile; made?: boolean } {
    const text = a.text.trim();
    const d = this.data();
    if (!a.path) {
      const note: Note = { id: newId('n'), projectId: p.id, text, source: a.source, status: 'kept', at: Date.now(), ...(a.unseen ? { unseen: true } : {}) };
      d.notes.push(note);
      this.changed();
      return { note };
    }
    const r = splitRef(a.path, a.library);
    if (!r.path) throw new Error('That path has no name. Use one like design/rules.md.');
    let file = this.find(p.id, r.path, r.shared);
    let made = false;
    if (!file) {
      if (!short(a.summary, 200)) throw new Error(`There is no ${r.path} yet. Prefer a file already in the index; if none fits, call remember again with a one-line summary for the new file.`);
      file = this.createFile(p.id, { path: r.path, shared: r.shared, summary: a.summary, title: a.title });
      made = true;
    }
    const old = a.fold && !made ? this.saidBefore(file, text) : undefined;
    const yours = !!old && (old.source === 'From you' || /^From chat\b/.test(old.source) || /\bowner\b/i.test(old.text));
    let note: Note;
    if (old && !yours) note = Object.assign(old, { text, was: old.text, changedAt: Date.now(), source: a.source, ...(a.unseen ? { unseen: true } : {}) });
    else {
      note = { id: newId('n'), projectId: file.projectId, fileId: file.id, text, source: a.source, status: 'kept', at: Date.now(), ...(a.unseen ? { unseen: true } : {}) };
      d.notes.push(note);
    }
    if (a.unseen) file.unseen = true;
    file.updatedAt = Date.now();
    this.changed();
    return { note, file, made };
  }

  // ---------- agent tools ----------

  /** read_memory, search_memory, remember and forget, for leads, bots and tasks. Each save or removal shows as a line in that chat. */
  tools(p: Project, t: Task | undefined, line: (c: MemoryChange) => void): ToolSpec[] {
    const source = (shared: boolean) => (shared ? `From ${p.name}${t ? ', ' + t.title : ''}` : t ? 'From ' + t.title : 'From chat') + ', ' + day();
    const where = (f?: MemoryFile) => (f ? { path: f.path, ...(f.projectId === SHARED_MEMORY ? { shared: true } : {}) } : {});
    const fileOfNote = (n: Note) => (n.fileId ? this.files.find((f) => f.id === n.fileId) : undefined);
    const listFiles = () => this.lib(p.id).used.map((f) => fileRef(f)).join(', ') || 'none yet';
    return [
      {
        name: 'read_memory',
        description: "Open a file of the owner's memory library, listed in the memory index of your instructions. Returns its notes with their ids. Open the files that cover the work before you start it.",
        shape: {
          path: z.string().describe('The file\'s path from the index, like design/rules.md'),
          library: z.enum(['project', 'shared']).optional().describe('Which library, when the index lists the path in both. Empty: the project\'s file, else the shared one.'),
        },
        run: async (a) => {
          const r = splitRef(a.path, a.library);
          const f = r.path ? this.find(p.id, r.path, r.shared) : undefined;
          if (!f) return `No memory file at ${a.path}. Files: ${listFiles()}. Use search_memory to look for words.`;
          const lib = this.lib(p.id);
          const head = `${fileRef(f)} · ${f.title}${f.summary ? ': ' + f.summary : ''}${lib.replaced.has(f.id) ? `\nThis project has its own ${f.path}, which sessions here use instead.` : ''}`;
          const notes = lib.notesOf(f.id).map((n) => `- [${n.id}] ${n.text}`).join('\n');
          return head + '\n\n' + (notes || '(no notes yet)');
        },
      },
      {
        name: 'search_memory',
        description: "Find something in the owner's memory when you don't know which file holds it. Returns matching files and notes, with each note's file and id.",
        shape: { words: z.string().describe('A few words to look for') },
        run: async (a) => {
          const terms = String(a.words || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
          if (!terms.length) return 'Give a few words to look for.';
          const score = (s: string) => {
            const low = s.toLowerCase();
            return terms.filter((w) => low.includes(w)).length;
          };
          const lib = this.lib(p.id);
          const files = lib.used.map((f) => ({ f, s: score(`${f.path} ${f.title} ${f.summary}`) })).filter((x) => x.s).sort((x, y) => y.s - x.s).slice(0, 8);
          const pool = [...lib.used.flatMap((f) => lib.notesOf(f.id)), ...lib.unsorted];
          const notes = pool.map((n) => ({ n, s: score(n.text) })).filter((x) => x.s).sort((x, y) => y.s - x.s).slice(0, 12);
          if (!files.length && !notes.length) return `Nothing in memory matches "${a.words}". Files: ${listFiles()}.`;
          const out: string[] = [];
          if (files.length) out.push('Files:\n' + files.map(({ f }) => `- ${fileRef(f)}: ${f.summary || f.title}`).join('\n'));
          if (notes.length) out.push('Notes:\n' + notes.map(({ n }) => { const f = fileOfNote(n); return `- [${n.id}] ${n.text} (${f ? fileRef(f) : 'not in a file'})`; }).join('\n'));
          return out.join('\n\n');
        },
      },
      {
        name: 'remember',
        description:
          "Save a lasting note into the owner's memory library. Use it when the owner asks you to remember something, states a standing preference, or corrects something memory says. " +
          'Put it in the file it belongs to: pick the path from the memory index and prefer an existing file. A new path makes a new file, so give a one-line summary with it. ' +
          'Use library shared only for the owner\'s general preferences that hold in every project. ' +
          "If a note already covers it, pass that note's id as replaces to change it instead of adding a second one. " +
          (t ? 'Not for facts that only matter to this task: put those in finish notes.' : 'Not for facts that only matter to this chat.'),
        shape: {
          text: z.string().describe('One short plain sentence, written so it makes sense on its own later'),
          path: z.string().optional().describe('The memory file it belongs in, from the index, like design/rules.md. Needed unless replaces is given.'),
          library: z.enum(['project', 'shared']).optional().describe('project (default): this project\'s library. shared: every project\'s, for the owner\'s general preferences.'),
          summary: z.string().optional().describe('Only for a new file: one line on what the file holds, so later sessions can tell from the index whether to open it'),
          replaces: z.string().optional().describe('The id of the memory note this one changes, as shown in brackets'),
        },
        run: async (a) => {
          const text = String(a.text || '').trim();
          if (!text) throw new Error('Give the note some words');
          if (a.replaces) {
            const n = this.visibleNote(p.id, a.replaces);
            if (!n) throw new Error(`No note ${a.replaces} in this project's memory. Check the ids in your memory, or search_memory.`);
            if (noteKey(n.text) === noteKey(text)) return `Memory already says that: "${n.text}".`;
            const was = n.text;
            let f = fileOfNote(n);
            if (a.path) {
              const r = splitRef(a.path, a.library);
              const to = r.path ? this.find(p.id, r.path, r.shared) : undefined;
              if (to) (n.fileId = to.id), (n.projectId = to.projectId), (f = to);
            }
            Object.assign(n, { text, was, changedAt: Date.now(), unseen: true, status: 'kept', source: source(n.projectId === SHARED_MEMORY) });
            if (f) f.unseen = true;
            line({ kind: 'updated', noteId: n.id, text, was, ...where(f) });
            this.changed();
            return `Changed the note to: "${text}" (id ${n.id}${f ? ', in ' + fileRef(f) : ''}). The owner sees the change in the chat and can undo it.`;
          }
          if (!a.path) throw new Error('Say which file it belongs in: pass path from the memory index, like design/rules.md. Prefer an existing file; a new path makes a new file, so give a summary too.');
          const same = this.same(p.id, text);
          if (same) return `Already in memory: "${same.text}" (id ${same.id}). Nothing added.`;
          const { note, file, made } = this.save(p, { text, path: a.path, library: a.library, summary: a.summary, source: source(false), unseen: true });
          if (note.projectId === SHARED_MEMORY) note.source = source(true);
          line({ kind: 'saved', noteId: note.id, text, ...where(file), ...(made && file ? { newFile: file.id } : {}) });
          const near = file && this.saidBefore(file, text, note.id);
          return `Saved to memory${file ? ` (${fileRef(file)}${made ? ', a new file' : ''})` : ''}: "${text}" (id ${note.id}). The owner sees it in the chat and can edit or undo it.${near ? ` That file already had a close one: [${near.id}] "${near.text}". If yours says the same or corrects it, forget the older one.` : ''}`;
        },
      },
      {
        name: 'forget',
        description: "Remove a note from the owner's memory when they say it's wrong, out of date or not wanted. Use the note's id, shown in brackets.",
        shape: { id: z.string().describe('The id of the memory note to remove') },
        run: async (a) => {
          const n = this.visibleNote(p.id, String(a.id || ''));
          if (!n) throw new Error(`No note ${a.id} in this project's memory. Check the ids in your memory, or search_memory.`);
          const f = fileOfNote(n);
          const d = this.data();
          d.notes = d.notes.filter((x) => x.id !== n.id);
          line({ kind: 'removed', noteId: n.id, text: n.text, removed: { ...n }, ...where(f) });
          this.changed();
          return `Removed from memory: "${n.text}". The owner can undo it from the chat.`;
        },
      },
    ];
  }

  // ---------- sorting older notes into files ----------

  /** What the sorting agent is told. */
  sortSystem(): string {
    return `You sort an owner's memory notes into a small library of markdown files for Surfers, a ${MAC === 'PC' ? 'Windows' : 'Mac'} app. Sessions will start with only a one-line index of the files (path and summary) and open a file when they need it, so good paths and summaries matter most.

Rules:
- Group the notes by topic into a few files in folders, like git/rules.md, design/rules.md, product/<feature>.md, testing/notes.md. Two to eight notes per file is good; avoid a file for each note. Put notes into a file that already exists when it fits.
- Each file gets a path, a short title and a one-line summary that says what it holds, so an agent can tell from the index whether to open it.
- shared: true only for the owner's general preferences that would hold in any project (how they like to work, words, habits). Anything about this project stays false.
- Use every note id exactly once. Don't change the notes' words.
- Call propose_memory_files once with the whole result, then stop. Don't write anything else.`;
  }

  sortPrompt(p: Project): string {
    const lib = this.lib(p.id);
    const files = lib.used.map((f) => `- ${fileRef(f)}: ${f.summary || f.title}`).join('\n');
    return `Bot: ${p.name}${p.job ? `\nIts job: ${p.job}` : ''}\n\nFiles already in the library:\n${files || '- none'}\n\nNotes to sort:\n${lib.unsorted.map((n) => `- [${n.id}] ${n.text}`).join('\n')}`;
  }

  /** The tool the sorting agent hands its grouping to. Checked here, so the owner never sees a note missing or twice. */
  sortTool(p: Project, onResult: (files: SortedFile[]) => void): ToolSpec {
    return {
      name: 'propose_memory_files',
      description: 'Hand over the files you sorted the notes into. Every note id exactly once.',
      shape: {
        files: z
          .array(
            z.object({
              path: z.string().describe('Folders and a name, like design/rules.md'),
              title: z.string().optional(),
              summary: z.string().describe('One line on what the file holds'),
              shared: z.boolean().optional(),
              notes: z.array(z.string()).describe('Ids of the notes that go in it'),
            }),
          )
          .describe('The files'),
      },
      run: async (a) => {
        const files = this.checkSort(p.id, a.files);
        onResult(files);
        return `Got ${files.length} files. Stop here.`;
      },
    };
  }

  /** A grouping (the agent's, or the owner's edit of it), cleaned: real paths, known notes, each once. Throws on missing or doubled notes. */
  checkSort(projectId: string, raw: unknown, allowLeftOut = false): SortedFile[] {
    const ids = new Set(this.lib(projectId).unsorted.map((n) => n.id));
    const seen = new Set<string>();
    const out: SortedFile[] = [];
    for (const f of Array.isArray(raw) ? raw : []) {
      const path = cleanPath(f?.path);
      if (!path) continue;
      const shared = f.shared === true;
      const noteIds = (Array.isArray(f.notes) ? f.notes : Array.isArray(f.noteIds) ? f.noteIds : []).map((x: unknown) => String(x).replace(/^\[|\]$/g, '').trim()).filter((x: string) => ids.has(x));
      const twice = noteIds.filter((x: string) => seen.has(x));
      if (twice.length) throw new Error(`These notes are in two files: ${twice.join(', ')}. Put each in one file.`);
      noteIds.forEach((x: string) => seen.add(x));
      const at = out.find((o) => o.path === path && o.shared === shared);
      if (at) at.noteIds.push(...noteIds);
      else out.push({ shared, path, title: short(f.title, 80) || titleFromPath(path), summary: short(f.summary, 200), noteIds });
    }
    const left = [...ids].filter((x) => !seen.has(x));
    if (left.length && !allowLeftOut) throw new Error(`These notes aren't in any file yet: ${left.join(', ')}. Put each in a file.`);
    return out.filter((f) => f.noteIds.length);
  }

  /** The owner accepted the grouping (maybe changed): files are made or reused, and the notes move in. Notes left out stay as they were. */
  applySort(projectId: string, raw: unknown): MemoryFile[] {
    const files = this.checkSort(projectId, raw, true);
    if (!files.length) throw new HttpError(400, 'Put at least one note in a file');
    const d = this.data();
    const made: MemoryFile[] = [];
    for (const s of files) {
      const owner = s.shared ? SHARED_MEMORY : projectId;
      let f = this.files.find((x) => x.projectId === owner && x.path === s.path);
      if (!f) f = this.createFile(projectId, { path: s.path, shared: s.shared, title: s.title, summary: s.summary });
      for (const n of d.notes) if (s.noteIds.includes(n.id)) Object.assign(n, { fileId: f.id, projectId: owner, unseen: false });
      made.push(f);
    }
    this.changed();
    return made;
  }

  // ---------- export ----------

  /** A project's memory as Markdown, for Export: its files, the shared ones it uses, and older notes. */
  markdown(p: Project): string {
    const tree = this.tree(p.id);
    const lib = this.lib(p.id);
    const all = [...tree.project, ...tree.shared.filter((f) => !f.replaced)];
    const group = (title: string, list: MemoryFile[]) => (list.length ? `# ${title}\n\n` + list.map((f) => fileMarkdown(f, lib.notesOf(f.id))).join('\n') + '\n' : '');
    return (
      `# ${p.name}: memory\n\nWhat sessions of this bot keep, whichever AI runs it. Sessions see each file's summary and open the ones they need.\n\n` +
      group('This project', all.filter((f) => f.projectId !== SHARED_MEMORY)) +
      group('Shared by all projects', all.filter((f) => f.projectId === SHARED_MEMORY)) +
      (tree.unsorted.length ? `# Not sorted into files yet\n\n${tree.unsorted.map((n) => '- ' + n.text.replace(/\n+/g, ' ')).join('\n')}\n` : '')
    );
  }
}
