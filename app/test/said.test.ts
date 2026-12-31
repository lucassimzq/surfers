import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { better, codeWords, fit, hintNames, joinSaid, KNOWN, sendIt, spell, swaps } from '../src/shared/said';

const cases = JSON.parse(readFileSync(new URL('./fixtures/said.json', import.meta.url), 'utf8')) as {
  spell: { said: string; crew?: string[]; also?: string[]; is: string }[];
  fit: { before: string; said: string; after: string; names?: string[]; is: string }[];
};

describe('said words into the box (the iPhone runs the same cases)', () => {
  it.each(cases.spell)('writes "$said" as "$is"', (c) => expect(spell(c.said, c.crew, c.also)).toBe(c.is));
  it.each(cases.fit)('puts "$said" between "$before" and "$after"', (c) => expect(fit(c.before, c.said, c.after, c.names)).toBe(c.is));
});

describe('the second look', () => {
  // Real pairs: Apple's words, then Whisper's, from the test clips.
  it.each([
    ['The web view hangs when Tory reloads the window. Can you check the white config?', 'the WKWebView hangs when Tauri reloads the window can you check the Vite config', 'The WKWebView hangs when Tauri reloads the window. Can you check the Vite config?'],
    ['The post because migration failed because Riddis was not running in docker.', 'The Postgres migration failed because Redis was not running in Docker.', 'The Postgres migration failed because Redis was not running in docker.'],
    ['Tell Kadi to compare the cashback cards from Maybank and CIMB.', 'Tell Carddy to compare the cashback cards from Maybank and CIMB', 'Tell Carddy to compare the cashback cards from Maybank and CIMB.'],
    ['Pinway wants the invoice.', 'Pinhwa wants the invoice', 'Pinhwa wants the invoice.'],
  ])('%s', (a, b, c) => expect(better(a, b)).toBe(c));
  it('keeps your words when it heard something else entirely', () => {
    expect(better('Open the settings and turn it off.', 'Thank you for watching this video.')).toBe('Open the settings and turn it off.');
    expect(better('Yes.', 'Yes. Please subscribe to my channel now.')).toBe('Yes.');
  });
  it('drops what Whisper makes up at the end, and keeps a stretch it left out', () => {
    expect(better('Push it to main.', 'Push it to main. Thank you.')).toBe('Push it to main.');
    expect(better('First run the tests on both, then open a pull request for it and merge.', 'First run the tests on both, then merge.')).toBe('First run the tests on both, then open a pull request for it and merge.');
  });
  it('says nothing changed when nothing did', () => {
    expect(better('Run the tests.', 'run the tests')).toBe('Run the tests.');
    expect(better('', 'Hello')).toBe('');
    expect(better('Hello', '')).toBe('Hello');
  });
});

describe('swaps', () => {
  const apply = (s: string, list: ReturnType<typeof swaps>) => [...list].reverse().reduce((t, x) => t.slice(0, x.at) + x.now + t.slice(x.at + x.was.length), s);
  it.each([
    ['ask Codex to check the Torah config.', 'ask Codex to check the Tauri config.', 1],
    ['a new work tree here', 'a new worktree here', 1],
    ['one two three', 'zero one two four', 2],
    ['one two three', 'two', 2],
    ['a b', 'a x b', 1],
    ['same', 'same', 0],
    ['one', '', 1],
    ['', 'one', 1],
  ])('%s → %s', (a, b, n) => {
    const list = swaps(a, b);
    expect(apply(a, list)).toBe(b);
    expect(list).toHaveLength(n);
  });
  it('is only the word that changed', () => expect(swaps('check the Torah config', 'check the Tauri config')).toEqual([{ at: 10, was: 'Torah', now: 'Tauri' }]));
});

it('joins settled and live words the way the helper sends them', () => {
  expect(joinSaid('Open it,', 'then stop')).toBe('Open it, then stop');
  expect(joinSaid('', 'then')).toBe('then');
  expect(joinSaid('你好。', '再见')).toBe('你好。再见');
});

describe('hints', () => {
  it('has your names last, where Whisper keeps them, and stays short enough', () => {
    const h = hintNames(['Surfers', 'Car Guy'], ['Look at StateIndex and useThing in side.ts']);
    expect(h.slice(-2)).toEqual(['Car Guy', 'Surfers']);
    expect(h).toEqual(expect.arrayContaining(['StateIndex', 'useThing', 'side.ts', KNOWN[0]]));
    const many = hintNames(Array.from({ length: 200 }, (_, i) => `Crew member ${i}`), []);
    expect(many.join(', ').length).toBeLessThanOrEqual(620);
    expect(many.at(-1)).toBe('Crew member 0');
  });
  it('takes names from talk, never links or keys', () => {
    expect(codeWords(['see https://x.dev/someThing and sk-abcDEFghiJKLmnoPQRstuVWXyz0123 then fooBar, fooBar'])).toEqual(['fooBar']);
  });
});

describe('send it', () => {
  it.each([
    ['Push it to main. Send it.', 'Push it to main.'],
    ['push it to main send it', 'push it to main'],
    ['Push it, send it!', 'Push it'],
    ['Send it.', null],
    ['send it to Penny', null],
    ['I will resend it', null],
  ])('%s', (a, b) => expect(sendIt(a)).toBe(b));
});
