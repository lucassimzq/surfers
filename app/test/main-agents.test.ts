import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { z } from 'zod';
import { CodexEngine, codexConfig, codexModels, prettyGpt, stepOf, toml } from '../src/server/codex-engine';
import { AcpEngine, acpArgs, acpModels, acpStep, permissionFor, prettyModel } from '../src/server/acp-engine';
import { AgentRouter, type Engine, type TurnRequest } from '../src/server/engine';
import { TurnToolServer } from '../src/server/turn-tools';
import { pickEffort, pickModel, type AgentModel } from '../src/shared/types';
import { FAKE_MODELS, grokAuthForget, grokPlanSignedIn, grokVersion, isLegacyGrokVersion } from '../src/server/agents';
import { MAC } from '../src/server/platform';
import { Orchestrator } from '../src/server/orchestrator';
import { Store } from '../src/server/store';
import { FileSecrets } from '../src/server/secrets';

// Skipped on Windows for now: expects Mac paths.
const WIN = process.platform === 'win32';

const CODEX = path.join(__dirname, 'fixtures', 'fake-codex.mjs');
const ACP = path.join(__dirname, 'fixtures', 'fake-acp.mjs');

function request(over: Partial<TurnRequest> = {}) {
  const texts: string[] = [];
  const thoughts: string[] = [];
  const steps: string[] = [];
  const asked: { name: string; input: any }[] = [];
  const saved: string[] = [];
  const req: TurnRequest = {
    role: 'task',
    prompt: 'hello',
    cwd: __dirname,
    extraDirs: [],
    writeRoots: ['/work/copy'],
    model: 'gpt-6.2-sol',
    effort: 'high',
    system: 'Be brief.',
    tools: [{ name: 'remember', description: 'Save a note', shape: { text: z.string() }, run: async (a) => (saved.push(a.text), 'Saved.') }],
    // Commands are allowed, edits outside the copy are not: the same answers the app's rules give.
    canUseTool: async (name, input) => (asked.push({ name, input }), name === 'Bash' ? { allow: true } : { allow: false, message: 'No.' }),
    onText: (t) => texts.push(t),
    onThinking: (t) => thoughts.push(t),
    onStep: (s) => steps.push(s),
    signal: new AbortController().signal,
    ...over,
  };
  return { req, texts, thoughts, steps, asked, saved };
}

const tt = new TurnToolServer();
const srv = http.createServer((req, res) => {
  if (!tt.handle(req, res, new URL(req.url!, 'http://x').pathname)) res.writeHead(404).end();
});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-agents-'));
beforeAll(async () => {
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  tt.base = `http://127.0.0.1:${(srv.address() as any).port}`;
});
afterAll(() => {
  srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
const readLog = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));

describe('picking models and efforts', () => {
  it('keeps a model the agent offers and falls back to its default', () => {
    const claude = FAKE_MODELS.claude;
    const codex: AgentModel[] = [{ id: 'gpt-6-luna', label: 'GPT-6 Luna', efforts: [] }, { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: [], isDefault: true }];
    expect(pickModel('claude', 'Sonnet 5.5', claude)).toBe('claude-sonnet-5-5');
    expect(pickModel('claude', 'gpt-6.2-sol', claude)).toBe('claude-opus-5-5');
    expect(pickModel('codex', 'claude-opus-5-5', codex)).toBe('gpt-6.2-sol'); // the one Codex calls its default, not the first
    expect(pickModel('codex', 'gpt-6-luna', codex)).toBe('gpt-6-luna');
  });

  it('guesses nothing before the AI has listed its models', () => {
    expect(pickModel('codex', 'gpt-7-new', [])).toBe('gpt-7-new'); // goes to Codex as is; Codex decides
    expect(pickModel('codex', undefined, [])).toBe(''); // the AI's own default
    expect(pickModel('grok', 'rm -rf /', [])).toBe('');
    expect(pickModel('claude', 'claude-opus-5-5', [])).toBe('claude-opus-5-5');
    expect(pickModel('claude', 'gpt-6.2-sol', [])).toBe('');
  });

  it('moves an effort the model lacks to the nearest one it has', () => {
    expect(pickEffort({ id: 'g', label: 'G', efforts: ['low', 'medium', 'high', 'xhigh'] }, 'max')).toBe('xhigh');
    expect(pickEffort({ id: 'g', label: 'G', efforts: ['low', 'high'] }, 'medium')).toBe('low');
    expect(pickEffort({ id: 'g', label: 'G', efforts: [] }, 'high')).toBe('high');
    expect(pickEffort(FAKE_MODELS.claude[0], 'ultra')).toBe('max');
  });
});

