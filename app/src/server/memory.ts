import { z } from 'zod';
import type { MemoryChange, MemoryChangeView, MemoryFile, Note, Project, Snapshot, SortedFile, Task } from '../shared/types.js';
import { SHARED_MEMORY } from '../shared/types.js';
import { cleanPath, fileMarkdown, libraryOf, memoryTree, titleFromPath, type Library } from '../shared/memory.js';
import type { ToolSpec } from './engine.js';
import { looksSecret } from './looks-secret.js';
import { MemoryLog } from './memory-log.js';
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

/** From here up a note is close enough to show the agent, which then decides whether its new one takes that one's place. */
const CLOSE = 0.45;
/** At most this many close notes are shown. */
const CLOSE_MAX = 3;

/** Names in a note: words with a capital that don't start a sentence. */
const namesIn = (text: string) => new Set([...text.matchAll(/(?<=[^\s.!?:]\s+["“'(]?)\p{Lu}[\p{L}\p{N}_]+/gu)].map((m) => m[0].toLowerCase()));

/**
 * The same sentence about somebody or something else: each names what the other doesn't ("Acme said no", "Globex said
 * no"). Those are two facts, however alike their words are.
 */
export function otherSubject(a: string, b: string): boolean {
  const lacks = (x: string, y: string) => {
    const words = wordsOf(y);
    return [...namesIn(x)].some((n) => !words.has(n) && !words.has(n.replace(/s$/, '')));
  };
  return lacks(a, b) && lacks(b, a);
}

/**
 * A note the owner said, wrote or decided. Only something newer they said replaces or removes it. Notes from before
 * `yours` was kept go by where they came from and whether they name the owner.
 */
export function isYours(n: Pick<Note, 'yours' | 'source' | 'text'>): boolean {
  return !!n.yours || n.source === 'From you' || (n.yours === undefined && /^From chat\b/.test(n.source)) || /\bowner(?:['’]s)?\b/i.test(n.text);
}

/** How many notes use each word worth naming a file by. `written` gets each word as it was first written. */
function countWords(list: Note[], written?: Map<string, string>): Map<string, number> {
  const n = new Map<string, number>();
  for (const x of list) {
    const once = new Set<string>();
    for (const w of x.text.split(/[^\p{L}\p{N}_-]+/u)) {
      const key = w.toLowerCase().replace(/^-+|-+$/g, '').replace(/s$/, '');
      if (key.length < 4 || key.length > 24 || /\d/.test(key) || PLAIN.has(key) || PLAIN.has(w.toLowerCase())) continue;
      once.add(key);
      if (written && !written.has(key)) written.set(key, /^\p{Lu}\p{Ll}/u.test(w) ? w.toLowerCase() : w);
    }
    for (const k of once) n.set(k, (n.get(k) || 0) + 1);
  }
  return n;
}

export const SECRET_NOTE = 'That looks like a password or a key, and memory is plain text, so it isn’t kept there. Take the secret out and save the rest.';

/** Thrown when an agent tries to save a secret, so the chat can say that is why. */
export class SecretNote extends Error {
  constructor() {
    super('Not saved: that looks like a password, key or other secret, and memory never keeps those. Save it without the secret, or leave it. If the owner asked for it, tell them it was not saved and why, without repeating the secret.');
  }
}

/** Common words that say nothing about what a file holds. */
const PLAIN = new Set('about after again also always because been before being between both cannot could does each every from have into itself just keep kept like make made more most must need never note only other over same should since some such than that their them then there these they this those through under until used uses using very want wants what when where which while will with without your owner surfers'.split(' '));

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

/** Something the owner asked to have remembered or forgotten that didn't happen. No words when they held a secret. */
export interface UnsavedNote {
  kind: 'remember' | 'forget';
  text: string;
  secret?: boolean;
}

/** What the chat says about it. */
export function unsavedLine(u: UnsavedNote): string {
  if (u.secret) return 'Not saved to memory: it looks like a password or a key.';
  return u.kind === 'forget' ? 'Couldn’t remove that note from memory. You can delete it on the Memory screen.' : `Couldn’t save this to memory: “${short(u.text, 140)}”. Ask again, or add it on the Memory screen.`;
}

export interface FileInput {
  path?: string;
  shared?: boolean;
  title?: string;
  summary?: string;
}

export class MemoryLibrary {
  constructor(private data: () => Snapshot, private changed: () => void, readonly log: MemoryLog = new MemoryLog()) {}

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

  note(id: string): Note | undefined {
    return this.data().notes.find((n) => n.id === id);
  }

  /** How much of the words of one text another still has, 0 to 1. */
  sharedWords(old: string, text: string): number {
    const was = wordsOf(old);
    const now = wordsOf(text);
    return was.size ? [...was].filter((w) => now.has(w)).length / was.size : 0;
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
   * Notes that these words say again, wholly or partly, closest first: how much of each one's own words are in them, a
   * rare one (a test's name) counting for more than one that is in every note. Very short notes are left out: their few
   * words turn up by chance.
   */
  private alike(pool: Note[], text: string, min: number, except?: string): Note[] {
    const all = pool.filter((n) => n.id !== except).map((n) => ({ n, words: wordsOf(n.text) }));
    const seen = new Map<string, number>();
    for (const { words } of all) for (const w of words) seen.set(w, (seen.get(w) || 0) + 1);
    const weight = (words: Iterable<string>) => [...words].reduce((sum, w) => sum + Math.log((all.length + 1) / ((seen.get(w) || 0) + 1)) + 0.1, 0);
    const now = wordsOf(text);
    return all
      .filter(({ words }) => words.size >= 8)
      .map(({ n, words }) => ({ n, share: weight([...words].filter((w) => now.has(w))) / weight(words) }))
      .filter((x) => x.share >= min)
      .sort((x, y) => y.share - x.share)
      .map((x) => x.n);
  }

  /** The note in a file that these words say again. Never one about something else (otherSubject). */
  saidBefore(file: MemoryFile, text: string, except?: string): Note | undefined {
    const own = this.data().notes.filter((n) => n.projectId === file.projectId);
    return this.alike(own, text, SAID_AGAIN, except).find((n) => n.fileId === file.id && !otherSubject(n.text, text));
  }

  /** Close notes anywhere this project sees, for the agent that just saved one: it may repeat or correct them. */
  close(projectId: string, text: string, except?: string): Note[] {
    return this.alike(this.data().notes.filter((n) => n.projectId === projectId || n.projectId === SHARED_MEMORY), text, CLOSE, except).slice(0, CLOSE_MAX);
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
    if (looksSecret(words)) throw new HttpError(400, SECRET_NOTE);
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
    this.log.dropProject(projectId);
  }

  // ---------- recent changes ----------

  private record(at: { projectId: string; taskId?: string }, from: string, c: MemoryChange): void {
    this.log.add({ ...c, id: newId('mc'), projectId: at.projectId, ...(at.taskId ? { taskId: at.taskId } : {}), from, at: Date.now() });
  }

  private where(f?: MemoryFile): Pick<MemoryChange, 'path' | 'shared'> {
    return f ? { path: f.path, ...(f.projectId === SHARED_MEMORY ? { shared: true } : {}) } : {};
  }

  private fileOfNote(n: Note): MemoryFile | undefined {
    return n.fileId ? this.files.find((f) => f.id === n.fileId) : undefined;
  }

  /** What changed in a project's memory and in the shared library, newest first. */
  changes(projectId: string): MemoryChangeView[] {
    const notes = new Map(this.data().notes.map((n) => [n.id, n]));
    return this.log
      .all()
      .filter((e) => e.projectId === projectId || e.shared)
      .map(({ before: _b, removed: _r, newFile: _f, ...e }) => {
        const n = notes.get(e.noteId);
        const asLeft = !!n && n.text === e.text;
        return { ...e, canUndo: !e.undone && (e.kind === 'removed' ? !n : asLeft), canEdit: !e.undone && e.kind !== 'removed' && asLeft };
      })
      .reverse();
  }

  /** Undo in Recent changes: takes a save, change or removal back. What you put back is yours: agents leave it alone. */
  undo(id: string): void {
    const e = this.log.get(id);
    if (!e) throw new HttpError(404, 'Nothing to undo');
    if (e.undone) return;
    const d = this.data();
    const n = d.notes.find((x) => x.id === e.noteId);
    const known = (fileId?: string) => !!fileId && this.files.some((f) => f.id === fileId);
    if (e.kind !== 'removed' && n && n.text !== e.text) throw new HttpError(409, 'That note has changed again since. Undo the newer change first.');
    if (e.kind === 'saved') {
      d.notes = d.notes.filter((x) => x.id !== e.noteId);
      // A file the agent made for this note goes too, if nothing else went into it since.
      if (e.newFile && known(e.newFile) && !this.notesOf(e.newFile).length) this.deleteFile(e.newFile);
    } else if (e.kind === 'updated') {
      if (!n) throw new HttpError(409, 'That note was deleted since');
      // Back in its place too, unless that file is gone.
      if (e.before && (!e.before.fileId || known(e.before.fileId))) Object.assign(n, { fileId: e.before.fileId, projectId: e.before.projectId, source: e.before.source, at: e.before.at });
      n.text = e.before?.text || e.was || n.text;
      delete n.was;
      delete n.changedAt;
      Object.assign(n, { unseen: false, yours: true });
    } else if (!n && e.removed) {
      const back: Note = { ...e.removed, unseen: false, yours: true };
      // Its file was deleted since: it comes back among the project's older notes.
      if (back.fileId && !known(back.fileId)) {
        delete back.fileId;
        if (back.projectId === SHARED_MEMORY) back.projectId = d.projects.some((p) => p.id === e.projectId) ? e.projectId : back.projectId;
      }
      d.notes.push(back);
    }
    e.undone = true;
    this.log.save();
    this.changed();
  }

  /** You deleted a note on the Memory screen. It can be put back from Recent changes. */
  removeByYou(id: string): void {
    const n = this.data().notes.find((x) => x.id === id);
    if (n) this.removeNote(n, { projectId: n.projectId }, 'You');
  }

  removeNote(n: Note, at: { projectId: string; taskId?: string }, from: string): void {
    const d = this.data();
    this.record(at, from, { kind: 'removed', noteId: n.id, text: n.text, removed: { ...n }, ...this.where(this.fileOfNote(n)) });
    d.notes = d.notes.filter((x) => x.id !== n.id);
    this.changed();
  }

  /** New words for a note, with the old ones shown on Memory for a day and kept in Recent changes. */
  changeNote(n: Note, a: { text: string; source: string; to?: MemoryFile; yours?: boolean }, at: { projectId: string; taskId?: string }, by = a.source): void {
    const before = { ...n };
    if (a.to) Object.assign(n, { fileId: a.to.id, projectId: a.to.projectId });
    // Only moved: there are no old words to show.
    if (a.text !== before.text) Object.assign(n, { was: before.text, changedAt: Date.now() });
    Object.assign(n, { text: a.text, unseen: true, status: 'kept', source: a.source, ...(a.yours ? { yours: true } : {}) });
    const f = this.fileOfNote(n);
    if (f) Object.assign(f, { unseen: true, updatedAt: Date.now() });
    this.record(at, by, { kind: 'updated', noteId: n.id, text: a.text, was: before.text, before, ...this.where(f) });
    this.changed();
  }

  // ---------- what sessions get ----------

  private hints = new Map<string, { of: string; words: string }>();
  private counts = new Map<string, { of: string; n: Map<string, number> }>();

  /**
   * What a file's index line says it holds. A file a finished task made has only its title as a summary ("Daemon"),
   * which tells no session when to open it: that one adds the words its notes keep coming back to.
   */
  private about(f: MemoryFile, notes: Note[]): string {
    const bare = !f.summary || [f.title, titleFromPath(f.path)].some((t) => noteKey(t) === noteKey(f.summary));
    if (!bare) return f.summary;
    const of = notes.map((n) => n.id + (n.changedAt || '')).join() + f.title;
    let hint = this.hints.get(f.id);
    if (hint?.of !== of) this.hints.set(f.id, (hint = { of, words: this.topWords(f, notes) }));
    return hint.words ? `${f.title}: ${hint.words}` : f.title;
  }

  /** The words most of a file's notes use and other files don't, as they are written there. */
  private topWords(f: MemoryFile, notes: Note[]): string {
    const own = this.data().notes.filter((n) => n.projectId === f.projectId);
    // How many of the library's notes use each word, counted once for all its files.
    const of = own.length + ':' + own.at(-1)?.id;
    let all = this.counts.get(f.projectId);
    if (all?.of !== of) this.counts.set(f.projectId, (all = { of, n: countWords(own) }));
    const written = new Map<string, string>();
    const here = countWords(notes, written);
    const inFile = new Set([...wordsOf(f.path), ...wordsOf(f.title)]);
    return [...here]
      .filter(([w, n]) => !inFile.has(w) && (n > 1 || notes.length < 4))
      .map(([w, n]) => ({ w, score: n * Math.log(1 + own.length / (all!.n.get(w) || 1)) }))
      .sort((x, y) => y.score - x.score || x.w.localeCompare(y.w))
      .slice(0, 8)
      .map((x) => written.get(x.w))
      .join(', ');
  }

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
      return `- ${fileRef(f)}: ${this.about(f, lib.notesOf(f.id))}${full.includes(f) ? ' (in full above)' : ''}`;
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
   * takes its place, so a file doesn't grow by the same fact with every task; `replaces` names the note it corrects.
   * Never in place of your own words, or of a note about what you decided. Every save is in Recent changes.
   */
  save(
    p: Project,
    a: { text: string; path?: string; library?: string; summary?: string; title?: string; source: string; sharedSource?: string; taskId?: string; unseen?: boolean; fold?: boolean; replaces?: string; yours?: boolean },
  ): { note: Note; file?: MemoryFile; made?: boolean } {
    const text = a.text.trim();
    if ([text, a.summary, a.title].some((x) => x && looksSecret(x))) throw new SecretNote();
    const d = this.data();
    const at = { projectId: p.id, ...(a.taskId ? { taskId: a.taskId } : {}) };
    const mark = { ...(a.unseen ? { unseen: true } : {}), ...(a.yours === undefined ? {} : { yours: a.yours }) };
    const named = a.replaces ? this.visibleNote(p.id, a.replaces) : undefined;
    const r = a.path ? splitRef(a.path, a.library) : undefined;
    if (r && !r.path) throw new Error('That path has no name. Use one like design/rules.md.');
    let file = r ? this.find(p.id, r.path!, r.shared) : undefined;
    const old = named || (a.fold && file ? this.saidBefore(file, text) : undefined);
    if (old && !isYours(old)) {
      this.changeNote(old, { text, source: a.source }, at);
      return { note: old, file: this.fileOfNote(old) };
    }
    if (!r) {
      const note: Note = { id: newId('n'), projectId: p.id, text, source: a.source, status: 'kept', at: Date.now(), ...mark };
      d.notes.push(note);
      this.record(at, a.source, { kind: 'saved', noteId: note.id, text });
      this.changed();
      return { note };
    }
    const made = !file;
    if (!file) {
      if (!short(a.summary, 200)) throw new Error(`There is no ${r.path} yet. Prefer a file already in the index; if none fits, call remember again with a one-line summary for the new file.`);
      file = this.createFile(p.id, { path: r.path!, shared: r.shared, summary: a.summary, title: a.title });
    }
    const source = file.projectId === SHARED_MEMORY ? a.sharedSource || a.source : a.source;
    const note: Note = { id: newId('n'), projectId: file.projectId, fileId: file.id, text, source, status: 'kept', at: Date.now(), ...mark };
    d.notes.push(note);
    if (a.unseen) file.unseen = true;
    file.updatedAt = Date.now();
    this.record(at, source, { kind: 'saved', noteId: note.id, text, ...this.where(file), ...(made ? { newFile: file.id } : {}) });
    this.changed();
    return { note, file, made };
  }

  // ---------- agent tools ----------

  /**
   * read_memory, search_memory, remember and forget, for leads, bots and tasks. The chat shows none of it: the agent
   * confirms what the owner asked for in its own words, and `unsaved` hears of anything they asked for that failed
   * (and `saved` when it went through after all), so the app can tell them itself.
   */
  tools(p: Project, t: Task | undefined, heard: { unsaved?: (what: UnsavedNote) => void; saved?: (what: Pick<UnsavedNote, 'kind' | 'text'>) => void } = {}): ToolSpec[] {
    const source = (shared: boolean) => (shared ? `From ${p.name}${t ? ', ' + t.title : ''}` : t ? 'From ' + t.title : 'From chat') + ', ' + day();
    const at = { projectId: p.id, ...(t ? { taskId: t.id } : {}) };
    const fileOfNote = (n: Note) => this.fileOfNote(n);
    const QUIET = 'The chat doesn’t show this. If the owner asked for it, confirm it in a few words of your own; if not, don’t bring it up.';
    const YOURS = (n: Note) => `Left as it is: the owner said or decided this one themselves: "${n.text}" (id ${n.id}). Only something newer from them changes it: if they said so, call this again with asked true. Otherwise leave it.`;
    const ASKED = 'true when the owner themselves asked for this or said it (in the chat, or quoted in your brief). false when it is your own idea.';
    // A failure of something the owner asked for must reach them, whatever the agent goes on to say.
    const guarded = (kind: UnsavedNote['kind'], run: (a: any) => Promise<string>) => async (a: any) => {
      const text = String((kind === 'forget' ? a.id : a.text) || '').trim();
      try {
        const out = await run(a);
        heard.saved?.({ kind, text });
        return out;
      } catch (e) {
        const secret = e instanceof SecretNote;
        if (a.asked === true) heard.unsaved?.({ kind, text: secret ? '' : text, ...(secret ? { secret } : {}) });
        if (!secret && e instanceof Error) e.message += ' Nothing was changed. If you can’t fix this and the owner asked for it, tell them it wasn’t done.';
        throw e;
      }
    };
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
          asked: z.boolean().optional().describe(ASKED),
        },
        run: guarded('remember', async (a) => {
          const text = String(a.text || '').trim();
          if (!text) throw new Error('Give the note some words');
          if ([text, a.summary, a.title].some((x) => x && looksSecret(String(x)))) throw new SecretNote();
          const yours: boolean | undefined = typeof a.asked === 'boolean' ? a.asked : undefined;
          if (a.replaces) {
            const n = this.visibleNote(p.id, a.replaces);
            if (!n) throw new Error(`No note ${a.replaces} in this project's memory. Check the ids in your memory, or search_memory.`);
            if (noteKey(n.text) === noteKey(text) && !a.path) return `Memory already says that: "${n.text}".`;
            if (isYours(n) && !yours) return YOURS(n);
            let to: MemoryFile | undefined;
            let stayed = '';
            if (a.path) {
              const r = splitRef(a.path, a.library);
              to = r.path ? this.find(p.id, r.path, r.shared) : undefined;
              if (!to && r.path && short(a.summary, 200)) to = this.createFile(p.id, { path: r.path, shared: r.shared, summary: a.summary });
              if (!to) stayed = ` There is no ${r.path || a.path} yet, so it stayed where it was; give a summary to make that file.`;
            }
            if (noteKey(n.text) === noteKey(text) && (!to || to.id === n.fileId)) return `Memory already says that: "${n.text}".${stayed}`;
            this.changeNote(n, { text, source: source((to || n).projectId === SHARED_MEMORY), to, yours }, at);
            const f = fileOfNote(n);
            return `Changed the note to: "${text}" (id ${n.id}${f ? ', in ' + fileRef(f) : ''}).${stayed} ${QUIET}`;
          }
          if (!a.path) throw new Error('Say which file it belongs in: pass path from the memory index, like design/rules.md. Prefer an existing file; a new path makes a new file, so give a summary too.');
          const same = this.same(p.id, text);
          if (same) {
            // An agent's own note that the owner now says too is theirs from here on.
            if (yours && !same.yours) (same.yours = true), this.changed();
            return `Already in memory: "${same.text}" (id ${same.id}). Nothing added.`;
          }
          const { note, file, made } = this.save(p, { text, path: a.path, library: a.library, summary: a.summary, source: source(false), sharedSource: source(true), taskId: t?.id, unseen: true, yours });
          const near = this.close(p.id, text, note.id);
          const list = near.map((n) => { const f = fileOfNote(n); return `[${n.id}] "${n.text}" (${f ? fileRef(f) : 'not in a file'}${isYours(n) ? ', from the owner' : ''})`; }).join('\n');
          return (
            `Saved to memory${file ? ` (${fileRef(file)}${made ? ', a new file' : ''})` : ''}: "${text}" (id ${note.id}). ${QUIET}` +
            (near.length ? `\nClose ones already there:\n${list}\nIf yours says the same as one, corrects it or makes it out of date, forget the older one now, so memory doesn't say two things. If they are different facts, leave them.` : '')
          );
        }),
      },
      {
        name: 'forget',
        description: "Remove a note from the owner's memory when they say it's wrong or not wanted, or when a newer note makes it out of date. Use the note's id, shown in brackets.",
        shape: { id: z.string().describe('The id of the memory note to remove'), asked: z.boolean().optional().describe(ASKED) },
        run: guarded('forget', async (a) => {
          const n = this.visibleNote(p.id, String(a.id || ''));
          if (!n) throw new Error(`No note ${a.id} in this project's memory. Check the ids in your memory, or search_memory.`);
          if (isYours(n) && a.asked !== true) return YOURS(n);
          this.removeNote(n, at, source(n.projectId === SHARED_MEMORY));
          return `Removed from memory: "${n.text}". ${QUIET}`;
        }),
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
