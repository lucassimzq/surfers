import { marked } from 'marked';

/**
 * The message box keeps a rich document while you type, but a draft, a quote and what is sent stay plain markdown.
 * These two functions convert between them. Only what the box can hold is handled: paragraphs, bullet and
 * numbered lists, code blocks, quotes, and bold, italic, strike and inline code.
 */

/** The JSON shape TipTap's getJSON() returns, narrowed to what we read. */
export interface DocNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string }[];
  content?: DocNode[];
}

/** Text you typed as plain text stays plain: a leading "1. ", "- ", "> " or "#" is escaped so it never becomes a list later. */
const plainStart = (l: string) => l.replace(/^(\d+)\.(\s|$)/, '$1\\.$2').replace(/^([-*+>#])/, '\\$1');

function inline(nodes: DocNode[] = []): string {
  return nodes
    .map((n) => {
      if (n.type === 'hardBreak') return '\n';
      let t = n.text || '';
      const m = (n.marks || []).map((x) => x.type);
      if (m.includes('code')) return '`' + t + '`';
      // Markdown needs the markers right against the words, so spaces at the edges go outside them.
      const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(t)!;
      if (!core) return t;
      t = core;
      if (m.includes('bold')) t = '**' + t + '**';
      if (m.includes('italic')) t = '*' + t + '*';
      if (m.includes('strike')) t = '~~' + t + '~~';
      return lead + t + trail;
    })
    .join('');
}

function block(n: DocNode, ind: string): string {
  switch (n.type) {
    case 'paragraph':
      return inline(n.content)
        .split('\n')
        .map((l) => ind + plainStart(l))
        .join('\n');
    case 'codeBlock': {
      const lang = typeof n.attrs?.language === 'string' ? n.attrs.language : '';
      const body = inline(n.content).replace(/\n$/, '');
      return [ind + '```' + lang, ...body.split('\n').map((l) => ind + l), ind + '```'].join('\n');
    }
    case 'blockquote':
      return blocks(n.content || [], '')
        .split('\n')
        .map((l) => (ind + '> ' + l).replace(/\s+$/, ''))
        .join('\n');
    case 'bulletList':
    case 'orderedList': {
      let i = typeof n.attrs?.start === 'number' ? n.attrs.start : 1;
      return (n.content || [])
        .map((li) => {
          const mark = n.type === 'orderedList' ? i++ + '. ' : '- ';
          const pad = ind + ' '.repeat(mark.length);
          const parts = (li.content || []).map((c, k) => (k === 0 ? block(c, pad).slice(pad.length) : block(c, pad)));
          return ind + mark + parts.join('\n');
        })
        .join('\n');
    }
    default:
      return inline(n.content);
  }
}

function blocks(list: DocNode[], ind: string): string {
  let out = '';
  let prev: string | null = null;
  for (const n of list) {
    // Lines you broke with Shift+Enter stay one line apart; anything else gets a blank line, as markdown needs.
    if (prev) out += prev === 'paragraph' && n.type === 'paragraph' ? '\n' : '\n\n';
    out += block(n, ind);
    prev = n.type;
  }
  return out;
}

/** The box's document as markdown, without trailing blank lines. */
export function docToMarkdown(doc: DocNode): string {
  return blocks(doc.content || [], '').replace(/\s+$/, '').replace(/^\n+/, '');
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * Markdown to the HTML the box loads (a draft, a quote, a paste). Raw HTML in the text is shown as text, never run.
 * Single line breaks are kept, so a draft comes back exactly as it was typed.
 */
export function markdownToHtml(md: string): string {
  return marked.parse(md, {
    async: false,
    gfm: true,
    breaks: true,
    renderer: Object.assign(new marked.Renderer(), { html: (t: unknown) => esc(typeof t === 'string' ? t : String((t as { text?: string })?.text ?? '')) }),
  }) as string;
}

/** Pasted text that reads as markdown (a list, a code fence, a quote) becomes formatting; other text pastes as is. */
export function looksLikeMarkdown(text: string): boolean {
  return /^\s*([-*+]\s|\d+[.)]\s|```|>\s)/m.test(text) && text.split('\n').length <= 300;
}
