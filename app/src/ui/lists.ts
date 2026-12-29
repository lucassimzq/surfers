import { goTo, goToTyped, stepTo } from './pops';

/*
 * A list is one stop for Tab, and the arrows move inside it, like the sidebar of any Mac app: Tab used to stop at all
 * 26 rows on the way to the message box. A list is anything with data-list, its rows data-list-item.
 *   ↑ ↓ Home End   to a row          ← →   folds and unfolds a heading      Return   opens it
 *   a letter       to the row that starts with it
 */
const seen = (el: HTMLElement) => el.offsetWidth > 0 && !el.matches(':disabled');
const rowsIn = (list: Element) => [...list.querySelectorAll<HTMLElement>('[data-list-item]')].filter(seen);

/** The row Tab stops at: where you were, else the open one, else the first. */
function stop(list: Element, rows: HTMLElement[]): HTMLElement | undefined {
  const was = list.querySelector<HTMLElement>('[data-list-stop]');
  const here = document.activeElement;
  const group = here && list.contains(here) ? here.closest('[data-list-group]') : null;
  return rows.find((r) => r === here || group?.contains(r)) || rows.find((r) => r === was) || rows.find((r) => r.hasAttribute('aria-current')) || rows[0];
}

/** Just before Tab moves: one row of each list can be reached, and nothing else in it (the + on a heading). */
function onTab(e: KeyboardEvent) {
  if (e.key !== 'Tab') return;
  for (const list of document.querySelectorAll('[data-list]')) {
    const rows = rowsIn(list);
    const one = stop(list, rows);
    // What a row holds (an answer, Merge) follows it, so those stay reachable from the row you are on.
    const near = one?.closest('[data-list-group]');
    for (const el of list.querySelectorAll<HTMLElement>('button, a[href], input, textarea, [tabindex]')) {
      if (el === one || (near?.contains(el) && !el.hasAttribute('data-list-item'))) el.removeAttribute('tabindex');
      else el.tabIndex = -1;
    }
  }
}

function onKey(e: KeyboardEvent) {
  const t = e.target;
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !(t instanceof HTMLElement) || !t.hasAttribute('data-list-item')) return;
  const list = t.closest('[data-list]');
  if (!list) return;
  const rows = rowsIn(list);
  const at = rows.indexOf(t);
  const to = stepTo(e.key, at, rows.length, false);
  if (to !== null) {
    e.preventDefault();
    mark(list, rows[to]);
    return goTo(rows[to]);
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const open = t.getAttribute('aria-expanded');
    if (open !== null) {
      e.preventDefault();
      if ((open === 'true') === (e.key === 'ArrowLeft')) t.click();
    } else if (e.key === 'ArrowLeft') {
      // From a row to its section's heading.
      const head = rows.slice(0, at).reverse().find((r) => r.hasAttribute('aria-expanded'));
      if (head) (e.preventDefault(), mark(list, head), goTo(head));
    }
    return;
  }
  if (goToTyped(e, list, rows)) e.preventDefault();
}

function mark(list: Element, row: Element) {
  for (const el of list.querySelectorAll('[data-list-stop]')) el.removeAttribute('data-list-stop');
  row.setAttribute('data-list-stop', '');
}

export function watchLists(): () => void {
  document.addEventListener('keydown', onTab, true);
  document.addEventListener('keydown', onKey);
  return () => {
    document.removeEventListener('keydown', onTab, true);
    document.removeEventListener('keydown', onKey);
  };
}
