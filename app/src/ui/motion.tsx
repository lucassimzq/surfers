import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { POP } from './pops';

/**
 * Small motion helpers. Timings match the tokens at the top of styles.css:
 * d1 120ms (hover, leaving), d2 180ms (menus, fades), d3 260ms (panels, rows), d4 420ms (slider snap).
 */
export const D = { d1: 120, d2: 180, d3: 260, d4: 420 };
export const EASE = { out: 'cubic-bezier(.2, .8, .2, 1)', io: 'cubic-bezier(.65, 0, .35, 1)', spring: 'cubic-bezier(.22, 1.2, .36, 1)', in: 'cubic-bezier(.4, 0, 1, 1)' };

export function reduced(): boolean {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Everything on its way in is there at once: for a page you come back to rather than open (another profile, App.tsx).
 * What loops goes on. Asked for right after drawing, so nothing has moved on screen yet.
 */
export function settleMotion() {
  for (const a of document.getAnimations?.() || []) {
    if (!Number.isFinite(Number(a.effect?.getComputedTiming().endTime ?? Infinity))) continue;
    try {
      a.finish();
    } catch {
      // One that can't finish (playing backwards from nowhere) is left alone.
    }
  }
}

/**
 * Keeps something on screen for a moment after it is closed, so it can animate out.
 * Returns the value to render (the last open one while closing) and whether it is closing.
 */
export function usePresence<T>(value: T, ms = D.d1): [T, boolean] {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    if (value) return setShown(value);
    const t = window.setTimeout(() => setShown(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return [value || shown, !value && !!shown];
}

/** Items that left a list stay for a moment, marked as leaving, so their row can close smoothly. */
export function useExiting<T>(items: T[], key: (t: T) => string, ms = D.d2): { item: T; leaving: boolean }[] {
  const [gone, setGone] = useState<{ item: T; at: number }[]>([]);
  const prev = useRef<T[]>(items);
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);
  const sig = items.map(key).join('|');
  useLayoutEffect(() => {
    const now = new Set(items.map(key));
    const removed = prev.current.map((item, at) => ({ item, at })).filter((x) => !now.has(key(x.item)));
    prev.current = items;
    if (!removed.length || reduced()) return;
    const ids = new Set(removed.map((x) => key(x.item)));
    setGone((g) => [...g.filter((x) => !ids.has(key(x.item)) && !now.has(key(x.item))), ...removed]);
    window.setTimeout(() => live.current && setGone((g) => g.filter((x) => !ids.has(key(x.item)))), ms);
  }, [sig]);
  const out: { item: T; leaving: boolean }[] = items.map((item) => ({ item, leaving: false }));
  const ids = new Set(items.map(key));
  for (const g of gone) if (!ids.has(key(g.item))) out.splice(Math.min(g.at, out.length), 0, { item: g.item, leaving: true });
  return out;
}

type GlideProps = HTMLAttributes<HTMLDivElement> & {
  /** Which children the hover highlight moves between. */
  items: string;
  /** Optional: a second highlight that rests on the selected child and glides when the selection changes. */
  current?: string;
  /** Render as a span, for use inside text. */
  as?: 'div' | 'span';
  children: ReactNode;
};

/**
 * A list where one highlight flows from the item you left to the item you are on,
 * instead of one item losing its hover and another gaining it.
 */
export function Glide({ items, current, as, className, children, onPointerOver, onPointerLeave, onFocus, onBlur, ...rest }: GlideProps) {
  const box = useRef<HTMLDivElement>(null);
  const hl = useRef<HTMLSpanElement>(null);
  const cur = useRef<HTMLSpanElement>(null);
  const on = useRef<HTMLElement | null>(null);
  const curOn = useRef(false);

  const put = (el: HTMLElement, it: HTMLElement, jump: boolean) => {
    const b = box.current!;
    const r = it.getBoundingClientRect();
    const br = b.getBoundingClientRect();
    // On-screen boxes are scaled while a dialog or menu is still growing in (win-in starts at 97%), so a highlight
    // measured then came out too small and off its row until the next move. Dividing by the box's own scale gives
    // layout sizes whatever animation is running.
    const sx = b.offsetWidth ? br.width / b.offsetWidth || 1 : 1;
    const sy = b.offsetHeight ? br.height / b.offsetHeight || 1 : 1;
    const x = (r.left - br.left) / sx - b.clientLeft + b.scrollLeft;
    const y = (r.top - br.top) / sy - b.clientTop + b.scrollTop;
    if (jump) el.style.transition = 'none';
    el.style.transform = `translate(${x}px, ${y}px)`;
    el.style.width = r.width / sx + 'px';
    el.style.height = r.height / sy + 'px';
    // The highlight takes its row's corners, so the two can't drift apart (square rows keep the list's own).
    const round = getComputedStyle(it).borderRadius;
    el.style.borderRadius = parseFloat(round) ? round : '';
    el.style.opacity = '1';
    if (jump) {
      void el.offsetWidth;
      el.style.transition = '';
    }
  };
  const place = (it: HTMLElement) => {
    // First entry appears in place; after that it glides. Reduced motion always jumps.
    put(hl.current!, it, !on.current || reduced());
    on.current = it;
  };
  const hide = () => {
    if (hl.current) hl.current.style.opacity = '0';
    on.current = null;
  };
  const target = (t: EventTarget) => {
    const it = (t as Element).closest?.(items) as HTMLElement | null;
    return it && box.current?.contains(it) && !it.matches(':disabled') ? it : null;
  };

  // Keep both highlights on their items when the list re-renders or reflows.
  useLayoutEffect(() => {
    if (on.current) on.current.isConnected ? put(hl.current!, on.current, false) : hide();
    if (!current) return;
    const it = box.current!.querySelector(current) as HTMLElement | null;
    if (!it) {
      cur.current!.style.opacity = '0';
      curOn.current = false;
      return;
    }
    put(cur.current!, it, !curOn.current || reduced());
    curOn.current = true;
  });

  const Tag = (as || 'div') as 'div';
  return (
    <Tag
      ref={box}
      className={(className ? className + ' ' : '') + 'glide' + (current ? ' glide-cur' : '')}
      onPointerOver={(e) => {
        onPointerOver?.(e);
        const it = target(e.target);
        // Moving by the keys: a row that slid under a pointer at rest isn't where you are (pops.ts).
        if (it && it !== on.current && !document.documentElement.hasAttribute('data-keys')) place(it);
      }}
      onPointerLeave={(e) => {
        onPointerLeave?.(e);
        hide();
      }}
      onFocus={(e) => {
        onFocus?.(e);
        const it = target(e.target);
        // In a menu the filled row is where you are, whether the pointer or the keys brought you there.
        if (it && ((e.target as Element).matches(':focus-visible') || it.closest(POP))) place(it);
      }}
      onBlur={(e) => {
        onBlur?.(e);
        if (box.current && !box.current.contains(e.relatedTarget as Node)) hide();
      }}
      {...rest}
    >
      {current && <span ref={cur} className="glide-sel" aria-hidden="true" />}
      <span ref={hl} className="glide-hl" aria-hidden="true" />
      {children}
    </Tag>
  );
}

/** Animates an element's height from its last size to its new one whenever its content changes size. */
export function useAutoHeight<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const last = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight;
    const was = last.current;
    last.current = h;
    if (was === null || Math.abs(was - h) < 2 || reduced()) return;
    const prior = el.style.overflow;
    el.style.overflow = 'hidden';
    const a = el.animate([{ height: was + 'px' }, { height: h + 'px' }], { duration: D.d3, easing: EASE.out });
    const done = () => (el.style.overflow = prior);
    a.onfinish = done;
    a.oncancel = done;
  });
  return ref;
}
