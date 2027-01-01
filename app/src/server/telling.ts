/*
 * Saying what is going on during long work (docs/decisions.md, "Say what's happening"). An agent's words between its
 * steps are progress notes and fold away (shared/progress.ts). A few of them are for you, and stay in the chat
 * (Message.told): the turn's first words, once the turn is longer than a quick answer, what it says as its plan moves
 * on, and its answer to something you wrote while it worked. They are still notes everywhere else, so they never
 * notify, count as unread or stand in for the answer. The words are always the agent's own: this only picks.
 */
import type { Message } from '../shared/types.js';
import { TurnNotes } from '../shared/progress.js';

/** A turn shorter than this is a quick answer: its first words stay in the working line. */
export const TELL_AFTER_MS = Number(process.env.SURFERS_TELL_AFTER_MS) || 8_000;
/** Words given with a plan that hasn't moved on (its first one, often the opening said again) wait this long. */
const PLAN_GAP_MS = 60_000;

export interface TellHost {
  /** Puts the words an agent gave with its plan in the chat, as a note. */
  add(text: string): Message;
  /** This message shows now. */
  shown(m: Message): void;
}

export class Telling {
  private notes = new TurnNotes();
  private startedAt = Date.now();
  private first?: Message;
  private timer?: NodeJS.Timeout;
  private lastAt = 0;
  /** Texts since the last step: one of them may be about the plan that moves on right after it. */
  private since: Message[] = [];
  private answers = new Set<Message>();
  private moved = false;
  private over = false;

  constructor(private host: TellHost, private afterMs = TELL_AFTER_MS) {}

  /** The agent wrote this. answer: to something you wrote while it worked. */
  text(m: Message, answer = false): void {
    this.notes.text(m);
    this.since.push(m);
    if (answer) this.answers.add(m);
  }

  /** A tool call started. Returns the texts it made progress notes. */
  step(tool?: string): Message[] {
    const marked = this.notes.step(tool);
    const moved = this.moved;
    this.since = [];
    this.moved = false;
    for (const m of marked) if (this.answers.has(m)) this.tell(m);
    if (marked.length && !this.first) this.open(marked[0]);
    else if (marked.length && moved) this.tell(marked[marked.length - 1]);
    return marked;
  }

  /**
   * The agent's answer to something you wrote while it worked, given on purpose (tell_owner, or with its plan): shown
   * at once. What it wrote just before says the same, and folds away.
   */
  reply(text: string): Message {
    const m = this.host.add(text);
    this.tell(m);
    return m;
  }

  /** It is about to answer with tell_owner. */
  replies(): void {
    for (const m of this.since) this.answers.delete(m);
  }

  /** The agent set its plan, with words for you or without. moved: it is in another phase than before. */
  plan(say: string, moved: boolean): void {
    // What it just wrote says it already; whether that was a note shows at its next step.
    if (this.since.some((m) => m.text.trim())) {
      this.moved ||= moved;
      return;
    }
    const words = say.trim();
    if (!words || this.over) return;
    const m = this.host.add(words);
    if (!this.first) this.open(m);
    else if (moved || Date.now() - this.lastAt >= PLAN_GAP_MS) this.tell(m);
  }

  /** The turn's first words: shown once the turn has gone on for a while. */
  private open(m: Message): void {
    this.first = m;
    this.lastAt = Date.now();
    const left = this.startedAt + this.afterMs - Date.now();
    if (left <= 0) return this.tell(m);
    this.timer = setTimeout(() => this.tell(m), left);
    this.timer.unref?.();
  }

  private tell(m: Message): void {
    if (this.over || m.told) return;
    m.told = true;
    this.lastAt = Date.now();
    this.host.shown(m);
  }

  /** It started a task, whose row says what happens: the first words have nothing to add. */
  hush(): void {
    clearTimeout(this.timer);
  }

  end(): void {
    this.over = true;
    clearTimeout(this.timer);
  }
}
