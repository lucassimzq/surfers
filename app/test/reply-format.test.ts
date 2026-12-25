import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { answerFor, choiceState, choiceText, picksText, matchChoice, parseChoice, plainReply, replyBubbles, replyMarks } from '../src/ui/reply-format';

const html = (md: string) => renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm, replyMarks] }, md)).replace(/>\n</g, '><');

describe('replyMarks', () => {
  it('makes an all-bold first paragraph the answer line', () => {
    expect(html('**Not usually.**\n\nMore here.')).toContain('<p class="answer"><strong>Not usually.</strong></p>');
    // A reply that is only one bold line stays as it is.
    expect(html('**Done.**')).not.toContain('answer');
    expect(html('Text first.\n\n**Bold later.**')).not.toContain('answer');
  });
  it('labels a short line ending in a colon before a list', () => {
    expect(html('Intro.\n\nThese look strongest:\n\n1. Kami\n2. Serko')).toContain('<p class="lead-label">These look strongest:</p>');
    expect(html('Intro.\n\nA long sentence that is not a label.\n\n- a')).not.toContain('lead-label');
  });
  it('turns a warning alert into a callout with its title', () => {
    const out = html('> [!WARNING] Catch for your visa\n> Hard numbers matter more for you.');
    expect(out).toContain('<div class="callout"><div class="callout-title">Catch for your visa</div>');
    expect(out).toContain('<p>Hard numbers matter more for you.</p>');
    expect(out).not.toContain('[!WARNING]');
    expect(html('> [!WARNING]\n> Careful.')).toContain('<div class="callout-title">Watch out</div>');
  });
  it('drops the marker from a note and keeps a plain quote', () => {
    const out = html('> [!NOTE]\n> Just so you know.');
    expect(out).toBe('<blockquote><p>Just so you know.</p></blockquote>');
  });
  it('marks unchecked claims and leaves code alone', () => {
    const out = html('So :unchecked[INZ applies this strictly] for now. `:unchecked[x]`');
    expect(out).toContain('<span class="unv">INZ applies this strictly</span><span class="chip-unv" title="The agent says it did not check this">Not checked</span> for now.');
    expect(out).toContain('<code>:unchecked[x]</code>');
  });
  it('collects next steps, at most three', () => {
    const out = html('Done.\n\n> [!NEXT]\n> - Add a level column\n> - Start the forms\n> - B\n> - C');
    expect(out).toContain('<nav class="next" data-steps="[&quot;Add a level column&quot;,&quot;Start the forms&quot;,&quot;B&quot;]"></nav>');
  });
});

const CHOOSE = '> [!CHOOSE] Which way should I go?\n> - A · Drag only: Only a drag up closes. A tap just bounces the handle.\n> - B · Close at the top: A button in the top right. The handle goes.\n> - B and C · Close at the top and keep the chat: Both together. (recommended)';
const choicesOf = (md: string) => {
  const m = /data-choices="([^"]*)"/.exec(html(md));
  return m ? JSON.parse(m[1].replace(/&quot;/g, '"')) : null;
};

