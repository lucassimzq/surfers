// A reply as one line of plain words, for places that can't draw it: the sidebar line, task cards, notifications,
// the phone's lists and pushes, and the lead's [updates]. The layout marks (ui/reply-format.ts) turn into words:
//   > [!CHOOSE] Which way?   -> "Which way?" (the options go)
//   > [!NEXT] ...            -> dropped
//   > [!WARNING] Title       -> "Title"
//   :unchecked[x]            -> "x"
//   **bold**, # headings, `code`, [text](url), quote and list marks -> just the words
// The iPhone has the same rules in Sources/Model/ReplyText.swift; keep them in step.

export const DEFAULT_QUESTION = 'Which one?';

export const MARK = /^\[!(\w+)\][ \t]*(.*)$/;
export const ITEM = /^\s*(?:[-*+•]|\d+[.)])\s/;

export const QUOTE = /^[ \t]*(?:>[ \t]?)+/;

/** The question of a `> [!CHOOSE]` card in a reply, or null when it has none. */
export function chooseQuestion(text: string): string | null {
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const m = MARK.exec(raw.replace(QUOTE, '').trim());
    if (m && /^(?:CHOOSE|CHOICE)$/i.test(m[1])) return words(m[2]) || DEFAULT_QUESTION;
  }
  return null;
}

/** "The options above": words about options the reply doesn't hold. */
const POINTS_AT_OPTIONS = /\b(?:options?|choices?)\b[^.!?\n]*\b(?:above|earlier)\b|\b(?:above|earlier)\b[^.!?\n]*\b(?:options?|choices?)\b/i;

/** Words that only make sense when the owner has a pick to make: "once you pick one", "let me know which". */
const WAITS_FOR_PICK =
  /\bonce you(?:'ve|\u2019ve| have)? (?:pick|picked|choose|chosen|select|selected|decide|decided)\b|\bwhen you(?:'ve|\u2019ve| have) (?:picked|chosen|selected|decided)\b|\bwait(?:ing)? (?:for|on) your (?:pick|choice|decision|selection)\b|\b(?:let me know|tell me) which\b|(?:^|[.!:]\s+)(?:please\s+)?(?:pick|choose|select) (?:one|an option)\b|\breply with (?:A|1)\b/i;

/** The reply's closing paragraph, where an agent says what it waits for. Words further up are about the work. */
function closing(text: string): string {
  const parts = text.replace(/\r\n?/g, '\n').trim().split(/\n[ \t]*\n/);
  return parts[parts.length - 1] || '';
}

/**
 * Whether a reply with no choice card ends as if the owner had a pick in front of them ("I'll build once you pick
 * one"). Only the closing paragraph counts, and only words about waiting for a pick, so a summary that mentions
 * options ("users can pick one of three themes") is left alone.
 */
export function waitsForPick(text: string): boolean {
  return chooseQuestion(text) === null && WAITS_FOR_PICK.test(closing(text));
}

/**
 * Whether a reply from a turn that waits on the owner gives them nothing to answer: no choice card, and either no
 * question at all or words about options that aren't there. (Orchestrator.taskTurnInner sends the agent back for them.)
 */
export function asksNothing(text: string): boolean {
  if (chooseQuestion(text) !== null) return false;
  // A "?" inside a link or code is not a question.
  const prose = text.replace(/`[^`\n]*`/g, '').replace(/https?:\/\/\S+/g, '');
  return !prose.includes('?') || POINTS_AT_OPTIONS.test(text) || WAITS_FOR_PICK.test(closing(text));
}

/** Inline marks out: bold, code, links, :unchecked[x]. */
export function words(s: string): string {
  return s
    .replace(/:unchecked\[([^\]\n]+)\]/g, '$1')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/`+([^`\n]*)`+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The reply's lines as words, one string each (blank ones left out). */
export function replyLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let skipping = false;
  for (const raw of lines) {
    const quoted = QUOTE.test(raw);
    const body = raw.replace(QUOTE, '').trim();
    const mark = MARK.exec(body);
    if (skipping) {
      // The body of a dropped block: more quoted lines, or the list right under an unquoted mark.
      if (quoted || ITEM.test(raw)) continue;
      skipping = false;
    }
    if (mark) {
      const kind = mark[1].toUpperCase();
      if (kind === 'NEXT') skipping = true;
      else if (kind === 'CHOOSE' || kind === 'CHOICE') {
        out.push(words(mark[2]) || DEFAULT_QUESTION);
        skipping = true;
      } else out.push(words(mark[2]));
      continue;
    }
    out.push(words(body.replace(/^#{1,6}\s+/, '').replace(ITEM, '').replace(/^[-*_]{3,}$/, '')));
  }
  return out.filter(Boolean);
}

export const replyText = (text: string): string => replyLines(text).join(' ');

/** replyText, cut to n characters with … at the end. */
export function replyLine(text: string, n = 120): string {
  const s = replyText(text);
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}
