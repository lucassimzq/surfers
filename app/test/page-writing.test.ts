// A page an agent is writing: read out of half-finished JSON, drawn as it comes, and its card's coming and going.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrameServer } from '../src/server/frame-server';
import { forwardMessage, type TurnRequest } from '../src/server/engine';
import { LiveTexts } from '../src/server/live-text';
import { PageWriting, PartialStrings, type PageOut } from '../src/server/page-writing';
import { liveNow, takeLive } from '../src/ui/live-text';
import { makingNow } from '../src/ui/making';
import type { LiveText } from '../src/shared/types';

const PAGE = '<!doctype html><html><body><h1>Tide “times” 🌊</h1><p>a\\b\tc</p></body></html>';

function write(json: string, size: number) {
  const out: string[] = [];
  const shown: { title: string; url?: string }[] = [];
  let ended = 0;
  const w = new PageWriting(
    (): PageOut => ({ url: 'http://x/page/writing/1', write: (h) => out.push(h), end: () => void ended++ }),
    (p) => shown.push(p),
  );
  for (let i = 0; i < json.length; i += size) w.feed(json.slice(i, i + size));
  w.end();
  return { out, shown, ended };
}

describe('PartialStrings', () => {
  it('reads the same values however the JSON is cut', () => {
    const json = JSON.stringify({ title: 'A "b" \\ c', content: PAGE, icon: '🌊' }).replace('“', '\\u201c');
    for (const size of [1, 2, 3, 7, 1000]) {
      const got: Record<string, string> = {};
      const p = new PartialStrings((k, t) => (got[k] = (got[k] || '') + t));
      for (let i = 0; i < json.length; i += size) p.feed(json.slice(i, i + size));
      expect(got).toEqual({ title: 'A "b" \\ c', content: PAGE, icon: '🌊' });
    }
  });

  it('never sends half an emoji', () => {
    const got: string[] = [];
    const p = new PartialStrings((_k, t) => got.push(t));
    p.feed('{"content":"a\ud83c');
    p.feed('\udf0a b"}');
    expect(got.join('')).toBe('a🌊 b');
    for (const t of got) expect(t).toBe(Buffer.from(t, 'utf8').toString('utf8'));
  });
});

describe('PageWriting', () => {
  it('draws a page as it comes and names it', () => {
    const r = write(JSON.stringify({ title: 'Tide times', content: PAGE }), 5);
    expect(r.out.join('')).toBe(PAGE);
    expect(r.out.length).toBeGreaterThan(5);
    expect(r.shown).toEqual([{ title: 'Tide times', url: 'http://x/page/writing/1' }]);
    expect(r.ended).toBe(1);
  });

  it('waits for a long doctype to end, so the frame can put its own top after it', () => {
    const old = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd"><html><body>Old</body></html>';
    const r = write(JSON.stringify({ title: 'Old', content: old }), 10);
    expect(r.out[0]).toMatch(/dtd">/);
    expect(r.out.join('')).toBe(old);
  });

  it('gets its name late when the title comes last', () => {
    const r = write(JSON.stringify({ content: PAGE, title: 'Tide times' }), 9);
    expect(r.shown.map((s) => s.title)).toEqual(['', 'Tide times']);
  });

  it('shows a document without a page, and nothing for a file', () => {
    expect(write(JSON.stringify({ title: 'Notes', content: '# Notes\n\nWhat we said about the tide.' }), 6)).toMatchObject({ out: [], shown: [{ title: 'Notes' }] });
    expect(write(JSON.stringify({ title: 'Notes', path: '/tmp/notes.pdf' }), 6).shown).toEqual([]);
  });
});

it('hears a tool call being written, but not a helper’s', () => {
  const got: [string, string | undefined][] = [];
  const req = { onToolInput: (c: string, t?: string) => got.push([c, t]) } as unknown as TurnRequest;
  const start = { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__surfers__show_artifact' } } };
  const piece = { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"ti' } } };
  forwardMessage(start, req);
  forwardMessage(piece, req);
  forwardMessage({ ...start, parent_tool_use_id: 'x' }, req);
  forwardMessage({ ...piece, parent_tool_use_id: 'x' }, req);
  expect(got).toEqual([['', 'mcp__surfers__show_artifact'], ['{"ti', undefined]]);
});

describe('the page’s own address', () => {
  let frames: FrameServer;
  afterEach(() => frames.close());

  it('sends the page on while it is written, locked down like any other', async () => {
    frames = new FrameServer({} as never, () => ['http://127.0.0.1:1']);
    await frames.listen();
    const page = frames.stream();
    page.write('<!doctype html><h1>First</h1>');
    const r = await fetch(page.url);
    expect(r.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    const read = r.body!.getReader();
    const first = new TextDecoder().decode((await read.read()).value);
    expect(first).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy"/);
    expect(first).toContain('<h1>First</h1>');
    page.write('<p>Second</p>');
    expect(new TextDecoder().decode((await read.read()).value)).toBe('<p>Second</p>');
    page.end();
    expect((await read.read()).done).toBe(true);
    page.write('late');
    expect(await (await fetch(page.url)).text()).toMatch(/<h1>First<\/h1><p>Second<\/p>$/);
    expect((await fetch(frames.origin + '/page/writing/' + 'a'.repeat(32))).status).toBe(404);
  });
});

describe('the card in the chat', () => {
  it('is said once, then again only to show it goes on, and goes with the turn', () => {
    const out: LiveText[] = [];
    const live = new LiveTexts((e) => out.push(e), 50);
    const t = live.turn('lead:p');
    t.page({ title: 'Tides', url: 'u' });
    t.page({ title: 'Tides', url: 'u' });
    expect(out).toHaveLength(1);
    expect(live.now()).toEqual(out);
    t.end();
    expect(out.at(-1)).toMatchObject({ page: null });
    expect(live.now()).toEqual([]);
  });

  it('waits for its message after the page is written, and never touches the words', () => {
    vi.useFakeTimers();
    takeLive({ key: 'lead:a', turn: 't', text: 'Here is a plan', replacedBy: 'm1' });
    takeLive({ key: 'lead:a', turn: 't', text: '', page: { title: 'Tides', url: 'u' } });
    expect(liveNow('lead:a')?.text).toBe('Here is a plan');
    expect(makingNow('lead:a')).toMatchObject({ title: 'Tides', url: 'u', written: false });
    takeLive({ key: 'lead:a', turn: 't', text: '', page: null });
    expect(makingNow('lead:a')).toMatchObject({ written: true });
    vi.advanceTimersByTime(6001);
    expect(makingNow('lead:a')).toBeUndefined();
    vi.useRealTimers();
  });

  it('shows another computer’s page by name only', () => {
    takeLive({ key: 'lead:b', turn: 't', text: '', page: { title: 'Tides', url: 'u' } }, 'other');
    expect(makingNow('lead:b')).toBeUndefined();
  });
});
