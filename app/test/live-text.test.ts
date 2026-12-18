// Replies word by word (M06): the passing "live" events, never stored, throttled, ending in the saved message.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The fake engine writes word by word here too (it sends whole replies under vitest otherwise).
vi.hoisted(() => {
  process.env.SURFERS_FAKE_STREAM_MS = '5';
});
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LiveTexts } from '../src/server/live-text';
import { FakeEngine, forwardMessage, type TurnRequest } from '../src/server/engine';
import { startApp } from '../src/server/main';
import { FileSecrets } from '../src/server/secrets';
import type { LiveText } from '../src/shared/types';
import { liveNow, splitMarkdownBlocks, takeLive, tidyPartial } from '../src/ui/live-text';
import type { Engine, TurnRequest as Req } from '../src/server/engine';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('LiveTexts', () => {
  it('sends the first words at once, then at most one event per interval, the newest text last', async () => {
    const out: LiveText[] = [];
    const live = new LiveTexts((e) => out.push(e), 50);
    const t = live.turn('lead:p');
    for (let i = 0; i < 20; i++) {
      t.delta('w' + i + ' ');
      await sleep(5);
    }
    await sleep(80);
    expect(out[0].text).toBe('w0 ');
    // About 100 ms of words at one event per 50 ms: a handful, not twenty.
    // Windows timers tick every 15 ms or so, so the same twenty short sleeps take about three times as long there.
    expect(out.length).toBeLessThanOrEqual(process.platform === 'win32' ? 12 : 5);
    expect(out.at(-1)!.text).toBe(Array.from({ length: 20 }, (_, i) => 'w' + i + ' ').join(''));
    expect(live.now().map((e) => e.text)).toEqual([out.at(-1)!.text]);
  });

  it('names the saved message, keeps it through the turn end, and has nothing left to tell a new window', () => {
    const out: LiveText[] = [];
    const live = new LiveTexts((e) => out.push(e), 50);
    const t = live.turn('task:t');
    t.delta('Hello');
    t.delta(' there');
    t.saved('m1', 'Hello there.');
    expect(out.at(-1)).toMatchObject({ key: 'task:t', text: 'Hello there.', replacedBy: 'm1' });
    t.end();
    expect(out.at(-1)).toMatchObject({ replacedBy: 'm1', end: true });
    expect(live.now()).toEqual([]);
    // Later calls of an ended turn send nothing.
    const n = out.length;
    t.delta('late');
    expect(out.length).toBe(n);
  });

  it('clears on a tool call and on a turn that stops mid-block, without the words', () => {
    const out: LiveText[] = [];
    const live = new LiveTexts((e) => out.push(e), 50);
    const t = live.turn('lead:p');
    t.delta('Let me look');
    t.clear();
    expect(out.at(-1)).toMatchObject({ clear: true, text: '' });
    t.delta('Half a rep');
    t.end();
    expect(out.at(-1)).toMatchObject({ end: true, text: '' });
    expect(out.at(-1)!.replacedBy).toBeUndefined();
  });

  it('lets one turn write in a chat at a time: a second turn on the same key writes nothing', () => {
    const out: LiveText[] = [];
    const live = new LiveTexts((e) => out.push(e), 50);
    const a = live.turn('lead:p');
    const b = live.turn('lead:p');
    a.delta('mine');
    b.delta('theirs');
    b.end();
    expect(out.map((e) => e.text)).toEqual(['mine']);
    expect(live.now().map((e) => e.text)).toEqual(['mine']);
    a.end();
    // Free again once the first ended.
    const c = live.turn('lead:p');
    c.delta('next');
    expect(live.now().map((e) => e.text)).toEqual(['next']);
  });

  it('keeps two chats apart', () => {
    const out: LiveText[] = [];
    const live = new LiveTexts((e) => out.push(e), 50);
    const a = live.turn('lead:a');
    const b = live.turn('lead:b');
    a.delta('one');
    b.delta('two');
    expect(live.now().map((e) => [e.key, e.text])).toEqual([['lead:a', 'one'], ['lead:b', 'two']]);
    a.end();
    expect(live.now().map((e) => e.key)).toEqual(['lead:b']);
  });
});

