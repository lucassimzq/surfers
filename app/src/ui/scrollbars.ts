/**
 * Thin overlay scroll bars (DESIGN.md, Native feel). The thumb shows while something scrolls and fades about a second
 * after it stops, like macOS. Every scroll area gets this from one passive listener on the document (scroll events
 * don't bubble, but they can be caught on the way down), so new panes and popovers need nothing. Each scrolling
 * element gets the `scrolling` class and one timer; the class only touches its ::-webkit-scrollbar-thumb in styles.css.
 */
const QUIET_MS = 1000;
const timers = new WeakMap<Element, number>();

function onScroll(e: Event) {
  const el = e.target === document ? document.scrollingElement : e.target;
  if (!(el instanceof Element)) return;
  const t = timers.get(el);
  if (t === undefined) el.classList.add('scrolling');
  else clearTimeout(t);
  timers.set(
    el,
    window.setTimeout(() => {
      timers.delete(el);
      el.classList.remove('scrolling');
    }, QUIET_MS),
  );
}

/** Starts watching. Returns a function that stops it. */
export function watchScrolling(): () => void {
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  return () => document.removeEventListener('scroll', onScroll, { capture: true });
}
