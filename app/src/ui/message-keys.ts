/**
 * The keyboard's way to the buttons beside a message (MessageActions in ui.tsx). They aren't Tab stops, or Tab would
 * walk through every message of the chat. Shift+Tab in the message box goes to the newest message's buttons; there, up
 * and down change message, left and right change button as they look on screen, and Escape goes back to the box.
 */
const shown = (row: Element) =>
  [...row.querySelectorAll<HTMLButtonElement>('.mact-row > button')]
    .filter((b) => b.offsetWidth > 0)
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);

/** Every message's buttons in a chat, oldest first. */
const rowsIn = (chat: Element | null | undefined) => [...(chat?.querySelectorAll('.chatcol .mact') || [])].filter((r) => shown(r).length > 0);

/** The button nearest the bubble: the first one of a reply, the last one of your message. */
const nearest = (row: Element | undefined) => {
  const b = row ? shown(row) : [];
  return row?.classList.contains('mine') ? b[b.length - 1] : b[0];
};

function goTo(b: HTMLButtonElement | undefined) {
  if (!b) return;
  b.focus({ preventScroll: true });
  const box = b.closest('.scroll')?.getBoundingClientRect();
  const r = b.getBoundingClientRect();
  if (!box || (r.top >= box.top + 60 && r.bottom <= box.bottom - 30)) return;
  // Going up the chat is like scrolling up: the chat stops holding on to its end.
  b.dispatchEvent(new CustomEvent('surfers-unpin', { bubbles: true }));
  b.scrollIntoView({ block: 'center' });
}

function onKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !(e.target instanceof Element)) return;
  if (e.key === 'Tab' && e.shiftKey && e.target.closest('.composer') && e.target.closest('textarea, [contenteditable="true"]')) {
    const last = rowsIn(e.target.closest('.chatbody')).pop();
    if (!last) return;
    e.preventDefault();
    return goTo(nearest(last));
  }
  const row = e.target.closest('.mact');
  if (!row || e.shiftKey) return;
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[e.key];
  if (step) {
    e.preventDefault();
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const all = shown(row);
      return goTo(all[all.indexOf(e.target.closest('button') as HTMLButtonElement) + step]);
    }
    const rows = rowsIn(row.closest('.chatbody'));
    return goTo(nearest(rows[rows.indexOf(row) + step]));
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    window.dispatchEvent(new CustomEvent('surfers-focus-box', { detail: { from: row } }));
  }
}

export function watchMessageKeys(): () => void {
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}