describe('forwardMessage with partial messages', () => {
  const req = () => {
    const got = { deltas: [] as string[], texts: [] as string[], thinking: [] as string[] };
    const r = { onText: (t: string) => got.texts.push(t), onTextDelta: (t: string) => got.deltas.push(t), onThinking: (t: string) => got.thinking.push(t), onStep: () => {} } as unknown as TurnRequest;
    return { r, got };
  };
  const ev = (event: unknown, parent: string | null = null) => ({ type: 'stream_event', event, parent_tool_use_id: parent });

  it('passes text deltas of the main conversation only, never thinking or tool input', () => {
    const { r, got } = req();
    forwardMessage(ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'secret plan' } }), r);
    forwardMessage(ev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hel' } }), r);
    forwardMessage(ev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'lo' } }), r);
    forwardMessage(ev({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"a":' } }), r);
    forwardMessage(ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'helper words' } }, 'tool_1'), r);
    expect(got.deltas).toEqual(['Hel', 'lo']);
    expect(got.texts).toEqual([]);
    expect(got.thinking).toEqual([]);
    // The whole block still comes as the assistant message.
    forwardMessage({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'secret plan' }, { type: 'text', text: 'Hello' }] }, parent_tool_use_id: null }, r);
    expect(got.texts).toEqual(['Hello']);
    expect(got.thinking).toEqual(['secret plan']);
  });
});

describe('live replies on the server', () => {
  let tmp: string;
  let data: string;
  let app: Awaited<ReturnType<typeof startApp>>;
  const api = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return r.json();
  };
  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-live-'));
    data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok' });
  });
  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** Reads the window's event stream into `lines` until stopped. */
  const listen = () => {
    const lines: string[] = [];
    const ac = new AbortController();
    void (async () => {
      const r = await fetch(`http://127.0.0.1:${app.port}/api/events?t=tok`, { signal: ac.signal });
      const dec = new TextDecoder();
      let buf = '';
      try {
        for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
          buf += dec.decode(chunk);
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            lines.push(buf.slice(0, i).replace(/^data: /, ''));
            buf = buf.slice(i + 2);
          }
        }
      } catch {
        // stopped
      }
    })();
    return { lines, stop: () => ac.abort(), live: () => lines.filter((l) => l.startsWith('live ')).map((l) => JSON.parse(l.slice(5)) as LiveText) };
  };

  it('streams a reply as passing events, saves nothing until the block ends, then names the saved message', async () => {
    const p = await api('POST', '/api/projects', { name: 'Live', kind: 'bot', folders: [] });
    const es = listen();
    await sleep(100);
    const cursor = (await api('GET', '/api/state/window')).cursor;
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Write a long answer please' });
    // Mid-reply: words have arrived, nothing of them is in the state, the state file or the window's small changes.
    for (let i = 0; i < 100 && es.live().filter((e) => !e.replacedBy).length < 5; i++) await sleep(50);
    const mid = es.live().filter((e) => !e.replacedBy && !e.clear && !e.end);
    expect(mid.length).toBeGreaterThanOrEqual(5);
    const partial = mid.at(-1)!.text;
    expect(partial.length).toBeGreaterThan(20);
    expect(mid.every((e) => e.key === 'lead:' + p.id)).toBe(true);
    const state = await api('GET', '/api/state');
    expect(JSON.stringify(state)).not.toContain(partial);
    expect(state.messages.filter((m: { projectId: string; role: string }) => m.projectId === p.id && m.role === 'assistant')).toEqual([]);
    const delta = await api('GET', `/api/state/window?since=${encodeURIComponent(cursor)}`);
    expect(JSON.stringify(delta)).not.toContain(partial);
    // Thinking is never the reply.
    expect(es.live().some((e) => e.text.includes('thinks for a moment'))).toBe(false);
    // The end: one saved message with the whole text, which the last word event names.
    for (let i = 0; i < 200 && !es.live().some((e) => e.replacedBy); i++) await sleep(50);
    const saved = es.live().find((e) => e.replacedBy)!;
    expect(saved).toBeTruthy();
    for (let i = 0; i < 100 && (await api('GET', '/api/state')).projects.find((x: { id: string }) => x.id === p.id).leadBusy; i++) await sleep(50);
    const after = await api('GET', '/api/state');
    const replies = after.messages.filter((m: { projectId: string; role: string }) => m.projectId === p.id && m.role === 'assistant');
    expect(replies.map((m: { id: string }) => m.id)).toEqual([saved.replacedBy]);
    expect(replies[0].text).toBe(saved.text);
    expect(saved.text.startsWith(partial.trimEnd())).toBe(true);
    es.stop();
  }, 30_000);

  it('a stopped reply leaves no message and clears the bubble; a window opened mid-reply gets the words so far', async () => {
    const p = await api('POST', '/api/projects', { name: 'Stop', kind: 'bot', folders: [] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'A long answer, slowly' });
    // Open a window once words are being written: it hears the text so far at once.
    for (let i = 0; i < 100 && !app.orch.live.now().length; i++) await sleep(50);
    await sleep(300);
    const es = listen();
    for (let i = 0; i < 40 && !es.live().length; i++) await sleep(25);
    expect(es.live()[0]?.text.length).toBeGreaterThan(10);
    await api('POST', `/api/projects/${p.id}/stop`);
    for (let i = 0; i < 100 && !es.live().some((e) => e.end); i++) await sleep(50);
    const end = es.live().find((e) => e.end)!;
    expect(end).toMatchObject({ key: 'lead:' + p.id, text: '' });
    expect(end.replacedBy).toBeUndefined();
    await sleep(300);
    const after = await api('GET', '/api/state');
    expect(after.messages.filter((m: { projectId: string; role: string }) => m.projectId === p.id && m.role === 'assistant')).toEqual([]);
    expect(app.orch.live.now()).toEqual([]);
    es.stop();
  }, 30_000);
});

