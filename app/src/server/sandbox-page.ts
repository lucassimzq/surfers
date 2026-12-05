/**
 * Reads and moves the page in a sandbox's Chromium through its DevTools port, so scroll
 * results can say where the agent is on the page, and an agent can jump to some text
 * instead of scrolling and looking over and over.
 *
 * Everything here is best effort: a closed tab, a page still loading, or another app in
 * front just means no answer, and the caller falls back to plain wording.
 */
import WebSocket from 'ws';

export type ScrollDistance = 'small' | 'half' | 'screen';

/** One wheel click in the sandbox's Chromium. Measured on Chromium 14x under Xvfb: 120px. Learned per sandbox after that. */
export const DEFAULT_PX_PER_CLICK = 120;
/** The visible page height when the DevTools port can't tell us (1440 x 900 screen, minus the tab strip and the taskbar). */
export const DEFAULT_VIEW_H = 740;

/**
 * How many wheel clicks to send for a distance. A "screen" leaves about 15% of the old view
 * on screen, so a line cut at the bottom edge shows up again at the top and nothing is skipped.
 */
export function wheelClicks(distance: ScrollDistance, viewH = DEFAULT_VIEW_H, pxPerClick = DEFAULT_PX_PER_CLICK): number {
  const share = { small: 0.15, half: 0.5, screen: 0.85 }[distance] ?? 0.5;
  return Math.max(1, Math.round((viewH * share) / Math.max(10, pxPerClick)));
}

/** What scrolled and where it ended up. `moved` is in CSS pixels, positive is down. */
export interface ScrollReport {
  /** The whole page moved, or only a panel inside it. */
  what: 'page' | 'panel' | 'nothing';
  moved: number;
  top: number;
  /** How far the page (or panel) can scroll in total: its height minus what fits in view. */
  max: number;
  viewH: number;
}

export interface TextMatch {
  count: number;
  /** Which match is shown, from 1. */
  shown: number;
  top: number;
  max: number;
  viewH: number;
}

interface Target {
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Reply = { result?: any; error?: { message: string } };

/** A tiny DevTools client: one connection to one tab. */
class Cdp {
  private next = 1;
  private waiting = new Map<number, (r: Reply) => void>();
  private listeners = new Map<string, ((params: any) => void)[]>();
  private constructor(private ws: WebSocket) {
    ws.on('message', (d) => {
      const msg = JSON.parse(String(d));
      const done = msg.id && this.waiting.get(msg.id);
      if (done) {
        this.waiting.delete(msg.id);
        done(msg);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) fn(msg.params || {});
      }
    });
  }
  /** Hears a DevTools event (after its domain is enabled). */
  on(method: string, fn: (params: any) => void) {
    this.listeners.set(method, [...(this.listeners.get(method) || []), fn]);
  }
  static open(url: string, ms: number): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      // The sandbox's Chromium only accepts a local Origin; ws sends none, which it allows.
      const ws = new WebSocket(url, { handshakeTimeout: ms });
      ws.once('open', () => resolve(new Cdp(ws)));
      ws.once('error', reject);
    });
  }
  async send(method: string, params: Record<string, unknown>, ms = 2000): Promise<Reply> {
    const id = this.next++;
    this.ws.send(JSON.stringify({ id, method, params }));
    const msg = await new Promise<Reply>((resolve, reject) => {
      const t = setTimeout(() => (this.waiting.delete(id), reject(new Error('DevTools timed out'))), ms);
      this.waiting.set(id, (m) => (clearTimeout(t), resolve(m)));
    });
    if (msg.error) throw new Error(msg.error.message);
    return msg;
  }
  async eval<T>(expression: string, ms = 2000): Promise<T> {
    return (await this.send('Runtime.evaluate', { expression, returnByValue: true }, ms)).result?.result?.value as T;
  }
  /** A handle to the object an expression returns, for methods that take an objectId. */
  async handle(expression: string, ms = 2000): Promise<string | undefined> {
    return (await this.send('Runtime.evaluate', { expression }, ms)).result?.result?.objectId;
  }
  close() {
    this.ws.close();
  }
}

// Runs in the page. Remembers every scroll position, so after scrolling we can tell the page from a panel inside it.
const SNAPSHOT = `(() => {
  const m = new Map();
  for (const el of document.querySelectorAll('*')) if (el.scrollHeight > el.clientHeight + 1) m.set(el, el.scrollTop);
  window.__aoScroll = { y: scrollY, m };
  return true;
})()`;

