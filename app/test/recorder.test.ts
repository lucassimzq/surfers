import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Recorder, hideSecrets } from '../src/server/recorder';
import { parseReply, viewCalls } from '../src/shared/recording';

const KEY = 'sk-ant-test-key-1234567890';
const SSE = [
  'event: message_start',
  'data: {"type":"message_start","message":{"usage":{"input_tokens":2,"cache_creation_input_tokens":11599,"cache_read_input_tokens":0,"output_tokens":1}}}',
  '',
  'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Look at "}}',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"the file."}}',
  'data: {"type":"content_block_stop","index":0}',
  'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"t1","name":"Read","input":{}}}',
  'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"file_path\\": "}}',
  'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"/a.ts\\"}"}}',
  'data: {"type":"content_block_stop","index":1}',
  'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":96}}',
  'data: {"type":"message_stop"}',
  '',
].join('\n');

let dir: string;
let upstream: http.Server;
let upstreamUrl: string;
let seen: { headers: http.IncomingHttpHeaders; body: string }[];

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-rec-'));
  process.env.SURFERS_DEV_TOOLS = '1';
  seen = [];
  // A stand-in for the Claude API.
  upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    seen.push({ headers: req.headers, body });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_1' });
    res.end(SSE);
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
});

afterEach(() => {
  delete process.env.SURFERS_DEV_TOOLS;
  upstream.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Recorder', () => {
  it('is off in builds without developer mode', async () => {
    process.env.SURFERS_DEV_TOOLS = '0';
    const r = new Recorder(dir, upstreamUrl);
    expect(r.built).toBe(false);
    await r.update({ recording: true });
    expect(r.recording).toBe(false);
    expect(await r.begin('p1', [])).toBeNull();
    r.close();
  });

  it('records nothing until turned on, and turns itself off after 24 hours', async () => {
    const r = new Recorder(dir, upstreamUrl);
    expect(await r.begin('p1', [])).toBeNull();
    const v = await r.update({ recording: true });
    expect(v.recording).toBe(true);
    expect(v.until! - Date.now()).toBeGreaterThan(23.9 * 3600_000);
    expect(v.until! - Date.now()).toBeLessThanOrEqual(24 * 3600_000);
    // Settings survive a restart.
    r.close();
    const again = new Recorder(dir, upstreamUrl);
    expect(again.recording).toBe(true);
    again.close();
  });

  it('passes calls through unchanged and records them without the key or saved secrets', async () => {
    const r = new Recorder(dir, upstreamUrl);
    await r.update({ recording: true });
    const rec = (await r.begin('p1', [{ value: KEY, label: 'Claude API key' }, { value: 'ghp_secret_token_value', label: 'GitHub sign-in' }]))!;
    const body = JSON.stringify({ model: 'claude-opus-5-5', system: [{ type: 'text', text: 'Be brief. Token: ghp_secret_token_value' }], tools: [{ name: 'Read', input_schema: {} }], messages: [{ role: 'user', content: 'hi' }] });
    const res = await fetch(rec.baseUrl + '/v1/messages?beta=true', { method: 'POST', headers: { 'x-api-key': KEY, 'content-type': 'application/json' }, body });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SSE);
    // The real request still carries the key and the exact body.
    expect(seen[0].headers['x-api-key']).toBe(KEY);
    expect(seen[0].body).toBe(body);

    const calls = await r.read('p1', rec.id);
    expect(calls).toHaveLength(1);
    const saved = JSON.stringify(calls);
    expect(saved).not.toContain(KEY);
    expect(saved).not.toContain('ghp_secret_token_value');
    expect(calls[0].reqHeaders['x-api-key']).toBe('[hidden]');
    expect(calls[0].reqBody).toContain('[hidden: GitHub sign-in]');
    expect(calls[0].path).toBe('/v1/messages?beta=true');
    expect(calls[0].resHeaders['request-id']).toBe('req_1');
    // Files only you can read.
    const file = path.join(dir, 'recordings', 'p1', rec.id + '.jsonl');
    // Windows has no such file modes; there the data folder is in your own profile.
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    rec.stop();
    r.close();
  });

  it('refuses unknown recordings on the relay', async () => {
    const r = new Recorder(dir, upstreamUrl);
    await r.update({ recording: true });
    const rec = (await r.begin('p1', []))!;
    const bad = rec.baseUrl.replace(/rec_[0-9a-f]+/, 'rec_00');
    expect((await fetch(bad + '/v1/messages', { method: 'POST', body: '{}' })).status).toBe(404);
    expect(seen).toHaveLength(0);
    r.close();
  });

  it('deletes old recordings, a project’s recordings, and all of them', async () => {
    const r = new Recorder(dir, upstreamUrl);
    await r.update({ recording: true, keepDays: 1 });
    const folder = path.join(dir, 'recordings', 'p1');
    fs.mkdirSync(folder, { recursive: true });
    const old = path.join(folder, 'rec_aa.jsonl');
    fs.writeFileSync(old, '{}\n');
    const then = new Date(Date.now() - 2 * 24 * 3600_000);
    fs.utimesSync(old, then, then);
    fs.writeFileSync(path.join(folder, 'rec_bb.jsonl'), '{}\n');
    fs.mkdirSync(path.join(dir, 'recordings', 'p2'));
    fs.writeFileSync(path.join(dir, 'recordings', 'p2', 'rec_cc.jsonl'), '{}\n');
    await r.sweep();
    expect(fs.existsSync(old)).toBe(false);
    expect((await r.view()).runs).toBe(2);
    await r.dropProject('p2');
    expect((await r.view()).runs).toBe(1);
    expect((await r.dropAll()).runs).toBe(0);
    r.close();
  });
});

