import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { MOVE, MOVE_S, SOFT, left as still, reduced } from './motion';

/*
 * What an agent is doing, in a bubble of its own (DESIGN.md, Motion, "One thing becomes the next"). It is as tall as a
 * one-line reply and stands where the reply will be, so the reply can grow out of it (useGrow) without anything around
 * it moving. Its room is always that of its newest words; only what is drawn of it is on its way there.
 */

/** The last pill to leave each chat: the reply that comes in its place grows out of it. */
const left = new WeakMap<Element, { w: number; h: number; words: string; at: number }>();
/** How long after a pill left the reply still counts as taking its place. */
const PLACE_MS = 300;

export function WorkPill({ words, waiting, chevron }: { words: string; /** Nothing is running: it waits for you. */ waiting?: boolean; chevron?: ReactNode }) {
  const pill = useRef<HTMLSpanElement>(null);
  const ground = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const was = useRef<{ words: string; w: number } | null>(null);
  // The way its width is on, to go on from there when the words change again.
  const way = useRef({ from: 0, to: 0, at: -1e9, run: null as Animation | null });

  useLayoutEffect(() => {
    const el = pill.current;
    if (!el) return;
    // The one row takes over from another (the first step starts): the ground goes on from where that one was.
    const scroll = el.closest('.scroll');
    const before = scroll && left.get(scroll);
    if (scroll) left.delete(scroll);
    if (before && performance.now() - before.at < PLACE_MS) was.current = { words: before.words, w: before.w };
    else if (!reduced()) {
      el.animate([{ opacity: 0, transform: 'scale(.7)' }, { opacity: 1, transform: 'none' }], { duration: 160, easing: SOFT });
      scroll?.dispatchEvent(new Event('surfers-glide'));
    }
    return () => {
      if (scroll) left.set(scroll, { w: el.offsetWidth, h: el.offsetHeight, words: was.current?.words || '', at: performance.now() });
    };
  }, []);

  useLayoutEffect(() => {
    const el = pill.current!;
    const w = el.offsetWidth;
    const prev = was.current;
    was.current = { words, w };
    if (!prev || prev.words === words || reduced() || !w) return;
    const now = performance.now();
    const g = way.current;
    const from = g.run?.playState === 'running' ? g.to + (g.from - g.to) * still(now - g.at, MOVE_S) : prev.w;
    g.run?.cancel();
    // Wider: it opens over its words. Narrower: its ground closes in behind them.
    const run = Math.abs(from - w) <= 1 ? null
      : from < w ? el.animate([{ clipPath: `inset(0 ${w - from}px 0 0 round 20px)` }, { clipPath: 'inset(0 0 0 0 round 20px)' }], MOVE)
      : ground.current!.animate([{ width: from + 'px' }, { width: w + 'px' }], MOVE);
    // The words that leave stay inside it on the way.
    if (from > w + 1) el.animate([{ clipPath: `inset(0 ${w - from}px 0 0 round 20px)` }, { clipPath: 'inset(0 0 0 0 round 20px)' }], MOVE);
    way.current = { from, to: w, at: now, run };
    // Words being written only get longer; new ones take the place of the old.
    if (words.startsWith(prev.words)) return;
    const host = text.current!;
    host.parentElement!.querySelector('.wp-was')?.remove();
    const old = document.createElement('span');
    old.className = 'wp-was';
    old.setAttribute('aria-hidden', 'true');
    old.textContent = prev.words;
    old.style.width = prev.w + 'px';
    host.after(old);
    old.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: 120, easing: 'ease-in', fill: 'forwards' }).onfinish = () => old.remove();
    host.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 220, delay: 40, easing: SOFT, fill: 'backwards' });
  }, [words]);

  return (
    <span ref={pill} className="work-pill">
      <span ref={ground} className="wp-ground" aria-hidden="true" />
      <svg className={'wp-mark' + (waiting ? ' still' : '')} viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r="7" />
        <path d="M9 2a7 7 0 0 1 7 7" />
      </svg>
      <span className="wp-words"><span ref={text} className="shimmer-text">{words}</span></span>
      {chevron}
    </span>
  );
}

/** Before this a line of a reply is as good as there, so a long reply doesn't take longer to read than a short one. */
const LINES_MS = 320;

/**
 * A reply that takes the pill's place grows out of it: from the pill's own shape to its own, right and down, then its
 * lines come up one after another. It has its whole room from the first frame, so nothing is laid out again on the way.
 */
export function useGrow(reply: { current: HTMLElement | null }, on: boolean): void {
  const done = useRef(false);
  useLayoutEffect(() => {
    const el = reply.current;
    if (!on || done.current || !el) return;
    done.current = true;
    const scroll = el.closest('.scroll');
    const pill = scroll && left.get(scroll);
    if (!scroll || !pill || performance.now() - pill.at > PLACE_MS) return;
    left.delete(scroll);
    const bubble = el.querySelector<HTMLElement>(':scope > .ab');
    if (!bubble || reduced() || document.hidden) return;
    el.setAttribute('data-grows', '');
    scroll.dispatchEvent(new Event('surfers-glide'));
    const w = bubble.offsetWidth;
    const h = bubble.offsetHeight;
    bubble.animate([{ clipPath: `inset(0 ${Math.max(0, w - pill.w)}px ${Math.max(0, h - pill.h)}px 0 round 20px)` }, { clipPath: 'inset(0 0 0 0 round 20px)' }], MOVE);
    // The words you already read in the pill are only handed over.
    const read = pill.words.length > 24 && (bubble.textContent || '').startsWith(pill.words.replace(/…$/, ''));
    for (const part of bubble.children) {
      if (part.matches('.mact, .rx')) continue;
      const box = part as HTMLElement;
      const at = Math.min(LINES_MS, 80 + box.offsetTop * 1.5);
      const tall = box.offsetHeight;
      const line = 24;
      if (read || tall < line * 1.5 || !box.matches('p')) box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: read ? 120 : 220, delay: read ? 0 : at, easing: 'ease-out', fill: 'backwards' });
      else {
        // Line by line, from the top: a soft edge runs down over the words.
        box.animate(
          [{ maskImage: 'linear-gradient(#000, transparent)', maskRepeat: 'no-repeat', maskSize: '100% 0px' }, { maskImage: 'linear-gradient(#000 60%, transparent)', maskRepeat: 'no-repeat', maskSize: `100% ${Math.round(tall * 1.8)}px` }],
          { duration: Math.min(420, 180 + (tall / line) * 60), delay: 80, easing: 'ease-out', fill: 'backwards' },
        );
      }
    }
    // What comes under the first bubble (another bubble, a branch, buttons) once that one stands.
    let i = 0;
    for (const next of el.children) {
      if (next === bubble || next.matches('.under')) continue;
      next.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: Math.min(320, 140 + 60 * i++), easing: SOFT, fill: 'backwards' });
    }
  });
}

/** `.reply` as a component of its own, so it can grow out of the pill. */
export function GrownReply({ fresh, className, children, ...rest }: { fresh: boolean; className: string; children: ReactNode } & Record<`data-${string}`, string | boolean | undefined>) {
  const ref = useRef<HTMLDivElement>(null);
  useGrow(ref, fresh);
  return <div ref={ref} className={className} {...rest}>{children}</div>;
}
