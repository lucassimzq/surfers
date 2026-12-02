/**
 * "@Surfers Dev" in a group's messages, drawn as an orange tag so you see who was tagged. "@you" (a bot tagging you)
 * gets a stronger tag. Same rules as mentionsIn (shared/groups.ts): "@surfers-dev" matches "Surfers Dev", the longest
 * name wins, and an @ inside a word (an email) is left alone. Only text outside code and links is marked.
 */

type Node = { type: string; value?: string; children?: Node[]; data?: Record<string, unknown> };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The pattern for a list of names, or null when there are none. "you" is always one. */
export function mentionPattern(names: string[]): RegExp | null {
  const all = [...new Set([...names.filter((n) => n.trim()), 'you'])].sort((a, b) => b.length - a.length);
  if (!all.length) return null;
  const alts = all.map((n) => esc(n.trim()).replace(/(?:\\ |\s|[-_])+/g, '[\\s_-]+'));
  return new RegExp(`(^|[^\\p{L}\\p{N}_])@(${alts.join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
}

/** Splits text into plain parts and mentions, for the remark plugin and for tests. */
export function splitMentions(text: string, re: RegExp | null): { text: string; mention?: boolean; me?: boolean }[] {
  if (!re) return [{ text }];
  const out: { text: string; mention?: boolean; me?: boolean }[] = [];
  let at = 0;
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index + m[1].length;
    if (start > at) out.push({ text: text.slice(at, start) });
    out.push({ text: '@' + m[2], mention: true, me: m[2].toLowerCase() === 'you' });
    at = start + 1 + m[2].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out.length ? out : [{ text }];
}

/** remark plugin factory: marks the given names. Make one per list of names and keep it, so Markdown isn't parsed again for nothing. */
export function mentionMarks(names: string[]) {
  const re = mentionPattern(names);
  const walk = (n: Node) => {
    if (!n.children || n.type === 'link' || n.type === 'linkReference' || n.type === 'code' || n.type === 'inlineCode') return;
    const kids: Node[] = [];
    for (const c of n.children) {
      if (c.type !== 'text' || !c.value?.includes('@')) {
        walk(c);
        kids.push(c);
        continue;
      }
      for (const part of splitMentions(c.value, re)) {
        kids.push(
          part.mention
            ? { type: 'mention', children: [{ type: 'text', value: part.text }], data: { hName: 'span', hProperties: { className: part.me ? ['mention', 'me'] : ['mention'] } } }
            : { type: 'text', value: part.text },
        );
      }
    }
    n.children = kids;
  };
  return () => (tree: Node) => walk(tree);
}
