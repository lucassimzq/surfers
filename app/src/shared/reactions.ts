import type { Message, ReactLater, ShownReaction } from './types.js';
import { resetLabel } from './types.js';

/*
 * Emoji instead of a reply. An agent whose whole reply is one emoji reacts to your message: the app saves it as an
 * assistant message with `react` (so an older iPhone still shows it, as a small reply), and the chats draw it on your
 * bubble's corner instead. "👀 later: #178" also promises a reply, tied to what will bring it (server/reactions.ts).
 * The iPhone mirrors this in Sources/Model/Reactions.swift: keep the two in step.
 */

/** The ones offered first, to an agent in its rules and to you in the … menu. */
export const REACTIONS = ['👍', '❤️', '👀', '😂', '🎉', '🙏'];

const PICTURE = /^(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})/u;
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
const firstOf = (s: string): string => graphemes.segment(s)[Symbol.iterator]().next().value?.segment ?? '';

/** The emoji, when the text is exactly one. */
export function oneEmoji(text: string): string | undefined {
  const s = text.trim();
  return s && s.length <= 32 && PICTURE.test(s) && firstOf(s) === s ? s : undefined;
}

/** A reply that is only a reaction. later: it promises a reply, and what it says will bring it ('' when it doesn't say). */
export function parseReaction(text: string): { emoji: string; later?: string } | undefined {
  const s = text.trim().replace(/^`([^`]*)`$/, '$1').trim();
  const emoji = firstOf(s);
  if (!oneEmoji(emoji)) return undefined;
  const rest = s.slice(emoji.length).trim();
  if (!rest) return { emoji };
  const m = rest.match(/^later\b[ \t]*:?[ \t]*([^\n]{0,80})$/i);
  return m ? { emoji, later: m[1].trim() } : undefined;
}

/** A reply that ends with a promise line of its own ("On it.\n\n👀 later: #178"), as some AIs write it: its words and the promise. */
export function splitPromise(text: string): { words: string; promise?: { emoji: string; later?: string } } {
  const s = text.trimEnd();
  const at = s.lastIndexOf('\n');
  const promise = at > 0 && s.slice(0, at).trim() ? parseReaction(s.slice(at + 1)) : undefined;
  return promise?.later ? { words: s.slice(0, at).trimEnd(), promise } : { words: text };
}

/** Whether words still being written may turn out to be a reaction, so they aren't shown as a reply yet. */
export function maybeReaction(text: string): boolean {
  const s = text.trimStart().replace(/^`/, '');
  if (!s) return true;
  const emoji = firstOf(s);
  if (!oneEmoji(emoji)) return false;
  return /^\s*(?:l|la|lat|late|later(?:\s*:?[ \t]*[^\n]{0,80})?)?`?\s*$/i.test(s.slice(emoji.length));
}

export const isReaction = (m: Pick<Message, 'react'>): boolean => !!m.react;

/** "at 15:30", "Mon 9:00" or "on Dec 30". */
export function atLabel(ms: number): string {
  const s = resetLabel(ms);
  return /^\d/.test(s) ? 'at ' + s : /\d:\d/.test(s) ? s : 'on ' + s;
}

/** A promised reply that hasn't come and wasn't given up. */
export const stillWaits = (l: ReactLater | undefined): l is ReactLater => !!l && !l.came && !l.over;

/**
 * The quiet line under your message: what the reply waits for, when it came, or that it never did. Nothing once the
 * reply sits right under your message (`next`: what the chat shows after it).
 */
export function laterLine(l: ReactLater | undefined, next?: string): ShownReaction['line'] {
  if (!l) return undefined;
  if (l.came) return next === l.came ? undefined : { state: 'came', text: 'Replied below', to: l.came };
  if (l.over) return l.over === 'lost' ? { state: 'lost', text: 'No reply came' } : undefined;
  return { state: 'waits', text: l.when ? 'Replies ' + atLabel(l.when) : l.line };
}

const drawn = new WeakMap<Message, { key: string; out: Message }>();

/**
 * One chat's messages as it draws them: reactions leave the list and show on the message they are on (Message.shows).
 * A message whose reactions didn't change stays the same object, so its row isn't drawn again.
 */
export function drawReactions(list: Message[]): Message[] {
  if (!list.some((m) => m.react)) return list;
  const on = new Map<string, Message[]>();
  const kept: Message[] = [];
  for (const m of list) m.react ? on.set(m.react.to, [...(on.get(m.react.to) || []), m]) : kept.push(m);
  return kept.map((m, i) => {
    const mine = on.get(m.id);
    if (!mine) return m;
    let n = i + 1;
    while (n < kept.length && kept[n].role !== 'user' && kept[n].role !== 'assistant') n++;
    const shows: ShownReaction[] = mine.map((r) => {
      const line = laterLine(r.react!.later, kept[n]?.id);
      return { id: r.id, at: r.at, emoji: r.text, ...(r.botId ? { botId: r.botId } : {}), ...(line ? { line } : {}) };
    });
    const key = JSON.stringify(shows);
    const was = drawn.get(m);
    if (was?.key === key) return was.out;
    const out = { ...m, shows };
    drawn.set(m, { key, out });
    return out;
  });
}
