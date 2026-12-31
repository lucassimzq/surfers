// Replies word by word on the phone: only the chat it has open, only what is new, a few times a second.
import { describe, it, expect } from 'vitest';
import { LiveTexts } from '../src/server/live-text';
import { PhoneLive, type PhoneLiveText } from '../src/server/phone-live';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What a phone makes of it, as LiveReplies on the iPhone does. */
function reader() {
  let text = '';
  const got: PhoneLiveText[] = [];
  return {
    got,
    take(ev: PhoneLiveText) {
      got.push(ev);
      if (ev.clear) text = '';
      if (ev.add === undefined) return;
      if (ev.at === 0) text = '';
      expect(ev.at, 'nothing was missed').toBe(text.length);
      text += ev.add;
    },
    text: () => text,
  };
}

function setup(every = 40) {
  const phones = new Map<string, ReturnType<typeof reader>>();
  const phone = (id: string) => phones.get(id) || phones.set(id, reader()).get(id)!;
  const live: LiveTexts = new LiveTexts((ev) => out.take(ev), 5);
  const out: PhoneLive = new PhoneLive((to, ev) => phone(to).take(ev), () => live.now(), every);
  const watch = (id: string, key: unknown) => out.watch(id, key).forEach((ev) => phone(id).take(ev));
  return { live, out, phone, watch };
}

describe('PhoneLive', () => {
  it('sends the open chat’s words once each, and no other chat’s', async () => {
    const { live, phone, watch } = setup();
    watch('a', 'lead:p');
    const [t, other] = [live.turn('lead:p'), live.turn('lead:q')];
    let whole = '';
    for (let i = 0; i < 40; i++) {
      whole += `word${i} `;
      t.delta(`word${i} `);
      other.delta('secret ');
      await sleep(5);
    }
    await sleep(80);
    const a = phone('a');
    expect(a.text()).toBe(whole);
    expect(a.got.map((e) => e.add).join('')).toBe(whole);
    expect(a.got.length, 'a few times a second, not with every word').toBeLessThan(20);
    t.saved('m1', whole + 'the end.');
    expect(a.got.at(-1)).toMatchObject({ replacedBy: 'm1', add: 'the end.' });
    const before = a.got.length;
    t.end();
    expect(a.got.length, 'its message is on its way').toBe(before);
  });

  it('gives a phone that comes in the middle what there is, then the rest', async () => {
    const { live, phone, watch } = setup();
    const t = live.turn('task:t1');
    t.delta('The basket now ');
    watch('a', 'task:t1');
    expect(phone('a').text()).toBe('The basket now ');
    t.delta('shows delivery.');
    await sleep(80);
    expect(phone('a').text()).toBe('The basket now shows delivery.');
    // Its next words in the same turn are a text of their own.
    t.saved('m1', 'The basket now shows delivery.');
    t.delta('Next');
    await sleep(80);
    expect(phone('a').text()).toBe('Next');
    t.clear();
    expect(phone('a').got.at(-1)).toEqual({ key: 'task:t1', turn: 'lt1', clear: true });
  });

  it('follows the chat you open, and stops when you leave or close the app', async () => {
    const { live, out, phone, watch } = setup();
    watch('a', 'lead:p');
    watch('a', 'thread:th_1');
    live.turn('lead:p').delta('hello');
    await sleep(60);
    expect(phone('a').got).toEqual([]);
    watch('a', null);
    live.turn('thread:th_1').delta('hello');
    watch('a', 'lead:p');
    out.keepOnly(new Set(['b']));
    live.turn('lead:r').delta('x');
    await sleep(60);
    expect(phone('a').got.map((e) => e.add)).toEqual(['hello']);
    for (const bad of [undefined, 7, 'lead:../x', 'state', 'lead:' + 'x'.repeat(90)]) expect(out.watch('a', bad)).toEqual([]);
  });

  it('never sends half an emoji', async () => {
    const { live, phone, watch } = setup(10);
    watch('a', 'lead:p');
    const t = live.turn('lead:p');
    const [first, second] = ['🐱'[0], '🐱'[1]];
    t.delta('Cat ' + first);
    await sleep(40);
    expect(phone('a').text()).toBe('Cat ');
    t.delta(second + ' here');
    await sleep(40);
    expect(phone('a').text()).toBe('Cat 🐱 here');
    for (const e of phone('a').got) expect(JSON.stringify(e.add)).not.toMatch(/\\ud[89ab]/i);
  });

  it('names the page being written by its id, not by an address on the Mac', () => {
    const { live, phone, watch } = setup();
    watch('a', 'lead:p');
    const t = live.turn('lead:p');
    t.page({ title: 'Trip', url: 'http://127.0.0.1:5555/page/writing/abcdefghijklmnopqrstuvwx' });
    t.page(null);
    expect(phone('a').got.map((e) => e.page)).toEqual([{ title: 'Trip', id: 'abcdefghijklmnopqrstuvwx' }, null]);
  });
});