const REPORT = `(() => {
  const s = window.__aoScroll;
  const se = document.scrollingElement || document.documentElement;
  const page = { top: Math.round(scrollY), max: Math.max(0, se.scrollHeight - innerHeight), viewH: innerHeight };
  if (!s) return { what: 'page', moved: 0, ...page };
  if (Math.abs(scrollY - s.y) >= 1) return { what: 'page', moved: Math.round(scrollY - s.y), ...page };
  let best = null, by = 0;
  for (const [el, top] of s.m) {
    if (el === se || el === document.body) continue;
    const d = el.scrollTop - top;
    if (Math.abs(d) > Math.abs(by)) { best = el; by = d; }
  }
  if (best && Math.abs(by) >= 1) return { what: 'panel', moved: Math.round(by), top: Math.round(best.scrollTop), max: Math.max(0, best.scrollHeight - best.clientHeight), viewH: best.clientHeight };
  return { what: 'nothing', moved: 0, ...page };
})()`;

// Runs in the page: finds visible text (any case), selects the match so it shows on screen, and centres it.
const FIND = (text: string, nth: number) => `(() => {
  const want = ${JSON.stringify(text.toLowerCase())};
  const hits = [];
  const walk = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n && hits.length < 500; n = walk.nextNode()) {
    const low = n.nodeValue.toLowerCase();
    for (let i = low.indexOf(want); i !== -1 && hits.length < 500; i = low.indexOf(want, i + want.length)) {
      const r = document.createRange();
      r.setStart(n, i); r.setEnd(n, i + want.length);
      const box = r.getBoundingClientRect();
      if (box.width > 0 && box.height > 0 && getComputedStyle(n.parentElement).visibility !== 'hidden') hits.push(r);
    }
  }
  if (!hits.length) return { count: 0, shown: 0 };
  const k = Math.min(Math.max(1, ${nth}), hits.length);
  const r = hits[k - 1];
  r.startContainer.parentElement.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  // A tall parent (a long paragraph, a whole article) can still leave the words off screen: centre the words themselves.
  const box = r.getBoundingClientRect();
  if (box.top < innerHeight * 0.2 || box.bottom > innerHeight * 0.8) scrollBy({ top: box.top + box.height / 2 - innerHeight / 2, behavior: 'instant' });
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  const se = document.scrollingElement || document.documentElement;
  return { count: hits.length, shown: k, top: Math.round(scrollY), max: Math.max(0, se.scrollHeight - innerHeight), viewH: innerHeight };
})()`;

// Runs in the page: every file upload field, in page order, with what a person would read next to it.
// Sites often hide the real field behind a styled button, so hidden ones count too.
const FILE_FIELDS = `(() => [...document.querySelectorAll('input[type=file]')].map((el) => {
  const clean = (t) => (t || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
  let label = clean(el.getAttribute('aria-label')) || clean([...(el.labels || [])].map((l) => l.innerText).join(' '));
  for (let p = el.parentElement, i = 0; !label && p && i < 4; p = p.parentElement, i++) label = clean(p.innerText);
  return { label, accept: el.accept || '', multiple: el.multiple, disabled: el.disabled };
}))()`;

export interface FileField {
  label: string;
  accept: string;
  multiple: boolean;
  disabled: boolean;
}

/** Something on the page an agent can click or fill, numbered from 1 by readPage(). */
export interface PageItem {
  n: number;
  role: string;
  name: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  /** Not on screen right now (only listed when the whole page was read). */
  off?: boolean;
}

export interface PageRead {
  title: string;
  url: string;
  top: number;
  max: number;
  items: PageItem[];
  /** There were more items than were listed. */
  moreItems: boolean;
  text: string;
  /** The text was cut short. */
  cut: boolean;
  /** Frames on the page, whose insides are not read. */
  frames: number;
}

// Shared by the scripts below: what counts as an item, and how a person would name it.
const ITEM_HELPERS = `
  const clean = (t, n = 80) => (t || '').replace(/\\s+/g, ' ').trim().slice(0, n);
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[role=slider],[role=treeitem],[contenteditable=""],[contenteditable=true],[tabindex]:not([tabindex="-1"])';
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  const onScreen = (r) => r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  const byIds = (ids) => ids.split(/\\s+/).map((id) => (document.getElementById(id) || {}).innerText || '').join(' ');
  const nameOf = (el) => clean(el.getAttribute('aria-label'))
    || clean(el.getAttribute('aria-labelledby') && byIds(el.getAttribute('aria-labelledby')))
    || clean([...(el.labels || [])].map((l) => l.innerText).join(' '))
    || clean(el.getAttribute('placeholder'))
    || clean(el.tagName === 'INPUT' && /^(submit|button|reset)$/i.test(el.type) ? el.value : '')
    || clean(el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' ? '' : el.innerText)
    || clean(el.getAttribute('title'))
    || clean((el.querySelector('img[alt]') || {}).alt)
    || clean(el.getAttribute('name'));
  const roleOf = (el) => {
    const r = el.getAttribute('role');
    if (r) return r;
    const t = el.tagName;
    if (t === 'A') return 'link';
    if (t === 'BUTTON' || t === 'SUMMARY') return 'button';
    if (t === 'SELECT') return 'dropdown';
    if (t === 'TEXTAREA') return 'textbox';
    if (t === 'INPUT') {
      const ty = (el.type || 'text').toLowerCase();
      return { checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button', image: 'button', range: 'slider', file: 'file upload', search: 'searchbox', color: 'color', date: 'date', 'datetime-local': 'date', time: 'time', month: 'date', week: 'date' }[ty] || 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return 'clickable';
  };`;

