// The page a crew member is making right now (server/page-writing.ts): its card stands at the end of the chat, with the
// real page taking shape behind frost as it is written. When the finished card's own picture is there it takes this
// one's place, in the same spot, and the frost lifts (MakingCard and Thumb in artifact.tsx).
import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { LiveText, Message } from '../shared/types';
import { onForgetProfile, profileOf, scoped, type ProfileId } from './active-remote';

export interface Making {
  /** Which page this is: a turn can make more than one. */
  n: number;
  title: string;
  url?: string;
  written: boolean;
}

/** How long a written page waits for the card it became, and a page that says nothing more stays (the server says it again every 5s). */
const LANDS_IN = 6000;
const QUIET_FOR = 30_000;
let count = 0;
const pages = new Map<string, Making>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const subs = new Map<string, Set<() => void>>();

function set(key: string, m: Making | undefined, goesIn = 0) {
  clearTimeout(timers.get(key));
  timers.delete(key);
  if (m) {
    pages.set(key, m);
    timers.set(key, setTimeout(() => set(key, undefined), goesIn));
  } else if (!pages.delete(key)) return;
  for (const f of subs.get(key) || []) f();
}

/** One event about a page, from a profile's server. Another computer's page can't be drawn here: its address is that computer's own. */
export function takePage(ev: LiveText, profile: ProfileId = null) {
  const key = scoped(ev.key, profile);
  const was = pages.get(key);
  if (!ev.page) return void (was && !was.written && set(key, { ...was, written: true }, LANDS_IN));
  const url = profile === null ? ev.page.url : undefined;
  const same = was && !was.written;
  // Nothing new but that it goes on: only the clock starts again.
  if (same && was.title === ev.page.title && was.url === url) {
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => set(key, undefined), QUIET_FOR));
    return;
  }
  set(key, { n: same ? was.n : ++count, title: ev.page.title, url, written: false }, QUIET_FOR);
}

/** What a chat's crew is making now (tests). */
export const makingNow = (key: string): Making | undefined => pages.get(scoped(key));

/** A profile's pages go with its event stream. */
export function clearPages(profile: ProfileId = null) {
  for (const k of [...pages.keys()]) if (profileOf(k) === profile) set(k, undefined);
}
onForgetProfile(clearPages);

/** What a chat draws: the page being made, and the finished card waiting for its picture before it takes over. */
export interface MakingView {
  page?: Making;
  waits?: string;
  ready: () => void;
}

export function useMaking(chat: string, msgs: Message[]): MakingView {
  const key = scoped(chat);
  const sub = useCallback(
    (f: () => void) => {
      const s = subs.get(key) || new Set();
      subs.set(key, s.add(f));
      return () => {
        s.delete(f);
        if (!s.size) subs.delete(key);
      };
    },
    [key],
  );
  const page = useSyncExternalStore(sub, () => pages.get(key));
  const ready = useCallback(() => set(key, undefined), [key]);
  // The first new card after the page began is the page.
  const last = page ? [...msgs].reverse().find((m) => m.role === 'artifact')?.id : undefined;
  const from = useRef<{ n: number; last?: string }>({ n: 0 });
  if (page && from.current.n !== page.n) from.current = { n: page.n, last };
  return { page, waits: page && last !== from.current.last ? last : undefined, ready };
}
