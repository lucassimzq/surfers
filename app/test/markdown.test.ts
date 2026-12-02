import { describe, expect, it } from 'vitest';
import { docToMarkdown, looksLikeMarkdown, markdownToHtml, type DocNode } from '../src/ui/markdown';

const p = (text: string, marks?: string[]): DocNode => ({ type: 'paragraph', content: text ? [{ type: 'text', text, marks: marks?.map((type) => ({ type })) }] : [] });
const li = (...content: DocNode[]): DocNode => ({ type: 'listItem', content });

describe('docToMarkdown', () => {
  it('writes numbered lists with nested items under their text', () => {
    const doc = { type: 'doc', content: [p('Steps:'), { type: 'orderedList', attrs: { start: 1 }, content: [li(p('one')), li(p('two'), { type: 'bulletList', content: [li(p('sub'))] }), li(p('three'))] }] };
    expect(docToMarkdown(doc)).toBe('Steps:\n\n1. one\n2. two\n   - sub\n3. three');
  });
  it('keeps lines broken with Shift+Enter one line apart', () => {
    expect(docToMarkdown({ type: 'doc', content: [p('a'), p('b')] })).toBe('a\nb');
  });
  it('writes code blocks with their language, and inline marks', () => {
    const doc = { type: 'doc', content: [{ type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'const a = 1\n' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'run ' }, { type: 'text', text: 'go()', marks: [{ type: 'code' }] }, { type: 'text', text: ' now', marks: [{ type: 'bold' }] }] }] };
    expect(docToMarkdown(doc)).toBe('```ts\nconst a = 1\n```\n\nrun `go()` **now**');
  });
  it('escapes list markers typed as plain text', () => {
    expect(docToMarkdown({ type: 'doc', content: [p('1. not a list'), p('- nor this'), p('# nor this')] })).toBe('1\\. not a list\n\\- nor this\n\\# nor this');
  });
  it('writes quotes and drops trailing empty lines', () => {
    expect(docToMarkdown({ type: 'doc', content: [{ type: 'blockquote', content: [p('hi')] }, p('')] })).toBe('> hi');
  });
});

describe('markdownToHtml', () => {
  it('shows raw HTML as text', () => {
    expect(markdownToHtml('<img src=x onerror=alert(1)>')).not.toContain('<img');
  });
  it('keeps single line breaks', () => {
    expect(markdownToHtml('a\nb')).toContain('<br');
  });
});

describe('looksLikeMarkdown', () => {
  it('spots lists, fences and quotes, and leaves prose and huge pastes alone', () => {
    expect(looksLikeMarkdown('1. a\n2. b')).toBe(true);
    expect(looksLikeMarkdown('```\nx\n```')).toBe(true);
    expect(looksLikeMarkdown('just a sentence')).toBe(false);
    expect(looksLikeMarkdown(Array(400).fill('- x').join('\n'))).toBe(false);
  });
});