// Runs in the page: numbers what can be clicked or filled and reads the words, on screen or (all) on the whole page.
// The numbered elements stay in the page (window.__surfersItems) until the next read, for clickItem and fillItem.
const READ = (all: boolean) => `(() => {
  ${ITEM_HELPERS}
  const all = ${all};
  const items = [], els = [];
  let more = false;
  for (const el of document.querySelectorAll(SEL)) {
    if (el.closest('[aria-hidden=true],[inert]')) continue;
    // Styled check boxes hide the real one: click its label instead.
    const label = !shown(el) && el.labels && el.labels[0] && shown(el.labels[0]) ? el.labels[0] : null;
    const target = label || el;
    if (!label && !shown(el)) continue;
    const r = target.getBoundingClientRect();
    if (!all && !onScreen(r)) continue;
    const role = roleOf(el);
    // A generic clickable box around other items (a card, a list) is noise: its items are listed.
    if (role === 'clickable' && el.querySelector(SEL)) continue;
    if (items.length >= (all ? 400 : 200)) { more = true; break; }
    const it = { n: items.length + 1, role, name: nameOf(el) };
    if (el.type === 'password') it.value = el.value ? '(filled)' : '';
    else if (/^(textbox|searchbox|combobox|date|time)$/.test(role)) it.value = clean(el.isContentEditable ? el.innerText : el.value, 60);
    else if (role === 'dropdown') it.value = clean(el.selectedOptions && el.selectedOptions[0] && el.selectedOptions[0].text, 60);
    if (role === 'checkbox' || role === 'radio' || role === 'switch' || role === 'menuitemcheckbox' || role === 'menuitemradio') it.checked = 'checked' in el && el.tagName === 'INPUT' ? el.checked : el.getAttribute('aria-checked') === 'true';
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') it.disabled = true;
    if (all && !onScreen(r)) it.off = true;
    items.push(it);
    els.push(el);
  }
  Object.defineProperty(window, '__surfersItems', { value: els, configurable: true, writable: true });
  let text = '', cut = false;
  const cap = all ? 20000 : 6000;
  if (all) {
    text = (document.body ? document.body.innerText : '').replace(/[ \\t]+/g, ' ').replace(/\\n\\s*\\n+/g, '\\n').trim();
  } else {
    // Only words on screen, a new line where the words move down.
    const walk = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let lastTop = null;
    for (let n = walk.nextNode(); n && text.length < cap + 200; n = walk.nextNode()) {
      const words = n.nodeValue.replace(/\\s+/g, ' ').trim();
      if (!words) continue;
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || !onScreen(r)) continue;
      const p = n.parentElement;
      if (p && getComputedStyle(p).visibility === 'hidden') continue;
      text += lastTop === null ? words : Math.abs(r.top - lastTop) > 4 ? '\\n' + words : ' ' + words;
      lastTop = r.top;
    }
  }
  if (text.length > cap) { text = text.slice(0, cap); cut = true; }
  const se = document.scrollingElement || document.documentElement;
  return { title: document.title, url: location.href, top: Math.round(scrollY), max: Math.max(0, se.scrollHeight - innerHeight), items, moreItems: more, text, cut, frames: document.querySelectorAll('iframe').length };
})()`;

// Runs in the page: brings item n into view and finds a point on it that isn't covered by something else.
const ITEM_POINT = (n: number) => `(() => {
  ${ITEM_HELPERS}
  const list = window.__surfersItems;
  if (!list) return { error: 'none' };
  const el = list[${n} - 1];
  if (!el) return { error: 'range', count: list.length };
  if (!el.isConnected) return { error: 'gone' };
  const label = !shown(el) && el.labels && el.labels[0] && shown(el.labels[0]) ? el.labels[0] : null;
  const target = label || el;
  if (!shown(target)) return { error: 'hidden' };
  let r = target.getBoundingClientRect();
  if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) {
    target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    r = target.getBoundingClientRect();
  }
  const ok = (hit) => hit && (hit === target || target.contains(hit) || el.contains(hit) || (el.labels && [...el.labels].some((l) => l.contains(hit))));
  for (const [fx, fy] of [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7], [0.12, 0.5], [0.88, 0.5]]) {
    const x = r.left + r.width * fx, y = r.top + r.height * fy;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
    if (ok(document.elementFromPoint(x, y))) return { x: Math.round(x), y: Math.round(y), role: roleOf(el), name: nameOf(el), disabled: !!el.disabled };
  }
  const cx = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), cy = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
  const top = document.elementFromPoint(cx, cy);
  return { error: 'covered', by: top ? (roleOf(top) === 'clickable' ? top.tagName.toLowerCase() : roleOf(top)) + (nameOf(top) ? ' "' + nameOf(top).slice(0, 50) + '"' : '') : 'something' };
})()`;

