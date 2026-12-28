import { afterEach, describe, expect, it, vi } from 'vitest';
import { scoped, setActiveRemote } from '../src/ui/active-remote';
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

describe('typing in a chat on another computer', () => {
  afterEach(() => {
    setActiveRemote(null);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps nothing on this computer’s disk, and ↑ still brings the last message back', async () => {
    const disk = fakeStore();
    vi.stubGlobal('localStorage', disk);
    vi.stubGlobal('location', { href: 'http://127.0.0.1:4317/' });
    const { setDraft } = await import('../src/ui/attach');
    vi.useFakeTimers();
    setActiveRemote('ra_1');
    const theirs = scoped('lead:theirs');
    setDraft(theirs, () => ({ text: 'half a personal thought', files: [] }));
    rememberSent(theirs, 'a personal message');
    vi.advanceTimersByTime(1000);
    expect(disk.getItem('surfers-drafts')).toBeNull();
    expect(disk.getItem('surfers-last-sent')).toBeNull();
    expect(lastSent(theirs)).toBe('a personal message');

    // Back on this computer, its own chats are kept as before. A send that failed there after you left gives its text
    // back to that chat's box, still in memory only.
    setActiveRemote(null);
    setDraft(theirs, () => ({ text: 'a personal message that didn’t go', files: [] }));
    setDraft('lead:mine', () => ({ text: 'half a thought', files: [] }));
    rememberSent('lead:mine', 'hello');
    vi.advanceTimersByTime(1000);
    expect(disk.getItem('surfers-drafts')).toContain('half a thought');
    expect(disk.getItem('surfers-drafts')).not.toContain('personal');
    expect(disk.getItem('surfers-last-sent')).toContain('hello');
    expect(disk.getItem('surfers-last-sent')).not.toContain('personal');
  });
});
