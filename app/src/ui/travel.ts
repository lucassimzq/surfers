/*
 * Moving between places (DESIGN.md, Motion): the raised ground of the open row goes from the row you were on to the one
 * you picked, in the sidebar and in the Work column, and a crew member's chat comes in from the side you went to.
 * Opening a task and coming back stay calm on purpose: their words fade in where they are (.words-in in styles.css).
 *
 * One watcher for the whole page, like slide.ts. Where the ground rests is each row's own plain CSS; while it moves the
 * two rows are bare and one drop goes between them behind their words. Its front edge is quicker than its back edge, so
 * it stretches a little on the way. Picked again meanwhile, it goes on from where it is.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { MOVE, MOVE_S, SOFT, left as still, reduced, spring } from './motion';

const LISTS = [
  { row: '.side-scroll .prow', box: '.side-scroll' },
  { row: '.work .wrow', box: '.work' },
];
const FRONT = spring(0.28);
const BACK = spring(0.42);
/** How far a chat comes, and how long its words take. */
const COME = 18;
const COME_MS = 220;

interface Place { top: number; bottom: number }

const drops = new WeakMap<HTMLElement, { el: HTMLElement; rows: HTMLElement[]; runs: Animation[] }>();

/** Where a row is laid out inside its list, whatever is moving it there right now. */
function placeIn(row: HTMLElement, box: HTMLElement): Place {
  let top = 0;
  for (let el: HTMLElement | null = row; el && el !== box; el = el.offsetParent as HTMLElement | null) top += el.offsetTop;
  return { top, bottom: top + row.offsetHeight };
}

/** Takes the drop away and gives the rows their own ground back, at once and not through their fade. */
function rest(box: HTMLElement) {
  const d = drops.get(box);
  if (!d) return;
  drops.delete(box);
  for (const run of d.runs) run.cancel();
  for (const row of d.rows) {
    row.style.transition = 'none';
    row.removeAttribute('data-bare');
  }
  d.el.remove();
  void box.offsetWidth;
  for (const row of d.rows) row.style.transition = '';
}

function go(box: HTMLElement, old: HTMLElement, now: HTMLElement) {
  const before = drops.get(box);
  let from = placeIn(old, box);
  if (before) {
    const r = before.el.getBoundingClientRect();
    const at = box.getBoundingClientRect().top + box.clientTop - box.scrollTop;
    from = { top: r.top - at, bottom: r.bottom - at };
  }
  rest(box);
  const to = placeIn(now, box);
  const down = to.top > from.top;
  if (to.bottom <= to.top || from.bottom <= from.top) return;
  const drop = document.createElement('div');
  drop.className = 'travel-drop';
  drop.setAttribute('aria-hidden', 'true');
  const left = now.getBoundingClientRect().left - box.getBoundingClientRect().left - box.clientLeft;
  // Its bottom is counted from the list's own edge, so each edge can go at its own pace.
  const up = (y: number) => box.clientHeight - y + 'px';
  Object.assign(drop.style, { left: left + 'px', width: now.offsetWidth + 'px', top: to.top + 'px', bottom: up(to.bottom), borderRadius: getComputedStyle(now).borderRadius });
  for (const row of [old, now]) row.setAttribute('data-bare', '');
  box.append(drop);
  const runs = [
    drop.animate({ top: [from.top + 'px', to.top + 'px'] }, down ? BACK : FRONT),
    drop.animate({ bottom: [up(from.bottom), up(to.bottom)] }, down ? FRONT : BACK),
  ];
  const mine = { el: drop, rows: [old, now], runs };
  drops.set(box, mine);
  void Promise.allSettled(runs.map((r) => r.finished)).then(() => drops.get(box) === mine && rest(box));
}

/** Once the next picture is on the screen: a frame asked for now still comes before it. */
const afterPicture = (f: () => void) => requestAnimationFrame(() => requestAnimationFrame(f));

let coming: Animation[] = [];
let cover: HTMLElement | null = null;

/** The chat you went to comes in from the side its row is on. The message box stays. */
function come(side: number) {
  for (const run of coming) run.cancel();
  cover?.remove();
  cover = null;
  const main = document.querySelector<HTMLElement>('.main:not(.g-main-away)');
  const words = main?.querySelector<HTMLElement>(':scope > .col .scroll');
  const name = main?.querySelector<HTMLElement>('.head-pill h1');
  coming = [];
  if (!words) return;
  // In the first picture the words are only covered. A long chat takes a moment to get ready to move, and that moment
  // would be between your press and the answer to it.
  const mine = (cover = document.createElement('div'));
  mine.className = 'travel-cover';
  mine.setAttribute('aria-hidden', 'true');
  words.after(mine);
  afterPicture(() => {
    if (cover !== mine) return;
    mine.remove();
    cover = null;
    coming = [words, name].filter((el) => !!el).map((el) => el.animate([{ opacity: 0, transform: `translateY(${(el === words ? COME : 8) * side}px)` }, { opacity: 1, transform: 'none' }], { duration: COME_MS, easing: SOFT }));
  });
}

