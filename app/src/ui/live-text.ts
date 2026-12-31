// Replies word by word (M06): the words a crew member is writing, from the server's passing "live" events
// (server/live-text.ts). Never part of the snapshot. One entry per chat key ('lead:<id>', 'task:<id>',
// 'thread:<id>') and profile (scoped()); only the chat showing that key draws again when it changes.
//
// An entry is either being written (text grows) or saved (replacedBy names the message it became). A saved one
// stays on screen until its chat shows that message (no flicker while the window fetches it), and goes on its own
// after a few seconds in case the message never shows (it became a progress note, the turn went on thinking).
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { LiveText } from '../shared/types';
import { clearPages, takePage } from './making';
import { onForgetProfile, profileOf, scoped, type ProfileId } from './active-remote';

export interface LiveEntry {
  turn: string;
  text: string;
  replacedBy?: string;
}

/** What a chat's own render needs: whether a bubble shows and the message it waits for. Same object while those stay. */
export interface LiveMeta {
  on: boolean;
  replacedBy?: string;
  /** Saved, but too short to have been a bubble: its words stay in the working line until its message shows. */
  note?: true;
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
  if (was.on !== on || was.replacedBy !== e?.replacedBy) metas.set(key, on ? { on, replacedBy: e?.replacedBy } : e?.replacedBy ? { on, replacedBy: e.replacedBy, note: true } : OFF);
  for (const f of subs.get(key) || []) f();
}

/** One event from the server of a profile (this computer's own unless said). */
export function takeLive(ev: LiveText, profile: ProfileId = null) {
  if (ev.page !== undefined) return takePage(ev, profile);
  const key = scoped(ev.key, profile);
  const was = entries.get(key);
  if (ev.clear || ev.end) {
    if (!was || was.turn !== ev.turn) return;
    // The turn ended on a saved block: keep it until its message shows.
    if (ev.end && ev.replacedBy && was.replacedBy === ev.replacedBy) return;
    return set(key, undefined);
  }
  const e: LiveEntry = { turn: ev.turn, text: ev.text, ...(ev.replacedBy ? { replacedBy: ev.replacedBy } : {}) };
  set(key, e);
  clearTimeout(quiet.get(key));
  quiet.set(key, setTimeout(() => entries.get(key) === e && set(key, undefined), e.replacedBy ? SAVED_FOR : QUIET_FOR));
}

/** What a chat shows live now (tests). */
export const liveNow = (key: string): LiveEntry | undefined => entries.get(scoped(key));

/** The chat drew the saved message: the bubble's job is done. */
export function dropLive(key: string, replacedBy: string) {
  if (entries.get(scoped(key))?.replacedBy === replacedBy) set(scoped(key), undefined);
}

/** A profile's entries go (its event stream dropped: the server sends what is still being written when it opens again). */
export function clearLive(profile: ProfileId = null) {
  for (const k of [...entries.keys()]) if (profileOf(k) === profile) set(k, undefined);
  clearPages(profile);
}
onForgetProfile(clearLive);

function subscribe(key: string, f: () => void) {
  let s = subs.get(key);
  if (!s) subs.set(key, (s = new Set()));
  s.add(f);
  return () => {
    s!.delete(f);
    if (s!.size === 0) subs.delete(key);
  };
}

/** The text being written in this chat, drawing again with each event. */
export function useLive(chat: string): LiveEntry | undefined {
  const key = scoped(chat);
  const sub = useCallback((f: () => void) => subscribe(key, f), [key]);
  return useSyncExternalStore(sub, () => entries.get(key));
}

/**
 * The words being written while they are still short enough to be a note (for the working line), else ''. Saved ones
 * stay until their message shows, so the line never goes back to "Thinking" for a moment in between.
 */
export function useLiveNote(chat: string): string {
  const key = scoped(chat);
  const sub = useCallback((f: () => void) => subscribe(key, f), [key]);
  return useSyncExternalStore(sub, () => {
    const e = entries.get(key);
    return e && !longerThanNote(e.text) ? e.text.trim() : '';
  });
}