describe('hideSecrets', () => {
  it('replaces longer secrets first and leaves short values alone', () => {
    const out = hideSecrets('a=abcdefgh-long b=abcdefgh x=1234', [
      { value: 'abcdefgh', label: 'short' },
      { value: 'abcdefgh-long', label: 'long' },
      { value: '1234', label: 'tiny' },
    ]);
    expect(out).toBe('a=[hidden: long] b=[hidden: short] x=1234');
  });
});

describe('viewCalls', () => {
  it('rebuilds a streamed reply with usage', () => {
    const r = parseReply(SSE);
    expect(r.stop).toBe('tool_use');
    expect(r.usage).toEqual({ input: 2, cacheWrite: 11599, cacheRead: 0, output: 96 });
    expect(r.content[0]).toMatchObject({ type: 'thinking', thinking: 'Look at the file.' });
    expect(r.content[1]).toMatchObject({ type: 'tool_use', name: 'Read', input: { file_path: '/a.ts' } });
  });

  it('names main turns and side calls, and marks what the chat hid', () => {
    const call = (body: object, res: string) => ({ at: 1, ms: 5, method: 'POST', path: '/v1/messages?beta=true', status: 200, reqHeaders: {}, reqBody: JSON.stringify(body), resHeaders: {}, resBody: res });
    const views = viewCalls([
      call({ model: 'claude-haiku-5-5', system: [{ type: 'text', text: 'Generate a short title for this session' }], tools: [], messages: [{ role: 'user', content: 'hi' }] }, JSON.stringify({ content: [{ type: 'text', text: '{"title":"Hi"}' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 3 } })),
      call(
        {
          model: 'claude-opus-5-5',
          system: [{ type: 'text', text: 'preset' }, { type: 'text', text: 'app', cache_control: { type: 'ephemeral' } }],
          tools: [{ name: 'Read', input_schema: {} }],
          messages: [{ role: 'user', content: [{ type: 'text', text: '<system-reminder>date</system-reminder>' }, { type: 'text', text: 'Fix it' }] }, { role: 'system', content: [{ type: 'text', text: 'env' }] }],
        },
        SSE,
      ),
      { ...call({}, ''), path: '/v1/messages/count_tokens' },
    ]);
    expect(views.map((v) => [v.name, v.side])).toEqual([
      ['Name the session', true],
      ['Call 1', false],
    ]);
    const t = views[1];
    expect(t.system.map((p) => p.meta)).toEqual(['6 characters', '3 characters · cached']);
    expect(t.messages.map((p) => p.hidden)).toEqual([true, false, true]);
    expect(t.reply.map((p) => [p.title, p.hidden])).toEqual([
      ['Claude · thinking', false],
      ['Claude · tool call · Read', true],
    ]);
    expect(views[0].reply[0].hidden).toBe(true);
  });
});