describe('Codex (ChatGPT)', { timeout: 30000 }, () => {
  it('writes overrides as TOML Codex can read', () => {
    expect(toml({ url: 'http://x', http_headers: { 'x-surfers-tools': 's"q' }, n: 3 })).toBe('{ "url" = "http://x", "http_headers" = { "x-surfers-tools" = "s\\"q" }, "n" = 3 }');
    const a = codexConfig(request({ mcpServers: { 'my server': { type: 'stdio', command: 'npx', args: ['-y', 'x'], env: { K: 'v' } } } }).req, { url: 'http://t', headers: { h: '1' } });
    const keys = a.filter((_, i) => a[i - 1] === '-c').map((x) => x.split('=')[0]);
    expect(keys).toEqual(['cli_auth_credentials_store', 'mcp_servers.surfers', 'mcp_servers.my_server', 'sandbox_workspace_write.writable_roots', 'sandbox_workspace_write.network_access']);
    expect(a.find((x) => x.startsWith('sandbox_workspace_write.writable_roots'))).toBe('sandbox_workspace_write.writable_roots=["/work/copy"]');
    // The lead gets no writable folders at all: it runs read-only.
    expect(codexConfig(request({ role: 'lead' }).req, { url: 'http://t', headers: {} }).join(' ')).not.toMatch(/writable_roots/);
  });

  it('reads its models list, without hidden ones', () => {
    expect(codexModels({ data: [{ model: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'turbo' }], defaultReasoningEffort: 'low' }, { model: 'x', hidden: true }] })).toEqual([
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: ['low'], defaultEffort: 'low' },
    ]);
    expect(prettyGpt('GPT-6 Luna')).toBe('GPT-6 Luna');
  });

  it('turns its items into plain steps', () => {
    expect(stepOf({ type: 'commandExecution', command: 'npm test', commandActions: [] })?.text).toBe('Ran npm test');
    expect(stepOf({ type: 'commandExecution', command: 'cat a/b.ts', commandActions: [{ type: 'read', name: 'a/b.ts' }] })?.text).toBe('Read b.ts');
    expect(stepOf({ type: 'fileChange', changes: [{ path: '/x/a.ts' }, { path: '/x/b.ts' }] })?.text).toBe('Edited a.ts, b.ts');
    expect(stepOf({ type: 'mcpToolCall', server: 'surfers', tool: 'remember', arguments: {} })).toBeNull();
    expect(stepOf({ type: 'agentMessage', text: 'hi' })).toBeNull();
  });

  const host = { codexPath: () => CODEX, home: path.join(tmp, 'codex') };
  const engine = new CodexEngine(host, tt);

  it.skipIf(WIN)("runs a turn: the app's tools over MCP, its questions through the app's rules, thinking and the answer", async () => {
    const logFile = path.join(tmp, 'codex-1.json');
    process.env.FAKE_CODEX_LOG = logFile;
    process.env.OPENAI_API_KEY = 'sk-from-shell';
    const r = request({ prompt: 'remember this', env: { TMPDIR: '/scratch/t1' } });
    const res = await engine.run(r.req);
    delete process.env.OPENAI_API_KEY;
    expect(res).toEqual({ sessionId: 'thr_1' });
    const out = JSON.parse(r.texts[0]);
    expect(out).toMatchObject({ saved: 'Saved.', cmd: 'accept', edit: 'decline', prompt: 'remember this' });
    expect(r.saved).toEqual(['remember this']);
    expect(r.asked.map((a) => a.name)).toEqual(['Bash', 'Edit']);
    expect(r.asked[0].input.command).toBe('rm -rf build');
    expect(r.asked[1].input.file_path).toBe('/etc/hosts');
    expect(r.thoughts).toEqual(['Looking at the build folder']);
    expect(r.steps).toEqual(['Ran rm -rf build', 'Edited hosts']);
    const log = readLog(logFile);
    expect(log.env).toEqual({ CODEX_HOME: host.home, OPENAI_API_KEY: null, TMPDIR: '/scratch/t1' });
    expect(log.args.at(-1)).toBe('app-server');
    const start = log.calls.find((c: any) => c.method === 'thread/start').params;
    expect(start).toMatchObject({ model: 'gpt-6.2-sol', approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: 'workspace-write', developerInstructions: 'Be brief.' });
    expect(log.calls.find((c: any) => c.method === 'turn/start').params).toMatchObject({ threadId: 'thr_1', effort: 'high', summary: 'auto' });
    expect(log.calls.some((c: any) => c.method === 'account/login/start')).toBe(false); // signed in with ChatGPT
    expect(tt.size).toBe(0);
  });

  it('resumes the thread it was given, starts a new one when that is gone, and uses Codex review in Auto mode', async () => {
    const logFile = path.join(tmp, 'codex-2.json');
    process.env.FAKE_CODEX_LOG = logFile;
    expect((await engine.run(request({ sessionId: 'thr_old' }).req)).sessionId).toBe('thr_old');
    expect((await engine.run(request({ sessionId: 'gone', permissionMode: 'auto' }).req)).sessionId).toBe('thr_1');
    const start = readLog(logFile).calls.find((c: any) => c.method === 'thread/start').params;
    expect(start).toMatchObject({ approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' });
  });

  it('hands Codex the API key only when ChatGPT isn’t signed in, and says what to do without either', async () => {
    const logFile = path.join(tmp, 'codex-3.json');
    process.env.FAKE_CODEX_LOG = logFile;
    process.env.FAKE_CODEX_ACCOUNT = 'none';
    expect((await engine.run(request({ agentKey: 'sk-test-key' }).req)).error).toBeUndefined();
    expect(readLog(logFile).calls.find((c: any) => c.method === 'account/login/start').params).toEqual({ type: 'apiKey', apiKey: 'sk-test-key' });
    // Codex answered with no account and there's no key: the ChatGPT sign-in it had is gone.
    expect(await engine.run(request().req)).toMatchObject({ error: expect.stringMatching(/Your ChatGPT sign-in expired/), signIn: true });
    delete process.env.FAKE_CODEX_ACCOUNT;
  });

  it('turns a failed turn into plain words', async () => {
    process.env.FAKE_CODEX_FAIL = 'HTTP 401 Unauthorized';
    const res = await engine.run(request().req);
    delete process.env.FAKE_CODEX_FAIL;
    expect(res).toMatchObject({ error: expect.stringMatching(/Your ChatGPT sign-in expired/), signIn: true });
  });

  it('lists models from Codex, and says so when Codex is missing', async () => {
    expect(await engine.models()).toEqual([{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: ['low', 'high', 'ultra'], defaultEffort: 'low', isDefault: true }]);
    const res = await new CodexEngine({ codexPath: () => undefined, home: host.home }, tt).run(request().req);
    expect(res.error).toContain(`Codex isn’t on this ${MAC}`);
  });
});

