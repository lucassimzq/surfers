import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../src/ui/api', () => ({ api: () => Promise.resolve(), fileUrl: () => '', token: '' }));

import { dispatchEscape, escapeTaken, looseEscape, pushEscape } from '../src/ui/escape';
import { Snippet, plain } from '../src/ui/palette';
import { panelPlace, panelTabs } from '../src/ui/frame';
import type { Message } from '../src/shared/types';

function fakeKey(key: string, defaultPrevented = false) {
  let prevented = defaultPrevented;
  let stopped = false;
  const e = {
    key,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
  } as unknown as KeyboardEvent;
  return { e, isPrevented: () => prevented, isStopped: () => stopped };
}

describe('LIFO Escape stack', () => {
  it('runs topmost handler first and stops propagation', () => {
    const calls: string[] = [];
    const off1 = pushEscape(() => void calls.push('bottom'));
    const off2 = pushEscape(() => void calls.push('top'));
    try {
      const k = fakeKey('Escape');
      expect(dispatchEscape(k.e)).toBe(true);
      expect(calls).toEqual(['top']);
      expect(k.isPrevented()).toBe(true);
      expect(k.isStopped()).toBe(true);
    } finally {
      off2();
      off1();
    }
  });

  it('falls through when the top handler returns false', () => {
    const calls: string[] = [];
    const off1 = pushEscape(() => void calls.push('bottom'));
    const off2 = pushEscape(() => {
      calls.push('top-skip');
      return false;
    });
    try {
      const k = fakeKey('Escape');
      expect(dispatchEscape(k.e)).toBe(true);
      expect(calls).toEqual(['top-skip', 'bottom']);
    } finally {
      off2();
      off1();
    }
  });

  it('ignores non-Escape keys and already defaultPrevented events', () => {
    const calls: string[] = [];
    const off = pushEscape(() => void calls.push('hit'));
    try {
      expect(dispatchEscape(fakeKey('Enter').e)).toBe(false);
      expect(dispatchEscape(fakeKey('Escape', true).e)).toBe(false);
      expect(calls).toEqual([]);
    } finally {
      off();
    }
  });

  it('still runs for an Esc a message box marked loose, and then counts it as taken', () => {
    const calls: string[] = [];
    const off = pushEscape(() => void calls.push('hit'));
    try {
      const k = fakeKey('Escape', true);
      looseEscape(k.e);
      expect(escapeTaken(k.e)).toBe(false);
      expect(dispatchEscape(k.e)).toBe(true);
      expect(calls).toEqual(['hit']);
      expect(escapeTaken(k.e)).toBe(true);
    } finally {
      off();
    }
  });

  it('keeps LIFO order after removing an inner handler', () => {
    const calls: string[] = [];
    const off1 = pushEscape(() => void calls.push('first'));
    const off2 = pushEscape(() => void calls.push('second'));
    const off3 = pushEscape(() => void calls.push('third'));
    off2();
    try {
      expect(dispatchEscape(fakeKey('Escape').e)).toBe(true);
      expect(calls).toEqual(['third']);
      off3();
      expect(dispatchEscape(fakeKey('Escape').e)).toBe(true);
      expect(calls).toEqual(['third', 'first']);
    } finally {
      off3();
      off1();
    }
  });
});

describe('palette plain() and Snippet', () => {
  it('keeps mid-word underscores while stripping markdown emphasis underscores', () => {
    expect(plain('fix my_snake_case_var and foo_1')).toBe('fix my_snake_case_var and foo_1');
    expect(plain('hello _italic_ and __bold__ and (__my_var__)')).toBe('hello italic and bold and (my_var)');
    expect(plain('**bold** `code_var` [link_text](https://a.b) # head')).toBe('bold code_var link_text head');
  });

  it('renders snake_case matches highlighted in bold', () => {
    const m = { id: 'm1', projectId: 'p1', role: 'assistant', text: 'Updated `fetch_user_profile` to handle retries.', at: 0 } as Message;
    const html = renderToStaticMarkup(createElement(Snippet, { m, words: ['fetch_user_profile'] }));
    expect(html).toContain('<b>fetch_user_profile</b>');
    expect(html).not.toBe('…');
  });

  it('does not collapse to an ellipsis when a match only existed inside a stripped code fence', () => {
    const m = { id: 'm2', projectId: 'p1', role: 'assistant', text: 'Here is the fix:\n```ts\nconst secret_token = 1;\n```\nAll done.', at: 0 } as Message;
    const html = renderToStaticMarkup(createElement(Snippet, { m, words: ['secret_token'] }));
    expect(html).toContain('Here is the fix:');
    expect(html).not.toBe('…');
  });
});

describe('side panel places for shortcuts and palette', () => {
  it('matches the one page, top to bottom: the computer, then Setup (no Board: the Projects list has the jobs)', () => {
    expect(panelTabs()).toEqual(['computer', 'details']);
    // A Board tab remembered from before opens the page at the top.
    expect(panelPlace('board')).toBe('computer');
    expect(panelPlace('details')).toBe('details');
  });
});
