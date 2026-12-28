/**
 * The picked part of every small switch (Theme, Format, Schedule or Webhook, …) slides to the one you pick (DESIGN.md,
 * Motion). One watcher for the whole page, like the scroll bars and tooltips, so a new switch only has to be in
 * SWITCHES and say which of its buttons is picked, which it does for screen readers anyway.
 *
 * Where the picked part rests is each switch's own plain CSS. While it moves, the switch has the class `sliding`: its
 * buttons are bare and one drop (::before, behind their words) goes from the old one to the new one, in the look the
 * picked button has.
 */
import { D, EASE, reduced } from './motion';

export const SWITCHES = '.set-seg, .seg-bar, .cm-seg, .fm-seg, .tm-seg, .rt-sched-seg, .g-handover .seg, .prw-subs';
const PICKED = ['aria-selected', 'aria-checked', 'aria-pressed'];

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Its edges move, not a scale, so its round ends stay round between a long word and a short one. */
const frame = (b: Box) => ({ left: b.x + 'px', top: b.y + 'px', width: b.w + 'px', height: b.h + 'px' });

const moving = new WeakMap<HTMLElement, Animation>();

/** Where the drop is on its way. */
function dropNow(sw: HTMLElement): Box {
  const c = getComputedStyle(sw, '::before');
  return { x: parseFloat(c.left), y: parseFloat(c.top), w: parseFloat(c.width), h: parseFloat(c.height) };
}

/** A button's box inside its switch, as laid out, whatever is scaling the dialog they are in. */
function boxOf(sw: HTMLElement, el: HTMLElement): Box {
  const a = sw.getBoundingClientRect();
  const b = el.getBoundingClientRect();
  const k = sw.offsetWidth ? a.width / sw.offsetWidth || 1 : 1;
  return { x: (b.left - a.left) / k - sw.clientLeft, y: (b.top - a.top) / k - sw.clientTop, w: b.width / k, h: b.height / k };
}

function slide(sw: HTMLElement, old: HTMLElement, now: HTMLElement) {
  if (reduced() || document.hidden) return;
  // Buttons fade their background; read (and later put back) with that off, or it would be caught halfway.
  now.style.transition = 'none';
  const under = moving.get(sw);
  // Picked again on the way: the drop turns from where it is.
  const from = under ? dropNow(sw) : boxOf(sw, old);
  under?.cancel();
  moving.delete(sw);
  sw.classList.remove('sliding');
  const to = boxOf(sw, now);
  if (!to.w || !to.h || !from.w) return void (now.style.transition = '');
  const look = getComputedStyle(now);
  const set = { '--drop-bg': look.backgroundColor, '--drop-edge': look.boxShadow, '--drop-r': look.borderRadius };
  for (const [k, v] of Object.entries(set)) sw.style.setProperty(k, v);
  sw.classList.add('sliding');
  void now.offsetWidth;
  now.style.transition = '';
  const run = sw.animate([frame(from), frame(to)], { duration: D.d3, easing: EASE.out, fill: 'forwards', pseudoElement: '::before' });
  moving.set(sw, run);
  run.onfinish = () => {
    moving.delete(sw);
    run.cancel();
    now.style.transition = 'none';
    sw.classList.remove('sliding');
    for (const k of Object.keys(set)) sw.style.removeProperty(k);
    void now.offsetWidth;
    now.style.transition = '';
  };
}

function onPicked(changes: MutationRecord[]) {
  const seen = new Map<HTMLElement, { old?: HTMLElement; now?: HTMLElement }>();
  for (const c of changes) {
    const el = c.target as HTMLElement;
    const sw = el.parentElement;
    if (!sw?.matches(SWITCHES)) continue;
    const is = el.getAttribute(c.attributeName!);
    if (is === c.oldValue) continue;
    const s = seen.get(sw) || {};
    if (is === 'true') s.now = el;
    else if (c.oldValue === 'true') s.old = el;
    seen.set(sw, s);
  }
  for (const [sw, { old, now }] of seen) if (old && now && old !== now) slide(sw, old, now);
}

/** Starts watching. Returns a function that stops it. */
export function watchSwitches(): () => void {
  const eye = new MutationObserver(onPicked);
  eye.observe(document.body, { subtree: true, attributeFilter: PICKED, attributeOldValue: true });
  return () => eye.disconnect();
}