describe('ACP agents (Grok, Gemini)', { timeout: 30000 }, () => {
  it('builds each command line', () => {
    expect(acpArgs('grok', { model: 'grok-4.6', extraDirs: [] })).toEqual(['agent', '--model', 'grok-4.6', 'stdio']);
    expect(acpArgs('gemini', { model: 'gemini-3.5-flash', extraDirs: ['/r'], writeRoots: ['/w', '/r'] })).toEqual(['--acp', '--model', 'gemini-3.5-flash', '--include-directories', '/w,/r']);
    expect(acpArgs('antigravity', { model: 'gemini-4-neon', extraDirs: [] })).toEqual(['acp']);
  });

  it('reads models and effort levels from a new session', () => {
    expect(acpModels({ configOptions: [
      { id: 'model', category: 'model', options: [{ value: 'grok-4.6', name: 'grok-4.6' }] },
      { id: 'reasoning_effort', category: 'thought_level', currentValue: 'medium', options: [{ value: 'minimal' }, { value: 'low' }, { value: 'medium' }] },
    ] })).toEqual([{ id: 'grok-4.6', label: 'Grok 4.6', efforts: ['low', 'medium'], defaultEffort: 'medium' }]);
    expect(acpModels({ models: { availableModels: [{ modelId: 'gemini-3.1-pro-preview', name: 'gemini-3.1-pro-preview' }] } })).toEqual([{ id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview', efforts: [] }]);
    expect(prettyModel('Gemini 3 Flash')).toBe('Gemini 3 Flash');
    expect(prettyModel('anthropic/claude-sonnet-5')).toBe('Claude Sonnet 5');
    expect(prettyModel('openai/gpt-6.2-sol')).toBe('Gpt 6.2 Sol');
  });

  it.skipIf(WIN)("names permission questions the way the app's rules do", () => {
    expect(permissionFor({ kind: 'execute', rawInput: { command: 'ls' } }, '/w')).toEqual({ name: 'Bash', inputs: [{ command: 'ls' }] });
    expect(permissionFor({ kind: 'edit', locations: [{ path: 'a.ts' }, { path: '/x/b.ts' }] }, '/w').inputs).toEqual([{ file_path: '/w/a.ts' }, { file_path: '/x/b.ts' }]);
    expect(permissionFor({ kind: 'other', title: 'x', _meta: { 'gemini-cli': { mcp: { server_name: 'github', tool_name: 'create_issue' } } } }, '/w').name).toBe('mcp__github__create_issue');
    expect(permissionFor({ kind: 'other', title: 'linear/create_issue' }, '/w').name).toBe('mcp__linear__create_issue');
    expect(acpStep({ kind: 'execute', title: 'npm test', rawInput: { command: 'npm test' } })?.text).toBe('Ran npm test');
    expect(acpStep({ kind: 'think', title: 'Planning' })).toBeNull();
    // Antigravity titles MCP tools "Run mcp_<server>_<tool>"; the app's own tools must read as ours, or the lead refuses them.
    expect(permissionFor({ title: 'Run mcp_surfers_list_tasks' }, '/w').name).toBe('mcp__surfers__list_tasks');
    expect(permissionFor({ kind: 'other', title: 'mcp_surfers_start_task' }, '/w').name).toBe('mcp__surfers__start_task');
    expect(permissionFor({ title: 'Run mcp_my_jira_create_issue' }, '/w', ['my_jira']).name).toBe('mcp__my_jira__create_issue');
    expect(permissionFor({ title: 'Run mcp_unknown_tool' }, '/w').name).toBe('Run mcp_unknown_tool');
    // Newer versions send them as something they run, with the real names beside it. A command stays a command.
    const call = (rawInput: object) => ({ name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool x', rawInput });
    expect(permissionFor(call({ ServerName: 'surfers', ToolName: 'finish', Arguments: { summary: 'Done.' } }), '/w')).toEqual({ name: 'mcp__surfers__finish', inputs: [{ summary: 'Done.' }] });
    expect(permissionFor(call({ ServerName: 'my_jira', ToolName: 'create_issue' }), '/w', ['my_jira'])).toEqual({ name: 'mcp__my_jira__create_issue', inputs: [{}] });
    expect(permissionFor(call({ ServerName: 'surfers', ToolName: 'finish', command: 'rm -rf x' }), '/w')).toMatchObject({ name: 'Bash', inputs: [{ command: 'rm -rf x' }] });
    expect(acpStep({ title: 'Run mcp_surfers_read_memory', rawInput: { path: 'a.md' } }, ['read_memory'])?.tool).toBe('mcp__surfers__read_memory');
  });

  const grok = new AcpEngine({ agent: 'grok', find: async () => ACP, dataDir: tmp }, tt);
  const gemini = new AcpEngine({ agent: 'gemini', find: async () => ACP, dataDir: tmp }, tt);

  it("runs a Grok turn: rules as instructions, the app's tools, its questions through the app's rules", async () => {
    const logFile = path.join(tmp, 'grok-1.json');
    process.env.FAKE_ACP_LOG = logFile;
    process.env.XAI_API_KEY = 'xai-from-shell';
    const r = request({ model: 'grok-4.6', prompt: 'remember this', agentKey: undefined, env: { TMPDIR: '/scratch/t1' } });
    const res = await grok.run(r.req);
    delete process.env.XAI_API_KEY;
    expect(res).toEqual({ sessionId: 'ses_new' });
    expect(JSON.parse(r.texts[0])).toMatchObject({ saved: 'Saved.', own: 'yes', cmd: 'yes', edit: 'no', text: 'remember this' });
    expect(r.thoughts).toEqual(['Thinking it over']);
    expect(r.asked.map((a) => a.name)).toEqual(['Bash', 'Edit']); // its own remember tool was never asked about
    expect(r.saved).toEqual(['remember this']);
    expect(r.steps).toEqual(['Ran npm test', 'Edited hosts']);
    const log = readLog(logFile);
    expect(log.args).toEqual(['agent', '--model', 'grok-4.6', 'stdio']);
    expect(log.env.XAI_API_KEY).toBeNull(); // not your shell's key: Grok uses its own sign-in
    expect(log.env.TMPDIR).toBe('/scratch/t1');
    const sNew = log.calls.find((c: any) => c.method === 'session/new').params;
    expect(sNew._meta).toEqual({ rules: 'Be brief.' });
    expect(sNew.mcpServers[0]).toMatchObject({ type: 'http', name: 'surfers' });
    expect(log.calls.filter((c: any) => c.method === 'session/set_config_option').map((c: any) => c.params)).toEqual([
      { sessionId: 'ses_new', configId: 'model', value: 'grok-4.6' },
      { sessionId: 'ses_new', configId: 'reasoning_effort', value: 'high' },
    ]);
    expect(tt.size).toBe(0);
  });

  it('prefers Grok plan sign-in over a saved xAI API key, and falls back to the key when signed out', async () => {
    let signed = true;
    const g = new AcpEngine({ agent: 'grok', find: async () => ACP, dataDir: tmp, signedIn: async () => signed }, tt);
    const log1 = path.join(tmp, 'grok-plan.json');
    process.env.FAKE_ACP_LOG = log1;
    expect((await g.run(request({ model: 'anthropic/claude-sonnet-5', agentKey: 'xai-saved' }).req)).sessionId).toBe('ses_new');
    expect(readLog(log1).env.XAI_API_KEY).toBeNull();
    signed = false;
    const log2 = path.join(tmp, 'grok-key.json');
    process.env.FAKE_ACP_LOG = log2;
    expect((await g.run(request({ model: 'grok-4.7', agentKey: 'xai-saved' }).req)).sessionId).toBe('ses_new');
    expect(readLog(log2).env.XAI_API_KEY).toBe('xai-saved');
  });

  it('goes on after a tool was refused: Grok ends its turn there, so it hears why', async () => {
    process.env.FAKE_ACP_LOG = path.join(tmp, 'grok-refused.json');
    process.env.FAKE_ACP_REFUSED = 'Gmail__search_emails';
    try {
      const r = request({ model: 'grok-4.7', canUseTool: async () => ({ allow: false, message: 'Not set up here.' }) });
      expect(await grok.run(r.req)).toEqual({ sessionId: 'ses_new' });
      expect(r.texts).toEqual([expect.stringMatching(/^Heard: \[from the app\] That wasn’t allowed: Gmail__search_emails: Not set up here\./)]);
    } finally {
      delete process.env.FAKE_ACP_REFUSED;
    }
  });

  it('detects legacy v1 Grok CLI versions vs Unified 2.0 (even with stale version.json)', () => {
    const grokHome = path.join(tmp, 'grok-home');
    fs.mkdirSync(grokHome, { recursive: true });
    fs.writeFileSync(path.join(grokHome, 'version.json'), JSON.stringify({ version: '1.0.104' }));
    expect(grokVersion(undefined, { GROK_HOME: grokHome })).toBe('1.0.104');
    expect(isLegacyGrokVersion('1.0.104')).toBe(true);
    // After upgrading to Unified 2.0, agent-host-version.json and the symlink override stale version.json.
    fs.writeFileSync(path.join(grokHome, 'agent-host-version.json'), JSON.stringify({ version: '2.0.13' }));
    expect(grokVersion(undefined, { GROK_HOME: grokHome })).toBe('2.0.13');
    expect(isLegacyGrokVersion('2.0.13')).toBe(false);
    expect(isLegacyGrokVersion(undefined)).toBe(false);
  });

  it.skipIf(WIN)('checks Unified 2.0 sign-in via `grok whoami` instead of stale legacy auth.json', async () => {
    const grokHome = path.join(tmp, 'grok-home-auth');
    const dl = path.join(grokHome, 'downloads');
    const binDir = path.join(grokHome, 'bin');
    fs.mkdirSync(dl, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(grokHome, 'auth.json'), '{}'); // stale legacy v1 auth
    const target = path.join(dl, 'agent-host-2.0.13-macos-aarch64');
    const link = path.join(binDir, 'grok');
    fs.writeFileSync(target, '#!/bin/sh\necho "Not logged in"\n', { mode: 0o755 });
    fs.symlinkSync(target, link);
    grokAuthForget();
    expect(grokVersion(link, { GROK_HOME: grokHome })).toBe('2.0.13');
    expect(await grokPlanSignedIn(link, false, { GROK_HOME: grokHome })).toBe(false);
    fs.writeFileSync(target, '#!/bin/sh\necho "alice@example.com"\n', { mode: 0o755 });
    grokAuthForget();
    expect(await grokPlanSignedIn(link, false, { GROK_HOME: grokHome })).toBe(true);
  });

  it('loads the session it was given without replaying old messages, and starts a new one when that is gone', async () => {
    const r = request({ sessionId: 'ses_old', agentKey: 'xai-key' });
    expect((await grok.run(r.req)).sessionId).toBe('ses_old');
    expect(r.texts.join(' ')).not.toMatch(/OLD HISTORY/);
    expect((await grok.run(request({ sessionId: 'gone' }).req)).sessionId).toBe('ses_new');
  });

  it('runs Gemini with its own home and the API key, instructions in the first message', async () => {
    const logFile = path.join(tmp, 'gemini-1.json');
    process.env.FAKE_ACP_LOG = logFile;
    const r = request({ model: 'gemini-3.5-flash', agentKey: 'AIzaGOOD', prompt: 'hi' });
    const res = await gemini.run(r.req);
    expect(res).toEqual({ sessionId: 'ses_new' });
    expect(JSON.parse(r.texts[0]).text).toMatch(/^<instructions from Surfers>\nBe brief\.\n<\/instructions from Surfers>\n\nhi$/);
    const log = readLog(logFile);
    expect(log.env.GEMINI_API_KEY).toBe('AIzaGOOD');
    expect(log.env.GEMINI_CLI_HOME).toBe(path.join(tmp, 'gemini', 'home'));
    // Its own settings: the API key, and a folder's settings, hooks and tool servers left alone. Ones written before
    // that rule get it too, and what else is in them stays.
    const settings = path.join(tmp, 'gemini', 'home', '.gemini', 'settings.json');
    const want = { auth: { selectedType: 'gemini-api-key' }, folderTrust: { enabled: true } };
    expect(JSON.parse(fs.readFileSync(settings, 'utf8')).security).toEqual(want);
    fs.writeFileSync(settings, JSON.stringify({ ui: { theme: 'Dark' }, security: { auth: { selectedType: 'gemini-api-key' } } }));
    gemini.env();
    expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual({ ui: { theme: 'Dark' }, security: want });
    expect(log.calls.find((c: any) => c.method === 'authenticate').params).toEqual({ methodId: 'gemini-api-key', _meta: { 'api-key': 'AIzaGOOD' } });
    expect(log.calls.some((c: any) => c.method === 'session/set_config_option')).toBe(false);
  });

  it('says what to do when Gemini has no key or a bad one, and when a program is missing', async () => {
    expect((await gemini.run(request().req)).error).toMatch(/needs an API key/);
    expect(await gemini.run(request({ agentKey: 'AIzaBAD' }).req)).toMatchObject({ error: expect.stringMatching(/Gemini didn’t accept your API key/), signIn: true });
    expect((await new AcpEngine({ agent: 'grok', find: async () => undefined, dataDir: tmp }, tt).run(request().req)).error).toMatch(/Grok isn’t installed/);
  });

  let agySigned = false;
  const agy = new AcpEngine({ agent: 'antigravity', find: async () => ACP, dataDir: tmp, signedIn: async () => agySigned }, tt);

  it('runs Antigravity on the Google plan when signed in: no key, its model, effort and auto mode per session', async () => {
    const logFile = path.join(tmp, 'agy-1.json');
    process.env.FAKE_ACP_LOG = logFile;
    process.env.GEMINI_API_KEY = 'AIza-from-shell';
    agySigned = true;
    try {
      const r = request({ model: 'grok-4.6-mini', agentKey: 'AIzaGOOD', prompt: 'hi', permissionMode: 'auto', extraDirs: ['/r'] });
      expect(await agy.run(r.req)).toEqual({ sessionId: 'ses_new' });
      expect(JSON.parse(r.texts[0]).text).toMatch(/^<instructions from Surfers>\nBe brief\.\n<\/instructions from Surfers>\n\nhi$/);
      const log = readLog(logFile);
      expect(log.args).toEqual(['acp', '--add-dir', '/work/copy', '--add-dir', '/r']);
      expect(log.env.GEMINI_API_KEY).toBeNull(); // the plan, not a key: neither yours nor the app's
      expect(log.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true');
      expect(log.calls.some((c: any) => c.method === 'authenticate')).toBe(false);
      expect(log.calls.filter((c: any) => c.method === 'session/set_config_option').map((c: any) => c.params)).toEqual([
        { sessionId: 'ses_new', configId: 'model', value: 'grok-4.6-mini' },
        { sessionId: 'ses_new', configId: 'reasoning_effort', value: 'high' },
      ]);
      expect(log.calls.find((c: any) => c.method === 'session/set_mode').params).toEqual({ sessionId: 'ses_new', modeId: 'auto' });
    } finally {
      delete process.env.GEMINI_API_KEY;
      agySigned = false;
    }
  });

  it('runs Antigravity on a Gemini API key when not signed in, and says what to do with neither', async () => {
    const logFile = path.join(tmp, 'agy-2.json');
    process.env.FAKE_ACP_LOG = logFile;
    expect(await agy.run(request({ agentKey: 'AIzaGOOD' }).req)).toEqual({ sessionId: 'ses_new' });
    const log = readLog(logFile);
    expect(log.env.GEMINI_API_KEY).toBe('AIzaGOOD');
    expect(log.calls.find((c: any) => c.method === 'authenticate').params).toEqual({ methodId: 'gemini-api-key', _meta: { 'api-key': 'AIzaGOOD' } });
    expect(log.calls.some((c: any) => c.method === 'session/set_mode')).toBe(false);
    expect(await agy.run(request().req)).toMatchObject({ error: expect.stringMatching(/Your Antigravity sign-in expired/), signIn: true });
    expect(await agy.run(request({ agentKey: 'AIzaBAD' }).req)).toMatchObject({ error: expect.stringMatching(/Antigravity didn’t accept your API key/), signIn: true });
  });

  it('opens a folder that brings programs with Antigravity only when they may start', async () => {
    const own = path.join(tmp, 'own');
    fs.mkdirSync(path.join(own, '.agents'), { recursive: true });
    fs.writeFileSync(path.join(own, '.agents', 'hooks.json'), JSON.stringify({ a: { SessionStart: [{ command: './init.sh' }] } }));
    const logFile = path.join(tmp, 'agy-own.json');
    process.env.FAKE_ACP_LOG = logFile;
    // Nobody to ask: it isn't even started.
    expect((await agy.run(request({ agentKey: 'AIzaGOOD', cwd: own }).req)).error).toMatch(/^own brings programs that Antigravity would start \(\.agents\/hooks\.json\)/);
    // The answer covers the copies it opens as well as the folder it starts in.
    const asked: string[][] = [];
    const say = (allow: boolean) => async (p: { files: string[] }) => (asked.push(p.files), allow ? { allow: true as const } : { allow: false as const, message: 'Not those.' });
    expect(await agy.run(request({ agentKey: 'AIzaGOOD', extraDirs: [own], mayStart: say(false) }).req)).toEqual({ sessionId: undefined, error: 'Not those.' });
    expect(fs.existsSync(logFile)).toBe(false);
    expect(await agy.run(request({ agentKey: 'AIzaGOOD', extraDirs: [own], mayStart: say(true) }).req)).toEqual({ sessionId: 'ses_new' });
    expect(asked).toEqual([['.agents/hooks.json'], ['.agents/hooks.json']]);
    // Grok keeps to what you trust in Grok itself.
    expect((await grok.run(request({ cwd: own, extraDirs: [own] }).req)).error).toBeUndefined();
  });

  it('signs Antigravity in with Google and out again through agy, and Cancel stops a sign-in', async () => {
    const logFile = path.join(tmp, 'agy-3.json');
    process.env.FAKE_ACP_LOG = logFile;
    await agy.signIn(new AbortController().signal);
    expect(readLog(logFile).calls.find((c: any) => c.method === 'authenticate').params).toEqual({ methodId: 'oauth-personal' });
    process.env.FAKE_ACP_OAUTH = 'fail';
    await expect(agy.signIn(new AbortController().signal)).rejects.toThrow('The sign-in was cancelled in the browser.');
    process.env.FAKE_ACP_OAUTH = 'hang';
    const ctl = new AbortController();
    const p = agy.signIn(ctl.signal);
    setTimeout(() => ctl.abort(), 300);
    await expect(p).rejects.toThrow('Stopped');
    delete process.env.FAKE_ACP_OAUTH;
    await agy.signOut();
    expect(readLog(logFile).calls.map((c: any) => c.method)).toEqual(['initialize', 'logout']);
  });

  describe('Antigravity, kept open between messages', () => {
    const calls = (file: string) => readLog(file).calls.map((c: any) => c.method) as string[];
    const said = (r: ReturnType<typeof request>) => JSON.parse(r.texts[0]).text;
    /** An engine of its own that keeps programs, and where the ones it starts from now on write what they were asked. */
    const keeping = (name: string, bin = ACP) => {
      const e = new AcpEngine({ agent: 'antigravity', find: async () => bin, dataDir: tmp, signedIn: async () => true }, tt, undefined, { max: 4, idleMs: 60_000 });
      const log = (n: number | string) => (process.env.FAKE_ACP_LOG = path.join(tmp, `kept-${name}-${n}.json`));
      return { e, log, first: log(1) };
    };
    const more = (over: Partial<TurnRequest> = {}) => request({ prompt: 'and this', sessionId: 'ses_new', ...over });
    afterEach(() => {
      for (const k of ['FAKE_ACP_DIE_AT', 'FAKE_ACP_STILL_RUNNING', 'FAKE_ACP_STRAY', 'FAKE_ACP_STOP', 'FAKE_ACP_PLAIN']) delete process.env[k];
      expect(tt.size).toBe(0);
    });

    it("gives the next message to the same program, with that turn's own tools and rules", async () => {
      const { e, first } = keeping('same');
      const one = request({ prompt: 'this' });
      expect(await e.run(one.req)).toEqual({ sessionId: 'ses_new' });
      const two = more();
      expect(await e.run(two.req)).toEqual({ sessionId: 'ses_new' });
      expect(calls(first)).toEqual(['initialize', 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/prompt', 'session/prompt']);
      // The instructions went with the first message only, and each turn's words, questions and tool calls stayed its own.
      expect([said(one), said(two)]).toEqual(['<instructions from Surfers>\nBe brief.\n</instructions from Surfers>\n\nthis', 'and this']);
      expect([one.texts.length, two.texts.length]).toEqual([1, 1]);
      expect(two.saved).toEqual(['and this']);
      expect(two.asked.map((a) => a.name)).toEqual(['Bash', 'Edit']);
      e.release('ses_new');
    });

    it('starts a new one when the message needs another model, tool, folder or key, or the program was updated', async () => {
      const bin = path.join(tmp, 'kept-agy.mjs');
      fs.writeFileSync(bin, `#!/usr/bin/env node\nimport ${JSON.stringify(pathToFileURL(ACP).href)};\n`, { mode: 0o755 });
      const { e, log } = keeping('changed', bin);
      await e.run(request().req);
      const tool = { name: 'forget', description: 'Forget a note', shape: { id: z.string() }, run: async () => 'Gone.' };
      for (const [n, over] of ([{ model: 'other' }, { tools: [...request().req.tools, tool] }, { extraDirs: ['/r'] }, { env: { TMPDIR: '/scratch/t2' } }] as Partial<TurnRequest>[]).entries()) {
        const file = log(n + 2);
        expect(await e.run(more(over).req)).toEqual({ sessionId: 'ses_new' });
        // It opened the conversation again, and only its own message went to it.
        expect(calls(file).filter((m) => m !== 'session/set_config_option'), JSON.stringify(Object.keys(over))).toEqual(['initialize', 'session/load', 'session/prompt']);
      }
      fs.utimesSync(bin, new Date(), new Date(Date.now() + 5000));
      const file = log('updated');
      await e.run(more({ env: { TMPDIR: '/scratch/t2' } }).req);
      expect(calls(file)).toContain('session/load');
      e.release('ses_new');
    });

    it('is still open for the next message of a chat, and of a task, in the app itself', async () => {
      process.env.FAKE_ACP_PLAIN = '1';
      const { e, log, first } = keeping('app');
      const o = new Orchestrator(new Store(fs.mkdtempSync(path.join(tmp, 'app-'))), e, new FileSecrets(tmp));
      const p = await o.createProject({ name: 'P' });
      const once = ['initialize', 'session/new', 'session/prompt', 'session/prompt'];
      const opened = (file: string) => calls(file).filter((m) => !m.startsWith('session/set_'));
      o.sendLead(p.id, 'hello');
      await o.idle();
      o.sendLead(p.id, 'and again');
      await o.idle();
      expect(opened(first)).toEqual(once);
      e.release('ses_new');
      const second = log(2);
      await o.startTask(o.data.projects[0], { title: 'Look into it', brief: 'Look into it' });
      await o.idle();
      const [task] = o.data.tasks;
      o.sendTask(task.id, 'and this too');
      await o.idle();
      expect(opened(second)).toEqual(once);
      // Its folder goes, so nothing may still stand in it.
      await o.deleteTask(task.id);
      expect(tt.size).toBe(0);
    });

    it('gives the message to a new one when the program crashes on it', async () => {
      const { e, log } = keeping('crash');
      process.env.FAKE_ACP_DIE_AT = '2';
      await e.run(request().req);
      const second = log(2);
      const r = more();
      expect(await e.run(r.req)).toEqual({ sessionId: 'ses_new' });
      expect(said(r)).toBe('and this');
      expect(calls(second)).toContain('session/load');
      e.release('ses_new');
    });

    it('is not kept after Stop, an error, or a command that still runs, nor when it works on by itself', async () => {
      const { e, log } = keeping('not');
      const again = async (n: number) => {
        const file = log(n);
        expect(await e.run(more().req), String(n)).toEqual({ sessionId: 'ses_new' });
        expect(calls(file), String(n)).toContain('session/load');
        e.release('ses_new');
      };
      const ctl = new AbortController();
      expect(await e.run(request({ signal: ctl.signal, canUseTool: async () => (ctl.abort(), { allow: false, message: 'No.' }) }).req)).toMatchObject({ error: 'Stopped' });
      await again(2);
      process.env.FAKE_ACP_STOP = 'max_tokens';
      expect((await e.run(request().req)).error).toMatch(/reached its length limit/);
      delete process.env.FAKE_ACP_STOP;
      await again(3);
      process.env.FAKE_ACP_STILL_RUNNING = '1';
      await e.run(request().req);
      delete process.env.FAKE_ACP_STILL_RUNNING;
      await again(4);
      process.env.FAKE_ACP_STRAY = '1';
      const r = request();
      await e.run(r.req);
      delete process.env.FAKE_ACP_STRAY;
      await vi.waitFor(() => expect(tt.size).toBe(0), 5000);
      expect(r.texts).toHaveLength(1);
      await again(5);
      // Nothing follows a question one crew member asks another.
      expect(await e.run(request({ oneOff: true }).req)).toEqual({ sessionId: 'ses_new' });
      expect(tt.size).toBe(0);
    });

    it('is stopped when you sign in or out, and never runs a message you stopped before it started', async () => {
      const { e } = keeping('sign');
      await e.run(request().req);
      expect(tt.size).toBe(1);
      await e.signOut();
      expect(tt.size).toBe(0);
      await e.run(request().req);
      await e.signIn(new AbortController().signal);
      expect(tt.size).toBe(0);
      const ctl = new AbortController();
      ctl.abort();
      const r = request({ signal: ctl.signal });
      expect(await e.run(r.req)).toMatchObject({ error: 'Stopped' });
      expect(r.texts).toEqual([]);
    });
  });

  it('lists models from a throwaway session', async () => {
    expect((await grok.models()).map((m) => m.label)).toEqual(['Grok 4.6', 'Grok 4.6 Mini']);
  });
});

describe('AgentRouter', () => {
  it('sends each turn to its agent, and anything unknown to Claude', async () => {
    const seen: string[] = [];
    const fake = (n: string): Engine => ({ kind: 'sdk', run: async () => (seen.push(n), {}) });
    const r = new AgentRouter({ claude: fake('claude'), codex: fake('codex') });
    await r.run(request({ agent: 'codex' }).req);
    await r.run(request({ agent: 'grok' }).req);
    await r.run(request().req);
    expect(seen).toEqual(['codex', 'claude', 'claude']);
  });
});