/** Whether this chat has a live bubble, drawing again only when it comes, goes or is saved. */
export function useLiveMeta(chat: string): LiveMeta {
  const key = scoped(chat);
  const sub = useCallback((f: () => void) => subscribe(key, f), [key]);
  return useSyncExternalStore(sub, () => metas.get(key) || OFF);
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

const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})/;
const HEADING = /^[ \t]*#{1,6}\s/;
const HR = /^[ \t]*(?:[-*_][ \t]*){3,}$/;
const STANDALONE_QUOTE = /^[ \t]*>[ \t]*\[!(?:WARNING|CAUTION|IMPORTANT|NEXT|CHOOSE|CHOICE)\b/i;

function isWideFence(block: string): boolean {
  if (!FENCE_OPEN.test(block)) return false;
  const lines = block.split('\n');
  // Strip opening/closing fence lines when counting code body size (matches wideCode in reply-format.ts).
  const body = lines.slice(1, lines.length > 1 && FENCE_OPEN.test(lines[lines.length - 1]) ? -1 : undefined);
  return body.length > 12 || body.some((l) => l.length > 60);
}

function isTableBlock(block: string): boolean {
  const lines = block.split('\n');
  return lines.length >= 2 && lines[0].includes('|') && /^[ \t]*\|?[\s:-]+\|[\s|:-]*$/.test(lines[1]);
}

function isParagraphBlock(block: string): boolean {
  const first = block.trimStart();
  if (!first) return false;
  return !/^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|~~~|\|)/.test(first) && !HR.test(block);
}

/**
 * Splits a streaming Markdown reply into completed bubble chunks (`frozen`, parsed once and memoized)
 * and the active trailing chunk (`tail`, re-parsed as tokens arrive).
 *
 * Chunk boundaries mirror `replyBubbles()` in `reply-format.ts` (headings, horizontal rules, tables,
 * wide code fences, callouts/choice blocks, and 3+ blocks >= 700 chars), so frozen chunks render the
 * exact same `div.ab` bubbles as the final saved reply with O(1) incremental parsing cost per tick.
 */
export function splitMarkdownBlocks(text: string): { frozen: string[]; tail: string } {
  if (!text) return { frozen: [], tail: '' };
  // Step 1: split into top-level blocks without breaking inside fenced code blocks.
  const lines = text.split('\n');
  const blocks: string[] = [];
  let cur: string[] = [];
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    if (fenceChar) {
      cur.push(line);
      const close = new RegExp(`^[ \\t]*${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (close.test(line)) {
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    const open = FENCE_OPEN.exec(line);
    if (open) {
      // A code fence directly after text without a blank line still starts a new top-level block.
      if (cur.some((l) => l.trim())) {
        blocks.push(cur.join('\n'));
        cur = [];
      }
      fenceChar = open[1][0];
      fenceLen = open[1].length;
      cur.push(line);
      continue;
    }
    if (!line.trim()) {
      if (cur.length) {
        blocks.push(cur.join('\n'));
        cur = [];
      }
      continue;
    }
    cur.push(line);
  }
  if (cur.length) blocks.push(cur.join('\n'));

  if (blocks.length <= 1) return { frozen: [], tail: text };

  // Step 2: group blocks into replyBubbles-aligned chunks; freeze every chunk before the active tail.
  const chunks: string[] = [];
  let group: string[] = [];
  let size = 0;
  const flush = () => {
    if (group.length) {
      chunks.push(group.join('\n\n'));
      group = [];
      size = 0;
    }
  };

  for (const b of blocks) {
    if (HR.test(b)) {
      flush();
      continue;
    }
    if (STANDALONE_QUOTE.test(b) || isTableBlock(b) || isWideFence(b)) {
      flush();
      chunks.push(b);
      continue;
    }
    if (HEADING.test(b) || (isParagraphBlock(b) && group.length >= 3 && size >= 700)) {
      flush();
    }
    group.push(b);
    size += b.length;
  }
  flush();

  if (chunks.length <= 1) return { frozen: [], tail: text };
  return { frozen: chunks.slice(0, -1), tail: chunks[chunks.length - 1] };
}
