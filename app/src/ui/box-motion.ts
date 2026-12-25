/**
 * How the message box grows and shrinks: one movement, worked out on every frame, for its height, its text, its files
 * and its buttons (the corners need none: 22px is capped by the browser at half the height, so the one-line box is an
 * exact oval and every taller one has the same corners).
 *
 * The page always has the new layout at once, held to the box's bottom edge. What is drawn starts where things were and
 * closes the distance: each part has an offset from its new place, and all of them run on the same spring, so they
 * start and finish together. A change on the way only adds to the offsets and keeps their speed, so the movement turns
 * around without a jolt and typing never waits for it.
 */

/** An offset from where something belongs, and its speed (px, px per second). */
export interface Off { x: number; v: number }

/** How quickly the spring closes the distance: about 90% there after 140ms, at rest after about 260ms (--d3). */
export const SPEED = 28;

/** `dt` seconds later. Exact for any step, so a dropped frame lands where the movement should be, not behind it. */
export function step(o: Off, dt: number): Off {
  const k = o.v + SPEED * o.x;
  const e = Math.exp(-SPEED * dt);
  return { x: (o.x + k * dt) * e, v: (o.v - SPEED * k * dt) * e };
}

/** Where things sit once the box is at rest: across from the box's left (buttons on the right: its right), up from its bottom. */
interface Rest {
  h: number;
  textX: number; textY: number; textH: number;
  /** Top of the files waiting in the box, or null with none. */
  pend: number | null;
  plusX: number; plusY: number;
  sendX: number; sendY: number;
  /** No text: the hint shows at its place at once, there is nothing to carry over from what was there. */
  empty: boolean;
}

const KEYS = ['h', 'textX', 'textY', 'pend', 'plusX', 'plusY', 'sendX', 'sendY'] as const;
type Key = (typeof KEYS)[number];

const still = (): Record<Key, Off> => Object.fromEntries(KEYS.map((k) => [k, { x: 0, v: 0 }])) as Record<Key, Off>;

/** One line of text: a new one shows from the first frame, even where the box has yet to make room for it. */
const LINE = 20;
/** Between the files and the text (.composer-in). */
const GAP = 6;

export interface BoxMotion {
  /** After the layout changed: moves there from what is drawn now, or is there at once. */
  sync: (animate: boolean) => void;
  stop: () => void;
  /** Whether the layout is still the one it last moved to (false once a window resize or a late change made another). */
  current: () => boolean;
}

/** Moves `box` (.composer), whose parts sit in `inner` (.composer-in). `menuOpen`: a menu hangs off the box, outside its shape and
 * from a button that would move, so with one open the box is there at once. */
