import { useEffect, useReducer, useRef } from 'react';
import type { ChangeFile, DiffText, DiffTexts, HostFile, RepoChanges } from '../shared/types';
import { fileTree, parseUnifiedDiff, type ParsedLine } from '../shared/pr-view';
import { forgetIn, getActiveRemote, onForgetProfile, profileOf, scoped, type ProfileId } from './active-remote';
import { colourDiff, type Colours } from './review-colour';

/*
 * The files of the pull requests open in the PR viewer. Opening one reads its list, then every file's diff in one go
 * while the first file shows, so going from file to file only draws. Binary files are never asked for; generated and
 * very long ones come when they are opened.
 *
 * A diff is current only while its v is the one in the newest list. An old one is never shown as if it were current:
 * it is marked (old) from the moment something may have changed until the new list, and its new diff, are here.
 *
 * All of it lives only while the viewer is open (letGoOfFiles). Only where you were in each file stays. Both are kept per
 * profile (scoped()): two profiles can hold pull requests with the same ids.
 */

export type FileList = Pick<RepoChanges, 'baseBranch' | 'files' | 'uncommitted' | 'behind' | 'behindOverlap'> & { source?: 'copy' | 'host'; files: (ChangeFile & Pick<HostFile, 'patch'>)[] };

export interface FilesSource {
  list(): Promise<FileList>;
  file(path: string): Promise<DiffText>;
  all(): Promise<DiffTexts>;
}

/** One file as it can be shown right now. */
export interface OpenDiff {
  diff?: DiffText;
  lines?: ParsedLine[];
  html?: Colours;
  /** It may no longer be the file's diff: a newer one is on its way. */
  old: boolean;
  error?: string;
}

/** Up to this many changed lines, one read of everything is as quick as one file, so the first file isn't asked for apart. */
const SMALL_LINES = 3000;
/** Lines kept ready to draw (parsed and coloured) around the open file; the rest wait as plain text. */
const READY_LINES = 40_000;
/** Pull requests whose files are kept while the viewer is open, and how much text in all. */
const MAX_SETS = 4;
const MAX_TEXT = 16_000_000;
/** How often a crew member's running work is looked at. */
export const BUSY_MS = 5000;
/** A list looked at this long ago may have changed since, when nothing kept an eye on it. */
const FRESH_MS = 5000;

interface Held {
  v: string;
  diff: DiffText;
  lines?: ParsedLine[];
  html?: Colours;
  coloured?: boolean;
}

/** Runs a colouring; swapped out in tests. */
export type Colourer = (path: string, lines: ParsedLine[]) => Promise<Colours>;

export class PrFiles {
  list?: FileList;
  /** Why the newest look at the list failed. What shows is from the look before. */
  error?: string;
  /** Something changed (a push, a commit), and the new list isn't here yet. */
  suspect = false;
  usedAt = 0;
  private sig?: string;
  private json = '';
  private byPath = new Map<string, FileList['files'][number]>();
  private held = new Map<string, Held>();
  private failed = new Map<string, string>();
  /** What each file's diff is being asked for as. */
  private asking = new Map<string, string>();
  /** Left out of the read of everything (too much in all), by v: read when opened. */
  private later = new Map<string, string>();
  private reading?: Promise<void>;
  private again = false;
  private checkedAt = 0;
  private shown = '';
  private order: string[] = [];
  private colouring = false;
  private gone = false;
  private subs = new Set<() => void>();

  constructor(private source: FilesSource, private colour: Colourer = colourDiff) {}

  subscribe = (f: () => void) => (this.subs.add(f), () => void this.subs.delete(f));
  private emit() {
    this.subs.forEach((f) => f());
  }

  /** Letting go: nothing asked for from now on, and answers on their way are dropped. */
  close() {
    this.gone = true;
    this.held.clear();
    this.failed.clear();
  }

  get size() {
    let n = 0;
    for (const h of this.held.values()) n += h.diff.diff.length;
    return n;
  }

  /** Looks at the list when what it depends on (the head commit, the state, the copy) is new, or it's a while ago. */
  sync(sig: string) {
    this.usedAt = Date.now();
    const same = this.sig === sig;
    this.sig = sig;
    // Already on its way.
    if (same && this.reading) return;
    if (!same || !this.list || Date.now() - this.checkedAt > FRESH_MS) void this.refresh(true);
  }

  /** Reads the list again. suspect: something is known to have changed, so what shows is marked until it's here. */
  refresh(suspect = false): Promise<void> {
    if (this.gone) return Promise.resolve();
    if (suspect && !this.suspect) {
      this.suspect = true;
      this.emit();
    }
    if (this.reading) {
      // That look may have begun before the change.
      this.again ||= suspect;
      return this.reading;
    }
    this.reading = this.look().finally(() => (this.reading = undefined));
    return this.reading;
  }

  private async look() {
    do {
      this.again = false;
      try {
        const list = await this.source.list();
        if (this.gone) return;
        this.error = undefined;
        if (!this.again) {
          this.suspect = false;
          this.checkedAt = Date.now();
        }
        this.take(list);
      } catch (e) {
        if (this.gone) return;
        this.error = (e as Error).message;
        this.emit();
        return;
      }
    } while (this.again);
  }

