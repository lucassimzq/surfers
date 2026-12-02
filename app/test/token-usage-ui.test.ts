import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { costLabel, tokensLabel, usageLabel } from '../src/shared/token-use';
import { UsagePage, usageOf } from '../src/ui/token-usage';
import type { Project, Task } from '../src/shared/types';

const tokens = { input: 190, cacheWrite: 250_000, cacheRead: 12_600_000, output: 61_000, cost: 5.571 };
const project = (o: Partial<Project> = {}) => ({ id: 'p', kind: 'project', name: 'P', folders: [], ...o }) as unknown as Project;
const task = (o: Partial<Task> = {}) => ({ id: 't', projectId: 'p', title: 'T', ...o }) as unknown as Task;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('usage labels', () => {
  it('keeps token counts short', () => {
    expect([0, 950, 1000, 12_345, 137_000, 999_400, 999_600, 1_250_000, 12_600_000, 1_170_000_000].map(tokensLabel)).toEqual(['0', '950', '1k', '12k', '137k', '999k', '1M', '1.3M', '12.6M', '1170M']);
  });

  it('shows cost in dollars and cents, and tokens when there is no cost', () => {
    expect([0.001, 0.0087, 5.571, 99.994, 123.4].map(costLabel)).toEqual(['under $0.01', '$0.01', '$5.57', '$99.99', '$123']);
    expect(usageLabel(tokens)).toBe('$5.57');
    expect(usageLabel({ ...tokens, cost: undefined })).toBe('12.9M tokens');
  });
});

describe('whose usage Details shows', () => {
  it('is the open task, else the lead or the bot, and nothing before any is reported', () => {
    expect(usageOf(project(), undefined)).toBeNull();
    expect(usageOf(project({ leadTokens: tokens, leadContext: 96_000 }), undefined)).toEqual({ who: 'this crew member', tokens, context: 96_000, window: 150_000 });
    expect(usageOf(project({ kind: 'bot', leadTokens: tokens }), undefined)?.who).toBe('this crew member');
    expect(usageOf(project({ leadTokens: tokens }), task({ tokens, context: 137_000 }))).toEqual({ who: 'this task', tokens, context: 137_000, window: 500_000 });
    // A model with a 1M window keeps the app's; a smaller one sets the meter's size.
    expect(usageOf(project(), task({ tokens, context: 137_000, modelWindow: 1_000_000 }))?.window).toBe(500_000);
    expect(usageOf(project(), task({ tokens, context: 137_000, modelWindow: 200_000 }))?.window).toBe(200_000);
    expect(usageOf(project({ leadTokens: tokens, leadModelWindow: 1_000_000 }), undefined)?.window).toBe(150_000);
    // A task on an agent that reports nothing has no usage, even when the lead does.
    expect(usageOf(project({ leadTokens: tokens }), task())).toBeNull();
  });
});

describe('the Usage page', () => {
  const page = (use: Parameters<typeof UsagePage>[0]['use']) => renderToStaticMarkup(createElement(UsagePage, { use }));

  it('leads with the cost, then the kinds in plain words, then the session', () => {
    const html = page({ who: 'this task', tokens, context: 137_000, window: 200_000 });
    expect(text(html)).toBe(
      '$5.57 What this task has used so far, at API prices. Your plan counts usage its own way. ' +
        'Read again from its session 12.6M tokens Added to its session 250k tokens Written by the agent 61k tokens ' +
        'Session Holds 137k tokens now. It summarises its older work before it reaches 200k, to stay quick and cheap.',
    );
    expect(html).toContain('role="meter"');
    expect(html).toContain('aria-valuetext="137k of 200k tokens"');
    expect(html).toContain('width:68.5%');
  });

  it('says a session from before the limit shrinks on its next turn, and leaves the session out when its size is unknown', () => {
    const big = page({ who: 'the lead', tokens, context: 403_000, window: 150_000 });
    expect(text(big)).toContain('Holds 403k tokens now. It summarises its older work on its next turn, to stay quick and cheap.');
    expect(big).toContain('width:100%');
    expect(text(page({ who: 'the lead', tokens, window: 150_000 }))).not.toContain('Session');
  });

  it('shows tokens when the agent gave no cost', () => {
    expect(text(page({ who: 'this crew member', tokens: { ...tokens, cost: undefined }, window: 150_000 }))).toMatch(/^12\.9M tokens What this crew member has used so far\. Read again/);
  });
});
