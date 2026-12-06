import { describe, it, expect } from 'vitest';
import { RelayPush, alertInside, clearInside, collapseId, type PushNote } from '../src/server/phone-push';

const note: PushNote = { id: 'needs:t1:q1', kind: 'needs', category: 'NEEDS_PERMISSION', projectId: 'p1', taskId: 't1', askId: 'q1', title: 'Fix the login button', body: 'Needs you: npm publish' };

describe('what the phone opens', () => {
  it('seals everything the phone shows and needs for its buttons', () => {
    expect(alertInside(note)).toEqual({
      t: 'notify',
      title: 'Fix the login button',
      body: 'Needs you: npm publish',
      category: 'NEEDS_PERMISSION',
      threadId: 'p1',
      surfers: { kind: 'needs', projectId: 'p1', taskId: 't1', askId: 'q1', id: 'needs:t1:q1' },
    });
    // Optional ids are left out, long titles are cut.
    const lead = alertInside({ id: 'done:reply:m1', kind: 'done', category: 'DONE', projectId: 'p2', title: 'x'.repeat(150), body: 'Done: Found 3 jobs' });
    expect(lead.surfers).toEqual({ kind: 'done', projectId: 'p2', id: 'done:reply:m1' });
    expect(lead.title).toHaveLength(100);
    expect(lead).not.toHaveProperty('sender');
    // The crew member it's from, so the phone shows their face.
    expect(alertInside({ ...note, sender: { name: 'Surfers Dev', avatar: 'calico' } }).sender).toEqual({ name: 'Surfers Dev', avatar: 'calico' });
    expect(clearInside(['a'])).toEqual({ t: 'clear', ids: ['a'] });
  });

  it('collapses updates with an opaque id the relay accepts', () => {
    expect(collapseId('needs:t1:q1')).toBe(collapseId('needs:t1:q1'));
    expect(collapseId('needs:t1:q1')).not.toBe(collapseId('needs:t1:q2'));
    expect(collapseId('needs:t1:q1')).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});

describe('sending through the relay', () => {
  function link(targets: string[]) {
    const calls: [string, string, any, number, string | undefined][] = [];
    return { calls, pushTargets: () => targets, pushTo: async (to: string, type: 'alert' | 'clear', inside: unknown, badge: number, c?: string) => (calls.push([to, type, inside, badge, c]), to !== 'gone') };
  }

  it('sends to every phone that signed up, and nothing when none did', async () => {
    const l = link(['phone1', 'gone']);
    const push = new RelayPush(l);
    expect(await push.ready()).toBe(true);
    expect(await push.alert(note, 2)).toBe(1);
    expect(l.calls.map(([to, type, , badge, c]) => [to, type, badge, c])).toEqual([['phone1', 'alert', 2, collapseId(note.id)], ['gone', 'alert', 2, collapseId(note.id)]]);
    const none = new RelayPush(link([]));
    expect(await none.ready()).toBe(false);
    expect(await none.alert(note, 0)).toBe(0);
  });

  it('takes notifications back in parts, so each push stays small', async () => {
    const l = link(['phone1']);
    const ids = Array.from({ length: 45 }, (_, i) => 'needs:t' + i + ':q');
    expect(await new RelayPush(l).clear(ids, 1)).toBe(3);
    expect(l.calls.map(([, type, inside]) => [type, inside.ids.length])).toEqual([['clear', 20], ['clear', 20], ['clear', 5]]);
    expect(l.calls[0][4]).toBeUndefined();
  });
});
