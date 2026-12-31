/**
 * Words you said, on their way into the message box (Talk instead of type). Pure, so it can be tested without a sound.
 * fit() and spell() are also in ios/Sources/Model/Said.swift: both are checked with test/fixtures/said.json.
 */

/** Names from everyday programming that speech engines split or mishear. Written the way people write them. */
export const KNOWN = [
  'worktree', 'TypeScript', 'JavaScript', 'tsconfig', 'useEffect', 'useState', 'WKWebView', 'SwiftUI', 'Xcode', 'Tauri', 'Vite', 'Vitest', 'Playwright', 'Tailwind', 'Next.js', 'Node.js',
  'GitHub', 'npm', 'pnpm', 'Docker', 'Kubernetes', 'Postgres', 'Redis', 'SQLite', 'GraphQL', 'webhook', 'OAuth', 'localhost', 'Codex', 'Claude', 'Gemini', 'Grok', 'Stripe', 'Supabase', 'Vercel', 'Cloudflare',
];
/** As many hints as Whisper reads (224 tokens). It keeps the end when there are more, so yours go last. */
const HINT_CHARS = 620;

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const words = (s: string) => s.split(/\s+/).filter(Boolean);

/** Names in the code sense from what was written lately: useThing, StateIndex, kebab.ts. Newest first, no doubles. */
export function codeWords(texts: string[], most = 20): string[] {
  const out = new Map<string, string>();
  for (const t of texts) {
    // Not from links, and nothing long enough to be a key or a hash.
    for (const m of t.replace(/https?:\/\/\S+/g, ' ').matchAll(/(?<![\w/.-])(?:[a-z]+[A-Z][A-Za-z]{2,}|[A-Z][a-z]+[A-Z][A-Za-z]+|[a-z][\w-]{2,}\.(?:tsx?|jsx?|json|swift|rs|css|md|py))(?![\w/-])/g)) {
      if (m[0].length <= 24 && !out.has(squash(m[0]))) out.set(squash(m[0]), m[0]);
      if (out.size >= most) return [...out.values()];
    }
  }
  return [...out.values()];
}

/** What to listen for: everyday names, then names from this chat's talk, then your crew and projects. */
export function hintNames(crew: string[], lately: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  let room = HINT_CHARS;
  for (const name of [...crew, ...codeWords(lately), ...KNOWN]) {
    const n = name.trim();
    if (!n || n.length > 40 || seen.has(squash(n)) || room < n.length + 2) continue;
    seen.add(squash(n));
    room -= n.length + 2;
    out.unshift(n);
  }
  return out;
}

/** The settled words and the ones that can still change. No space between Chinese or Japanese ones. */
export const joinSaid = (done: string, live: string) => done + (done && live && !/^[\u2e80-\u9fff]/.test(live) ? ' ' : '') + live;

const TO_SOMEONE = /(?:^|\b(?:ask|tell|message|tag|ping|let|have|get)\s+|@)$/i;

/**
 * Writes names the way they are written: "work tree" is worktree, "type script" TypeScript, "wk web view" WKWebView.
 * Only when the letters are the same. A crew member can be called Movie, so theirs change only where you talk to someone.
 */
