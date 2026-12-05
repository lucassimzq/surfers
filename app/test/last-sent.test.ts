import { describe, expect, it } from 'vitest';
import { lastSent, rememberSent } from '../src/ui/last-sent';

const fakeStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('the last message sent from a box', () => {
  it('comes back for that box only', () => {
    const s = fakeStore();
    rememberSent('lead:a', 'fix the footer', s);
    rememberSent('lead:b', 'hello', s);
    rememberSent('lead:a', 'fix the header', s);
    expect(lastSent('lead:a', s)).toBe('fix the header');
    expect(lastSent('lead:b', s)).toBe('hello');
    expect(lastSent('lead:c', s)).toBe('');
  });

  it('keeps only the newest 40 boxes and skips blank text', () => {
    const s = fakeStore();
    for (let i = 0; i < 45; i++) rememberSent('box' + i, 'm' + i, s);
    rememberSent('box44', '   ', s);
    expect(lastSent('box0', s)).toBe('');
    expect(lastSent('box5', s)).toBe('m5');
    expect(lastSent('box44', s)).toBe('m44');
  });

  it('reads nothing from a broken store', () => {
    const s = fakeStore();
    s.setItem('surfers-last-sent', '{oops');
    expect(lastSent('x', s)).toBe('');
    rememberSent('x', 'works again', s);
    expect(lastSent('x', s)).toBe('works again');
  });
});
