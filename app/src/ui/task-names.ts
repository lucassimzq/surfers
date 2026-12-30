/**
 * A task's name in a reply opens the task (owner, 2026-12-29). Only the whole name, as it is written, and only outside
 * code and links: a shortened or reworded name stays plain words, so a link never goes to the wrong task.
 */

type Node = { type: string; value?: string; children?: Node[]; data?: Record<string, unknown> };
export type Named = { id: string; title: string };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Splits text into plain parts and task names. The longest name wins, and a name inside a longer word is left alone. */
export function splitNames(text: string, names: Named[]): { text: string; id?: string }[] {
  if (!names.length) return [{ text }];
  const alts = [...names].sort((a, b) => b.title.length - a.title.length).map((n) => esc(n.title));
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alts.join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
  const ids = new Map(names.map((n) => [n.title, n.id]));
  const out: { text: string; id?: string }[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: m[0], id: ids.get(m[0]) });
    at = m.index + m[0].length;
  }
  if (at < text.length || !out.length) out.push({ text: text.slice(at) });
  return out;
}

/** remark plugin: draws the names as links (MdA in ui.tsx opens them). */
export function taskNames(names: Named[]) {
  const walk = (n: Node) => {
    if (!n.children || n.type === 'link' || n.type === 'linkReference') return;
    n.children = n.children.flatMap((c) => {
      if (c.type !== 'text' || !c.value) return (walk(c), [c]);
      return splitNames(c.value, names).map((p) =>
        p.id ? { type: 'taskName', children: [{ type: 'text', value: p.text }], data: { hName: 'a', hProperties: { 'data-open-task': p.id } } } : { type: 'text', value: p.text },
      );
    });
  };
  return () => (tree: Node) => walk(tree);
}