// Runs in the page: gets item n ready to take text (focused, its old text selected), or picks a dropdown option.
const FILL_PREP = (n: number, want: string) => `(() => {
  ${ITEM_HELPERS}
  const list = window.__surfersItems;
  if (!list) return { error: 'none' };
  const el = list[${n} - 1];
  if (!el) return { error: 'range', count: list.length };
  if (!el.isConnected) return { error: 'gone' };
  const role = roleOf(el), name = nameOf(el);
  if (el.disabled || el.readOnly) return { error: 'disabled', role, name };
  el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  if (el.tagName === 'SELECT') {
    const want = ${JSON.stringify(want.trim().toLowerCase())};
    const opts = [...el.options];
    const o = opts.find((o) => o.text.trim().toLowerCase() === want || o.value.toLowerCase() === want) || opts.find((o) => o.text.toLowerCase().includes(want));
    if (!o) return { error: 'option', role, name, options: opts.slice(0, 30).map((o) => clean(o.text, 40)) };
    el.focus();
    el.value = o.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { picked: clean(o.text, 60), role, name };
  }
  const field = el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(checkbox|radio|submit|button|reset|image|file|range|color)$/i.test(el.type));
  if (!field && !el.isContentEditable) return { error: 'kind', role, name };
  el.focus();
  if (field) el.select();
  else { const s = getSelection(), r = document.createRange(); r.selectNodeContents(el); s.removeAllRanges(); s.addRange(r); }
  return { ready: true, role, name, focused: document.activeElement === el || el.contains(document.activeElement) };
})()`;

// Runs in the page: what item n holds now, and if it doesn't hold the text, sets it the way frameworks notice.
const FILL_CHECK = (n: number, want: string) => `(() => {
  const el = (window.__surfersItems || [])[${n} - 1];
  if (!el) return false;
  const want = ${JSON.stringify(want)};
  if (el.isContentEditable) return el.innerText.replace(/\\s+/g, ' ').trim() === want.replace(/\\s+/g, ' ').trim();
  if (el.value === want) return true;
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, want);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return el.value === want;
})()`;

// Runs in the page: whether keys typed now land in a field on the page (not the address bar or another window).
const TYPING_INTO_PAGE = `(() => {
  if (!document.hasFocus()) return false;
  let a = document.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  if (!a || a === document.body) return false;
  if (a.isContentEditable) return true;
  if (a.tagName === 'TEXTAREA') return !a.readOnly && !a.disabled;
  return a.tagName === 'INPUT' && !a.readOnly && !a.disabled && /^(text|search|email|url|tel|password|number|)$/i.test(a.type);
})()`;

/** Network requests that never finish on purpose, so they don't count as the page still working. */
const ENDLESS = new Set(['WebSocket', 'EventSource', 'Ping', 'Media']);

/** Sends one command to the browser itself (not a tab), like Browser.close. */
export async function browserCommand(port: number, method: string, params: Record<string, unknown> = {}, ms = 3000): Promise<unknown> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const v = (await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctl.signal })).json()) as { webSocketDebuggerUrl?: string };
    if (!v.webSocketDebuggerUrl) throw new Error('The browser did not answer');
    const c = await Cdp.open(v.webSocketDebuggerUrl, ms);
    try {
      return (await c.send(method, params, ms)).result;
    } finally {
      c.close();
    }
  } finally {
    clearTimeout(t);
  }
}

/** The first ordinary tab DevTools lists: the one focused most recently. */
async function firstTab(port: number, ms: number): Promise<Cdp | null> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: ctl.signal })).json()) as Target[];
    const p = list.find((x) => x.type === 'page' && x.webSocketDebuggerUrl && !/^(devtools|chrome-extension):/.test(x.url));
    return p ? await Cdp.open(p.webSocketDebuggerUrl!, ms).catch(() => null) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

