import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AcpEngine, acpArgs, opencodeTrouble } from '../src/server/acp-engine';
import type { TurnRequest } from '../src/server/engine';
import { endpointKeyEnv, opencodeEnv, opencodeOwnModels, opencodeSetup, priceOf, providerBaseUrl, SessionCosts, shellWrapper, splitCustomModel } from '../src/server/opencode';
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
    expect(s.config).toEqual({ permission: { bash: 'ask', edit: 'ask', webfetch: 'ask' }, providers: { openrouter: { models: { 'moonshotai/kimi-k3': { name: 'moonshotai/kimi-k3' } } } }, small_model: 'openrouter/moonshotai/kimi-k3' });
    expect(JSON.stringify(s.config)).not.toContain('sk-or');
  });

  it('Your own API: one provider per endpoint, keys behind {env:…}, Anthropic URLs under /v1', () => {
    const s = opencodeSetup({ agent: 'custom', model: 'kimi/kimi-k3', endpoints: [kimi, ollama], endpointKeys: { kimi: 'sk-kimi' }, auto: true });
    expect(s.model).toBe('surfers-kimi/kimi-k3');
    expect(s.env).toEqual({ SURFERS_API_KEY_KIMI: 'sk-kimi', SURFERS_API_KEY_OLLAMA: '' });
    const p = (s.config.providers as any)['surfers-kimi'];
    expect(p).toEqual({ name: 'Moonshot (Kimi)', package: '@opencode/ai/providers/anthropic-compatible', settings: { baseURL: 'https://api.moonshot.ai/anthropic/v1', apiKey: '{env:SURFERS_API_KEY_KIMI}' }, models: { 'kimi-k3': { name: 'kimi-k3' } } });
    expect((s.config.providers as any)['surfers-ollama'].package).toBe('@opencode/ai/providers/openai-compatible');
    expect((s.config.providers as any)['surfers-ollama'].settings.baseURL).toBe('http://localhost:11434/v1');
    // Auto mode leaves OpenCode's own permission rules.
    expect(s.config.permission).toBeUndefined();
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
    const env = opencodeEnv({ PATH: '/bin', SHELL: '/bin/zsh', XDG_CONFIG_HOME: '/Users/me/.cfg', OPENCODE_CONFIG: '/Users/me/oc.json', OPENROUTER_API_KEY: 'mine' }, home, { config: { a: 1 }, env: { OPENROUTER_API_KEY: 'app' } }, '/w/shell');
    expect(env).toMatchObject({ XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'), SURFERS_XDG_CONFIG_HOME: '/Users/me/.cfg', SURFERS_XDG_DATA_HOME: '', SHELL: '/w/shell', SURFERS_SHELL: '/bin/zsh', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_CONFIG_CONTENT: '{"a":1}', OPENROUTER_API_KEY: 'app' });
    expect(env.OPENCODE_CONFIG).toBeUndefined();
  });

  it.skipIf(WIN)('the shell gives commands your own folders back, then runs your shell', () => {
    const home = path.join(tmp, 'oc-shell');
    const sh = shellWrapper(home);
    expect(fs.statSync(sh).mode & 0o111).toBeTruthy();
    const out = execFileSync(sh, ['-c', 'echo "cfg=[$XDG_CONFIG_HOME] data=[${XDG_DATA_HOME-unset}] shell=[$SHELL] oc=[${OPENCODE_CONFIG_CONTENT-unset}]"'], {
      env: { PATH: '/usr/bin:/bin', XDG_CONFIG_HOME: '/app/config', XDG_DATA_HOME: '/app/data', SURFERS_XDG_CONFIG_HOME: '/Users/me/.cfg', SURFERS_XDG_DATA_HOME: '', SURFERS_SHELL: '/bin/sh', SHELL: sh, OPENCODE_CONFIG_CONTENT: '{}' },
    }).toString();
    expect(out.trim()).toBe('cfg=[/Users/me/.cfg] data=[unset] shell=[/bin/sh] oc=[unset]');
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

  it('errors in plain words, naming what to check', () => {
    expect(opencodeTrouble('Internal error: Provider request failed with HTTP 402: insufficient credits', 'openrouter')).toMatch(/OpenRouter credit ran out/);
    expect(opencodeTrouble('Provider request failed with HTTP 401', 'custom')).toBe('The endpoint didn’t accept the key. Check it in Settings, AI & Usage.');
    expect(opencodeTrouble('fetch failed ECONNREFUSED 127.0.0.1:11434', 'custom')).toMatch(/Couldn’t reach the endpoint/);
    expect(opencodeTrouble('Internal error: Something odd', 'opencode')).toBe('Something odd');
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
        const s = opencodeSetup({ agent: r.agent as 'openrouter', model: r.model, key: r.agentKey, auto: r.auto, servers: r.servers });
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
      expect(prepared.at(-1)).toEqual({ agent: 'openrouter', model: 'moonshotai/kimi-k3', agentKey: 'sk-or-v1-key', auto: false, servers: [] });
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

  it.skipIf(WIN)('auto mode leaves OpenCode’s own rules; refusals and unknown models come back in plain words', async () => {
    process.env.FAKE_ACP_LOG = path.join(tmp, 'oc-3.json');
    await engine.run(request({ permissionMode: 'auto' }).req);
    expect(JSON.parse(readLog(path.join(tmp, 'oc-3.json')).opencode.OPENCODE_CONFIG_CONTENT).permission).toBeUndefined();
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

  it.skipIf(WIN)('a Code Mode script: each of your MCP tools it calls through the app’s rules, one step per tool', async () => {
    process.env.FAKE_ACP_LOG = path.join(tmp, 'oc-4.json');
    process.env.FAKE_ACP_CODE = 'await tools.surfers.remember({}); await tools.github.create_issue({ title: "x" });';
    try {
      const asked: string[] = [];
      const r = request({ mcpServers: { github: { type: 'http', url: 'http://127.0.0.1:1/mcp', headers: {} } }, canUseTool: async (name) => (asked.push(name), name === 'mcp__github__create_issue' ? { allow: false, message: 'No.' } : { allow: true }) });
      await engine.run(r.req);
      expect(asked).toEqual(['mcp__github__create_issue']); // the app's own remember is never asked about
      expect(JSON.parse(r.texts[0])).toEqual({ code: 'reject' });
      expect(r.steps).toEqual(['Saved a note to memory', 'Used create issue (github)']);
      expect(prepared.at(-1).servers).toEqual(['github']);
      expect(JSON.parse(readLog(path.join(tmp, 'oc-4.json')).opencode.OPENCODE_CONFIG_CONTENT).permission['github_*']).toBe('ask');
    } finally {
      delete process.env.FAKE_ACP_CODE;
    }
  });

  it('says so when OpenCode isn’t installed', async () => {
    const none = new AcpEngine({ agent: 'opencode', find: async () => undefined, dataDir: tmp, prepare: async () => ({ config: {}, env: {}, model: '' }) }, tt);
    expect((await none.run(request().req)).error).toMatch(/OpenCode isn’t installed/);
  });
});

describe('OpenCode’s Code Mode scripts', () => {
  it('reads which MCP tools a script calls, however it names them', async () => {
    const { codeTools } = await import('../src/server/opencode');
    expect(codeTools('const r = await tools.surfers.remember({});\nawait tools["my-server"]["do_it"]({ a: 1 });\nawait tools[\'x\'].y();\nawait tools.surfers.remember();')).toEqual(['mcp__surfers__remember', 'mcp__my-server__do_it', 'mcp__x__y']);
    expect(codeTools('const r = await search({ query: "remember" }); return r;')).toEqual([]);
  });

  it('your MCP servers’ tools ask outside auto mode; the app’s own never do', () => {
    expect(opencodeSetup({ agent: 'opencode', model: 'opencode/x', servers: ['surfers', 'github', 'my server'] }).config.permission).toEqual({ bash: 'ask', edit: 'ask', webfetch: 'ask', 'github_*': 'ask', 'my server_*': 'ask' });
  });
});