  private take(list: FileList) {
    const json = JSON.stringify(list);
    if (json !== this.json) {
      this.json = json;
      // Unchanged files stay the same objects, so their rows don't draw again.
      const files = list.files.map((f) => {
        const had = this.byPath.get(f.path);
        return had && JSON.stringify(had) === JSON.stringify(f) ? had : f;
      });
      this.list = { ...list, files };
      this.byPath = new Map(files.map((f) => [f.path, f]));
      this.order = fileTree(files).flatMap((g) => g.files.map((f) => f.path));
      for (const p of this.held.keys()) if (!this.byPath.has(p)) this.held.delete(p);
      for (const p of this.later.keys()) if (this.later.get(p) !== this.byPath.get(p)?.v) this.later.delete(p);
      this.failed.clear();
      if (list.source === 'host') for (const f of files) this.hold(f.path, f.v || '', hostDiff(f));
      this.fill();
    }
    this.emit();
  }

  private hold(path: string, v: string, diff: DiffText) {
    const had = this.held.get(path);
    // The same diff under another v (committed since, or touched): what's drawn stays as it is.
    this.held.set(path, had && had.diff.diff === diff.diff && had.diff.truncated === diff.truncated ? { ...had, v } : { v, diff });
  }

  private missing(f: ChangeFile) {
    return !f.binary && this.held.get(f.path)?.v !== (f.v || '');
  }

  /** Asks for the diffs the list says are missing: all in one go, and the open file on its own when that is quicker. */
  private fill() {
    const files = this.list?.files || [];
    if (this.list?.source === 'host') return this.ready();
    const open = this.byPath.get(this.shown) || this.byPath.get(this.order[0]);
    const need = files.filter((f) => this.missing(f) && !f.big && this.later.get(f.path) !== f.v && this.asking.get(f.path) !== f.v);
    const few = need.length <= 3;
    if (open && this.missing(open) && (few || open.big || need.reduce((n, f) => n + f.added + f.removed, 0) > SMALL_LINES)) void this.one(open);
    if (few) for (const f of need) void (f !== open && this.one(f));
    else void this.every(need);
    this.ready();
  }

  private async one(f: ChangeFile) {
    const v = f.v || '';
    if (this.asking.get(f.path) === v) return;
    this.asking.set(f.path, v);
    this.failed.delete(f.path);
    try {
      const diff = await this.source.file(f.path);
      if (this.gone) return;
      this.hold(f.path, v, diff);
    } catch (e) {
      if (this.gone) return;
      this.failed.set(f.path, (e as Error).message);
    } finally {
      if (this.asking.get(f.path) === v) this.asking.delete(f.path);
    }
    this.landed(f.path);
  }

  private async every(need: ChangeFile[]) {
    const want = new Map(need.map((f) => [f.path, f.v || '']));
    for (const [p, v] of want) this.asking.set(p, v);
    let got: DiffTexts = { files: [] };
    try {
      got = await this.source.all();
    } catch {
      // Each file is asked for on its own when it's opened.
    }
    if (this.gone) return;
    for (const [p, v] of want) if (this.asking.get(p) === v) this.asking.delete(p);
    for (const { path, ...diff } of got.files) {
      const v = want.get(path);
      const f = this.byPath.get(path);
      if (v !== undefined && f && this.missing(f)) this.hold(path, v, diff);
      want.delete(path);
    }
    for (const [p, v] of want) this.later.set(p, v);
    trim();
    this.landed(this.shown);
  }

  /** An answer is here: the open file shows it, and whatever changed meanwhile is asked for again. */
  private landed(path: string) {
    const f = this.byPath.get(this.shown);
    if (f && this.missing(f) && !this.failed.has(f.path)) void this.one(f);
    this.ready();
    if (path === this.shown) this.emit();
  }

  /** The file on screen. It's asked for when it isn't here yet, and the ones beside it are made ready. */
  show(path: string) {
    this.shown = path;
    const f = this.byPath.get(path);
    if (f && this.missing(f) && this.list?.source !== 'host') {
      this.failed.delete(path);
      void this.one(f);
    }
    const at = this.order.indexOf(path);
    for (const p of [this.order[at + 1], this.order[at - 1]]) {
      const near = p ? this.byPath.get(p) : undefined;
      if (near && !near.big && this.missing(near) && this.later.has(near.path)) void this.one(near);
    }
    this.ready();
  }

  /** Try again, on a file that couldn't be read. */
  retry(path: string) {
    this.show(path);
    this.emit();
  }

  /** What can be drawn for a file right now. Turning its text into lines takes a millisecond or two, once. */
  peek(path: string): OpenDiff {
    const f = this.byPath.get(path);
    if (!f) return { old: false };
    if (f.binary) return { diff: { diff: '', binary: true }, lines: [], old: false };
    const h = this.held.get(path);
    if (!h) return { old: false, error: this.failed.get(path) };
    h.lines ??= parseUnifiedDiff(h.diff.diff);
    return { diff: h.diff, lines: h.lines, html: h.html, old: this.suspect || h.v !== (f.v || ''), error: this.failed.get(path) };
  }