export function boxMotion(box: HTMLElement, inner: HTMLElement, menuOpen: () => boolean): BoxMotion {
  const find = (c: string) => inner.querySelector<HTMLElement>(c);
  let rest: Rest | null = null;
  let off = still();
  let frame = 0;
  let last = 0;
  // How much of the text's height may show: the old text and one new line at once, the rest as the box makes room.
  let shown = 0;
  // The layout `rest` was measured in, to tell a size that changed by itself from one of our own.
  let size = '';
  let drawn: HTMLElement[] = [];

  const sizeNow = () => `${inner.offsetWidth}x${inner.offsetHeight}`;

  const measure = (): Rest | null => {
    // The parts with nothing drawn over them: no offsets, whatever the frame.
    for (const el of drawn) el.style.transform = el.style.clipPath = '';
    drawn = [];
    const b = box.getBoundingClientRect();
    size = sizeNow();
    if (!b.width) return null;
    const input = find('.composer-input');
    const host = find('.rich-host');
    if (!input || !host) return null;
    const hs = getComputedStyle(host);
    const t = host.getBoundingClientRect();
    const at = (el: HTMLElement | null, right = false) => {
      const r = el?.getBoundingClientRect();
      return r ? { x: right ? b.right - r.right : r.left - b.left, y: b.bottom - r.bottom } : { x: 0, y: 0 };
    };
    const plus = at(find('.composer-plus'));
    const send = at(find('.composer-send'), true);
    const pend = find('.pend');
    return {
      h: inner.getBoundingClientRect().height,
      textX: t.left + parseFloat(hs.paddingLeft) - b.left,
      textY: b.bottom - t.top - parseFloat(hs.paddingTop),
      textH: t.height,
      pend: pend ? b.bottom - pend.getBoundingClientRect().top : null,
      plusX: plus.x, plusY: plus.y, sendX: send.x, sendY: send.y,
      empty: !host.textContent,
    };
  };

  const clear = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    last = 0;
    off = still();
    box.style.height = '';
    for (const el of drawn) el.style.transform = el.style.clipPath = '';
    drawn = [];
    box.removeAttribute('data-moving');
  };

  const draw = () => {
    const r = rest!;
    const dpr = window.devicePixelRatio || 1;
    // Whole screen pixels only, so text and hairlines are as sharp on the way as at rest.
    const px = (n: number) => (Math.sign(n) * Math.round(Math.abs(n) * dpr)) / dpr;
    const put = (el: HTMLElement | null, x: number, y: number) => {
      if (!el) return;
      const [dx, dy] = [px(x), px(y)];
      el.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : '';
      drawn.push(el);
    };
    drawn = [];
    box.style.height = `${r.h + px(off.h.x)}px`;
    const input = find('.composer-input');
    const down = -off.textY.x;
    put(input, off.textX.x, down);
    const pend = find('.pend');
    put(pend, 0, -off.pend.x);
    // Files come up from behind the text, so the box's outline is whole all the way.
    const behind = -off.pend.x - Math.max(0, down) - GAP;
    if (pend) pend.style.clipPath = behind > 0.5 ? `inset(-8px -8px ${px(behind)}px -8px)` : '';
    put(find('.composer-plus'), off.plusX.x, -off.plusY.x);
    put(find('.composer-send'), -off.sendX.x, -off.sendY.x);
    // Text on its way up shows over the buttons only as far as the old text and one new line reach.
    const cut = Math.max(0, Math.min(down, r.textH - shown));
    shown = Math.max(shown, r.textH - cut);
    if (input) input.style.clipPath = cut > 0.5 ? `inset(0 0 ${px(cut)}px 0)` : '';
    // Cuts everything to the box's own shape (styles.css): its parts stand above the top edge until it gets there.
    box.setAttribute('data-moving', '');
  };

  const tick = (now: number) => {
    frame = 0;
    // The first frame of a movement already shows some of it, so it answers the key that started it.
    const dt = last ? Math.max(0, now - last) / 1000 : 1 / 60;
    last = now;
    let moving = false;
    for (const k of KEYS) {
      off[k] = step(off[k], dt);
      if (Math.abs(off[k].x) > 0.25 || Math.abs(off[k].v) > 12) moving = true;
    }
    if (!moving || menuOpen()) return clear();
    draw();
    frame = requestAnimationFrame(tick);
  };

  return {
    sync(animate) {
      const was = rest;
      const now = measure();
      rest = now;
      if (!animate || menuOpen() || !was || !now) return clear();
      const gone = now.empty && !was.empty;
      for (const k of KEYS) {
        // New files ride in with the top edge.
        if (k === 'pend' && (was.pend === null || now.pend === null)) off.pend = now.pend === null ? { x: 0, v: 0 } : { ...off.h };
        else if (gone && (k === 'textX' || k === 'textY')) off[k] = { x: 0, v: 0 };
        else off[k] = { x: off[k].x + (was[k] as number) - (now[k] as number), v: off[k].v };
      }
      shown = (frame ? Math.min(shown, was.textH) : was.textH) + LINE;
      if (KEYS.every((k) => Math.abs(off[k].x) < 0.25 && Math.abs(off[k].v) < 12)) return clear();
      draw();
      if (!frame) frame = requestAnimationFrame(tick);
    },
    stop: clear,
    current: () => size === sizeNow(),
  };
}
