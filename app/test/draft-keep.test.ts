import { describe, expect, it } from 'vitest';
import { keepDraft, keptDrafts } from '../src/ui/draft-keep';

const fakeStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('draft text kept across a restart', () => {
  it('keeps one draft per box and forgets a box that was emptied', () => {
    const s = fakeStore();
    keepDraft('lead:a', 'half a thought', s);
    keepDraft('lead:b', 'another', s);
    keepDraft('lead:a', 'half a thought, longer', s);
    expect(keptDrafts(s)).toEqual([['lead:b', 'another'], ['lead:a', 'half a thought, longer']]);
    keepDraft('lead:b', '', s);
    expect(keptDrafts(s)).toEqual([['lead:a', 'half a thought, longer']]);
  });

  it('keeps only the newest 40 boxes and leaves out text too long to keep', () => {
    const s = fakeStore();
    for (let i = 0; i < 45; i++) keepDraft('box' + i, 'text ' + i, s);
    const kept = keptDrafts(s);
    expect(kept.length).toBe(40);
    expect(kept[0][0]).toBe('box5');
    keepDraft('big', 'x'.repeat(20_001), s);
    expect(keptDrafts(s).some(([k]) => k === 'big')).toBe(false);
  });

  it('reads nothing from a store that holds something else', () => {
    const s = fakeStore();
    s.setItem('surfers-drafts', '{"not":"a list"}');
    expect(keptDrafts(s)).toEqual([]);
  });
});