export function spell(text: string, crew: string[] = [], also: string[] = []): string {
  const names = new Map<string, { name: string; crew: boolean }>();
  for (const n of [...KNOWN, ...also]) names.set(squash(n), { name: n, crew: false });
  for (const n of crew) if (!names.has(squash(n))) names.set(squash(n), { name: n, crew: true });
  const parts = text.split(/(\s+)/); // word, space, word…
  let out = '';
  for (let i = 0; i < parts.length; ) {
    let took = 0;
    for (let n = Math.min(4, Math.ceil((parts.length - i) / 2)); n >= 1 && !took && i % 2 === 0; n--) {
      const said = parts.slice(i, i + n * 2 - 1).join('');
      // A full stop or comma inside is between two things.
      const [, open = '', core = '', close = ''] = /^([("'“‘]*)(.*?)([.,!?;:)"'”’]*)$/s.exec(said) || [];
      if (!core || /[.,!?;:]\s/.test(core)) continue;
      const hit = names.get(squash(core));
      if (!hit || (hit.crew && !TO_SOMEONE.test(out + open))) continue;
      out += open + hit.name + close;
      took = n * 2 - 1;
    }
    if (!took) (out += parts[i]), (took = 1);
    i += took;
  }
  return out;
}

/** The said words as they go in at the cursor: a space where one is missing, and no capital in the middle of a sentence. */
export function fit(before: string, said: string, after: string, names: string[] = []): string {
  let s = said.trim();
  if (!s) return '';
  const inside = !!before.trim() && !/[.!?:…\n]["'”’)]?\s*$/.test(before);
  const first = words(s)[0];
  if (inside && /^[A-Z][a-z]*(?:[’'][a-z]+)?[,;:]?$/.test(first) && !/^I\b/.test(first) && !names.some((n) => n.startsWith(first.replace(/[,;:]$/, '')))) s = s[0].toLowerCase() + s.slice(1);
  if (/^\s*[\p{Ll},.;:!?]/u.test(after)) s = s.replace(/\.$/, '');
  const lead = before && !/[\s("'“‘[{/@]$/.test(before) ? ' ' : '';
  const tail = after && !/^[\s.,;:!?)\]}"'”’]/.test(after) ? ' ' : '';
  return lead + s + tail;
}

/** "…and push it. Send it." The words without it, or null when they don't end in it. */
export function sendIt(said: string): string | null {
  const m = /^(.*?)[\s,.!?]*\bsend it[.!]?\s*$/is.exec(said);
  return m && m[1].trim() ? m[1].trim() + (/[.!?]$/.test(m[1].trim()) ? '' : /[.!?]\s*send it/i.test(said) ? '.' : '') : null;
}

type Same = [number, number];
/** The words two versions share, in order. */
function shared(a: string[], b: string[]): Same[] {
  const A = a.map(squash);
  const B = b.map(squash);
  const best = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i][j] = A[i] === B[j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  const out: Same[] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (A[i] === B[j]) out.push([i++, j++]);
    else if (best[i + 1][j] >= best[i][j + 1]) i++;
    else j++;
  }
  return out;
}

/** What Whisper is known to say when there is nothing there. */
const MADE_UP = /^(?:thank you|thanks for watching|thanks|you|bye|okay)[.!]?$/i;

/**
 * The second look at what you said: `first` as it stands in the box, `second` as Whisper heard it. Only the words they
 * disagree on change, so your sentence keeps its shape and its full stops. When they disagree on most of it, one of them
 * heard something else entirely, and the words you watched appear stay.
 */
export function better(first: string, second: string): string {
  const a = words(first);
  const b = words(second);
  if (!a.length || !b.length || a.length * b.length > 4_000_000) return first;
  const same = shared(a, b);
  if (a.length > 3 ? same.length < a.length * 0.5 : b.length > a.length * 2) return first;
  const out: string[] = [];
  let i = 0;
  let j = 0;
  for (const [x, y] of [...same, [a.length, b.length] as Same]) {
    const was = a.slice(i, x);
    let now = b.slice(j, y);
    const edge = !out.length || x === a.length;
    if (!was.length && edge && (now.length > 3 || MADE_UP.test(now.join(' ')))) now = [];
    // It left out a whole stretch: more likely missed than never said.
    if (!now.length && was.length > 3) now = was;
    if (now.length && now !== was) {
      const end = /[.,!?;:]+$/.exec(was[was.length - 1] || '')?.[0];
      if (was.length) now[now.length - 1] = now[now.length - 1].replace(/[.,!?;:]+$/, '') + (end || '');
      if (!out.length && /^[a-z]+$/.test(now[0]) && /^[A-Z]/.test(first)) now[0] = now[0][0].toUpperCase() + now[0].slice(1);
    } else if (!now.length && was.length && out.length) {
      // The sentence still ends where it ended.
      const end = /[.!?]+$/.exec(was[was.length - 1])?.[0];
      if (end && !/[.!?]$/.test(out[out.length - 1])) out[out.length - 1] = out[out.length - 1].replace(/[,;:]$/, '') + end;
    }
    out.push(...now);
    if (x < a.length) out.push(a[x]);
    i = x + 1;
    j = y + 1;
  }
  return out.join(' ');
}

/** Where two versions differ, as pieces of the first: at which character, how many, and what goes there instead. */
export interface Swap { at: number; was: string; now: string }

export function swaps(first: string, second: string): Swap[] {
  const cut = (s: string) => [...s.matchAll(/\S+/g)].map((m) => ({ at: m.index, end: m.index + m[0].length, t: m[0] }));
  const a = cut(first);
  const b = cut(second);
  const same = shared(a.map((w) => w.t), b.map((w) => w.t)).filter(([x, y]) => a[x].t === b[y].t);
  const out: Swap[] = [];
  let i = 0;
  let j = 0;
  for (const [x, y] of [...same, [a.length, b.length] as Same]) {
    if (x > i || y > j) {
      // From the end of the word before to the start of the next, so the spaces between come out right too.
      const from = i ? a[i - 1].end : 0;
      const to = x < a.length ? a[x].at : first.length;
      const was = first.slice(from, to);
      const now = second.slice(j ? b[j - 1].end : 0, y < b.length ? b[y].at : second.length);
      // Without the spaces both have.
      const l = /^\s*/.exec(was)![0].length && /^\s*/.exec(now)![0].length ? 1 : 0;
      const r = was.length > l && now.length > l && /\s$/.test(was) && /\s$/.test(now) ? 1 : 0;
      out.push({ at: from + l, was: was.slice(l, was.length - r), now: now.slice(l, now.length - r) });
    }
    i = x + 1;
    j = y + 1;
  }
  return out.filter((s) => s.was !== s.now);
}
