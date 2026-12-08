import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { replyBubbles, replyMarks } from '../src/ui/reply-format';
import { chooseQuestion, replyLine, replyText } from '../src/shared/reply-text';

const html = (md: string) => renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm, replyMarks, replyBubbles] }, md)).replace(/>\n</g, '><');
const card = (out: string) => {
  const m = /<nav class="choose" data-question="([^"]*)" data-choices="([^"]*)"[^>]*>/.exec(out);
  if (!m) return null;
  const un = (s: string) => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
  return { question: un(m[1]), choices: JSON.parse(un(m[2])) as { key?: string; name: string; line?: string; recommended?: boolean }[] };
};

const BLOCK = `> [!CHOOSE] How should I go ahead?
> - Build all six: Mac and iPhone, split into a few parallel tasks. (recommended)
> - Build some: Tell me which numbers.
> - Something to change: Tell me what to adjust first.`;

describe('choice card in the chat', () => {
  it('renders the exact block the lead wrote', () => {
    const c = card(html(BLOCK))!;
    expect(c.question).toBe('How should I go ahead?');
    expect(c.choices.map((x) => x.name)).toEqual(['Build all six', 'Build some', 'Something to change']);
    expect(c.choices[0]).toMatchObject({ line: 'Mac and iPhone, split into a few parallel tasks.', recommended: true });
    expect(html(BLOCK)).not.toContain('[!');
  });
  it('reads keys', () => {
    const c = card(html('> [!CHOOSE] Which?\n> - A · Build it: Now. (recommended)\n> - B · Wait: Later.'))!;
    expect(c.choices.map((x) => x.key)).toEqual(['A', 'B']);
    expect(c.choices[0].recommended).toBe(true);
  });
  it('takes options with no colon, any-case (recommended), extra spaces and no key', () => {
    const c = card(html('> [!CHOOSE]    Which   way?  \n> -   Plain option\n> - Other  (Recommended)  \n> - C. Third: with line'))!;
    expect(c.question).toBe('Which way?');
    expect(c.choices).toEqual([{ name: 'Plain option' }, { name: 'Other', recommended: true }, { key: 'C', name: 'Third', line: 'with line' }]);
  });
  it('takes Windows line endings', () => {
    expect(card(html(BLOCK.replace(/\n/g, '\r\n')))!.choices).toHaveLength(3);
  });
  it('takes a block right after a paragraph, with no blank line', () => {
    const out = html('Some text here.\n' + BLOCK);
    expect(card(out)!.choices).toHaveLength(3);
    expect(out).toContain('<p>Some text here.</p>');
  });
  it('takes the mark without ">" and options on plain lines', () => {
    expect(card(html('[!CHOOSE] Which?\n- One\n- Two'))!.choices).toHaveLength(2);
    expect(card(html('> [!CHOOSE] Which?\n> One: a\n> Two: b'))!.choices.map((x) => x.name)).toEqual(['One', 'Two']);
  });
  it('works after headings, a table, a warning and a next block', () => {
    const md = ['# Plan', '', 'Intro.', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '> [!WARNING] Careful', '> Be sure.', '', '> [!NEXT]', '> - Later', '', BLOCK].join('\n');
    const out = html(md);
    expect(out).toContain('<h1>Plan</h1>');
    expect(out).toContain('<div class="callout-title">Careful</div>');
    expect(out).toContain('data-steps="[&quot;Later&quot;]"');
    expect(card(out)!.choices).toHaveLength(3);
    expect(out).not.toContain('[!');
    // And the next block after the choice.
    expect(card(html(BLOCK + '\n\n> [!NEXT]\n> - Later'))!.choices).toHaveLength(3);
  });
  it('numbers several cards in one reply, each knowing every question', () => {
    const out = html('> [!CHOOSE] 1 · Open task?\n> - C1 · Rail\n> - C2 · Line\n\n> [!CHOOSE] Empty?\n\n> [!CHOOSE] 2 · Bubbles?\n> - D · Tint\n> - E · White');
    const navs = [...out.matchAll(/<nav class="choose"[^>]*data-index="(\d)" data-questions="([^"]*)"/g)];
    expect(navs.map((m) => m[1])).toEqual(['0', '1']);
    expect(JSON.parse(navs[0][2].replace(/&quot;/g, '"'))).toEqual(['1 · Open task?', '2 · Bubbles?']);
  });
  it('shows a block with no options as a plain quote without the mark', () => {
    const out = html('> [!CHOOSE] Which way?\n>\n> ');
    expect(out).not.toContain('[!');
    expect(out).toContain('Which way?');
    expect(out).not.toContain('class="choose"');
    const unknown = html('> [!SOMETHING] Hello there');
    expect(unknown).not.toContain('[!');
    expect(unknown).toContain('Hello there');
  });
});

describe('replyText', () => {
  it('turns a choice block into its question', () => {
    expect(replyText(BLOCK)).toBe('How should I go ahead?');
    expect(replyText('Done with the work.\n\n' + BLOCK)).toBe('Done with the work. How should I go ahead?');
    expect(replyText('> [!CHOOSE]\n> - A\n> - B')).toBe('Which one?');
    expect(replyText('> [!CHOOSE] Which?\r\n> - A · Build it: x\r\n> - B · Wait: y')).toBe('Which?');
    expect(replyText('[!CHOOSE] Which?\n- A\n- B')).toBe('Which?');
  });
  it('drops next blocks', () => {
    expect(replyText('All set.\n\n> [!NEXT]\n> - Add a level column\n> - Start forms')).toBe('All set.');
    expect(replyText('> [!NEXT]\n> - a')).toBe('');
  });
  it('keeps a warning as its title', () => {
    expect(replyText('> [!WARNING] Catch for your visa\n> Hard numbers matter.')).toBe('Catch for your visa Hard numbers matter.');
    expect(replyText('> [!NOTE]\n> Just so you know.')).toBe('Just so you know.');
  });
  it('turns :unchecked[x] into x and drops bold, headings, code and links', () => {
    expect(replyText('So :unchecked[INZ is strict] for now.')).toBe('So INZ is strict for now.');
    expect(replyText('## Heading\n\n**Not usually.** See `code` and [a link](https://x.y).')).toBe('Heading Not usually. See code and a link.');
    expect(replyText('- one\n- two')).toBe('one two');
  });
  it('cuts to a line', () => {
    expect(replyLine('x'.repeat(200), 20)).toHaveLength(20);
    expect(replyLine(BLOCK)).toBe('How should I go ahead?');
  });
  it('finds the question', () => {
    expect(chooseQuestion(BLOCK)).toBe('How should I go ahead?');
    expect(chooseQuestion('nothing')).toBeNull();
  });
});