interface CdpKey {
  key: string;
  code: string;
  vk: number;
  modifiers: number;
  text?: string;
  commands?: string[];
}
const NAMED: Record<string, [key: string, code: string, vk: number, text?: string]> = {
  return: ['Enter', 'Enter', 13, '\r'],
  enter: ['Enter', 'Enter', 13, '\r'],
  kp_enter: ['Enter', 'NumpadEnter', 13, '\r'],
  backspace: ['Backspace', 'Backspace', 8],
  tab: ['Tab', 'Tab', 9],
  escape: ['Escape', 'Escape', 27],
  esc: ['Escape', 'Escape', 27],
  space: [' ', 'Space', 32, ' '],
  delete: ['Delete', 'Delete', 46],
  up: ['ArrowUp', 'ArrowUp', 38],
  down: ['ArrowDown', 'ArrowDown', 40],
  left: ['ArrowLeft', 'ArrowLeft', 37],
  right: ['ArrowRight', 'ArrowRight', 39],
  home: ['Home', 'Home', 36],
  end: ['End', 'End', 35],
  page_up: ['PageUp', 'PageUp', 33],
  prior: ['PageUp', 'PageUp', 33],
  page_down: ['PageDown', 'PageDown', 34],
  next: ['PageDown', 'PageDown', 34],
};
/** Editing shortcuts DevTools only carries out when told the editor command. */
const COMMANDS: Record<string, string> = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo', y: 'redo' };

/** One xdotool-style key combo ("ctrl+a", "shift+Tab", "Return", "F5", "x") as DevTools key event fields. */
export function cdpKey(combo: string): CdpKey | null {
  const parts = combo.split('+').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  let modifiers = 0;
  for (const m of parts.slice(0, -1)) {
    const l = m.toLowerCase();
    if (l === 'alt' || l === 'option') modifiers |= 1;
    else if (l === 'ctrl' || l === 'control') modifiers |= 2;
    else if (l === 'super' || l === 'meta' || l === 'cmd' || l === 'command') modifiers |= 4;
    else if (l === 'shift') modifiers |= 8;
    else return null;
  }
  const last = parts[parts.length - 1];
  const named = NAMED[last.toLowerCase()];
  if (named) {
    const [key, code, vk, text] = named;
    return { key, code, vk, modifiers, ...(text && !(modifiers & 7) ? { text } : {}) };
  }
  const f = /^f([1-9]|1[0-2])$/i.exec(last);
  if (f) return { key: 'F' + f[1], code: 'F' + f[1], vk: 111 + Number(f[1]), modifiers };
  if (last.length === 1) {
    const upper = last.toUpperCase();
    const letter = /[a-z]/i.test(last);
    const digit = /[0-9]/.test(last);
    const code = letter ? 'Key' + upper : digit ? 'Digit' + last : '';
    const vk = letter || digit ? upper.charCodeAt(0) : 0;
    const command = modifiers & 6 && !(modifiers & 1) ? COMMANDS[last.toLowerCase()] : undefined;
    const typed = modifiers & 8 ? upper : last;
    return { key: modifiers & 7 ? last.toLowerCase() : typed, code, vk, modifiers, ...(modifiers & 7 ? {} : { text: typed }), ...(command ? { commands: [command] } : {}) };
  }
  return null;
}

