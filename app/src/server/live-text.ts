// Replies word by word (M06). While an agent writes a text block, the words so far go to open windows as a small
// passing event: never in the store, never in state.json, never in the delta history. Through the relay it goes only,
// sealed, to another computer of yours that shows this one, and to a phone that has the chat open (phone-live.ts).
// When the block ends the real message is saved as before and the event names it, so the window swaps its live
// bubble for the saved message without a jump. A tool call (the text may become a progress note) or the turn's end
// clears it. Throttled: at most one event per chat every `every` ms, the newest text always sent last.
import type { LiveText } from '../shared/types.js';

export type { LiveText };

/** One chat's text being written. */
interface Open {
  ev: LiveText;
  timer: NodeJS.Timeout | null;
  sentAt: number;
  dirty: boolean;
}

/** How often a page still being written is said again (ms). */
const PAGE_AGAIN = 5000;

/** What a turn without a chat of its own writes live: nothing. */
export const NO_LIVE = { delta: (_chunk: string) => {}, saved: (_id: string, _text: string) => {}, clear: () => {}, page: (_page: LiveText['page']) => {}, end: () => {} };

export class LiveTexts {
  private open = new Map<string, Open>();
  private turns = 0;
  /** The page each chat's turn is writing, and when that was last said. */
  private pages = new Map<string, { ev: LiveText; at: number }>();
  /** The turn writing in each chat now: a second turn on the same key writes nothing, so two never mix in one bubble. */
  private active = new Map<string, string>();

  constructor(
    private emit: (ev: LiveText) => void,
    private every = 80,
  ) {}

  /** A turn in the chat `key` ('lead:<project id>', 'task:<task id>' or 'thread:<thread id>') starts. */
  turn(key: string): typeof NO_LIVE {
    if (this.active.has(key)) return NO_LIVE;
    const turn = 'lt' + ++this.turns;
    this.active.set(key, turn);
    let gone = false;
    return {
      /** More words of the block being written. */
      delta: (chunk: string) => {
        if (gone || !chunk) return;
        const o = this.open.get(key);
        if (!o || o.ev.turn !== turn || o.ev.replacedBy || o.ev.clear || o.ev.end) this.start(key, turn, chunk);
        else this.grow(o, chunk);
      },
      /** The block ended and was saved as this message: the window swaps its bubble for it. */
      saved: (messageId: string, text: string) => {
        if (gone) return;
        const o = this.open.get(key);
        if (!o || o.ev.turn !== turn) return;
        this.finish(key, o, { key, turn, text, replacedBy: messageId });
      },
      /** A tool call started, or the block was thrown away: the bubble goes at once. */
      clear: () => {
        if (gone) return;
        const o = this.open.get(key);
        if (o && o.ev.turn === turn && !o.ev.clear) this.finish(key, o, { key, turn, text: '', clear: true });
      },
      /** The page being written (null: written or dropped). Said again every few seconds, so a window knows it still goes on. */
      page: (page) => {
        if (gone) return;
        const was = this.pages.get(key);
        if (!page) {
          if (!was) return;
          this.pages.delete(key);
          return this.emit({ key, turn, text: '', page: null });
        }
        const same = was?.ev.page?.title === page.title && was.ev.page.url === page.url;
        if (same && Date.now() - was.at < PAGE_AGAIN) return;
        const ev: LiveText = { key, turn, text: '', page };
        this.pages.set(key, { ev, at: Date.now() });
        this.emit(ev);
      },
      /** The turn ended (finished, stopped or failed): a bubble still being written goes; a saved one waits for its message. */
      end: () => {
        if (gone) return;
        if (this.pages.delete(key)) this.emit({ key, turn, text: '', page: null });
        gone = true;
        if (this.active.get(key) === turn) this.active.delete(key);
        const o = this.open.get(key);
        if (!o || o.ev.turn !== turn) return;
        this.finish(key, o, { key, turn, text: o.ev.replacedBy ? o.ev.text : '', ...(o.ev.replacedBy ? { replacedBy: o.ev.replacedBy } : {}), end: true });
        this.open.delete(key);
      },
    };
  }

  /** What a window that opens now should draw: every text and page still being written. */
  now(): LiveText[] {
    const words = [...this.open.values()].filter((o) => !o.ev.replacedBy && !o.ev.clear && !o.ev.end && o.ev.text).map((o) => o.ev);
    return [...words, ...[...this.pages.values()].map((p) => p.ev)];
  }

  private start(key: string, turn: string, text: string) {
    const was = this.open.get(key);
    if (was?.timer) clearTimeout(was.timer);
    const o: Open = { ev: { key, turn, text }, timer: null, sentAt: 0, dirty: true };
    this.open.set(key, o);
    this.flush(o);
  }

  private grow(o: Open, chunk: string) {
    o.ev = { ...o.ev, text: o.ev.text + chunk };
    o.dirty = true;
    if (o.timer) return;
    const wait = o.sentAt + this.every - Date.now();
    if (wait <= 0) this.flush(o);
    else o.timer = setTimeout(() => this.flush(o), wait);
  }

  private flush(o: Open) {
    if (o.timer) clearTimeout(o.timer);
    o.timer = null;
    if (!o.dirty) return;
    o.dirty = false;
    o.sentAt = Date.now();
    // Whitespace alone draws nothing yet.
    if (o.ev.text.trim()) this.emit(o.ev);
  }

  private finish(key: string, o: Open, ev: LiveText) {
    if (o.timer) clearTimeout(o.timer);
    o.timer = null;
    o.dirty = false;
    o.ev = ev;
    this.emit(ev);
    this.open.set(key, o);
  }
}