describe('choices', () => {
  it('reads key, name, line and the recommended pick', () => {
    expect(parseChoice('A · Drag only: Only a drag up closes.')).toEqual({ key: 'A', name: 'Drag only', line: 'Only a drag up closes.' });
    expect(parseChoice('B and C · Close at the top and keep the chat: Both together. (recommended)')).toEqual({ key: 'B and C', name: 'Close at the top and keep the chat', line: 'Both together.', recommended: true });
    expect(parseChoice('Just a name')).toEqual({ name: 'Just a name' });
    expect(parseChoice('Name: a line')).toEqual({ name: 'Name', line: 'a line' });
    expect(parseChoice('  (recommended) ')).toBeNull();
    expect(choiceText({ key: 'B', name: 'Close at the top' })).toBe('B · Close at the top');
    expect(choiceText({ name: 'Just a name' })).toBe('Just a name');
  });
  it('turns a choose block into a card with its question', () => {
    const out = html('Two ways.\n\n' + CHOOSE);
    expect(out).toContain('<nav class="choose" data-question="Which way should I go?"');
    expect(out).not.toContain('[!CHOOSE]');
    expect(choicesOf(CHOOSE)).toEqual([
      { key: 'A', name: 'Drag only', line: 'Only a drag up closes. A tap just bounces the handle.' },
      { key: 'B', name: 'Close at the top', line: 'A button in the top right. The handle goes.' },
      { key: 'B and C', name: 'Close at the top and keep the chat', line: 'Both together.', recommended: true },
    ]);
  });
  it('asks "Which one?" without a title, keeps one pick and at most five options', () => {
    expect(html('> [!CHOOSE]\n> - Yes\n> - No')).toContain('data-question="Which one?"');
    expect(choicesOf('> [!CHOOSE]\n> - Yes\n> - No')).toEqual([{ name: 'Yes' }, { name: 'No' }]);
    const many = choicesOf('> [!CHOOSE] Pick\n> - a (recommended)\n> - b (recommended)\n> - c\n> - d\n> - e\n> - f');
    expect(many.map((c: { name: string }) => c.name)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(many.filter((c: { recommended?: boolean }) => c.recommended)).toEqual([{ name: 'a', recommended: true }]);
  });
  it('keeps the card outside the bubbles, under the last one', () => {
    expect(bub('Two ways.\n\n' + CHOOSE)).toMatch(/^<div class="ab"><p>Two ways\.<\/p><\/div><nav class="choose"/);
  });
  it('matches the sent message to an option', () => {
    const cs = choicesOf(CHOOSE);
    expect(matchChoice(cs, 'B and C · Close at the top and keep the chat')).toBe(2);
    expect(matchChoice(cs, 'drag only')).toBe(0);
    expect(matchChoice(cs, 'B')).toBe(1);
    expect(matchChoice(cs, 'Neither, keep it as it is')).toBe(-1);
  });
  it('works out the answered state from the messages', () => {
    const msgs = [
      { id: 'u1', role: 'user', text: 'Which close?' },
      { id: 'r1', role: 'assistant', text: CHOOSE },
      { id: 'run', role: 'run', text: '' },
    ];
    expect(choiceState(msgs, 'r1')).toEqual({ kind: 'open' });
    expect(choiceState([...msgs, { id: 'u2', role: 'user', text: 'B · Close at the top' }, { id: 'r2', role: 'assistant', text: 'On it.' }], 'r1')).toEqual({ kind: 'answered', answer: 'B · Close at the top' });
    // What the agent says after an unanswered card doesn't lock it; only a newer card does.
    expect(choiceState([...msgs, { id: 'r2', role: 'assistant', text: 'One more thing.' }], 'r1')).toEqual({ kind: 'open' });
    expect(choiceState([...msgs, { id: 'r2', role: 'assistant', text: '> [!choice] Or these?\n> - X\n> - Y' }], 'r1')).toEqual({ kind: 'closed' });
    expect(choiceState(msgs, 'gone')).toEqual({ kind: 'closed' });
  });
});

describe('several cards in one reply', () => {
  const qs = ['1 · Open task?', '2 · Crew reply bubbles?'];
  it('sends a line per picked card, skipping cards left out', () => {
    expect(picksText(qs, ['C1 · Sidebar rail', 'D · Cool tint'])).toBe('1 · Open task? → C1 · Sidebar rail\n2 · Crew reply bubbles? → D · Cool tint');
    expect(picksText(qs, [undefined, 'E · White'])).toBe('2 · Crew reply bubbles? → E · White');
  });
  it('reads back each card\'s own pick', () => {
    const sent = picksText(qs, ['C1 · Sidebar rail', 'D · Cool tint']);
    expect(answerFor(qs, 0, sent)).toBe('C1 · Sidebar rail');
    expect(answerFor(qs, 1, sent)).toBe('D · Cool tint');
    expect(answerFor(qs, 0, picksText(qs, [undefined, 'D']))).toBe('');
  });
  it('takes a typed answer as is, and one card as before', () => {
    expect(answerFor(qs, 1, 'C1 and D please')).toBe('C1 and D please');
    expect(answerFor(['Which?'], 0, 'B · Close')).toBe('B · Close');
  });
  it('tells apart cards with the same question by order', () => {
    const same = ['Which one?', 'Which one?'];
    const sent = picksText(same, ['A · One', 'B · Two']);
    expect(answerFor(same, 0, sent)).toBe('A · One');
    expect(answerFor(same, 1, sent)).toBe('B · Two');
  });
});

describe('plainReply', () => {
  it('turns a choose block into the question and a list', () => {
    expect(plainReply('Two ways.\n\n' + CHOOSE + '\n\nThanks.')).toBe(
      'Two ways.\n\nWhich way should I go?\n\n- A · Drag only: Only a drag up closes. A tap just bounces the handle.\n- B · Close at the top: A button in the top right. The handle goes.\n- B and C · Close at the top and keep the chat: Both together. (recommended)\n\nThanks.',
    );
    expect(plainReply('> [!CHOOSE]\n> - Yes\n> - No')).toBe('Which one?\n\n- Yes\n- No');
  });
  it('turns marks into words for Copy and Quote', () => {
    const md = '**Yes.**\n\n> [!WARNING] Visa catch\n> Numbers matter.\n\nIt is :unchecked[strict].\n\n> [!NEXT]\n> - Add a column\n> - Apply';
    expect(plainReply(md)).toBe('**Yes.**\n\n> **Visa catch**\n> Numbers matter.\n\nIt is strict (not checked).');
  });
});

const bub = (md: string) => renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm, replyMarks, replyBubbles] }, md)).replace(/>\n</g, '><').replace(/ data-(from|to|parts)="\d+"/g, '');