/** The tab in front: Chromium marks it "visible", the rest of the tabs "hidden". */
async function frontTab(port: number, ms: number): Promise<Cdp | null> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: ctl.signal })).json()) as Target[];
    for (const p of list.filter((x) => x.type === 'page' && x.webSocketDebuggerUrl)) {
      const c = await Cdp.open(p.webSocketDebuggerUrl!, ms).catch(() => null);
      if (!c) continue;
      const visible = await c.eval<boolean>("document.visibilityState === 'visible'", ms).catch(() => false);
      if (visible) return c;
      c.close();
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** The page in the front tab of a sandbox's Chromium, through the DevTools port published on this machine. */
export class SandboxPage {
  private constructor(private cdp: Cdp) {}

  static async open(port: number, ms = 1500): Promise<SandboxPage | null> {
    const c = await frontTab(port, ms);
    return c && new SandboxPage(c);
  }

  /**
   * Like open, but when no tab says it is visible (a Chrome window behind other windows on a Mac says
   * "hidden"), the tab used last: DevTools lists tabs newest-focused first.
   */
  static async latest(port: number, ms = 1500): Promise<SandboxPage | null> {
    const c = (await frontTab(port, ms)) || (await firstTab(port, ms));
    return c && new SandboxPage(c);
  }

  // ---------- raw input, for a browser with no X display of its own (My browser on the Mac) ----------

  /** The page's address. */
  url(): Promise<string> {
    return this.cdp.eval<string>('location.href').then((v) => String(v || ''), () => '');
  }
  /** A real mouse click at x, y in CSS pixels of the visible page. */
  async click(x: number, y: number, button: 'left' | 'middle' | 'right' = 'left', double = false): Promise<void> {
    if (button === 'left') return this.mouseClick(x, y, double);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
  }
  /** Wheel clicks at x, y: about 100 CSS pixels each, like a mouse wheel. */
  async wheel(x: number, y: number, direction: 'up' | 'down', clicks: number): Promise<void> {
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    for (let i = 0; i < clicks; i++) {
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: direction === 'up' ? -100 : 100 });
    }
  }
  /** Presses keys named as xdotool names them ("Return", "ctrl+a", "shift+Tab"), one combo after another. */
  async press(combos: string[]): Promise<void> {
    for (const combo of combos) {
      const k = cdpKey(combo);
      if (!k) throw new Error(`Unknown key "${combo}". Keys look like Return, Tab, Escape, ctrl+a or a single letter.`);
      const base = { modifiers: k.modifiers, key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk };
      await this.cdp.send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}), ...(k.commands ? { commands: k.commands } : {}) });
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    }
  }
  /** Types text key by key (new lines as Return), for places insertText doesn't reach. */
  async typeKeys(text: string): Promise<void> {
    for (const ch of text) {
      if (ch === '\n') await this.press(['Return']);
      else await this.cdp.send('Input.dispatchKeyEvent', { type: 'char', text: ch });
    }
  }
  /** The visible page as a JPEG (base64), in CSS pixels so its x, y match click(). */
  async shot(quality = 70): Promise<{ image: string; width: number; height: number }> {
    const v = await this.cdp.eval<{ x: number; y: number; w: number; h: number; dpr: number }>(
      '({ x: visualViewport.pageLeft, y: visualViewport.pageTop, w: Math.round(visualViewport.width), h: Math.round(visualViewport.height), dpr: devicePixelRatio || 1 })',
    );
    const clip = v && v.w > 0 ? { x: v.x, y: v.y, width: v.w, height: v.h, scale: 1 / (v.dpr || 1) } : undefined;
    const r = await this.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality, ...(clip ? { clip } : {}) }, 8000);
    return { image: String(r.result?.data || ''), width: v?.w || 0, height: v?.h || 0 };
  }
  /** Brings this tab to the front of its window, and the window to the front of the Mac. */
  async bringToFront(): Promise<void> {
    await this.cdp.send('Page.bringToFront', {}, 2000);
  }

  /** Visible height of the page, in CSS pixels. */
  viewHeight(): Promise<number> {
    return this.cdp.eval<number>('innerHeight');
  }
  /** Call before scrolling, then report() after. */
  snapshot(): Promise<boolean> {
    return this.cdp.eval<boolean>(SNAPSHOT);
  }
  report(): Promise<ScrollReport> {
    return this.cdp.eval<ScrollReport>(REPORT);
  }
  findText(text: string, nth = 1): Promise<TextMatch> {
    return this.cdp.eval<TextMatch>(FIND(text, nth), 4000);
  }
  /** The page's file upload fields (top frame only; fields inside iframes are not found). */
  fileFields(): Promise<FileField[]> {
    return this.cdp.eval<FileField[]>(FILE_FIELDS).then((f) => f || []);
  }
  /**
   * Puts a file (a path inside the sandbox) into upload field `n` (from 1), as if picked in the file
   * dialog: the page gets its usual change event. Nothing opens on screen.
   */
  async attach(n: number, file: string): Promise<void> {
    const objectId = await this.cdp.handle(`document.querySelectorAll('input[type=file]')[${Math.max(0, Math.round(n) - 1)}]`);
    if (!objectId) throw new Error('That upload field is gone. Look again.');
    await this.cdp.send('DOM.setFileInputFiles', { objectId, files: [file] }, 5000);
  }

  // ---------- waiting for the page to finish reacting ----------

  private inflight = new Map<string, number>();
  private loading = false;
  private watching = false;

  /**
   * Starts noting the tab's network requests and page loads, so quiet() can wait for what an action
   * set off (a search, a new page) instead of a fixed pause. False when DevTools won't say.
   */
  async watch(): Promise<boolean> {
    try {
      const top = (await this.cdp.send('Page.getFrameTree', {}, 1000)).result?.frameTree?.frame?.id;
      this.cdp.on('Network.requestWillBeSent', (p) => {
        if (!ENDLESS.has(p.type)) this.inflight.set(p.requestId, Date.now());
      });
      const done = (p: { requestId: string }) => this.inflight.delete(p.requestId);
      this.cdp.on('Network.loadingFinished', done);
      this.cdp.on('Network.loadingFailed', done);
      this.cdp.on('Page.frameStartedLoading', (p) => {
        if (p.frameId === top) this.loading = true;
      });
      this.cdp.on('Page.frameStoppedLoading', (p) => {
        if (p.frameId === top) this.loading = false;
      });
      await this.cdp.send('Page.enable', {}, 1000);
      await this.cdp.send('Network.enable', {}, 1000);
      this.watching = true;
    } catch {
      this.watching = false;
    }
    return this.watching;
  }

  /**
   * Waits until the tab has loaded and no request has been open for `idleMs`, at most `maxMs`.
   * A request open over 2.5 s (a long poll, a stream) stops counting, so a busy page can't hold things up.
   */
  async quiet(maxMs: number, idleMs = 250): Promise<void> {
    if (!this.watching) return;
    const start = Date.now();
    let idleSince = 0;
    for (;;) {
      const now = Date.now();
      const busy = this.loading || [...this.inflight.values()].some((t) => now - t < 2500);
      idleSince = busy ? 0 : idleSince || now;
      if ((idleSince && now - idleSince >= idleMs) || now - start >= maxMs) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** Waits until the page's document has loaded (or `maxMs` passed). */
  async loaded(maxMs: number): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      const state = await this.cdp.eval<string>('document.readyState', 1000).catch(() => '');
      if (state === 'complete' || state === 'interactive') return;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  // ---------- typing ----------

  /** Whether keys typed now would land in a text field on this page. */
  typingIntoPage(): Promise<boolean> {
    return this.cdp.eval<boolean>(TYPING_INTO_PAGE).then((v) => !!v, () => false);
  }
  /** Puts text into the focused field at once, as the page sees it from a keyboard or an input method. */
  async insertText(text: string): Promise<void> {
    await this.cdp.send('Input.insertText', { text }, 5000);
  }

  // ---------- reading the page and acting on its items ----------

  /** The page's clickable items and words: on screen, or with `all` the whole page. */
  readPage(all = false): Promise<PageRead> {
    return this.cdp.eval<PageRead>(READ(all), 5000);
  }

  /** Clicks item n from the last readPage(), with a real mouse press where it shows on screen. Returns what was clicked. */
  async clickItem(n: number, double = false): Promise<{ role: string; name: string }> {
    const p = await this.cdp.eval<ItemPoint>(ITEM_POINT(Math.round(n)), 3000);
    if (!p || p.error) throw new Error(itemProblem(n, p));
    if (p.disabled) throw new Error(`Item ${n} (${itemLabel(p)}) is turned off on the page right now.`);
    await this.mouseClick(p.x!, p.y!, double);
    return { role: p.role!, name: p.name! };
  }

  /**
   * Fills item n from the last readPage() with text, replacing what it held: typed in as a person would,
   * or for a dropdown, picks the option with that text. `submit` presses Return afterwards.
   */
  async fillItem(n: number, text: string, submit = false): Promise<{ role: string; name: string; picked?: string }> {
    n = Math.round(n);
    const p = await this.cdp.eval<FillPrep>(FILL_PREP(n, text), 3000);
    if (!p || p.error) throw new Error(fillProblem(n, p));
    if (p.ready) {
      if (!p.focused) throw new Error(`Item ${n} (${itemLabel(p)}) would not take the focus. Click it with computer_click_item, then type with computer_type.`);
      if (text) await this.insertText(text);
      else await this.key('Backspace', 8);
      if (!(await this.cdp.eval<boolean>(FILL_CHECK(n, text), 2000).catch(() => false))) throw new Error(`Typed into item ${n} (${itemLabel(p)}), but it doesn't show the text. Check the screenshot.`);
    }
    if (submit) await this.key('Enter', 13, '\r');
    return { role: p.role!, name: p.name!, picked: p.picked };
  }

  private async mouseClick(x: number, y: number, double: boolean) {
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    for (let count = 1; count <= (double ? 2 : 1); count++) {
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: count });
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: count });
    }
  }

  private async key(key: string, code: number, text?: string) {
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, ...(text ? { text } : {}) });
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  }

  close() {
    this.cdp.close();
  }
}

