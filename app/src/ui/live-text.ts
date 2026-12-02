// Replies word by word (M06): the words a crew member is writing, from the server's passing "live" events
// (server/live-text.ts). Never part of the snapshot. One entry per chat key ('lead:<id>', 'task:<id>',
// 'thread:<id>'); only the chat showing that key draws again when it changes.
//
// An entry is either being written (text grows) or saved (replacedBy names the message it became). A saved one
// stays on screen until its chat shows that message (no flicker while the window fetches it), and goes on its own
// after a few seconds in case the message never shows (it became a progress note, the turn went on thinking).
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { LiveText } from '../shared/types';

export interface LiveEntry {
  turn: string;
  text: string;
  replacedBy?: string;
}

/** What a chat's own render needs: whether a bubble shows and the message it waits for. Same object while those stay. */
export interface LiveMeta {
  on: boolean;
  replacedBy?: string;
}

const OFF: LiveMeta = { on: false };
/**
 * Text this short on one line may still turn out to be a progress note (a tool call follows it): it is written in
 * the working line, as notes are, and becomes a bubble only once it is longer than a note.
 */
const NOTE_MAX = 160;
export const longerThanNote = (text: string) => text.length > NOTE_MAX || text.trim().includes('\n');
const SAVED_FOR = 5000;
/** Words being written that hear nothing more for this long (a lost end, a stream that dropped) go: no bubble stays. */
const QUIET_FOR = 15_000;
const quiet = new Map<string, ReturnType<typeof setTimeout>>();
const entries = new Map<string, LiveEntry>();
const metas = new Map<string, LiveMeta>();
const subs = new Map<string, Set<() => void>>();

function set(key: string, e: LiveEntry | undefined) {
  if (e) entries.set(key, e);
  else entries.delete(key);
  const was = metas.get(key) || OFF;
  const on = !!e && !!e.text.trim() && longerThanNote(e.text);
  if (was.on !== on || was.replacedBy !== e?.replacedBy) metas.set(key, on ? { on, replacedBy: e?.replacedBy } : OFF);
  for (const f of subs.get(key) || []) f();
}

/** One event from the server. */
export function takeLive(ev: LiveText) {
  const was = entries.get(ev.key);
  if (ev.clear || ev.end) {
    if (!was || was.turn !== ev.turn) return;
    // The turn ended on a saved block: keep it until its message shows.
    if (ev.end && ev.replacedBy && was.replacedBy === ev.replacedBy) return;
    return set(ev.key, undefined);
  }
  const e: LiveEntry = { turn: ev.turn, text: ev.text, ...(ev.replacedBy ? { replacedBy: ev.replacedBy } : {}) };
  set(ev.key, e);
  clearTimeout(quiet.get(ev.key));
  quiet.set(ev.key, setTimeout(() => entries.get(ev.key) === e && set(ev.key, undefined), e.replacedBy ? SAVED_FOR : QUIET_FOR));
}

/** What a chat shows live now (tests). */
export const liveNow = (key: string): LiveEntry | undefined => entries.get(key);

/** The chat drew the saved message: the bubble's job is done. */
export function dropLive(key: string, replacedBy: string) {
  if (entries.get(key)?.replacedBy === replacedBy) set(key, undefined);
}

/** Every entry goes (the event stream dropped: the server sends what is still being written when it opens again). */
export function clearLive() {
  for (const k of [...entries.keys()]) set(k, undefined);
}

function subscribe(key: string, f: () => void) {
  let s = subs.get(key);
  if (!s) subs.set(key, (s = new Set()));
  s.add(f);
  return () => void s!.delete(f);
}

/** The text being written in this chat, drawing again with each event. */
export function useLive(key: string): LiveEntry | undefined {
  return useSyncExternalStore(
    (f) => subscribe(key, f),
    () => entries.get(key),
  );
}

/** The words being written while they are still short enough to be a note (for the working line), else ''. */
export function useLiveNote(key: string): string {
  return useSyncExternalStore(
    (f) => subscribe(key, f),
    () => {
      const e = entries.get(key);
      return e && !e.replacedBy && !longerThanNote(e.text) ? e.text.trim() : '';
    },
  );
}

/** Whether this chat has a live bubble, drawing again only when it comes, goes or is saved. */
export function useLiveMeta(key: string): LiveMeta {
  return useSyncExternalStore(
    (f) => subscribe(key, f),
    () => metas.get(key) || OFF,
  );
}

/** The value, at most once per `ms`, the newest always last: a growing reply isn't parsed again on every event. */
export function useThrottled<T>(value: T, ms = 100): T {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    const wait = last.current + ms - Date.now();
    if (wait <= 0) {
      last.current = Date.now();
      setShown(value);
      return;
    }
    const t = setTimeout(() => {
      last.current = Date.now();
      setShown(value);
    }, wait);
    return () => clearTimeout(t);
  }, [value, ms]);
  return shown;
}

/**
 * Half-written Markdown made to look sane while it grows: an open code fence already reads as a code block
 * (CommonMark runs it to the end); a bold or inline code mark that isn't closed yet is closed for now.
 */
export function tidyPartial(text: string): string {
  const fences = (text.match(/^[ \t]*(```|~~~)/gm) || []).length;
  if (fences % 2) return text;
  // Only the part after the last fence can hold an open mark that matters.
  const at = text.lastIndexOf('```');
  const tail = at < 0 ? text : text.slice(at + 3);
  let out = text;
  if ((tail.match(/`/g) || []).length % 2) out += '`';
  else if ((tail.match(/\*\*/g) || []).length % 2) out += '**';
  return out;
}
