import { useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Message } from '../shared/types';
import { D, reduced } from './motion';
import { toast, toastError } from './menu';
import { usePending, usePendingList, tapPending, retryPending, sendTapped, dropPending, useJustSent } from './pending-send';
import { Icon } from './ui';

/*
 * Tapping something the app offers (a suggestion, a choice, a pull request's Merge) in one press-and-wait, so it always
 * answers at once and goes once (owner's pick, 2026-12-23):
 *   press     the button goes grey and fills back up over HOLD_MS, with Undo beside it. Another press on it does
 *             nothing; pressing another offer in the same chat switches to that one.
 *   sent      the full button slides into the chat as your message, or into the queue when the crew member is busy
 *             (pending-send.ts). The message says Sending when it takes long, then Sent.
 *   not sent  the message stays with Try again and Cancel.
 * The key goes with it: the server takes a key once, from any device (QueueManager.seenIdempotencyKey).
 */
export const HOLD_MS = 2000;

export interface Tap {
  /** The chat it lands in, named as in pending-send.ts. One offer waits per chat. */
  chat: string;
  /** Same offer, same key, on every device (tapKey in shared/next-steps.ts). */
  key: string;
  /** What tells offers with one key apart: the options of a choice card. */
  label: string;
  /** Your message, as the chat shows it. */
  text: string;
  run: () => Promise<unknown>;
  /** The chat isn't on screen here: what to say once it went. A failure is said in red instead of on the message. */
  away?: string;
  /** Looked at when the wait ends: the offer no longer holds (its pull request was merged meanwhile), so nothing goes. */
  stale?: () => boolean;
}

/** by: the button that was pressed. Only it fills and has Undo, even when another on screen offers the same. */
interface Held { tap: Tap; at: number; timer: ReturnType<typeof setTimeout>; by?: number }
let held = new Map<string, Held>();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
const idOf = (t: Pick<Tap, 'key' | 'label'>) => t.key + '\n' + t.label;
const same = (a: Pick<Tap, 'key' | 'label'>, b: Pick<Tap, 'key' | 'label'>) => idOf(a) === idOf(b);

function letGo(chat: string) {
  const h = held.get(chat);
  if (!h) return;
  clearTimeout(h.timer);
  held = new Map(held);
  held.delete(chat);
}