interface ItemPoint {
  error?: 'none' | 'range' | 'gone' | 'hidden' | 'covered';
  count?: number;
  by?: string;
  x?: number;
  y?: number;
  role?: string;
  name?: string;
  disabled?: boolean;
}
interface FillPrep {
  error?: 'none' | 'range' | 'gone' | 'disabled' | 'option' | 'kind';
  count?: number;
  options?: string[];
  ready?: boolean;
  focused?: boolean;
  picked?: string;
  role?: string;
  name?: string;
}

const itemLabel = (p: { role?: string; name?: string }) => (p.name ? `${p.role} "${p.name}"` : p.role || 'item');

/** Why an item can't be used, as a sentence for the agent. Exported for tests. */
export function itemProblem(n: number, p: ItemPoint | null | undefined): string {
  switch (p?.error) {
    case 'range':
      return `There is no item ${n}: the last read listed ${p.count}. Read the page again.`;
    case 'gone':
      return `Item ${n} is no longer on the page (it changed). Read the page again.`;
    case 'hidden':
      return `Item ${n} is hidden right now. Read the page again.`;
    case 'covered':
      return `Item ${n} is covered by ${p.by} (a pop-up or banner, maybe). Close that first, then try again.`;
    default:
      return 'Read the page first (computer_read_page): item numbers come from the latest read of this page.';
  }
}

