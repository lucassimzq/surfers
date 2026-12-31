// A page an agent is writing right now. Claude sends show_artifact's input piece by piece, as JSON that isn't finished
// yet. This reads the title and the page out of it as they come, so the page can be drawn while it is written
// (FrameServer.stream) and its card can wait in the chat behind frost (ui/making.ts).
import { looksLikeHtml } from './artifacts.js';

/** Reads the string values at the top of a JSON object that arrives in pieces, cut anywhere. */
export class PartialStrings {
  private inString = false;
  private esc = '';
  private isKey = true;
  private key = '';
  private text = '';
  private started = false;

  /** `more` gets each value's text as it comes, `done` says the value ended. */
  constructor(private more: (key: string, text: string, done: boolean) => void) {}

  feed(chunk: string) {
    this.started = false;
    for (const c of chunk) this.take(c);
    if (this.inString && !this.isKey) this.flush(false);
  }

  private take(c: string) {
    if (!this.inString) {
      if (c === '"') {
        this.inString = true;
        this.text = '';
        this.started = true;
      } else if (c === ':') this.isKey = false;
      else if (c === ',' || c === '{') this.isKey = true;
      return;
    }
    if (this.esc) {
      this.esc += c;
      if (this.esc[1] !== 'u') {
        this.text += ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' } as Record<string, string>)[c] ?? c;
        this.esc = '';
      } else if (this.esc.length === 6) {
        this.text += String.fromCharCode(parseInt(this.esc.slice(2), 16) || 0xfffd);
        this.esc = '';
      }
      return;
    }
    if (c === '\\') return void (this.esc = c);
    if (c !== '"') return void (this.text += c);
    this.inString = false;
    if (this.isKey) this.key = this.text;
    else this.flush(true);
    this.text = '';
  }

  private flush(done: boolean) {
    // Half of an emoji waits for its other half: on its own it can't be sent.
    const last = this.text.charCodeAt(this.text.length - 1);
    const keep = !done && last >= 0xd800 && last < 0xdc00 ? 1 : 0;
    const out = this.text.slice(0, this.text.length - keep);
    this.text = this.text.slice(this.text.length - keep);
    if (out || done || this.started) this.more(this.key, out, done);
  }
}

/** A page being drawn while it is written: more of it, and its end. */
export interface PageOut {
  url: string;
  write(html: string): void;
  end(): void;
}

/** How much of the content is needed to tell a page from a document. */
const ENOUGH = 24;

/** One show_artifact call being written. `show` is called when there is something new to say about its card. */
export class PageWriting {
  private title = '';
  private titled = false;
  private head = '';
  private begun = false;
  private out: PageOut | null = null;
  private read: PartialStrings;

  constructor(
    private open: () => PageOut | null,
    private show: (page: { title: string; url?: string }) => void,
  ) {
    this.read = new PartialStrings((key, text, done) => {
      if (key === 'title') {
        this.title += text;
        if (done) this.titled = true;
        if (done && this.begun) this.say();
      }
      if (key === 'content') this.content(text, done);
    });
  }

  feed(chunk: string) {
    this.read.feed(chunk);
  }

  end() {
    this.out?.end();
    this.out = null;
  }

  private content(text: string, done: boolean) {
    if (this.begun) return this.out?.write(text);
    this.head += text;
    // A page's doctype is read whole: what the frame puts on top goes right after it.
    if (!done && (this.head.trim().length < ENOUGH || /^\s*<!doctype[^>]*$/i.test(this.head))) return;
    this.begun = true;
    if (looksLikeHtml(this.head)) {
      this.out = this.open();
      this.out?.write(this.head);
    }
    this.head = '';
    this.say();
  }

  private say() {
    this.show({ title: this.titled ? this.title.trim().slice(0, 100) : '', ...(this.out ? { url: this.out.url } : {}) });
  }
}