function go(tap: Tap) {
  // Read before the button leaves, so the message can slide in from where it was.
  const el = typeof document === 'undefined' ? null : document.querySelector(`.tap-held[data-tap="${CSS.escape(idOf(tap))}"]`);
  const r = el?.getBoundingClientRect();
  letGo(tap.chat);
  if (tap.stale?.()) toast('That suggestion is out of date, so nothing was sent');
  else {
    if (r && !tap.away) landing.set(tap.key, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
    void sendTapped(tap).then((e) => {
      if (tap.away) e ? toastError(e.message) : toast(tap.away);
    });
  }
  emit();
}

/** Presses an offer. by: the button pressed (useButton). now: no wait, for one picked in a menu or already put together by you (several choices at once). */
export function pressTap(tap: Tap, now = false, by?: number) {
  const p = tapPending(tap.chat);
  // One on its way or not sent yet has this chat; pressing the one that failed tries it again.
  if (p) return void (p.failed && p.key === tap.key && retryPending(p.id));
  const h = held.get(tap.chat);
  if (h && same(h.tap, tap)) return;
  letGo(tap.chat);
  if (now) return go(tap);
  held = new Map(held).set(tap.chat, { tap, at: Date.now(), timer: setTimeout(() => go(tap), HOLD_MS), by });
  emit();
}

/** A button that offers the same takes the wait over when the pressed one is gone, such as after coming back to the chat. */
export function claimTap(by: number, chat: string, offer: Pick<Tap, 'key' | 'label'>) {
  const h = held.get(chat);
  if (!h || h.by !== undefined || !same(h.tap, offer)) return;
  held = new Map(held).set(chat, { ...h, by });
  emit();
}

/** The button leaves the screen. What it was pressed for still goes when its time is up. */
export function releaseTap(by: number) {
  for (const [chat, h] of held) {
    if (h.by !== by) continue;
    held = new Map(held).set(chat, { ...h, by: undefined });
    emit();
  }
}

/** When this very button was pressed, while its offer waits. */
export function heldAt(by: number, chat: string, offer: Pick<Tap, 'key' | 'label'>): number | undefined {
  const h = held.get(chat);
  return h && h.by === by && same(h.tap, offer) ? h.at : undefined;
}

let buttons = 0;

/** Undo: nothing was sent, and the offers are as they were. */
export function undoTap(chat: string) {
  letGo(chat);
  emit();
}

/** Sends what still waits, now: the window is closing, or another account is about to be shown. */
export function flushTaps() {
  for (const h of [...held.values()]) go(h.tap);
}

/** The offer waiting in a chat, if any. */
export const useHeld = (chat: string): Held | undefined => useSyncExternalStore(subscribe, () => held.get(chat));

/** How one button's offer stands: waiting out its two seconds, on its way, or neither. busy: another one of the chat is on its way. */
export function useTap(chat: string, key: string, label: string) {
  const [by] = useState(() => ++buttons);
  const at = useSyncExternalStore(subscribe, () => heldAt(by, chat, { key, label }));
  const free = useSyncExternalStore(subscribe, () => { const h = held.get(chat); return !!h && h.by === undefined && same(h.tap, { key, label }); });
  useLayoutEffect(() => { if (free) claimTap(by, chat, { key, label }); }, [free, by, chat, key, label]);
  useLayoutEffect(() => () => releaseTap(by), [by]);
  const p = usePendingList().find((x) => x.chat === chat && x.key);
  const mine = !!p && p.key === key && p.label === label;
  return { by, at, going: mine && !p!.failed, busy: !!p && !(mine && p.failed) };
}

/** The offers a chat shows: none while one of them is on its way or didn't go, since your message stands for it then. */
export function useOffersOut(chat: string, keys: string[]): boolean {
  return usePendingList().some((p) => p.chat === chat && !!p.key && keys.includes(p.key));
}

/** The fill that runs over a pressed button. Set back by the time already waited, so coming back to the chat keeps it. */
export const fillStyle = (at: number) => ({ animationDuration: HOLD_MS + 'ms', animationDelay: at - Date.now() + 'ms' });

export function Undo({ chat, at, className = '' }: { chat: string; at: number; className?: string }) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const still = reduced();
  // With reduced motion nothing fills, so Undo counts the seconds.
  useEffect(() => {
    if (!still) return;
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [still]);
  const left = Math.max(1, Math.ceil((HOLD_MS - (Date.now() - at)) / 1000));
  return (
    <button type="button" className={'tap-undo ' + className} aria-label="Undo, before it is sent" onClick={(e) => (e.stopPropagation(), undoTap(chat))}>
      Undo{still ? ` · ${left}` : ''}
    </button>
  );
}

/** A button that waits two seconds with Undo, then sends (see the top of this file). Drawn as `className` says otherwise. */
export function TapButton({ tap, className, children, sending, disabled, tip, label }: { tap: Tap; className: string; children: ReactNode; sending?: ReactNode; disabled?: boolean; tip?: string; /** Its full words, when the button shows fewer. */ label?: string }) {
  const { by, at, going, busy } = useTap(tap.chat, tap.key, tap.label);
  const small = /\bsmall\b/.test(className);
  return (
    <>
      <button
        type="button"
        className={className + (at ? ' tap-held' : '')}
        data-tap={idOf(tap)}
        aria-label={label}
        data-tip={at ? undefined : tip}
        disabled={disabled || busy}
        aria-disabled={at ? true : undefined}
        onClick={(e) => (e.stopPropagation(), pressTap(tap, false, by))}
      >
        {going && sending ? sending : children}
        {at && <span className="tap-fill" aria-hidden="true" style={fillStyle(at)}>{children}</span>}
      </button>
      {at && <Undo chat={tap.chat} at={at} className={small ? 'small' : ''} />}
    </>
  );
}

/** Under a message you sent with a tap: Sending when it takes a while, Sent for a moment, or Not sent with a way on. */
export function TapStatus({ m }: { m: Message }) {
  const p = usePending(m.id);
  const sent = useJustSent(m.idempotencyKey);
  if (p?.key && p.failed)
    return (
      <span className="tap-st fail" role="status">
        <span className="tap-bad" title={p.failed}><Icon name="warn" size={13} sw={1.6} />Not sent</span>
        <button type="button" className="tap-undo small" onClick={() => retryPending(p.id)}>Try again</button>
        <button type="button" className="tap-undo small" onClick={() => dropPending(p.id)}>Cancel</button>
      </span>
    );
  if (p?.key) return <span className="tap-st wait" role="status"><i className="tap-spin" aria-hidden="true" />Sending</span>;
  if (sent) return <span className="tap-st sent" role="status"><Icon name="check" size={12} sw={2} />Sent</span>;
  return null;
}

/** Inside a message or a queued row: slides that element in from the button it was tapped on, once. */
export function TapLand({ k }: { k?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current?.parentElement;
    const from = k ? takeFrom(k) : undefined;
    if (!el || !from || reduced()) return;
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    el.animate(
      [{ transform: `translate(${from.x - r.left - r.width / 2}px, ${from.y - r.top - r.height / 2}px)`, opacity: 1 }, { transform: 'none', opacity: 1 }],
      { duration: D.d4 - 80, easing: 'cubic-bezier(.3, .7, .15, 1)' },
    );
  }, [k]);
  return <span ref={ref} hidden />;
}
function takeFrom(key: string) {
  const p = landing.get(key);
  landing.delete(key);
  return p;
}
const landing = new Map<string, { x: number; y: number }>();

if (typeof window !== 'undefined') window.addEventListener('pagehide', flushTaps);
