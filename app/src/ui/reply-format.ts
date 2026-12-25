import type { AppSent } from '../shared/types';
import { steers } from '../shared/app-sent';
import { chooseQuestion } from '../shared/reply-text';

/**
 * Layout marks in agent replies, so long replies are easy to scan.
 * The agents are asked to write these (see REPLY_LAYOUT in server/prompts.ts):
 *
 *   **One-line answer.**          first paragraph, all bold   -> larger answer line
 *   Short line ending in ":"      right before a list         -> small label over the list
 *   > [!WARNING] Title            GitHub alert syntax         -> tinted warning box
 *   :unchecked[a claim]           plain words inside          -> dotted underline + "Not checked"
 *   > [!NEXT]                     list of follow-ups          -> buttons that send the step
 *   > - Add a level column
 *   > [!CHOOSE] Which way?        options the owner picks from -> a card of buttons that send the pick
 *   > - B · Close at the top: A button in the top right. (recommended)
 *
 * All of it is plain Markdown, so a copied reply still reads fine elsewhere.
 */

type Node = { type: string; value?: string; children?: Node[]; data?: Record<string, unknown>; position?: { start: { offset?: number }; end: { offset?: number } } };

// Any [!WORD] mark. Ones we don't know are drawn as a plain quote without the mark, never as raw text.
const ALERT = /^\s*\[!(\w+)\][ \t]*/;
const UNCHECKED = /:unchecked\[([^\]\n]+)\]/g;

const textOf = (n: Node): string => (n.type === 'text' || n.type === 'inlineCode' ? n.value || '' : (n.children || []).map(textOf).join(''));
const tag = (n: Node, hName: string, className: string, extra?: Record<string, unknown>) => {
  n.data = { ...n.data, hName, hProperties: { className: [className], ...extra } };
};

/** remark plugin. Only for agent replies, not for your own messages. */
export function replyMarks() {
  return (tree: Node) => {
    const kids = tree.children || [];
    const first = kids[0];
    if (first?.type === 'paragraph' && first.children?.length === 1 && first.children[0].type === 'strong' && kids.length > 1) {
      tag(first, 'p', 'answer');
    }
    kids.forEach((n, i) => {
      const next = kids[i + 1];
      if (n.type === 'paragraph' && next?.type === 'list' && n !== first) {
        const t = textOf(n).trim();
        if (t.endsWith(':') && t.length <= 120 && !t.includes('\n')) tag(n, 'p', 'lead-label');
      }
    });
    quoteMarks(tree);
    walk(tree);
    numberCards(tree);
  };
}

/**
 * Tells each choice card where it sits among the reply's cards (data-index, and data-questions for all of them), so
 * a reply with several cards collects a pick per card and sends them together (ChoiceCard in ui.tsx).
 */
function numberCards(tree: Node) {
  const cards: Node[] = [];
  const find = (n: Node) => {
    const p = n.data?.hProperties as { className?: string[] } | undefined;
    if (n.data?.hName === 'nav' && p?.className?.[0] === 'choose') cards.push(n);
    (n.children || []).forEach(find);
  };
  find(tree);
  const questions = JSON.stringify(cards.map((c) => (c.data!.hProperties as { dataQuestion: string }).dataQuestion));
  cards.forEach((c, i) => Object.assign(c.data!.hProperties as object, { dataIndex: String(i), dataQuestions: questions }));
}

/** A mark with no ">" in front ("[!CHOOSE] Which?" then a list): wrap it and the list under it in a quote, so it reads the same. */
function quoteMarks(tree: Node) {
  const kids = tree.children;
  if (!kids) return;
  for (let i = 0; i < kids.length; i++) {
    const n = kids[i];
    const t = n.type === 'paragraph' ? n.children?.[0] : undefined;
    if (!t || t.type !== 'text' || !t.value || !ALERT.test(t.value)) continue;
    const next = kids[i + 1];
    const take = next?.type === 'list' ? 2 : 1;
    const put = kids.slice(i, i + take);
    const [start, end] = [put[0].position?.start, put[take - 1].position?.end];
    kids.splice(i, take, { type: 'blockquote', children: put, ...(start && end ? { position: { start, end } } : {}) });
  }
}

