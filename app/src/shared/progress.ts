import type { Message, Run } from './types.js';
import { steers } from './app-sent.js';

/*
 * Progress notes (docs/decisions.md, "Progress notes"). No guessing, no AI: within one turn, an agent's text that is
 * followed by more tool calls is a progress note ("Now writing the server side."); text after the turn's last tool
 * call is the answer. A turn with no tool calls is just an answer.
 *
 * The server marks Message.progress as soon as the next tool call starts (Orchestrator, onStep), and once for old
 * history (markOldProgress). The chats keep progress notes out of the bubble list: the newest one of a running turn
 * is the live line next to the working dots, and a finished turn's notes fold into its "Worked for …" row.
 * The iPhone follows the same contract (docs/phone-api.md).
 *
 * A few notes are for you and show where they were said (Message.told, server/telling.ts): what a long turn does
 * first, and what it says when its plan moves on.
 */

/** Tools that talk to the owner or end the turn. Text written just before them is what the owner reads with them, not a note. */
const TALKING = /(?:^|__)(ask_user|ask_form|finish)$/;

/** Whether a tool call that starts now makes the text written before it a progress note. */
export function makesNotes(tool?: string): boolean {
  return !tool || !TALKING.test(tool);
}

/** Text with a choice card, next steps or a warning always shows as a reply, wherever it sits in the turn. */
const KEEP = /^[ \t]*(?:>[ \t]?)*\[!(?:CHOOSE|CHOICE|NEXT|WARNING)\]/im;

/** Whether this text may become a progress note at all. */
export function canBeNote(text: string): boolean {
  return !!text.trim() && !KEEP.test(text);
}

/**
 * One turn's texts waiting to learn whether a tool call comes after them. The same for every engine: they all report
 * a turn as onText and onStep in the order things happened (engine.ts).
 */
export class TurnNotes {
  private open: Message[] = [];

  /** The agent wrote this. */
  text(m: Message) {
    if (canBeNote(m.text)) this.open.push(m);
  }

  /** A tool call started. Returns the texts it made progress notes, now marked. */
  step(tool?: string): Message[] {
    const done = this.open;
    this.open = [];
    if (!makesNotes(tool)) return [];
    for (const m of done) m.progress = true;
    return done;
  }
}

const chatOf = (m: Pick<Message, 'projectId' | 'taskId'>) => m.projectId + '/' + (m.taskId || '');

/**
 * Marks progress notes in history saved before the flag existed. While a turn runs, its run message is moved below
 * each text the agent writes before its next step (Orchestrator.keepRunLast), so in saved history a turn's progress
 * notes are the agent's texts between the previous turn and that turn's run, and its answer comes after the run.
 * Runs with no steps (thinking only) are skipped. Returns how many it marked.
 */
export function markOldProgress(messages: Message[]): number {
  let n = 0;
  // Per chat, the texts since the last run or the last thing you wrote: the ones the next run can claim.
  const since = new Map<string, Message[]>();
  for (const m of messages) {
    const chat = chatOf(m);
    if (m.role === 'user' || m.role === 'form') since.set(chat, []);
    else if (m.role === 'assistant') since.set(chat, [...(since.get(chat) || []), m]);
    else if (m.role === 'run') {
      if (m.run?.phases.some((p) => p.steps.length)) {
        for (const x of since.get(chat) || []) {
          if (x.progress || !canBeNote(x.text)) continue;
          x.progress = true;
          n++;
        }
      }
      since.set(chat, []);
    }
  }
  return n;
}

/** The newest answer in a list of messages: assistant text that isn't a progress note. */
export function lastAnswer<T extends Pick<Message, 'role' | 'progress' | 'react'>>(msgs: T[]): T | undefined {
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'assistant' && !msgs[i].progress && !msgs[i].react) return msgs[i];
  return undefined;
}

export interface ProgressLayout {
  /** Notes by the id of the run they fold into, in order. */
  notes: Map<string, Message[]>;
  /** Messages that don't show as bubbles: progress notes (but for the ones told to you, Message.told), and text of the running turn that may still become one. */
  hidden: Set<string>;
  /** The newest note of the running turn, for the live line next to the working dots. */
  live?: Message;
}

/**
 * Where a chat's progress notes go (one chat's messages, in stored order). A note folds into the next run of its
 * chat, which is its own turn's run. While the turn runs (busy, and not waiting on the owner), text it wrote since
 * its last step may still turn out to be a note, so it never enters the bubble list early: it shows as the live
 * line, and becomes a bubble when the turn ends as its answer. Nothing has to fold away under the reader.
 */
export function progressLayout(msgs: Message[], busy: boolean): ProgressLayout {
  const notes = new Map<string, Message[]>();
  const hidden = new Set<string>();
  let waiting: Message[] = [];
  for (const m of msgs) {
    if (m.role === 'run') {
      if (waiting.length) notes.set(m.id, waiting);
      for (const w of waiting) hidden.add(w.id);
      waiting = [];
    } else if (m.role === 'assistant' && m.progress && !m.told) waiting.push(m);
  }
  // Notes with no run after them (shouldn't happen) stay bubbles rather than vanish.
  let live: Message | undefined;
  if (!busy) return { notes, hidden };
  let runAt = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].run?.live) {
      runAt = i;
      break;
    }
  }
  const run: Run | undefined = runAt >= 0 ? msgs[runAt].run : undefined;
  if (!run) return { notes, hidden };
  for (const n of notes.get(msgs[runAt].id) || []) live = n;
  // Older than what it told you since: the line goes back to what it does now, instead of saying old news under it.
  if (live && msgs.some((m) => m.told && m.at >= live!.at)) live = undefined;
  // Text since the turn started that nothing settled yet: no step after it, and you haven't written or answered since.
  let settled = false;
  for (let i = msgs.length - 1; i >= 0 && msgs[i].at >= run.startedAt; i--) {
    const m = msgs[i];
    if (steers(m) || m.role === 'form') settled = true;
    if (settled || m.role !== 'assistant' || m.progress || !canBeNote(m.text)) continue;
    hidden.add(m.id);
    if (!live || i > msgs.indexOf(live)) live = m;
  }
  return { notes, hidden, live };
}

/** A note longer than this doesn't fit the working line. */
const LINE_MAX = 72;

/** A note as the working line says it: all of it when it fits, else its first sentence, else nothing (the step shows). */
export function noteLabel(text: string): string {
  const s = text.trim().replace(/\s+/g, ' ');
  const first = s.match(/^.*?[.!?…](?=\s)/)?.[0] || '';
  const fits = [s, first].map((x) => x.replace(/[\s.…:;,]+$/, '')).find((x) => x && x.length <= LINE_MAX);
  return fits || '';
}

/** "1 update", "9 updates". */
export const updatesLabel = (n: number) => `${n} ${n === 1 ? 'update' : 'updates'}`;