describe('live text, more turns', () => {
  let tmp: string;
  let app: Awaited<ReturnType<typeof startApp>>;
  const api = async (method: string, p: string, body?: unknown) => (await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
  const start = async (engine: Engine) => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-live2-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok' });
  };
  afterEach(async () => {
    await app?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const events = () => {
    const out: LiveText[] = [];
    app.orch.onLive = (e) => out.push(e);
    return out;
  };

  it("a crew member's private answer to another (ask_crew) writes nothing live into its own chat", async () => {
    await start(new FakeEngine());
    const ana = await api('POST', '/api/projects', { name: 'Ana', kind: 'bot', folders: [] });
    const ben = await api('POST', '/api/projects', { name: 'Ben', kind: 'bot', folders: [] });
    const out = events();
    await api('POST', `/api/projects/${ana.id}/messages`, { text: '@Ben what do you know about the launch plan?' });
    for (let i = 0; i < 200 && !(await api('GET', '/api/state')).messages.some((m: { projectId: string; text: string }) => m.projectId === ana.id && m.text.startsWith('From Ben')); i++) await sleep(50);
    expect((await api('GET', '/api/state')).messages.some((m: { projectId: string; text: string }) => m.projectId === ana.id && m.text.startsWith('From Ben'))).toBe(true);
    expect(out.filter((e) => e.key === 'lead:' + ben.id)).toEqual([]);
    expect(out.some((e) => e.key === 'lead:' + ana.id)).toBe(true);
  }, 30_000);

  it('a request the engine retries clears the words written so far', async () => {
    const engine: Engine = {
      kind: 'fake',
      async run(req: Req) {
        req.onTextDelta?.('Half an answer that ');
        await sleep(150);
        req.onRetry?.({ attempt: 1, max: 3, reason: 'overloaded' });
        await sleep(50);
        req.onTextDelta?.('The whole answer.');
        await sleep(150);
        req.onText('The whole answer.');
        return { sessionId: 's1' };
      },
    };
    await start(engine);
    const p = await api('POST', '/api/projects', { name: 'Cy', kind: 'bot', folders: [] });
    const out = events();
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'hello' });
    for (let i = 0; i < 100 && !out.some((e) => e.end); i++) await sleep(50);
    const mine = out.filter((e) => e.key === 'lead:' + p.id);
    const retryAt = mine.findIndex((e) => e.clear);
    expect(retryAt).toBeGreaterThan(0);
    expect(mine[retryAt - 1].text).toBe('Half an answer that ');
    expect(mine.slice(retryAt + 1).every((e) => !e.text.includes('Half'))).toBe(true);
  }, 30_000);
});

