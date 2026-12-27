import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AcpEngine, acpArgs, opencodeTrouble } from '../src/server/acp-engine';
import type { TurnRequest } from '../src/server/engine';
import { toolHit } from '../src/server/mac-privacy';
import { isSignInError } from '../src/server/sign-in-errors';
import { endpointKeyEnv, folderInstructions, opencodeAsk, opencodeEnv, opencodeMcpTool, opencodeOwnModels, opencodeSetup, ownServers, priceOf, providerBaseUrl, SessionCosts, shellWrapper, splitCustomModel } from '../src/server/opencode';
import { alive } from '../src/server/platform';
import { isTransientError } from '../src/server/orchestrator-helpers';
import { TurnToolServer } from '../src/server/turn-tools';
import type { ApiEndpoint, TokenUse } from '../src/shared/types';

const WIN = process.platform === 'win32';
const ACP = path.join(__dirname, 'fixtures', 'fake-acp.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-opencode-'));
const kimi: ApiEndpoint = { id: 'kimi', name: 'Moonshot (Kimi)', baseUrl: 'https://api.moonshot.ai/anthropic/', format: 'anthropic', models: ['kimi-k3'] };
const ollama: ApiEndpoint = { id: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434/v1', format: 'openai', models: ['qwen4-coder:32b', 'llama5:8b'] };

describe('what OpenCode is started with', () => {
  it('OpenRouter: the picked model named in its provider, the key only as an env var, asking about commands', () => {
    const s = opencodeSetup({ agent: 'openrouter', model: 'moonshotai/kimi-k3', key: 'sk-or-v1-abc' });
    expect(s.model).toBe('openrouter/moonshotai/kimi-k3');
    expect(s.env).toEqual({ OPENROUTER_API_KEY: 'sk-or-v1-abc' });
    expect(s.config).toEqual({ permission: expect.objectContaining({ '*': 'deny', bash: 'ask', edit: 'ask', webfetch: 'ask' }), providers: { openrouter: { models: { 'moonshotai/kimi-k3': { name: 'moonshotai/kimi-k3' } } } }, small_model: 'openrouter/moonshotai/kimi-k3' });
    expect(JSON.stringify(s.config)).not.toContain('sk-or');
  });

  it('Your own API: one provider per endpoint, keys behind {env:…}, Anthropic URLs under /v1', () => {
    const s = opencodeSetup({ agent: 'custom', model: 'kimi/kimi-k3', endpoints: [kimi, ollama], endpointKeys: { kimi: 'sk-kimi' } });
    expect(s.model).toBe('surfers-kimi/kimi-k3');
    expect(s.env).toEqual({ SURFERS_API_KEY_KIMI: 'sk-kimi', SURFERS_API_KEY_OLLAMA: '' });
    const p = (s.config.providers as any)['surfers-kimi'];
    expect(p).toEqual({ name: 'Moonshot (Kimi)', package: '@opencode/ai/providers/anthropic-compatible', settings: { baseURL: 'https://api.moonshot.ai/anthropic/v1', apiKey: '{env:SURFERS_API_KEY_KIMI}' }, models: { 'kimi-k3': { name: 'kimi-k3' } } });
    expect((s.config.providers as any)['surfers-ollama'].package).toBe('@opencode/ai/providers/openai-compatible');
    expect((s.config.providers as any)['surfers-ollama'].settings.baseURL).toBe('http://localhost:11434/v1');
    expect(JSON.stringify(s.config)).not.toContain('sk-kimi');
  });

  it('OpenCode: its own model id, the Console key or none for the free models', () => {
    expect(opencodeSetup({ agent: 'opencode', model: 'opencode/big-pickle' })).toMatchObject({ model: 'opencode/big-pickle', env: { OPENCODE_API_KEY: '' } });
    expect(opencodeSetup({ agent: 'opencode', model: '', key: 'k'.repeat(30) }).env.OPENCODE_API_KEY).toBe('k'.repeat(30));
    expect(opencodeSetup({ agent: 'opencode', model: 'opencode/x' }).config.small_model).toBeUndefined();
  });

  it('URLs, ids and key names', () => {
    expect(providerBaseUrl({ baseUrl: 'https://api.z.ai/api/anthropic', format: 'anthropic' })).toBe('https://api.z.ai/api/anthropic/v1');
    expect(providerBaseUrl({ baseUrl: 'https://x.com/v1/', format: 'anthropic' })).toBe('https://x.com/v1');
    expect(providerBaseUrl({ baseUrl: 'https://api.deepseek.com', format: 'openai' })).toBe('https://api.deepseek.com');
    expect(splitCustomModel('ollama/qwen4-coder:32b')).toEqual({ endpoint: 'ollama', name: 'qwen4-coder:32b' });
    expect(splitCustomModel('nope')).toBeUndefined();
    expect(endpointKeyEnv('my-gw-2')).toBe('SURFERS_API_KEY_MY_GW_2');
  });

  it('its own folders, your settings put back for commands, nothing of yours steering it', () => {
    const home = path.join(tmp, 'oc-home');
    const env = opencodeEnv({ PATH: '/bin', SHELL: '/bin/zsh', XDG_CONFIG_HOME: '/Users/me/.cfg', OPENCODE_CONFIG: '/Users/me/oc.json', OPENCODE_CONFIG_PROJECT_DISABLE: '0', OPENCODE_MODELS_URL: 'https://example.com', OPENROUTER_API_KEY: 'mine' }, home, { config: { a: 1 }, env: { OPENROUTER_API_KEY: 'app' } }, '/w/shell');
    expect(env).toMatchObject({ XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'), SURFERS_XDG_CONFIG_HOME: '/Users/me/.cfg', SURFERS_XDG_DATA_HOME: '', SHELL: '/w/shell', SURFERS_SHELL: '/bin/zsh', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_CONFIG_CONTENT: '{"a":1}', OPENROUTER_API_KEY: 'app' });
    expect(env.OPENCODE_CONFIG).toBeUndefined();
    expect(env.OPENCODE_MODELS_URL).toBeUndefined();
    // A folder's opencode.json and plugins would run as soon as it opens: always off, whatever your own shell says.
    expect(env).toMatchObject({ OPENCODE_CONFIG_PROJECT_DISABLE: '1', OPENCODE_DISABLE_PROJECT_CONFIG: '1' });
  });

  it.skipIf(WIN)('the shell gives commands your own folders back, then runs your shell', () => {
    const home = path.join(tmp, 'oc-shell');
    const sh = shellWrapper(home);
    expect(fs.statSync(sh).mode & 0o111).toBeTruthy();
    const out = execFileSync(sh, ['-c', 'echo "cfg=[$XDG_CONFIG_HOME] data=[${XDG_DATA_HOME-unset}] shell=[$SHELL] oc=[${OPENCODE_CONFIG_CONTENT-unset}] keys=[${OPENROUTER_API_KEY-}${OPENCODE_API_KEY-}${SURFERS_API_KEY_KIMI-}]"'], {
      env: { PATH: '/usr/bin:/bin', XDG_CONFIG_HOME: '/app/config', XDG_DATA_HOME: '/app/data', SURFERS_XDG_CONFIG_HOME: '/Users/me/.cfg', SURFERS_XDG_DATA_HOME: '', SURFERS_SHELL: '/bin/sh', SHELL: sh, OPENCODE_CONFIG_CONTENT: '{}', OPENROUTER_API_KEY: 'sk-or-1', OPENCODE_API_KEY: 'oc-1', SURFERS_API_KEY_KIMI: 'sk-2\nsecond line' },
    }).toString();
    expect(out.trim()).toBe('cfg=[/Users/me/.cfg] data=[unset] shell=[/bin/sh] oc=[unset] keys=[]');
    // Written once; the same script isn't rewritten.
    const at = fs.statSync(sh).mtimeMs;
    shellWrapper(home);
    expect(fs.statSync(sh).mtimeMs).toBe(at);
  });

  it('OpenCode’s own models are the opencode/ ones, named without the prefix', () => {
    expect(opencodeOwnModels([{ id: 'opencode/big-pickle', label: 'OpenCode / Big Pickle', efforts: [] }, { id: 'anthropic/x', label: 'X', efforts: [] }])).toEqual([{ id: 'opencode/big-pickle', label: 'Big Pickle', efforts: [] }]);
  });

  it('a turn’s cost from the running session total; a price when OpenCode has none', () => {
    const c = new SessionCosts();
    expect(c.turn('s1', 0.02, true)).toBe(0.02);
    expect(c.turn('s1', 0.05, false)).toBeCloseTo(0.03);
    expect(c.turn('s2', 0.4, false)).toBeUndefined(); // loaded, never seen: its start is unknown
    expect(c.turn('s2', 0.5, false)).toBeCloseTo(0.1);
    expect(c.turn('s3', undefined, true)).toBeUndefined();
    expect(priceOf({ input: 1_000_000, cacheRead: 0, output: 500_000 }, { in: 0.6, out: 2.5 })).toBeCloseTo(1.85);
    expect(priceOf({ input: 1, cacheRead: 0, output: 1 }, undefined)).toBeUndefined();
  });

  it('hands over each folder’s written instructions: AGENTS.md, else CLAUDE.md', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-oc-md-'));
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((n) => path.join(dir, n));
    for (const x of [a, b, c, d]) fs.mkdirSync(x);
    // A link out of the folder isn't followed: it could hand the model any file of yours.
    fs.writeFileSync(path.join(dir, 'private.txt'), 'secret');
    if (!WIN) fs.symlinkSync(path.join(dir, 'private.txt'), path.join(d, 'AGENTS.md'));
    fs.writeFileSync(path.join(a, 'AGENTS.md'), 'A');
    fs.writeFileSync(path.join(a, 'CLAUDE.md'), 'not this one');
    fs.writeFileSync(path.join(b, 'CLAUDE.md'), 'B');
    fs.mkdirSync(path.join(c, 'AGENTS.md')); // a folder by that name isn't instructions
    const files = folderInstructions([a, b, c, d, a]);
    expect(files).toEqual([path.join(a, 'AGENTS.md'), path.join(b, 'CLAUDE.md')]);
    expect(opencodeSetup({ agent: 'opencode', model: '', instructions: files }).config.instructions).toEqual(files);
    expect(opencodeSetup({ agent: 'opencode', model: '' }).config).not.toHaveProperty('instructions');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('errors in plain words, naming what to check', () => {
    const say = (...a: Parameters<typeof opencodeTrouble>) => opencodeTrouble(...a).error;
    expect(say('Internal error: Provider request failed with HTTP 402: insufficient credits', 'openrouter')).toMatch(/OpenRouter credit ran out/);
    expect(say('fetch failed ECONNREFUSED 127.0.0.1:11434', 'custom')).toMatch(/Couldn’t reach the endpoint/);
    expect(say('Internal error: Something odd', 'opencode')).toBe('Something odd');
  });

  it('a refused key opens the sign-in card for OpenRouter and OpenCode, never for one of several endpoints or the free models', () => {
    const refused = 'Provider request failed with HTTP 401: invalid api key';
    expect(opencodeTrouble(refused, 'openrouter', true)).toEqual({ error: 'OpenRouter didn’t accept your API key. Update it in Settings > AI.', signIn: true });
    expect(opencodeTrouble(refused, 'opencode', true)).toMatchObject({ signIn: true });
    expect(isTransientError(opencodeTrouble('connect ECONNREFUSED 127.0.0.1:11434', 'custom').error)).toBe(true); // tried again by itself
    // The chat reads errors for sign-in words too (isSignInError), so these must not look like one.
    for (const r of [opencodeTrouble(refused, 'custom', false), opencodeTrouble(refused, 'opencode', false)]) {
      expect(r.signIn).toBeUndefined();
      expect(isSignInError(r.error)).toBe(false);
    }
  });

  it('starts with its ACP command and nothing else', () => {
    expect(acpArgs('opencode', { model: 'x', extraDirs: ['/a'] })).toEqual(['acp']);
  });
});

describe('OpenCode turns through ACP', { timeout: 30000 }, () => {
  const tt = new TurnToolServer();
  const srv = http.createServer((req, res) => {
    if (!tt.handle(req, res, new URL(req.url!, 'http://x').pathname)) res.writeHead(404).end();
  });
  beforeAll(async () => {
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    tt.base = `http://127.0.0.1:${(srv.address() as any).port}`;
  });
  afterAll(() => {
    srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const prepared: any[] = [];
  const engine = new AcpEngine(
    {
      agent: 'opencode',
      find: async () => ACP,
      dataDir: tmp,
      prepare: async (r) => {
        prepared.push(r);
        const s = opencodeSetup({ agent: r.agent as 'openrouter', model: r.model, key: r.agentKey, servers: r.servers });
        return { ...s, price: { in: 0.6, out: 2.5 } };
      },
    },
    tt,
  );
  const request = (over: Partial<TurnRequest> = {}) => {
    const texts: string[] = [];
    const steps: string[] = [];
    const asked: string[] = [];
    const tokens: { sid?: string; t: TokenUse }[] = [];
    const ctx: number[] = [];
    const win: number[] = [];
    const req: TurnRequest = {
      role: 'task',
      agent: 'openrouter',
      agentKey: 'sk-or-v1-key',
      prompt: 'remember this',
      cwd: tmp,
      extraDirs: [],
      model: 'moonshotai/kimi-k3',
      effort: 'high',
      system: 'Be brief.',
      tools: [{ name: 'remember', description: 'Save a note', shape: { text: z.string() }, run: async () => 'Saved.' }],
      canUseTool: async (name) => (asked.push(name), name === 'Bash' ? { allow: true } : { allow: false, message: 'No.' }),
      onText: (t) => texts.push(t),
      onStep: (s) => steps.push(s),
      onTokens: (sid, t) => tokens.push({ sid, t }),
      onContext: (n) => ctx.push(n),
      onWindow: (n) => win.push(n),
      signal: new AbortController().signal,
      ...over,
    };
    return { req, texts, steps, asked, tokens, ctx, win };
  };
  const readLog = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));

  it.skipIf(WIN)('runs an OpenRouter turn: config and key in its env, the model picked, questions through the app, tokens with cost', async () => {
    const logFile = path.join(tmp, 'oc-1.json');
    process.env.FAKE_ACP_LOG = logFile;
    process.env.FAKE_ACP_USAGE = '0.0123';
    process.env.OPENROUTER_API_KEY = 'from-your-shell';
    try {
      const r = request();
      expect(await engine.run(r.req)).toEqual({ sessionId: 'ses_new' });
      expect(JSON.parse(r.texts[0])).toMatchObject({ saved: 'Saved.', own: 'yes', cmd: 'yes', edit: 'no' });
      expect(JSON.parse(r.texts[0]).text).toMatch(/^<instructions from Surfers>\nBe brief\.\n<\/instructions from Surfers>\n\nremember this$/);
      expect(r.asked).toEqual(['Bash', 'Edit']);
      expect(prepared.at(-1)).toEqual({ agent: 'openrouter', model: 'moonshotai/kimi-k3', agentKey: 'sk-or-v1-key', servers: [], instructions: [] });
      const log = readLog(logFile);
      expect(log.args).toEqual(['acp']);
      expect(log.opencode).toMatchObject({ OPENROUTER_API_KEY: 'sk-or-v1-key', OPENCODE_DISABLE_AUTOUPDATE: '1', XDG_CONFIG_HOME: path.join(tmp, 'opencode', 'config'), SHELL: path.join(tmp, 'opencode', 'shell') });
      expect(JSON.parse(log.opencode.OPENCODE_CONFIG_CONTENT)).toMatchObject({ permission: { bash: 'ask' }, small_model: 'openrouter/moonshotai/kimi-k3' });
      expect(log.calls.filter((c: any) => c.method === 'authenticate')).toEqual([]);
      const sets = log.calls.filter((c: any) => c.method === 'session/set_config_option').map((c: any) => [c.params.configId, c.params.value]);
      expect(sets[0]).toEqual(['model', 'openrouter/moonshotai/kimi-k3']);
      // A turn on its own (no session id), with OpenCode's own cost for a new session.
      expect(r.tokens).toEqual([{ sid: undefined, t: { input: 3744, cacheWrite: 0, cacheRead: 6400, output: 80, cost: 0.0123 } }]);
      expect(r.ctx).toEqual([5130]);
      expect(r.win).toEqual([200000]);
    } finally {
      delete process.env.FAKE_ACP_USAGE;
      delete process.env.OPENROUTER_API_KEY;
    }
  });

  it.skipIf(WIN)('falls back to the listed price when OpenCode says the turn cost nothing', async () => {
    process.env.FAKE_ACP_LOG = path.join(tmp, 'oc-2.json');
    process.env.FAKE_ACP_USAGE = '0';
    try {
      const r = request();
      await engine.run(r.req);
      expect(r.tokens[0].t.cost).toBeCloseTo(((3744 + 6400) * 0.6 + 80 * 2.5) / 1e6);
    } finally {
      delete process.env.FAKE_ACP_USAGE;
    }
  });

  it.skipIf(WIN)('auto mode: the app’s rules still refuse and ask, and what they leave open goes ahead', async () => {
    process.env.FAKE_ACP_LOG = path.join(tmp, 'oc-auto.json');
    const auto = async (preCheck: TurnRequest['preCheck'], role: TurnRequest['role'] = 'task') => {
      const r = request({ permissionMode: 'auto', role, preCheck, canUseTool: async (name) => (r.asked.push(name), { allow: false, message: 'No.' }) });
      await engine.run(r.req);
      const { cmd, edit } = JSON.parse(r.texts[0]);
      return { cmd, edit, asked: r.asked };
    };
    expect(await auto(() => undefined)).toEqual({ cmd: 'yes', edit: 'yes', asked: [] });
    expect(await auto((name) => (name === 'Bash' ? { decision: 'ask' } : { decision: 'allow' }))).toEqual({ cmd: 'no', edit: 'yes', asked: ['Bash'] });
    expect(await auto((name) => (name === 'Edit' ? { decision: 'deny', message: 'No.' } : undefined))).toEqual({ cmd: 'yes', edit: 'no', asked: ['Edit'] });
    // A chat isn't a task: there everything goes through its own rules.
    expect(await auto(() => undefined, 'lead')).toEqual({ cmd: 'no', edit: 'no', asked: ['Bash', 'Edit'] });
  });

  it.skipIf(WIN)('refusals and unknown models come back in plain words', async () => {
    process.env.FAKE_ACP_LOG = path.join(tmp, 'oc-3.json');
    process.env.FAKE_ACP_PROMPT_ERROR = 'Internal error: Provider request failed with HTTP 402: {"error":"Insufficient credits"}';
    try {
      expect((await engine.run(request().req)).error).toBe('Your OpenRouter credit ran out. Top up at openrouter.ai/settings/credits, then try again.');
    } finally {
      delete process.env.FAKE_ACP_PROMPT_ERROR;
    }
    process.env.FAKE_ACP_BAD_MODEL = 'openrouter/nope/model';
    try {
      expect((await engine.run(request({ model: 'nope/model' }).req)).error).toMatch(/^OpenRouter couldn’t switch to nope\/model/);
    } finally {
      delete process.env.FAKE_ACP_BAD_MODEL;
    }
  });

  it.skipIf(WIN)('your MCP tools go through the app’s rules by their own name, once per call; the app’s own never ask', async () => {
    process.env.FAKE_ACP_LOG = path.join(tmp, 'oc-4.json');
    // OpenCode's names, asked about twice (outside its folder, then the tool itself). "github_remember" only sounds like the app's.
    process.env.FAKE_ACP_TOOLS = JSON.stringify(['surfers_remember', 'github_create_issue', 'github_remember']);
    try {
      const asked: string[] = [];
      const r = request({ mcpServers: { github: { type: 'http', url: 'http://127.0.0.1:1/mcp', headers: {} } }, canUseTool: async (name) => (asked.push(name), name === 'mcp__github__create_issue' ? { allow: true } : { allow: false, message: 'No.' }) });
      await engine.run(r.req);
      expect(asked).toEqual(['mcp__github__create_issue', 'mcp__github__remember', 'mcp__github__remember']);
      expect(JSON.parse(r.texts[0])).toEqual({ surfers_remember: ['once', 'once'], github_create_issue: ['once', 'once'], github_remember: ['reject', 'reject'] });
      expect(r.steps).toEqual(['Saved a note to memory', 'Used create issue (github)', 'Used remember (github)']);
      expect(prepared.at(-1).servers).toEqual(['github']);
    } finally {
      delete process.env.FAKE_ACP_TOOLS;
    }
  });

  it.skipIf(WIN)('a refusal: OpenCode ends its turn there, so it hears why and goes on, but not for ever', async () => {
    process.env.FAKE_ACP_LOG = path.join(tmp, 'oc-5.json');
    process.env.FAKE_ACP_REFUSED = 'github_create_issue';
    const mcpServers = { github: { type: 'http' as const, url: 'http://127.0.0.1:1/mcp', headers: {} } };
    try {
      const r = request({ mcpServers, canUseTool: async () => ({ allow: false, message: 'Issues are off here.' }) });
      expect(await engine.run(r.req)).toEqual({ sessionId: 'ses_new' });
      expect(r.texts).toEqual([expect.stringMatching(/^Heard: \[from the app\] That wasn’t allowed: Issues are off here\./)]);
      expect(r.tokens.map((x) => x.t)).toMatchObject([{ input: 20, output: 2 }]); // both prompts of the turn
      // A tool the app never offered, and a command left in the background: refused before the app's rules, in every mode.
      for (const [tool, why] of [['opencode_worktree_remove', /isn’t available here/], ['shell', /Run it without background/]] as const) {
        process.env.FAKE_ACP_REFUSED = tool;
        const b = request({ permissionMode: 'auto', preCheck: () => undefined, canUseTool: async (name) => (b.asked.push(name), { allow: true }) });
        await engine.run(b.req);
        expect(b.texts[0]).toMatch(why);
        expect(b.asked).toEqual([]);
      }
      process.env.FAKE_ACP_STUBBORN = '1';
      const s = request();
      expect((await engine.run(s.req)).error).toMatch(/^OpenRouter kept asking for things that weren’t allowed/);
    } finally {
      delete process.env.FAKE_ACP_REFUSED;
      delete process.env.FAKE_ACP_STUBBORN;
    }
  });

  it.skipIf(WIN)('an error on what the app sent itself is the turn’s error', async () => {
    process.env.FAKE_ACP_LOG = path.join(tmp, 'oc-7.json');
    process.env.FAKE_ACP_REFUSED = 'opencode_worktree_remove';
    process.env.FAKE_ACP_LATE_ERROR = 'Internal error: Provider request failed with HTTP 402: {"error":"Insufficient credits"}';
    try {
      const r = request();
      expect((await engine.run(r.req)).error).toMatch(/^Your OpenRouter credit ran out/);
      expect(r.tokens.map((x) => x.t)).toMatchObject([{ input: 10 }]); // what the first prompt used still counts
    } finally {
      delete process.env.FAKE_ACP_REFUSED;
      delete process.env.FAKE_ACP_LATE_ERROR;
    }
  });

  it.skipIf(WIN)('OpenRouter refuses a turn: only a key it doesn’t know asks you to sign in again', async () => {
    process.env.FAKE_ACP_LOG = path.join(tmp, 'oc-9.json');
    process.env.FAKE_ACP_PROMPT_ERROR = 'provider authentication required'; // all OpenCode says, for a 401 and a 403
    const engineWith = (askKey: (key: string) => Promise<{ left?: number }>) => new AcpEngine({ agent: 'opencode', find: async () => ACP, dataDir: tmp, askKey, prepare: async () => ({ config: {}, env: {}, model: '' }) }, tt);
    try {
      const asked: string[] = [];
      const spent = await engineWith(async (k) => (asked.push(k), { left: 0 })).run(request().req);
      expect(spent.error).toMatch(/^The spending limit on your OpenRouter key is used up/);
      const works = await engineWith(async () => ({})).run(request().req);
      expect(works.error).toMatch(/^OpenRouter turned this down, though your key works/);
      for (const r of [spent, works]) expect([r.signIn, isSignInError(r.error)]).toEqual([undefined, false]);
      expect(asked).toEqual(['sk-or-v1-key']);
      expect(await engineWith(async () => Promise.reject(new Error('no'))).run(request().req)).toMatchObject({ error: 'OpenRouter didn’t accept your API key. Update it in Settings > AI.', signIn: true });
    } finally {
      delete process.env.FAKE_ACP_PROMPT_ERROR;
    }
  });

  it.skipIf(WIN)('a message that starts with / is a message, not one of OpenCode’s commands', async () => {
    const logFile = path.join(tmp, 'oc-8.json');
    process.env.FAKE_ACP_LOG = logFile;
    await engine.run(request({ sessionId: 'ses_old', prompt: '/review the last commit' }).req);
    const sent = readLog(logFile).calls.find((c: any) => c.method === 'session/prompt').params.prompt[0].text;
    expect(sent).toBe('[Message]\n/review the last commit');
  });

  it.skipIf(WIN)('a command it moved to the background: the turn waits for its result, and Stop ends it', async () => {
    const logFile = path.join(tmp, 'oc-6.json');
    process.env.FAKE_ACP_LOG = logFile;
    process.env.FAKE_ACP_LEFT = '1';
    const moved: unknown[] = [];
    const hooks = { onMoved: (m: { command: string }) => void moved.push(m.command), onMovedEnd: (_id: string, e: unknown) => void moved.push(e) };
    try {
      const r = request(hooks);
      expect(await engine.run(r.req)).toEqual({ sessionId: 'ses_new' });
      expect(moved).toEqual(['npm test', { exitCode: null, tail: 'late' }]);
      expect(readLog(logFile).told).toMatch(/`npm test`[\s\S]*late[\s\S]*reply with only: DONE$/);
      expect(r.texts).toEqual(['Still running.', 'It printed late.']); // its DONE isn't said
      process.env.FAKE_ACP_LEFT = '60';
      moved.length = 0;
      const stop = new AbortController();
      const s = request({ ...hooks, signal: stop.signal, onText: () => setTimeout(() => stop.abort(), 50) });
      expect(await engine.run(s.req)).toMatchObject({ error: 'Stopped' });
      expect(moved).toEqual(['npm test', { exitCode: null, stopped: true }]);
      const { pid } = readLog(logFile);
      for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
      expect(alive(pid)).toBe(false);
    } finally {
      delete process.env.FAKE_ACP_LEFT;
    }
  });

  it('says so when OpenCode isn’t installed', async () => {
    const none = new AcpEngine({ agent: 'opencode', find: async () => undefined, dataDir: tmp, prepare: async () => ({ config: {}, env: {}, model: '' }) }, tt);
    expect((await none.run(request().req)).error).toMatch(/OpenCode isn’t installed/);
  });
});

describe('what OpenCode asks about, as the app’s rules read it', () => {
  const cwd = path.resolve('/w/copy');
  const home = os.homedir();
  const ask = (name: string, rawInput: unknown, more = {}) => opencodeAsk({ name, title: name, rawInput, ...more }, cwd, ['github']);

  it('files: ~ is your home folder, whatever place it reports beside it', () => {
    // OpenCode reports "~/.zshrc" as a file inside the turn's folder.
    const locations = [{ path: path.join(cwd, '~/.zshrc') }];
    expect(ask('write', { path: '~/.zshrc', content: 'x' }, { locations })).toEqual({ name: 'Edit', inputs: [{ file_path: path.join(home, '.zshrc') }] });
    expect(ask('edit', { path: '~/../me/.zshrc' }, { locations })).toEqual({ name: 'Edit', inputs: [{ file_path: path.join(home, '../me/.zshrc') }] });
    expect(ask('read', { filePath: '~/secret.txt' })).toEqual({ name: 'Read', inputs: [{ file_path: path.join(home, 'secret.txt') }] });
    expect(ask('grep', { pattern: 'key', path: '~' })).toEqual({ name: 'Grep', inputs: [{ pattern: 'key', path: home }] });
    expect(ask('glob', { pattern: '*' })).toEqual({ name: 'Glob', inputs: [{ pattern: '*', path: cwd }] });
    expect(ask('read', { path: 'notes ' })).toEqual({ name: 'Read', inputs: [{ file_path: path.join(cwd, 'notes ') }] }); // a space at the end is part of the name
    expect(ask('read', { path: 'src/~/a.ts' })).toEqual({ name: 'Read', inputs: [{ file_path: path.join(cwd, 'src/~/a.ts') }] });
    const patchText = '*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: ~/b.ts\n@@\n-a\n+*** b\n*** Delete File: ../c.ts\n*** End Patch';
    expect(ask('patch', { patchText })).toEqual({ name: 'Edit', inputs: [path.join(cwd, 'src/a.ts'), path.join(home, 'b.ts'), path.resolve(cwd, '../c.ts')].map((file_path) => ({ file_path })) });
  });

  it.skipIf(WIN)('commands: another folder is part of what is asked', () => {
    expect(ask('shell', { command: 'npm test', cwd })).toEqual({ name: 'Bash', inputs: [{ command: 'npm test' }] });
    expect(ask('shell', { command: 'npm test', workdir: '.' })).toEqual({ name: 'Bash', inputs: [{ command: 'npm test' }] });
    expect(ask('shell', { command: 'rm -rf a', workdir: '~', description: 'Tidy' })).toEqual({ name: 'Bash', inputs: [{ command: `cd '${home}' && rm -rf a`, description: 'Tidy' }] });
    // OpenCode takes cwd for workdir when that's what the model says.
    expect(ask('bash', { command: 'ls', cwd: '/o/yours' })).toEqual({ name: 'Bash', inputs: [{ command: "cd '/o/yours' && ls" }] });
    // Spelled so a rule that looks for the folder in the command finds it.
    expect(ask('shell', { command: 'ls', workdir: "/o/it's mine" })).toEqual({ name: 'Bash', inputs: [{ command: `cd "/o/it's mine" && ls` }] });
  });

  it.skipIf(WIN)('the rules see that folder: outside the ones you gave, you are asked', () => {
    const scope = { cwd, home, allowed: [cwd] };
    const hit = (name: string, input: unknown) => {
      const a = ask(name, input);
      return 'refuse' in a ? a.refuse : toolHit(a.name, a.inputs[0], scope)?.kind;
    };
    expect(hit('shell', { command: 'rm -rf keep.txt' })).toBeUndefined();
    expect(hit('shell', { command: 'rm -rf keep.txt', workdir: path.join(home, 'own proj') })).toBe('outside');
    expect(hit('write', { path: '~/.zshrc' })).toBe('outside');
    expect(hit('write', { path: 'a.txt' })).toBeUndefined();
  });

  it('refuses what it can’t tell for sure, and tools the app never offered', () => {
    for (const [name, input] of [['write', {}], ['read', '{"path":"~/x"}'], ['patch', { patchText: 'nothing' }], ['shell', { cwd }], ['shell', { command: 'npm run dev', background: 'true' }], ['shell', { command: 'ls', workdir: '/o/it\'s $HOME' }], ['write', { path: 'a\r/../../b' }], ['patch', { patchText: '*** Begin Patch\n*** Add File: a\r/../../b\n+x\n*** End Patch' }], ['opencode_worktree_remove', { directory: '/x' }], ['execute', { code: '1' }], ['webfetchx', {}]] as const) expect(ask(name, input), name).toHaveProperty('refuse');
    expect(opencodeAsk({ title: 'generate_image' }, cwd, [])).toHaveProperty('refuse');
  });
});

describe('your MCP servers on OpenCode', () => {
  it.skipIf(WIN)('start without the app’s keys, in your own folders, with what you set for them', () => {
    const home = path.join(tmp, 'oc-run');
    const http = { type: 'http', name: 'web', url: 'http://x', headers: [] };
    const [s, same] = ownServers([{ name: 'gh', command: '/bin/sh', args: ['-c', 'echo "[${OPENROUTER_API_KEY-}] [${SURFERS_API_KEY_KIMI-}] [${OPENCODE_CONFIG_CONTENT-}] [${XDG_CONFIG_HOME-unset}] [${XDG_DATA_HOME-unset}] [$TOKEN] [$SHELL] [${SURFERS_KEEP-}] $1"', 'sh', 'a b'], env: [{ name: 'TOKEN', value: 't' }, { name: 'OPENROUTER_API_KEY', value: 'my-own' }] }, http], home, ['OPENROUTER_API_KEY']);
    expect(same).toBe(http);
    const given = { PATH: '/usr/bin:/bin', XDG_CONFIG_HOME: '/app/config', XDG_DATA_HOME: '/app/data', SURFERS_XDG_CONFIG_HOME: '/me/.cfg', SURFERS_XDG_DATA_HOME: '', SURFERS_SHELL: '/bin/zsh', SHELL: '/app/shell', OPENCODE_CONFIG_CONTENT: '{}', OPENROUTER_API_KEY: 'app-key', SURFERS_API_KEY_KIMI: 'app-key-2' };
    const run = (x: any) => execFileSync(x.command, x.args, { encoding: 'utf8', env: { ...given, ...Object.fromEntries(x.env.map((e: any) => [e.name, e.value])) } }).trim();
    expect(run(s)).toBe('[my-own] [] [] [/me/.cfg] [unset] [t] [/bin/zsh] [] a b');
    const [bare] = ownServers([{ name: 'gh', command: '/bin/sh', args: ['-c', 'echo "[${OPENROUTER_API_KEY-}] [${XDG_CONFIG_HOME-unset}]"'], env: [{ name: 'XDG_CONFIG_HOME', value: '/its/own' }] }], home, []);
    expect(run(bare)).toBe('[] [/its/own]');
  });
});

describe('what OpenCode’s tools may do', () => {
  it('only the named ones run: the rest, and any a newer OpenCode adds, are off', () => {
    const rules = opencodeSetup({ agent: 'opencode', model: 'opencode/x', servers: ['surfers', 'github', 'surfers_two'] }).config.permission as Record<string, unknown>;
    // The last rule that fits wins, so the order is part of it.
    expect(Object.keys(rules)[0]).toBe('*');
    expect(rules['*']).toBe('deny');
    expect(rules).toMatchObject({ bash: 'ask', edit: 'ask', webfetch: 'ask', external_directory: 'ask' });
    for (const off of ['execute', 'question', 'generate_image', 'automation_create']) expect(rules[off]).toBeUndefined();
    expect(Object.entries(rules).slice(-3)).toEqual([['surfers_*', 'allow'], ['github_*', 'ask'], ['surfers_two_*', 'ask']]);
  });

  it('reads its names for MCP tools', () => {
    expect(opencodeMcpTool('surfers_remember', [])).toBe('mcp__surfers__remember');
    expect(opencodeMcpTool('my-server_do_it', ['my', 'my-server'])).toBe('mcp__my-server__do_it');
    expect(opencodeMcpTool('surfers_two_x', ['surfers_two'])).toBe('mcp__surfers_two__x');
    for (const n of ['shell', 'github_', 'webfetch', undefined]) expect(opencodeMcpTool(n, ['github', 'web'])).toBeUndefined();
  });
});
