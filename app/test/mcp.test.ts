import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type Engine, type TurnRequest } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { splitCommand } from '../src/server/mcp';

// Skipped on Windows for now: the ask-first rules only know Mac paths so far.
const WIN = process.platform === 'win32';

const ECHO = path.join(__dirname, 'fixtures', 'echo-mcp.mjs');

/** Records what each turn got, and tries tool calls through the app's permission check. */
class SpyEngine implements Engine {
  kind = 'fake' as const;
  turns: { role: string; servers: string[]; answers: Record<string, string>; mode?: string; checks: Record<string, unknown> }[] = [];
  calls: string[] = [];
  /** Calls to run through the pre-check auto mode uses, by label. */
  checks: Record<string, [string, Record<string, unknown>]> = {};
  inner = new FakeEngine();
  async run(req: TurnRequest) {
    const answers: Record<string, string> = {};
    for (const name of this.calls) {
      const p = await req.canUseTool(name, { text: 'hi' });
      answers[name] = p.allow ? 'allow' : 'deny: ' + p.message;
    }
    const checks: Record<string, unknown> = {};
    for (const [label, [name, input]] of Object.entries(this.checks)) checks[label] = req.preCheck?.(name, input) ?? 'none';
    this.turns.push({ role: req.role, servers: Object.keys(req.mcpServers || {}), answers, mode: req.permissionMode, checks });
    return req.role === 'lead' ? this.inner.run(req) : { sessionId: 's' };
  }
}

let tmp: string;
let spy: SpyEngine;
let app: Awaited<ReturnType<typeof startApp>>;
let api: (method: string, p: string, body?: unknown) => Promise<any>;

async function until<T>(fn: () => Promise<T | undefined | false>, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-mcp-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  spy = new SpyEngine();
  app = await startApp({ dataDir: data, port: 0, engine: spy, secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true });
  api = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
    return j;
  };
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const server = async (id: string) => (await api('GET', '/api/state')).mcpServers.find((s: any) => s.id === id);