describe('the live bubble in the window', () => {
  it('goes by itself when nothing more is heard, so no bubble stays when nothing is written', () => {
    vi.useFakeTimers();
    try {
      takeLive({ key: 'lead:ghost', turn: 't1', text: 'Words that were being written' });
      expect(liveNow('lead:ghost')?.text).toBe('Words that were being written');
      vi.advanceTimersByTime(10_000);
      takeLive({ key: 'lead:ghost', turn: 't1', text: 'Words that were being written, more' });
      vi.advanceTimersByTime(10_000);
      expect(liveNow('lead:ghost')).toBeTruthy();
      vi.advanceTimersByTime(6_000);
      expect(liveNow('lead:ghost')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('half-written Markdown', () => {
  it('leaves an open code fence open and closes an open bold or inline code mark', () => {
    expect(tidyPartial('Here:\n\n```ts\nconst a = 1')).toBe('Here:\n\n```ts\nconst a = 1');
    expect(tidyPartial('This is **impor')).toBe('This is **impor**');
    expect(tidyPartial('Run `npm te')).toBe('Run `npm te`');
    expect(tidyPartial('```\nx\n```\nthen **b')).toBe('```\nx\n```\nthen **b**');
    expect(tidyPartial('All **done**.')).toBe('All **done**.');
  });

  it('freezes completed reply bubble chunks during streaming without breaking open code fences', () => {
    // Short single-bubble reply: nothing frozen.
    expect(splitMarkdownBlocks('First paragraph.\n\nSecond paragraph.')).toEqual({
      frozen: [],
      tail: 'First paragraph.\n\nSecond paragraph.',
    });

    // A heading starts a new bubble, freezing the previous chunk.
    const withHeading = 'Intro text.\n\n## Details\n\nStreaming now...';
    expect(splitMarkdownBlocks(withHeading)).toEqual({
      frozen: ['Intro text.'],
      tail: '## Details\n\nStreaming now...',
    });

    // Blank lines inside an open code fence must stay together in tail.
    const openFence = 'Intro text.\n\n```ts\nconst a = 1;\n\nconst b = 2;';
    expect(splitMarkdownBlocks(openFence)).toEqual({
      frozen: [],
      tail: openFence,
    });

    // A wide/long code fence gets its own bubble, freezing the intro and itself once followed by more text.
    const wideCode = '```ts\n' + 'const veryLongLineOfCode = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n' + '```';
    const afterWide = `Intro.\n\n${wideCode}\n\nNext paragraph streaming`;
    expect(splitMarkdownBlocks(afterWide)).toEqual({
      frozen: ['Intro.', wideCode],
      tail: 'Next paragraph streaming',
    });

    // A table gets its own chunk, freezing earlier text.
    const table = '| A | B |\n| --- | --- |\n| 1 | 2 |';
    expect(splitMarkdownBlocks(`Summary.\n\n${table}\n\nAfter table`)).toEqual({
      frozen: ['Summary.', table],
      tail: 'After table',
    });

    // 3+ blocks totaling >= 700 chars freeze before the next paragraph (mirrors replyBubbles).
    const p1 = 'a'.repeat(260);
    const p2 = 'b'.repeat(260);
    const p3 = 'c'.repeat(260);
    expect(splitMarkdownBlocks(`${p1}\n\n${p2}\n\n${p3}\n\nStreaming para 4`)).toEqual({
      frozen: [`${p1}\n\n${p2}\n\n${p3}`],
      tail: 'Streaming para 4',
    });

    // Callouts and choice blocks stand alone.
    const warn = '> [!WARNING] Careful\n> Watch this.';
    expect(splitMarkdownBlocks(`Intro.\n\n${warn}\n\nClosing`)).toEqual({
      frozen: ['Intro.', warn],
      tail: 'Closing',
    });
  });
});
