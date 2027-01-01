// The options of a `> [!CHOOSE]` card in a reply: how a line is read, and what picking it says. The chat draws them
// (ui/reply-format.ts), and a notification offers them as buttons (server/notify.ts).
import { ITEM, MARK, QUOTE, chooseQuestion, words } from './reply-text.js';

/** One option in a `> [!CHOOSE]` block: "key · name: one line (recommended)". Key and line are optional. */
export interface Choice {
  key?: string;
  name: string;
  line?: string;
  recommended?: boolean;
}

/** Reads one option line. Empty lines give null. */
export function parseChoice(raw: string): Choice | null {
  let s = raw.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[-*+•]\s+/, '');
  const REC = /\s*[([]\s*recommended\s*[)\]][.!]?\s*/i;
  const rec = REC.test(s);
  if (rec) s = s.replace(REC, ' ').replace(/\s+([:.,])/g, '$1').trim();
  if (!s) return null;
  const c: Choice = { name: s };
  const dot = s.indexOf(' · ');
  if (dot > 0) {
    c.key = s.slice(0, dot).trim();
    s = s.slice(dot + 3).trim();
  } else {
    // "A. Build it" or "B) Build it"
    const k = /^([A-Za-z0-9])[.)]\s+(?=\S)/.exec(s);
    if (k) {
      c.key = k[1];
      s = s.slice(k[0].length).trim();
    }
  }
  const colon = s.indexOf(': ');
  if (!s) return null;
  if (colon > 0) {
    c.name = s.slice(0, colon).trim();
    c.line = s.slice(colon + 2).trim() || undefined;
  } else c.name = s.replace(/:$/, '');
  if (!c.line) delete c.line;
  if (rec) c.recommended = true;
  return c;
}

/** What tapping an option sends, as if typed: "B and C · Close at the top", or just the name. */
export const choiceText = (c: Choice) => (c.key ? `${c.key} · ${c.name}` : c.name);

/** At most this many options are read from one card. */
export const MOST_CHOICES = 5;

/**
 * What the only choice card of a reply offers, as the words a pick sends. Empty when it has no card, or several: then
 * one button can't answer it.
 */
export function chooseAnswers(text: string): string[] {
  if (chooseQuestion(text) === null) return [];
  const out: string[] = [];
  let cards = 0;
  let inside = false;
  let listed = false;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const body = raw.replace(QUOTE, '').trim();
    const mark = MARK.exec(body);
    if (mark) {
      inside = /^(?:CHOOSE|CHOICE)$/i.test(mark[1]);
      if (inside) cards++;
      continue;
    }
    if (!inside) continue;
    // The card is its quoted lines, or the list right under a mark with no quote.
    if (!body || !(QUOTE.test(raw) || ITEM.test(raw))) {
      if (out.length || body) inside = false;
      continue;
    }
    // A second line of an option says more about it. Options on plain lines, with no list, are one each.
    const item = ITEM.test(body);
    if (listed && !item) continue;
    listed = item;
    const c = parseChoice(words(body.replace(ITEM, '')));
    if (c) out.push(choiceText(c));
  }
  return cards === 1 ? out.slice(0, MOST_CHOICES) : [];
}