function fillProblem(n: number, p: FillPrep | null | undefined): string {
  switch (p?.error) {
    case 'disabled':
      return `Item ${n} (${itemLabel(p)}) can't be changed right now (turned off or read-only).`;
    case 'option':
      return `Item ${n} (${itemLabel(p)}) has no option like that. Its options: ${(p.options || []).join(', ')}.`;
    case 'kind':
      return `Item ${n} (${itemLabel(p)}) isn't a text field or dropdown. Use computer_click_item for it.`;
    default:
      return itemProblem(n, p as ItemPoint);
  }
}

/** A page read as text for the agent: where it is, its numbered items, and its words. */
export function describePage(p: PageRead, all: boolean): string {
  const items = p.items.map((it) => {
    const bits = [`[${it.n}] ${it.role}${it.name ? ` "${it.name}"` : ''}`];
    if (it.value !== undefined) bits.push(it.value ? `value "${it.value}"` : 'empty');
    if (it.checked !== undefined) bits.push(it.checked ? 'checked' : 'not checked');
    if (it.disabled) bits.push('turned off');
    if (it.off) bits.push('off screen');
    return bits.join(', ');
  });
  const scope = all ? 'on the whole page' : 'on screen';
  return [
    `Page: ${p.title || '(no title)'} (${p.url})`,
    `The page is ${where(p.top, p.max)}.`,
    '',
    items.length ? `Items ${scope} (computer_click_item / computer_fill_item take these numbers):` : `No items to click ${scope}.`,
    ...items,
    ...(p.moreItems ? ['…more items not listed. Scroll or read again.'] : []),
    '',
    `Words ${scope}:`,
    p.text || '(none)',
    ...(p.cut ? ['…(cut short)'] : []),
    ...(p.frames ? ['', `This page has ${p.frames} frame${p.frames === 1 ? '' : 's'} (embedded boxes) whose insides aren't read; take a screenshot to see them.`] : []),
  ].join('\n');
}

const px = (n: number) => Math.abs(n).toLocaleString('en-US') + 'px';

/** "40% down" style position, with what is left to see. */
export function where(top: number, max: number): string {
  if (max <= 0) return 'it all fits on screen, nothing to scroll';
  if (top <= 0) return 'at the top, more below';
  if (top >= max - 2) return 'at the bottom, nothing more below';
  const pct = Math.round((top / max) * 100);
  if (pct < 1) return 'near the top, more below';
  if (pct > 99) return 'near the bottom, a little more below';
  return `${pct}% of the way down, more below`;
}

/** The text an agent gets back after a scroll. A number is wheel clicks, from an older app version. */
export function describeScroll(r: ScrollReport | null, direction: 'up' | 'down', distance: ScrollDistance | number): string {
  const asked = typeof distance === 'number' ? `${distance} wheel click${distance === 1 ? '' : 's'}` : { small: 'a little', half: 'half a screen', screen: 'one screen' }[distance];
  if (!r) return `Scrolled ${direction} ${asked}. Check the screenshot for where you are.`;
  if (r.what === 'nothing') {
    const edge = direction === 'down' ? (r.top >= r.max - 2 ? ' It is already at the bottom.' : '') : r.top <= 0 ? ' It is already at the top.' : '';
    return `Scrolled ${direction}, but the page in Chromium did not move.${edge || ' The mouse may be over something that does not scroll, or another app is in front.'}`;
  }
  const thing = r.what === 'page' ? 'The page' : 'A panel inside the page (not the page itself)';
  return `Scrolled ${direction} ${asked} (${px(r.moved)} of ${px(r.viewH)} visible). ${thing} is now ${where(r.top, r.max)}.`;
}

/** Upload fields as a numbered list, for picking one. */
export function describeFields(fields: FileField[]): string {
  return fields
    .map((f, i) => {
      const bits = [f.label ? `"${f.label}"` : 'no label', f.accept && `takes ${f.accept}`, f.multiple && 'several files', f.disabled && 'turned off'].filter(Boolean);
      return `${i + 1}. ${bits.join(', ')}`;
    })
    .join('\n');
}
