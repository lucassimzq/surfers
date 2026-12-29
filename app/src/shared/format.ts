/** Truncates a string to at most `n` characters, ending with an ellipsis. */
export function clip(s: string, n = 200): string {
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

/** Human-readable byte size: "512 B", "14 KB", "2.3 MB", "1.4 GB". */
export function formatBytes(n: number): string {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return (n / 1024 / 1024 / 1024).toFixed(1) + ' GB';
}

// Date formatters are made once and reused: building one per call (what toLocaleTimeString does) costs about 0.1 ms,
// which a long chat pays twice per message on every redraw.
const TIME = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
const DAY_MONTH = new Intl.DateTimeFormat([], { day: 'numeric', month: 'short' });
const WEEKDAY = new Intl.DateTimeFormat([], { weekday: 'long' });

/** "8:41 AM" in the Mac's own way of writing times. */
export const timeOf = (ts: number | Date): string => TIME.format(ts);
/** "23 Nov" (or "Nov 23", as the Mac writes dates). */
export const dayMonthOf = (ts: number | Date): string => DAY_MONTH.format(ts);
/** "Tuesday". */
export const weekdayOf = (ts: number | Date): string => WEEKDAY.format(ts);
/** The same calendar day, in local time. */
export function sameDay(a: number | Date, b: number | Date): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getDate() === y.getDate() && x.getMonth() === y.getMonth() && x.getFullYear() === y.getFullYear();
}

/** A message's time in its hover bar: time only today ("8:41 AM"), date and time when older ("23 Nov, 8:41 PM"). */
export function messageTime(ts: number, now = Date.now()): string {
  const time = TIME.format(ts);
  if (sameDay(ts, now)) return time;
  return DAY_MONTH.format(ts) + ', ' + time;
}

/** Pasting text at or above either threshold auto-converts to a .txt snippet attachment. */
export const LONG_PASTE_CHARS = 800;
export const LONG_PASTE_LINES = 15;

export function snippetLines(text: string): number {
  return text ? text.split(/\r?\n/).length : 0;
}

export function isLongPaste(text: string): boolean {
  return text.length >= LONG_PASTE_CHARS || snippetLines(text) >= LONG_PASTE_LINES;
}

/** Whether an attachment is a pasted-text snippet (shown as a collapsible card in chat on Mac and iPhone). */
export function isPastedSnippet(att: { name: string; mime?: string }): boolean {
  return /^Pasted text\b.*\.txt$/i.test(att.name);
}

/** When a chat last said something, as the first line of its row's menu: "Last message at 14:05", "Last message yesterday". */
export function lastMessage(at: number, now = Date.now()): string {
  if (sameDay(at, now)) return `Last message at ${timeOf(at)}`;
  const day = new Date(now);
  day.setDate(day.getDate() - 1);
  if (sameDay(at, day.getTime())) return 'Last message yesterday';
  return `Last message ${now - at < 6 * 864e5 ? 'on ' + weekdayOf(at) : dayMonthOf(at)}`;
}
