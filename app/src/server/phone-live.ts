// Replies word by word on the phone (owner's pick, 2027-01-01). A phone says which chat it has open, and gets the words
// being written there and nowhere else, for as long as it is connected. Only what is new is sent, a few times a second,
// sealed like everything else, so a long reply costs the phone its own length and little more. A phone that never asks
// (an older one, or one in your pocket) gets nothing, as before.
import type { LiveText } from '../shared/types.js';

/** What the phone gets: words from `at` on (UTF-16 units into this turn's text), or how the text ended. */
export interface PhoneLiveText {
  key: string;
  turn: string;
  at?: number;
  add?: string;
  /** Saved as this message: the chat shows that one now. */
  replacedBy?: string;
  /** Gone: it became a step's note, or the turn ended. */
  clear?: true;
  /** The page being written for show_artifact. `id`: where the phone reads it so far (/api/pages/writing/<id>). null: written, or dropped. */
  page?: { title: string; id?: string } | null;
}

interface Watch {
  key: string;
  turn: string;
  /** How much of this turn's text it has. */
  sent: number;
  timer: NodeJS.Timeout | null;
  at: number;
  /** The newest text it hasn't been sent all of. */
  ev: LiveText | null;
}

/** The chats a phone can have open, as LiveTexts names them. */
const KEY = /^(lead|task|thread):[\w-]{1,80}$/;

export class PhoneLive {
  private watches = new Map<string, Watch>();

  constructor(
    private send: (device: string, ev: PhoneLiveText) => void,
    private now: () => LiveText[],
    private every = 250,
  ) {}

  /** `device` has the chat `key` open (null: none). Gives what is being written there right now. */
  watch(device: string, key: unknown): PhoneLiveText[] {
    this.leave(device);
    if (typeof key !== 'string' || !KEY.test(key)) return [];
    const w: Watch = { key, turn: '', sent: 0, timer: null, at: Date.now(), ev: null };
    this.watches.set(device, w);
    return this.now()
      .filter((ev) => ev.key === key)
      .map((ev) => (ev.page === undefined ? this.next(w, ev) : pageOf(ev)));
  }

  leave(device: string) {
    const w = this.watches.get(device);
    if (w?.timer) clearTimeout(w.timer);
    this.watches.delete(device);
  }

  /** Only the devices still connected keep watching. */
  keepOnly(online: Set<string>) {
    for (const id of [...this.watches.keys()]) if (!online.has(id)) this.leave(id);
  }

  take(ev: LiveText) {
    for (const [device, w] of this.watches) {
      if (w.key !== ev.key) continue;
      if (ev.page !== undefined) {
        this.send(device, pageOf(ev));
        continue;
      }
      if (ev.clear || ev.end || ev.replacedBy) {
        if (w.timer) clearTimeout(w.timer);
        w.timer = null;
        w.ev = null;
        // A saved text's turn ending says nothing new: its message is on its way.
        if (ev.end && ev.replacedBy) continue;
        this.send(device, ev.replacedBy ? { ...this.next(w, ev), replacedBy: ev.replacedBy } : { key: ev.key, turn: ev.turn, clear: true });
        w.turn = '';
        continue;
      }
      w.ev = ev;
      const wait = w.at + this.every - Date.now();
      if (wait <= 0) this.flush(device, w);
      else w.timer ??= setTimeout(() => this.flush(device, w), wait);
    }
  }

  private flush(device: string, w: Watch) {
    if (w.timer) clearTimeout(w.timer);
    w.timer = null;
    const ev = w.ev;
    w.ev = null;
    if (!ev) return;
    const next = this.next(w, ev);
    if (!next.add) return;
    w.at = Date.now();
    this.send(device, next);
  }

  /** What is new for it in this text, which only ever grows within a turn. */
  private next(w: Watch, ev: LiveText): PhoneLiveText {
    if (w.turn !== ev.turn || ev.text.length < w.sent) {
      w.turn = ev.turn;
      w.sent = 0;
    }
    const at = w.sent;
    // Half of an emoji waits for its other half: on its own it can't be sent.
    const last = ev.text.charCodeAt(ev.text.length - 1);
    const end = ev.text.length - (last >= 0xd800 && last < 0xdc00 ? 1 : 0);
    w.sent = Math.max(at, end);
    return { key: ev.key, turn: ev.turn, at, add: ev.text.slice(at, end) };
  }
}

function pageOf(ev: LiveText): PhoneLiveText {
  const id = ev.page?.url?.split('/').pop();
  return { key: ev.key, turn: ev.turn, page: ev.page ? { title: ev.page.title, ...(id ? { id } : {}) } : null };
}
