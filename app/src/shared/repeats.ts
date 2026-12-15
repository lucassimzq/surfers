/*
 * Learns from repeats (roadmap #8). When the owner asks a crew member for the same kind of thing again (like two
 * earlier requests in the last 30 days) and no skill of theirs covers it, the lead is told once to offer to save the
 * way it was done as a skill. Plain word overlap: no model, no settings. Each kind of request is pointed out once.
 */

/** How far back earlier requests count. */
export const REPEAT_DAYS = 30;
/** How many earlier requests like it make a repeat. */
export const REPEAT_MIN = 2;
/** How alike two requests must be: shared words over all words (Jaccard), after stop words and simple stemming. */
export const REPEAT_SIMILAR = 0.4;
/** Earlier requests closer together than this count once: a resend or a quick rewording isn't a repeat. */
export const REPEAT_GAP_MS = 60 * 60_000;
/** A request needs at least this many words that mean something to be compared at all ("thanks", "ok" aren't). */
const MIN_WORDS = 3;
/** How many pointed-out requests a crew member keeps. */
const MAX_OFFERS = 20;

const STOP = new Set(
  (
    'a an and are as at be been but by can could did do does doing done for from get got had has have he her here him his how i if in into is it its ' +
    "just let me might more most must my no not now of off on once only or our out over please same she should so some such than thank thanks that the " +
    'their them then there these they this those to too up us very was we were what when where which while who why will with would yes you your yours ' +
    'again also all any another each every few like make sure new next one other really still today tonight tomorrow yesterday want need hey hi hello ' +
    'ok okay sorry kindly quick quickly whatever thing things stuff something anything time times last first see'
  ).split(/\s+/),
);

/** "Reports" → "report", "updating" → "updat", "weekly" → "week": crude, but the same word lands on the same stem. */
function stem(w: string): string {
  let s = w;
  if (s.length > 4 && s.endsWith('ies')) s = s.slice(0, -3) + 'y';
  else if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 4 && s.endsWith('es')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  if (s.length > 4 && s.endsWith('ly')) s = s.slice(0, -2);
  if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1);
  return s;
}

/** The words of a request that mean something, each once, sorted: lower case, no links, code or stop words, stemmed. */
export function contentWords(text: string): string[] {
  const plain = String(text || '')
    .toLowerCase()
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/['’]s\b/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ');
  const out = new Set<string>();
  for (const w of plain.split(' ')) {
    if (w.length < 3 || STOP.has(w) || /^\d+$/.test(w)) continue;
    const s = stem(w);
    if (s.length >= 3 && !STOP.has(s)) out.add(s);
  }
  return [...out].sort();
}

/** Shared words over all words, 0 to 1. */
export function similarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const set = new Set(a);
  const shared = b.filter((w) => set.has(w)).length;
  return shared / (set.size + b.length - shared);
}

/** One of the owner's earlier requests to the crew member. */
export interface Earlier {
  text: string;
  at: number;
}

/** A skill as far as covering a request goes. */
export interface SkillWords {
  slug?: string;
  title?: string;
  summary?: string;
}

/** A repeat worth a skill: the new request's words and the earlier requests like it, oldest first. */
export interface Repeat {
  words: string[];
  matches: Earlier[];
}

/** A skill covers the request when they share at least 2 words and half the words of the shorter of the two. */
export function skillCovers(words: string[], skills: SkillWords[]): boolean {
  const mine = new Set(words);
  return skills.some((s) => {
    const theirs = contentWords([s.slug?.replace(/-/g, ' '), s.title, s.summary].filter(Boolean).join(' '));
    const shared = theirs.filter((w) => mine.has(w)).length;
    return shared >= 2 && shared / Math.min(mine.size, theirs.length) >= 0.5;
  });
}

/**
 * The owner's new request repeats earlier ones: like REPEAT_MIN or more of them (each at least an hour apart) from
 * the last REPEAT_DAYS days, with no skill covering it and not pointed out before (offers, from rememberOffer).
 */
export function repeatOf(text: string, earlier: Earlier[], skills: SkillWords[], offers: string[] | undefined, now = Date.now()): Repeat | null {
  const words = contentWords(text);
  if (words.length < MIN_WORDS) return null;
  if ((offers || []).some((o) => similarity(words, o.split(' ')) >= REPEAT_SIMILAR)) return null;
  const since = now - REPEAT_DAYS * 864e5;
  const like = earlier
    .filter((e) => e.at >= since && e.at <= now && similarity(words, contentWords(e.text)) >= REPEAT_SIMILAR)
    .sort((a, b) => a.at - b.at);
  // Close together counts once, and the newest earlier one must be an hour before this request.
  const apart: Earlier[] = [];
  for (const e of like) if (!apart.length || e.at - apart[apart.length - 1].at >= REPEAT_GAP_MS) apart.push(e);
  while (apart.length && now - apart[apart.length - 1].at < REPEAT_GAP_MS) apart.pop();
  if (apart.length < REPEAT_MIN) return null;
  if (skillCovers(words, skills)) return null;
  return { words, matches: apart };
}

/** The crew member's pointed-out requests with this one added, newest last, at most MAX_OFFERS. */
export function rememberOffer(offers: string[] | undefined, words: string[]): string[] {
  return [...(offers || []), words.join(' ')].slice(-MAX_OFFERS);
}

/** The one-time note for the lead's turn: offer to save the way of working as a skill, with a choice card. */
export function repeatNote(r: Repeat): string {
  const said = r.matches
    .slice(-2)
    .map((e) => '"' + oneLine(e.text) + '"')
    .join(' and ');
  return (
    `[from the app] The owner asked for this kind of thing ${r.matches.length} times before in the last ${REPEAT_DAYS} days (like ${said}) and no skill covers it. ` +
    'Once this request is done (by you, or by the task you start: put this in its brief), offer once to keep the way it was done as a skill: end that reply with a [!CHOOSE] block asking "Save this as a skill for next time?" with "Save it" and "Not now". ' +
    'If they pick Save it, call save_skill with the steps that worked. Do not mention this note, and do not ask again.'
  );
}

function oneLine(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > 70 ? t.slice(0, 67).trimEnd() + '…' : t;
}