describe('MCP servers', () => {
  it('splits command lines like a shell', () => {
    expect(splitCommand('npx -y @scope/server --dir "/My Files" \'a b\'')).toEqual(['npx', '-y', '@scope/server', '--dir', '/My Files', 'a b']);
    expect(() => splitCommand('node "oops')).toThrow(/quote/);
  });

  it('adds a local server, checks it, lists its tools and keeps its secret out of the state', async () => {
    const s = await api('POST', '/api/mcp', { name: 'Echo', kind: 'local', commandLine: `"${process.execPath}" ${ECHO}`, secrets: { API_KEY: 'sk-very-secret' } });
    expect(s.key).toBe('echo');
    const ok = await until(async () => {
      const x = await server(s.id);
      return x.status === 'connected' && x;
    });
    expect(ok.tools.map((t: any) => t.name)).toEqual(['shout', 'secret_length']);
    expect(ok.secrets).toEqual(['API_KEY']);
    expect(await api('GET', '/api/mcp/secrets')).toEqual({ [s.id]: ['API_KEY'] });
    expect(JSON.stringify(await api('GET', '/api/state'))).not.toContain('sk-very-secret');
  });

  it('shows why a server failed to start', async () => {
    const s = await api('POST', '/api/mcp', { name: 'Broken', kind: 'local', commandLine: `"${process.execPath}" ${ECHO}`, secrets: { ECHO_FAIL: '1' } });
    const bad = await until(async () => {
      const x = await server(s.id);
      return x.status === 'failed' && x;
    });
    expect(bad.error).toContain('refused to start');
    const none = await api('POST', '/api/mcp', { name: 'Missing', kind: 'local', commandLine: 'no-such-command-here' });
    expect((await until(async () => {
      const x = await server(none.id);
      return x.status === 'failed' && x;
    })).error).toMatch(/Couldn't find that command/);
  });

  it('imports the usual JSON, refuses bad input, and keeps names unique', async () => {
    app.mcp.probe = async () => [];
    const added = await api('POST', '/api/mcp/import', {
      json: JSON.stringify({ mcpServers: { sentry: { type: 'http', url: 'https://mcp.sentry.dev/mcp', headers: { Authorization: 'Bearer abc' } }, files: { command: 'npx', args: ['-y', 'x'], env: { ROOT: '/tmp' } } } }),
    });
    expect(added.map((s: any) => [s.name, s.kind, s.secrets])).toEqual([['sentry', 'remote', ['Authorization']], ['files', 'local', ['ROOT']]]);
    await expect(api('POST', '/api/mcp/import', { json: '{nope' })).rejects.toThrow(/valid JSON/);
    await expect(api('POST', '/api/mcp/import', { json: '{"mcpServers":{"a":{}}}' })).rejects.toThrow(/command.*url/);
    await expect(api('POST', '/api/mcp', { name: 'Sentry', url: 'https://x.dev/mcp' })).rejects.toThrow(/already have/);
    await expect(api('POST', '/api/mcp', { name: 'Plain', url: 'http://example.com/mcp' })).rejects.toThrow(/https/);
    const own = await api('POST', '/api/mcp', { name: 'surfers', url: 'https://x.dev/mcp' });
    expect(own.key).toBe('surfers-2');
    const ao = await api('POST', '/api/mcp', { name: 'ao', url: 'https://y.dev/mcp' });
    expect(ao.key).toBe('ao-2');
  });

  it('gives servers to new projects by default, filters by Use by, and applies tool rules', async () => {
    app.mcp.probe = async () => [{ name: 'shout', description: '' }, { name: 'wipe', description: '' }];
    const a = await api('POST', '/api/mcp', { name: 'Alpha', url: 'https://a.dev/mcp', token: 't0ken' });
    const b = await api('POST', '/api/mcp', { name: 'Beta', url: 'https://b.dev/mcp', useBy: 'tasks' });
    const off = await api('POST', '/api/mcp', { name: 'Gamma', url: 'https://c.dev/mcp', onByDefault: false });
    await api('PATCH', `/api/mcp/${a.id}`, { rules: { wipe: 'block', shout: 'ask' } });
    await api('PATCH', `/api/mcp/${b.id}`, { newTools: 'block' });
    const p = await api('POST', '/api/projects', { name: 'P' });
    expect(p.mcp).toEqual([a.id, b.id]);
    expect(p.mcp).not.toContain(off.id);

    spy.calls = ['mcp__alpha__wipe', 'mcp__alpha__shout', 'mcp__beta__anything'];
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'hello' });
    await until(async () => spy.turns.length >= 1);
    const lead = spy.turns[0];
    expect(lead.servers).toEqual(['alpha']); // Beta is tasks only
    expect(lead.answers['mcp__alpha__wipe']).toMatch(/blocked/);
    expect(lead.answers['mcp__alpha__shout']).toMatch(/cannot ask/);
    expect(lead.answers['mcp__beta__anything']).toMatch(/can't use that app/);

    spy.calls = ['mcp__beta__anything'];
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build the thing' });
    await until(async () => spy.turns.find((t) => t.role === 'task'));
    const task = spy.turns.find((t) => t.role === 'task')!;
    expect(task.servers.sort()).toEqual(['alpha', 'beta']);
    expect(task.answers['mcp__beta__anything']).toMatch(/blocked/);

    await api('PATCH', `/api/projects/${p.id}`, { mcp: [off.id] });
    await expect(api('PATCH', `/api/projects/${p.id}`, { mcp: ['mcp_nope'] })).rejects.toThrow(/Unknown/);
    await api('DELETE', `/api/mcp/${off.id}`);
    expect((await api('GET', '/api/state')).projects.find((x: any) => x.id === p.id).mcp).toEqual([]);
  });

  it('remembers "Allow for this task" for tools other than Bash', async () => {
    app.mcp.probe = async () => [];
    const a = await api('POST', '/api/mcp', { name: 'Alpha', url: 'https://a.dev/mcp' });
    await api('PATCH', `/api/mcp/${a.id}`, { newTools: 'ask' });
    const p = await api('POST', '/api/projects', { name: 'P' });
    spy.calls = ['mcp__alpha__shout'];
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build the thing' });
    const q = await until(async () => (await api('GET', '/api/state')).tasks.find((t: any) => t.question?.kind === 'permission'));
    expect(q.question.text).toBe('Use Alpha: shout?');
    await api('POST', `/api/tasks/${q.id}/answer`, { questionId: q.question.id, answer: 'Allow for this task' });
    await until(async () => spy.turns.find((t) => t.role === 'task'));
    expect(spy.turns.find((t) => t.role === 'task')!.answers['mcp__alpha__shout']).toBe('allow');
    expect((await api('GET', '/api/state')).tasks.find((t: any) => t.id === q.id).allowedTools).toEqual(['mcp__alpha__shout']);
  });

  it('a tool with a dot in its name keeps its rule when an AI writes it with _', async () => {
    app.mcp.probe = async () => [];
    const a = await api('POST', '/api/mcp', { name: 'Alpha', url: 'https://a.dev/mcp' });
    await api('PATCH', `/api/mcp/${a.id}`, { newTools: 'allow', rules: { 'issues.delete': 'block' } });
    const p = await api('POST', '/api/projects', { name: 'P' });
    spy.calls = ['mcp__alpha__issues_delete', 'mcp__alpha__issues_list'];
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build the thing' });
    const task = await until(async () => spy.turns.find((t) => t.role === 'task'));
    expect(task.answers['mcp__alpha__issues_delete']).toMatch(/blocked/);
    expect(task.answers['mcp__alpha__issues_list']).toBe('allow');
  });

  it.skipIf(WIN)('in Auto mode, keeps the app\'s own rules ahead of the check model', async () => {
    app.mcp.probe = async () => [];
    const a = await api('POST', '/api/mcp', { name: 'Alpha', url: 'https://a.dev/mcp' });
    await api('PATCH', `/api/mcp/${a.id}`, { newTools: 'ask' });
    const p = await api('POST', '/api/projects', { name: 'P' });
    await api('PATCH', `/api/projects/${p.id}`, { commands: 'auto' });
    spy.checks = {
      mcpAsk: ['mcp__alpha__shout', {}],
      readOnly: ['Bash', { command: 'git status | head' }],
      install: ['Bash', { command: 'npm install left-pad' }],
      outside: ['Write', { file_path: '/etc/hosts' }],
      read: ['Read', { file_path: '/etc/hosts' }],
    };
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build the thing' });
    const turn = await until(async () => spy.turns.find((t) => t.role === 'task'));
    expect(turn.mode).toBe('auto');
    expect(turn.checks).toEqual({
      mcpAsk: { decision: 'ask' },
      readOnly: { decision: 'allow' },
      install: 'none',
      // Outside the folders the owner gave: the owner is asked, never the check model (mac-privacy.ts).
      outside: { decision: 'ask' },
      read: { decision: 'allow' },
    });
    // Other modes keep every decision with the app.
    await api('PATCH', `/api/projects/${p.id}`, { commands: 'safe' });
    await api('POST', `/api/tasks/${(await api('GET', '/api/state')).tasks[0].id}/messages`, { text: 'again' });
    await until(async () => spy.turns.filter((t) => t.role === 'task').length === 2);
    expect(spy.turns.filter((t) => t.role === 'task')[1].mode).toBe('default');
  });
});