function walk(parent: Node) {
  const kids = parent.children;
  if (!kids) return;
  for (let i = 0; i < kids.length; i++) {
    const n = kids[i];
    if (n.type === 'blockquote') alert(n);
    if (n.type === 'text' && n.value && n.value.includes(':unchecked[')) {
      const parts = splitUnchecked(n.value);
      kids.splice(i, 1, ...parts);
      i += parts.length - 1;
      continue;
    }
    if (n.type !== 'code' && n.type !== 'inlineCode') walk(n);
  }
}

function splitUnchecked(value: string): Node[] {
  const out: Node[] = [];
  let at = 0;
  for (const m of value.matchAll(UNCHECKED)) {
    if (m.index! > at) out.push({ type: 'text', value: value.slice(at, m.index) });
    out.push({ type: 'unchecked', children: [{ type: 'text', value: m[1] }], data: { hName: 'span', hProperties: { className: ['unv'] } } });
    out.push({ type: 'uncheckedTag', data: { hName: 'span', hProperties: { className: ['chip-unv'], title: 'The agent says it did not check this' }, hChildren: [{ type: 'text', value: 'Not checked' }] } });
    at = m.index! + m[0].length;
  }
  if (at < value.length) out.push({ type: 'text', value: value.slice(at) });
  return out;
}

function alert(q: Node) {
  const p = q.children?.[0];
  const t = p?.type === 'paragraph' ? p.children?.[0] : undefined;
  const m = t?.type === 'text' && t.value ? ALERT.exec(t.value) : null;
  if (!p || !t || !m) return;
  const kind = m[1].toUpperCase() === 'CHOICE' ? 'CHOOSE' : m[1].toUpperCase();
  const rest = t.value!.slice(m[0].length);
  const nl = rest.indexOf('\n');
  const onFirstLine = nl < 0 ? rest : rest.slice(0, nl);
  // With more content after the marker line, words beside the marker are a title.
  const hasMore = kind === 'CHOOSE' || nl >= 0 || (p.children!.length > 1) || q.children!.length > 1;
  const title = hasMore ? onFirstLine.replace(/\s+/g, ' ').trim() : '';
  t.value = hasMore ? (nl < 0 ? '' : rest.slice(nl + 1)) : rest;
  if (!t.value && p.children!.length === 1) q.children!.shift();

  if (kind === 'NEXT') {
    const steps = (q.children || [])
      .flatMap((c) => (c.type === 'list' ? c.children || [] : c.type === 'paragraph' ? [c] : []))
      .map((c) => textOf(c).trim())
      .filter(Boolean)
      .slice(0, 3);
    q.children = [];
    tag(q, 'nav', 'next', { dataSteps: JSON.stringify(steps) });
    return;
  }
  if (kind === 'CHOOSE') {
    const choices = (q.children || [])
      .flatMap((c) => (c.type === 'list' ? c.children || [] : c.type === 'paragraph' ? [c] : []))
      // Options on plain lines (no "-") of one paragraph are still one option each.
      .flatMap((c) => (c.type === 'paragraph' ? textOf(c).split('\n') : [textOf(c)]))
      .map(parseChoice)
      .filter((c): c is Choice => !!c)
      .slice(0, 5);
    if (!choices.length) {
      // Nothing to pick from: a plain quote, with the question as its first line.
      if (title) q.children!.unshift({ type: 'paragraph', children: [{ type: 'text', value: title }] });
      return;
    }
    // At most one pick: the first one marked.
    const pick = choices.findIndex((c) => c.recommended);
    choices.forEach((c, i) => i !== pick && delete c.recommended);
    q.children = [];
    tag(q, 'nav', 'choose', { dataQuestion: title || DEFAULT_QUESTION, dataChoices: JSON.stringify(choices) });
    return;
  }
  if (kind === 'WARNING' || kind === 'CAUTION' || kind === 'IMPORTANT') {
    q.children!.unshift({ type: 'calloutTitle', data: { hName: 'div', hProperties: { className: ['callout-title'] }, hChildren: [{ type: 'text', value: title || 'Watch out' }] } });
    tag(q, 'div', 'callout');
    return;
  }
  // NOTE and TIP: stay a plain quote, without the marker. A title becomes a bold first line.
  if (title) q.children!.unshift({ type: 'paragraph', children: [{ type: 'strong', children: [{ type: 'text', value: title }] }] });
}