  /**
   * The next file to colour: the open one, then its neighbours outwards, up to READY_LINES. Once they are all done, the
   * files further away let their lines go; their text stays, and turning that into lines again takes a moment.
   */
  private nextToColour(): { path: string; h: Held } | undefined {
    const at = Math.max(0, this.order.indexOf(this.shown));
    const near = new Set<Held>();
    let room = READY_LINES;
    for (let d = 0; d < this.order.length && room > 0; d++) {
      for (const path of d ? [this.order[at + d], this.order[at - d]] : [this.order[at]]) {
        const h = path === undefined ? undefined : this.held.get(path);
        if (!h) continue;
        h.lines ??= parseUnifiedDiff(h.diff.diff);
        if (!h.coloured) return { path, h };
        room -= h.lines.length;
        near.add(h);
      }
    }
    for (const h of this.held.values()) if (!near.has(h)) (delete h.lines, delete h.html, delete h.coloured);
    return undefined;
  }

  /** Colours them one at a time, so the open file never waits for more than one other. */
  private ready() {
    if (this.colouring || this.gone) return;
    this.colouring = true;
    void (async () => {
      for (let next = this.nextToColour(); next && !this.gone; next = this.nextToColour()) {
        const { path, h } = next;
        const html = await this.colour(path, h.lines!).catch(() => null);
        h.coloured = true;
        if (html && html.length === h.lines?.length) h.html = html;
        if (path === this.shown && !this.gone) this.emit();
      }
      this.colouring = false;
    })();
  }
}

/** The host's own patch: the only source once a pull request's copy is gone. */
function hostDiff(f: ChangeFile & Pick<HostFile, 'patch'>): DiffText {
  return { diff: f.patch || '', ...(f.binary || (!f.patch && f.added + f.removed === 0 && f.status !== 'R') ? { binary: true } : {}) };
}

// ---------- the open ones ----------

const sets = new Map<string, PrFiles>();
let viewers = 0;

export function filesOf(key: string, source: () => FilesSource): PrFiles {
  const k = scoped(key);
  let s = sets.get(k);
  if (!s) sets.set(k, (s = new PrFiles(source())));
  return s;
}

/** Keeps the newest few pull requests' files, and not more text than MAX_TEXT. */
function trim() {
  const byAge = [...sets].sort((a, b) => b[1].usedAt - a[1].usedAt);
  let text = 0;
  byAge.forEach(([key, s], i) => {
    text += s.size;
    if (i > 0 && (i >= MAX_SETS || text > MAX_TEXT)) (s.close(), sets.delete(key));
  });
}

/** Lets go of every file, or of one profile's. */
export function letGoOfFiles(only?: ProfileId) {
  for (const [key, s] of [...sets]) if (only === undefined || profileOf(key) === only) (s.close(), sets.delete(key));
}

/** The viewer is open: when the last one closes, every file is let go of. A profile's go at once when you switch away. */
export function useFilesKept() {
  useEffect(() => {
    viewers++;
    const mine = getActiveRemote();
    return () => {
      viewers--;
      if (getActiveRemote() !== mine) letGoOfFiles(mine);
      // A moment later, since going full screen closes one and opens the next.
      setTimeout(() => viewers || letGoOfFiles());
    };
  }, []);
}

/**
 * A pull request's files, kept up to date while it shows: when sig changes, every few seconds while its crew member
 * works on it (busy), and when you come back to the window.
 */
export function usePrFiles(key: string, sig: string, busy: boolean, source: () => FilesSource): PrFiles {
  const files = filesOf(key, source);
  const [, draw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => files.subscribe(draw), [files]);
  useEffect(() => (files.sync(sig), trim()), [files, sig]);
  const was = useRef(busy);
  useEffect(() => {
    // Its last edits, once it stops.
    if (was.current && !busy) void files.refresh();
    was.current = busy;
    if (!busy) return;
    const t = setInterval(() => !document.hidden && void files.refresh(), BUSY_MS);
    return () => clearInterval(t);
  }, [files, busy]);
  useEffect(() => {
    const back = () => void files.refresh();
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [files]);
  return files;
}

// ---------- where you were ----------

/** The line at the top of a file's view, by its number (old: a removed line), and how far it is scrolled past. */
export interface Place {
  no: number;
  old?: boolean;
  off: number;
  /** Bring it to the middle instead ("Show in file"). */
  mid?: boolean;
}

/** What each pull request showed last: its tab, its file, and your place in each file. Small, so it outlives closing. */
export interface Spot {
  sub?: string;
  file?: string;
  /** The last "Show in file" it went to, so coming back doesn't go there again. */
  jumped?: number;
  at: Map<string, Place>;
}

const spots = new Map<string, Spot>();

export function spotOf(key: string): Spot {
  const k = scoped(key);
  const s = spots.get(k) || { at: new Map() };
  spots.delete(k);
  spots.set(k, s);
  if (spots.size > 60) spots.delete(spots.keys().next().value!);
  return s;
}

onForgetProfile((id) => (letGoOfFiles(id), forgetIn(spots, id)));