const isOpen = (el: Element) => el.getAttribute('aria-current') === 'page';

function onOpened(changes: MutationRecord[]) {
  if (reduced() || document.hidden) return;
  for (const { row, box } of LISTS) {
    const seen = new Map<HTMLElement, { old?: HTMLElement; now?: HTMLElement }>();
    for (const c of changes) {
      const el = (c.target as HTMLElement).closest<HTMLElement>(row);
      const list = el?.closest<HTMLElement>(box);
      if (!el || !list || !c.target.isConnected) continue;
      const s = seen.get(list) || {};
      if (isOpen(c.target as Element)) s.now = el;
      else if (c.oldValue === 'page') s.old = el;
      seen.set(list, s);
    }
    for (const [list, { old, now }] of seen) {
      if (!old || !now || old === now) continue;
      if (row.startsWith('.side')) come(old.compareDocumentPosition(now) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1);
      // After the first picture, so what you went to shows as soon as it would without this. The rows fade their own ground, so
      // in that first picture it still looks as it did.
      afterPicture(() => isOpen(now.querySelector('[aria-current]') || now) && go(list, old, now));
    }
  }
}

/** Starts watching. Returns a function that stops it. */
export function watchPlaces(): () => void {
  const eye = new MutationObserver(onOpened);
  eye.observe(document.body, { subtree: true, attributeFilter: ['aria-current'], attributeOldValue: true });
  return () => eye.disconnect();
}

/**
 * What is new in a chat plays once (.fresh). A chat that was out of the way behind a task is drawn again when you come
 * back, and would play all of it again: called before that first drawing, it leaves everything simply there.
 */
export function playedAll(main: ParentNode | null | undefined): void {
  main?.querySelectorAll('.fresh:not([data-played])').forEach((el) => el.setAttribute('data-played', ''));
}

interface Seen { top: number; dy: number; run?: Animation; el: HTMLElement }

/**
 * The rows of a list find their new places by themselves (the Work column): what moved to another section travels
 * there, the others make room, a new one comes in from just above, and one that left fades where it was. Transforms
 * only. `list` tells one list from another, so another project's tasks are simply there. A row caught on its way goes
 * on from where it is.
 */
export function useRowsTravel(ref: RefObject<HTMLElement | null>, items: string, list: string): void {
  const last = useRef<{ list: string; width: number; rows: Map<string, Seen> } | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return void (last.current = null);
    const before = last.current;
    const width = box.offsetWidth;
    // Another width wraps the rows anew: that isn't a row on the move.
    const plays = !!before && before.list === list && before.width === width && !reduced() && !document.hidden;
    const rows = new Map<string, Seen>();
    let come = 0;
    for (const el of box.querySelectorAll<HTMLElement>(items)) {
      const id = el.dataset.task || el.dataset.row || el.textContent || '';
      const top = placeIn(el, box).top;
      const was = before?.rows.get(id);
      const seen: Seen = { top, dy: 0, el };
      rows.set(id, seen);
      if (!plays) continue;
      if (!was) {
        if (el.dataset.task) el.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 220, delay: Math.min(160, 30 * come++), easing: SOFT, fill: 'backwards' });
        continue;
      }
      // What is left of the way it is on, by the movement's own clock.
      const going = was.run?.playState === 'running' ? was.dy * still(Number(was.run.currentTime) || 0, MOVE_S) : 0;
      const dy = was.top + going - top;
      if (was.el === el && Math.abs(was.top - top) < 1) {
        Object.assign(seen, { dy: was.dy, run: was.run });
        continue;
      }
      was.run?.cancel();
      if (Math.abs(dy) < 1) continue;
      const run = el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], MOVE);
      Object.assign(seen, { dy, run });
      // To another section it passes over the others: on a ground of its own, so their words never mix.
      if (was.el !== el || el.hasAttribute('data-travels')) {
        el.setAttribute('data-travels', '');
        run.onfinish = () => el.removeAttribute('data-travels');
      }
    }
    const gone = plays ? [...before.rows].filter(([id, r]) => !rows.has(id) && r.el.dataset.task) : [];
    // A whole section folded away needs no goodbye.
    if (gone.length <= 2) {
      for (const [, r] of gone) {
        const ghost = r.el.cloneNode(true) as HTMLElement;
        ghost.removeAttribute('data-task');
        ghost.setAttribute('aria-hidden', 'true');
        ghost.inert = true;
        ghost.className = 'row-gone';
        ghost.style.top = r.top + 'px';
        box.append(ghost);
        ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: 'ease-in', fill: 'forwards' }).onfinish = () => ghost.remove();
      }
    }
    last.current = { list, width, rows };
  });
}
