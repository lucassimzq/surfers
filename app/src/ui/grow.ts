/*
 * What you press becomes what opens (DESIGN.md, Motion): an artifact's card grows into its page and the page goes back
 * into the card; a menu grows out of its button. Only the picture moves (a transform and a clip): the page and the menu
 * are laid out at their full size from the first frame, and take presses at once.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { MOVE, OPEN, SOFT, play, reduced } from './motion';

/** The last thing pressed, for something that opens from it a moment later. */
let pressed: { rect: DOMRect; at: number } | null = null;

/** Starts remembering presses. Returns a function that stops it. */
export function watchPresses(): () => void {
  const down = (e: Event) => {
    const el = (e.target as Element | null)?.closest?.('button, a, [role="button"], [role^="menuitem"], [data-press]');
    pressed = el ? { rect: el.getBoundingClientRect(), at: performance.now() } : null;
  };
  window.addEventListener('pointerdown', down, true);
  return () => window.removeEventListener('pointerdown', down, true);
}

const recent = () => (pressed && performance.now() - pressed.at < 1000 ? pressed.rect : null);

/** Where an artifact's card is on the screen, when it can be seen. */
function cardOf(id: string): DOMRect | null {
  for (const el of document.querySelectorAll<HTMLElement>(`[data-artifact="${CSS.escape(id)}"]`)) {
    const r = el.getBoundingClientRect();
    if (r.width && r.bottom > 60 && r.top < window.innerHeight - 60) return r;
  }
  return null;
}

/** The page drawn as small as a card that stands at `c`: its top, as much of it as the card is tall. */
function asCard(c: DOMRect, f: DOMRect): Keyframe {
  const s = c.width / f.width;
  const hidden = Math.max(0, f.height - c.height / s);
  return { transformOrigin: '0 0', transform: `translate(${c.left - f.left}px, ${c.top - f.top}px) scale(${s})`, clipPath: `inset(0px 0px ${hidden}px 0px round ${16 / s}px)` };
}
const whole: Keyframe = { transformOrigin: '0 0', transform: 'translate(0px, 0px) scale(1)', clipPath: 'inset(0px 0px 0px 0px round 0px)' };

/**
 * A full screen artifact on its way from its card, and back into it once `leaving`. Closed while it still opens (or
 * opened again while it closes) it turns round where it is. `gone` is called when it is out of sight.
 */
export function useCardMotion(ref: RefObject<HTMLElement | null>, id: string, full: boolean, leaving: boolean, gone: () => void): void {
  const run = useRef<Animation | null>(null);
  const was = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const first = was.current === null;
    if (was.current === leaving) return;
    was.current = leaving;
    if (reduced() || document.hidden) return void (leaving && gone());
    const going = run.current?.playState === 'running' ? run.current : null;
    if (first) {
      // You went to another chat while it was on its way out, and came back: it is long gone.
      if (leaving) return gone();
      if (!full) return;
      const card = cardOf(id) || recent();
      if (!card || card.width < 40) return;
      run.current = play(el, [{ ...asCard(card, el.getBoundingClientRect()), opacity: 0 }, { opacity: 1, offset: 0.12 }, { ...whole, opacity: 1 }], OPEN);
      return;
    }
    if (going) {
      going.reverse();
      if (leaving) going.addEventListener('finish', gone, { once: true });
      else going.removeEventListener('finish', gone);
      return;
    }
    if (!leaving) return;
    const card = cardOf(id);
    run.current = card
      ? play(el, [{ ...whole, opacity: 1 }, { opacity: 1, offset: 0.45 }, { ...asCard(card, el.getBoundingClientRect()), opacity: 0 }], MOVE)
      : play(el, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.98)' }], { duration: 140, easing: 'ease-in' });
    run.current.addEventListener('finish', gone, { once: true });
  });
}

/** How many of a menu's rows come one after another; the rest come with the last of them. */
const ROWS = 8;

/** A menu grows out of the button (or the point) you pressed, and its rows follow. */
export function growFrom(pop: HTMLElement): void {
  if (reduced() || document.hidden) return;
  const from = recent();
  const r = pop.getBoundingClientRect();
  if (!from || !r.width) return;
  const x = Math.min(1, Math.max(0, (from.left + from.width / 2 - r.left) / r.width));
  const y = Math.min(1, Math.max(0, (from.top + from.height / 2 - r.top) / r.height));
  pop.style.transformOrigin = `${(x * 100).toFixed(1)}% ${(y * 100).toFixed(1)}%`;
  play(pop, [{ opacity: 0, transform: 'scale(.55)' }, { opacity: 1, offset: 0.2 }, { opacity: 1, transform: 'scale(1)' }], MOVE);
  const rows = [...pop.querySelectorAll<HTMLElement>('[role^="menuitem"], [role="option"], [data-pop-row]')].slice(0, 40);
  const list = y > 0.5 ? rows.reverse() : rows;
  const dy = y > 0.5 ? 6 : -6;
  list.forEach((row, i) => play(row, [{ opacity: 0, translate: `0px ${dy}px` }, { translate: '0px 0px' }], { duration: 180, delay: 10 + 12 * Math.min(i, ROWS), easing: SOFT }));
}
