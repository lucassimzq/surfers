import { reduced } from './motion';
import { FIELD } from './hands';

/*
 * Page Up, Page Down, Home and End scroll what you are looking at, also while the message box has the keyboard: the
 * chat is nearly always what they are for. In a message with text in it Home and End stay with the text, and a page you
 * open (an artifact) scrolls by itself.
 */
const KEYS = ['PageUp', 'PageDown', 'Home', 'End'];
/** A bit of the last page stays in view, as in every Mac app. */
const OVERLAP = 48;

const scrolls = (el: HTMLElement) => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY);

function scrollerOf(from: Element | null): HTMLElement | null {
  // The biggest box you can scroll in the dialog on top, else the chat you are in, else the one on screen.
  const top = [...document.querySelectorAll<HTMLElement>('.backdrop, .aw-full, .fv-dim')].filter((x) => x.offsetWidth > 0).pop();
  if (!from?.closest('.composer')) for (let el = from as HTMLElement | null; el && el !== document.body && el !== top; el = el.parentElement) if (scrolls(el)) return el;
  const size = (el: HTMLElement) => el.clientWidth * el.clientHeight;
  if (top) return [...top.querySelectorAll<HTMLElement>('*')].filter(scrolls).sort((a, b) => size(b) - size(a))[0] || null;
  const near = from?.closest('.col')?.querySelector<HTMLElement>('.chatbody > .scroll');
  return near || [...document.querySelectorAll<HTMLElement>('.chatbody > .scroll')].filter((x) => x.offsetWidth > 0).pop() || null;
}

function onKey(e: KeyboardEvent) {
  if (e.defaultPrevented || !KEYS.includes(e.key) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  const a = document.activeElement;
  const field = a?.closest<HTMLElement>(FIELD);
  const box = field?.closest('.composer');
  if (field && !box) return;
  if (box && (e.key === 'Home' || e.key === 'End') && field!.textContent?.trim()) return;
  const el = scrollerOf(a && a !== document.body ? a : null);
  if (!el) return;
  e.preventDefault();
  const page = Math.max(40, el.clientHeight - OVERLAP);
  const end = el.scrollHeight - el.clientHeight;
  const top = e.key === 'Home' ? 0 : e.key === 'End' ? end : Math.max(0, Math.min(end, el.scrollTop + (e.key === 'PageUp' ? -page : page)));
  // Going up is reading back: the chat stops holding on to its end.
  if (top < el.scrollTop) el.dispatchEvent(new CustomEvent('surfers-unpin', { bubbles: true }));
  el.scrollTo({ top, behavior: reduced() || e.repeat ? 'auto' : 'smooth' });
}

export function watchPageKeys(): () => void {
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}