describe('replyBubbles', () => {
  it('keeps a short reply in one bubble', () => {
    expect(bub('Done.\n\nI saved all 6.')).toBe('<div class="ab"><p>Done.</p><p>I saved all 6.</p></div>');
  });
  it('starts a bubble at each heading, and gives tables, wide code and warnings their own', () => {
    const out = bub('**Six found.**\n\nTop three:\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n## Things to check\n\n- one\n\n> [!WARNING] Pay\n> Not listed.\n\n> [!NEXT]\n> - Save them');
    const opens = out.match(/<div class="ab[^"]*">/g);
    expect(opens).toEqual(['<div class="ab">', '<div class="ab wide">', '<div class="ab">', '<div class="ab warn">']);
    expect(out).toContain('<div class="ab"><h2>Things to check</h2>');
    // Next steps stay outside, after the last bubble.
    expect(out.endsWith('</div><nav class="next" data-steps="[&quot;Save them&quot;]"></nav>')).toBe(true);
  });
  it('keeps short code in the bubble and puts long code in its own', () => {
    expect(bub('Run this:\n\n```\nmake app-dev\n```').match(/class="ab/g)).toHaveLength(1);
    expect(bub('Run this:\n\n```\n' + 'x'.repeat(80) + '\n```')).toContain('<div class="ab wide"><pre>');
  });
  it('cuts a long reply between paragraphs, never inside one, and drops rules', () => {
    const para = 'A sentence that goes on for a while. '.repeat(7);
    const out = bub([para, para, para, para].join('\n\n'));
    expect(out.match(/class="ab"/g)).toHaveLength(2);
    expect(bub('One.\n\n---\n\nTwo.')).toBe('<div class="ab"><p>One.</p></div><div class="ab"><p>Two.</p></div>');
  });
});

describe('a reply that waits on a pick it does not show', () => {
  it('leaves summaries that only mention options alone', async () => {
    const { waitsForPick } = await import('../src/shared/reply-text');
    for (const t of [
      'Added a theme dropdown so users can pick one of three themes.',
      'Done. The CLI options described above are now documented.',
      'I went with the second option mentioned earlier and shipped it.',
      'Users must choose one plan at checkout; the bug is fixed.',
      "I'll start building once you pick one.\n\n> [!CHOOSE] Which?\n> - A\n> - B",
      'Once you pick one, the form saves it.\n\nThat is how the picker works now. Tests pass.',
    ])
      expect(waitsForPick(t), t).toBe(false);
  });

  it('spots a closing line that waits for a pick', async () => {
    const { waitsForPick, asksNothing } = await import('../src/shared/reply-text');
    for (const t of [
      "I've sent the options above. I'll start building once you pick one.",
      'Here is the plan.\n\nLet me know which you prefer.',
      'Waiting for your pick.',
      'Tell me which option you want and I will build it.',
      'Three mocks are ready. Pick one and I will build it.',
      'Once you have decided, I will start.',
    ])
      expect(waitsForPick(t), t).toBe(true);
    expect(asksNothing('Pick one of the options above.')).toBe(true);
    expect(asksNothing('See https://example.com/?a=1 for the mock.')).toBe(true);
    expect(asksNothing('Which drawer do you want?')).toBe(false);
    expect(asksNothing('Which of the options above?')).toBe(true);
  });
});


describe('each bubble knows its own words', () => {
  const parts = async (text: string) => {
    const { unified } = await import('unified');
    const { default: remarkParse } = await import('remark-parse');
    const { default: remarkGfm } = await import('remark-gfm');
    const p = unified().use(remarkParse).use(remarkGfm).use(replyMarks as never).use(replyBubbles as never);
    const tree = p.runSync(p.parse(text)) as unknown as { children: { data: { hProperties: { dataFrom: string; dataTo: string; dataParts: string } } }[] };
    return tree.children.map(({ data: { hProperties: h } }) => [h.dataParts, text.slice(Number(h.dataFrom), Number(h.dataTo))]);
  };
  it('cuts a reply where its bubbles are: text, a warning, a table, a choice', async () => {
    const said = ['Two **things**.\n\n- one\n- two', '> [!WARNING] Careful\n> It restarts.', '| A | B |\n| - | - |\n| 1 | 2 |', 'Last line.', '> [!CHOOSE] Which?\n> - A · Left\n> - B · Right'];
    expect(await parts(said.join('\n\n'))).toEqual(said.map((s) => ['5', s]));
  });
  it('also for a warning written without quote marks', async () => {
    expect(await parts('First.\n\n[!WARNING] Careful\nIt restarts.\n\nLast.')).toEqual([['3', 'First.'], ['3', '[!WARNING] Careful\nIt restarts.'], ['3', 'Last.']]);
  });
  it('counts a short reply as one', async () => {
    expect(await parts('All tests pass.')).toEqual([['1', 'All tests pass.']]);
  });
});