/** One option in a `> [!CHOOSE]` block: "key · name: one line (recommended)". Key and line are optional. */
export interface Choice {
  key?: string;
  name: string;
  line?: string;
  recommended?: boolean;
}

const DEFAULT_QUESTION = 'Which one?';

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

/** Which option a message picked: the sent text, the name alone or the key alone. -1 when it is none of them. */
export function matchChoice(choices: Choice[], text: string): number {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/[.!]$/, '').toLowerCase();
  const t = norm(text);
  return choices.findIndex((c) => t === norm(choiceText(c)) || t === norm(c.name) || (!!c.key && t === norm(c.key)));
}

/** Between a card's question and its pick, in the one message a reply with several cards sends. */
const PICK_SEP = ' → ';

/**
 * The one message for a reply with several cards: a line per card you picked, "Open task? → C1 · Sidebar rail".
 * `picks` is by card, in card order; cards left out are skipped.
 */
export function picksText(questions: string[], picks: (string | undefined)[]): string {
  return questions.flatMap((q, i) => (picks[i] ? [q + PICK_SEP + picks[i]] : [])).join('\n');
}

/**
 * What card `index` of `questions` was answered with: its line of a picksText message, or the whole message (one
 * card, or something typed). A question asked twice ("Which one?") takes its line by order.
 */
export function answerFor(questions: string[], index: number, answer: string): string {
  if (questions.length < 2) return answer;
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const q = norm(questions[index] || '');
  const nth = questions.slice(0, index).filter((x) => norm(x) === q).length;
  const lines = answer.replace(/\r\n?/g, '\n').split('\n').filter((l) => l.includes(PICK_SEP));
  if (!lines.length) return answer;
  const mine = lines.filter((l) => norm(l.slice(0, l.indexOf(PICK_SEP))) === q);
  const line = mine[nth];
  return line ? line.slice(line.indexOf(PICK_SEP) + PICK_SEP.length).trim() : '';
}

/**
 * Where a reply's choice card stands, from the chat's messages (nothing is stored):
 *   'open'      nothing from you after it and no newer card, so its options can be tapped. What the agent says after
 *               it ("Pick one above", a job's result) doesn't lock it: an unanswered card must always take a tap;
 *   'answered'  you sent a message after it; `answer` is that message, to show which option it picked;
 *   'closed'    a newer reply has its own card, which is the one to answer. Never tappable.
 */
export type ChoiceState = { kind: 'open' } | { kind: 'answered'; answer: string } | { kind: 'closed' };
export function choiceState(msgs: { id: string; role: string; text: string; progress?: true; app?: AppSent }[], replyId: string): ChoiceState {
  const at = msgs.findIndex((m) => m.id === replyId);
  if (at < 0) return { kind: 'closed' };
  const after = msgs.slice(at + 1);
  const answer = after.find(steers);
  if (answer) return { kind: 'answered', answer: answer.app?.words ?? answer.text };
  return after.some((m) => m.role === 'assistant' && !m.progress && chooseQuestion(m.text) !== null) ? { kind: 'closed' } : { kind: 'open' };
}

/**
 * remark plugin, after replyMarks: groups a reply's blocks into bubbles (`div.ab`), so a long reply reads as a few
 * short messages instead of one block. Never cuts inside a paragraph, list, table or code block.
 *   - a heading starts a new bubble and becomes that bubble's small label;
 *   - a table, or a code block too long or wide for a normal bubble, gets its own wide bubble (`ab wide`);
 *   - a warning box gets its own bubble (`ab warn`);
 *   - a horizontal rule ends a bubble and is dropped;
 *   - a bubble that already holds 3+ blocks and about 700 characters ends before the next paragraph;
 *   - next-step buttons and choice cards stay outside the bubbles, under the last one.
 * A short reply stays one bubble.
 */
export function replyBubbles() {
  return (tree: Node) => {
    const out: Node[] = [];
    let cur: Node | null = null;
    let size = 0;
    const bubble = (extra: string[] = [], children: Node[] = []): Node => ({ type: 'bubble', children, data: { hName: 'div', hProperties: { className: ['ab', ...extra] } } });
    const close = () => {
      if (cur && cur.children!.length) out.push(cur);
      cur = null;
      size = 0;
    };
    for (const n of tree.children || []) {
      const cls = (n.data?.hProperties as { className?: string[] } | undefined)?.className?.[0];
      if (cls === 'next' || cls === 'choose') { close(); out.push(n); continue; }
      if (n.type === 'thematicBreak') { close(); continue; }
      if (cls === 'callout') { close(); out.push(bubble(['warn'], [n])); continue; }
      if (n.type === 'table' || (n.type === 'code' && wideCode(n.value || ''))) { close(); out.push(bubble(['wide'], [n])); continue; }
      if (n.type === 'heading' || (n.type === 'paragraph' && cur && cur.children!.length >= 3 && size >= 700)) close();
      if (!cur) cur = bubble();
      cur.children!.push(n);
      size += textOf(n).length;
    }
    close();
    // Each bubble and choice card has its own buttons (MessageActions): it knows its own words, and whether it is one of several.
    const parts = out.filter((n) => n.type === 'bubble' || (n.data?.hProperties as { className?: string[] } | undefined)?.className?.[0] === 'choose');
    for (const n of parts) Object.assign(n.data!.hProperties as object, spanOf(n.type === 'bubble' ? n.children! : [n]), { dataParts: String(parts.length) });
    tree.children = out;
  };
}

/** Where a block was written in the reply's text, so a bubble's Copy gives its own Markdown. */
function spanOf(nodes: Node[]) {
  const from = nodes[0]?.position?.start.offset;
  const to = nodes[nodes.length - 1]?.position?.end.offset;
  return from === undefined || to === undefined ? {} : { dataFrom: String(from), dataTo: String(to) };
}

/** A code block that needs the full column: more than 12 lines, or a line longer than about 60 characters. */
const wideCode = (code: string) => {
  const lines = code.split('\n');
  return lines.length > 12 || lines.some((l) => l.length > 60);
};

/** A reply as plain text for Copy and Quote: marks become words, the follow-up buttons go, a choice becomes its question and a list. */
export function plainReply(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/^>[ \t]*\[!CHOOSE\]([^\n]*)((?:\n>[^\n]*)*)/gim, (_, title: string, body: string) => {
      const lines = body.split('\n').map((l) => l.replace(/^>[ \t]?/, '')).filter((l) => l.trim());
      return [title.trim() || DEFAULT_QUESTION, '', ...lines].join('\n');
    })
    .replace(/^>[ \t]*\[!NEXT\][^\n]*(\n>[^\n]*)*/gim, '')
    .replace(/^(>[ \t]*)\[!(?:WARNING|CAUTION|IMPORTANT|NOTE|TIP)\][ \t]*(.*)$/gim, (_, q, title) => (title.trim() ? `${q}**${title.trim()}**` : q.trimEnd()))
    .replace(UNCHECKED, '$1 (not checked)')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
