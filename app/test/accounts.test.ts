/** Two accounts of one app stay apart: their address, sign-in, rules and switches, and what agents and you are told. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountNews, accountRules, accountStep } from '../src/server/accounts';
import { permissionFor } from '../src/server/acp-engine';
import { FakeEngine, type Engine, type TurnRequest } from '../src/server/engine';
import type { GrafanaProgram } from '../src/server/grafana-mcp';
import { startApp } from '../src/server/main';
import { McpLibrary, type McpRunConfig } from '../src/server/mcp';
import { foundView } from '../src/server/mcp-import';
import { opencodeMcpTool } from '../src/server/opencode';
import { FileSecrets } from '../src/server/secrets';
import { Store } from '../src/server/store';
import { appGroups, serversNamed, toolRule } from '../src/shared/app-accounts';
import type { McpServer, Project } from '../src/shared/types';

const TOOLS = [
  { name: 'search_dashboards', description: '', readOnly: true },
  { name: 'update_dashboard', description: '' },
];
const DEV = { url: 'https://grafana-dev.example.com', token: 'made-up-dev' };
const PROD = { url: 'https://grafana.example.com', token: 'made-up-prod' };

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-accounts-'));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('two accounts in the library', () => {
  let store: Store;
  let secrets: FileSecrets;
  let lib: McpLibrary;
  let probes: McpRunConfig[];
  const project = (mcp: string[]) => ({ id: 'p', mcp }) as unknown as Project;
  const busy = (on: boolean) => (store.data.tasks = [{ id: 't', busy: on, allowedTools: store.data.tasks[0]?.allowedTools } as never]);

  beforeEach(() => {
    store = new Store(path.join(tmp, 'data'));
    secrets = new FileSecrets(store.dir);
    lib = new McpLibrary(store, secrets, async () => 'made-up-gh');
    probes = [];
    lib.probe = async (cfg) => (probes.push(cfg), TOOLS);
    lib.grafanaCheck = async () => undefined;
    lib.grafana = { ensure: async () => '/fake/mcp-grafana' } as unknown as GrafanaProgram;
  });

  async function both(limit?: string) {
    const { server: dev } = await lib.addGrafana(DEV);
    const { server: prod } = await lib.addGrafana({ ...PROD, account: 'Prod', current: 'Non-prod', limit });
    return { dev, prod };
  }

  it('one account looks as it always did', async () => {
    const { server } = await lib.addGrafana(DEV);
    expect(server).toMatchObject({ name: 'Grafana', key: 'grafana' });
    for (const k of ['account', 'app', 'group', 'limit']) expect(server).not.toHaveProperty(k);
    expect(accountRules(lib, project([server.id]), 'task')).toBe('');
    expect(accountStep(lib, 'Used query (grafana)', 'mcp__grafana__query')).toBe('Used query (grafana)');
  });

  it('a second Grafana goes next to the first, each with its own address and token', async () => {
    const { server: first } = await lib.addGrafana(DEV);
    await lib.update(first.id, { rules: { update_dashboard: 'ask' } });
    const { server: prod } = await lib.addGrafana({ ...PROD, account: 'Prod', current: 'Non-prod' });
    const dev = lib.get(first.id);
    expect(lib.servers.map((s) => [s.name, s.key, s.address])).toEqual([
      ['Grafana Non-prod', 'grafana-non-prod', 'grafana-dev.example.com'],
      ['Grafana Prod', 'grafana-prod', 'grafana.example.com'],
    ]);
    expect(await secrets.get(`mcp:${dev.id}:GRAFANA_SERVICE_ACCOUNT_TOKEN`)).toBe('made-up-dev');
    expect(await secrets.get(`mcp:${prod.id}:GRAFANA_SERVICE_ACCOUNT_TOKEN`)).toBe('made-up-prod');
    // The first keeps its rules and its switch for new crew; the new one is off everywhere.
    expect(dev).toMatchObject({ rules: { update_dashboard: 'ask' }, onByDefault: true });
    expect(prod).toMatchObject({ rules: {}, onByDefault: false });
    expect(lib.defaults()).toEqual([dev.id]);
    expect(appGroups(lib.servers).map((g) => [g.name, g.servers.length])).toEqual([['Grafana', 2]]);

    // Agents start each with its own address and token.
    const cfg = (await lib.configsFor(project([dev.id, prod.id]), 'task')) as Record<string, { env: Record<string, string> }>;
    expect(cfg['grafana-non-prod'].env).toMatchObject({ GRAFANA_URL: DEV.url, GRAFANA_SERVICE_ACCOUNT_TOKEN: DEV.token });
    expect(cfg['grafana-prod'].env).toMatchObject({ GRAFANA_URL: PROD.url, GRAFANA_SERVICE_ACCOUNT_TOKEN: PROD.token });
    expect(Object.keys(await lib.configsFor(project([dev.id]), 'task'))).toEqual(['grafana-non-prod']);
  });

  it('reconnecting or removing one leaves the other alone', async () => {
    const { dev, prod } = await both();
    // Without saying which, nothing is overwritten.
    await expect(lib.addGrafana({ url: 'https://other.example.com', token: 'x' })).rejects.toThrow(/2 Grafana accounts/);
    await lib.addGrafana({ url: 'https://grafana-new.example.com', token: 'made-up-new', server: prod.id });
    expect(lib.get(prod.id)).toMatchObject({ name: 'Grafana Prod', key: 'grafana-prod', address: 'grafana-new.example.com' });
    expect(await secrets.get(`mcp:${dev.id}:GRAFANA_URL`)).toBe(DEV.url);
    await lib.remove(prod.id);
    expect(lib.servers).toEqual([dev]);
    expect(dev.name).toBe('Grafana Non-prod');
    expect(await secrets.get(`mcp:${dev.id}:GRAFANA_SERVICE_ACCOUNT_TOKEN`)).toBe('made-up-dev');
    expect(await secrets.get(`mcp:${prod.id}:GRAFANA_SERVICE_ACCOUNT_TOKEN`)).toBeUndefined();
  });

  it('asks for names that tell them apart, before anything is saved', async () => {
    await lib.addGrafana(DEV);
    const add = (account: string, current?: string) => lib.addGrafana({ ...PROD, account, current });
    await expect(add('Prod')).rejects.toThrow(/Name the Grafana you have/);
    await expect(add('', 'Non-prod')).rejects.toThrow(/Name the new account/);
    await expect(add('prod', 'Prod')).rejects.toThrow(/another name/);
    await expect(add('Prod: do it', 'a')).rejects.toThrow(/Use letters/);
    expect(lib.servers.map((s) => s.name)).toEqual(['Grafana']);
    await add('Prod', 'Non-prod');
    await expect(add('PROD')).rejects.toThrow(/already have Grafana PROD/);
    await add('生产');
    expect(lib.servers.map((s) => s.key)).toEqual(['grafana-non-prod', 'grafana-prod', 'grafana-account']);
  });

  it('Read only blocks changes and Ask before changes asks, whatever the tool rules say', async () => {
    const { dev, prod } = await both('read');
    // Grafana's own server starts in its read-only mode, for the check and for agents.
    expect(probes.at(-1)).toMatchObject({ args: ['--disable-write'] });
    const p = project([dev.id, prod.id]);
    expect((await lib.configsFor(p, 'task'))['grafana-prod']).toMatchObject({ args: ['--disable-write'] });
    expect((await lib.configsFor(p, 'task'))['grafana-non-prod']).toMatchObject({ args: [] });
    const rule = (key: string, tool: string) => lib.ruleFor(p, 'task', `mcp__${key}__${tool}`)!;
    expect(rule('grafana-prod', 'search_dashboards').rule).toBe('allow');
    expect(rule('grafana-prod', 'update_dashboard')).toMatchObject({ rule: 'block', why: expect.stringMatching(/Grafana Prod is read only/) });
    expect(rule('grafana-prod', 'a_tool_added_later').rule).toBe('block');
    expect(rule('grafana-non-prod', 'update_dashboard').rule).toBe('allow');
    await lib.update(prod.id, { rules: { update_dashboard: 'allow' }, newTools: 'allow' });
    expect(rule('grafana-prod', 'update_dashboard').rule).toBe('block');
    await lib.update(prod.id, { limit: 'ask' });
    expect(rule('grafana-prod', 'update_dashboard').rule).toBe('ask');
    expect(rule('grafana-prod', 'search_dashboards').rule).toBe('allow');
    expect(toolRule({ rules: { x: 'block' }, newTools: 'allow', tools: [], limit: 'ask' }, 'x')).toBe('block');
    await lib.update(prod.id, { limit: 'all' });
    expect(lib.get(prod.id)).not.toHaveProperty('limit');
    await expect(lib.update(prod.id, { limit: 'nothing' })).rejects.toThrow(/limit/);
  });

  it('a rename in the middle of a turn never points it at the other account', async () => {
    const { dev, prod } = await both();
    await lib.update(prod.id, { limit: 'read' });
    busy(true);
    store.data.tasks[0].allowedTools = ['Bash', 'mcp__grafana-prod__search_dashboards'];
    const p = project([dev.id, prod.id]);
    // The names were the wrong way round, so the owner swaps them while a turn runs.
    await lib.update(prod.id, { account: 'Swap' });
    await lib.update(dev.id, { account: 'Prod' });
    await lib.update(prod.id, { account: 'Non-prod' });
    // The turn's old names still mean the accounts it started with, limits and sign-in included.
    expect(lib.ruleFor(p, 'task', 'mcp__grafana-prod__update_dashboard')).toMatchObject({ server: { id: prod.id }, rule: 'block' });
    expect(lib.ruleFor(p, 'task', 'mcp__grafana-non-prod__update_dashboard')).toMatchObject({ server: { id: dev.id }, rule: 'allow' });
    expect(dev.key).not.toBe('grafana-prod');
    expect(prod.key).not.toBe('grafana-non-prod');
    // What was allowed for the task follows its account.
    expect(store.data.tasks[0].allowedTools).toEqual(['Bash', `mcp__${prod.key}__search_dashboards`]);
    expect(lib.toolNameNow('mcp__grafana-prod__search_dashboards')).toBe(`mcp__${prod.key}__search_dashboards`);
  });

  it('an account taken away while a turn runs is refused, and its name is not handed on', async () => {
    const { dev, prod } = await both();
    busy(true);
    store.data.tasks[0].allowedTools = ['mcp__grafana-prod__update_dashboard'];
    expect(lib.takenAway(project([dev.id, prod.id]), 'mcp__grafana-prod__update_dashboard')).toBeUndefined();
    expect(lib.takenAway(project([dev.id]), 'mcp__grafana-prod__update_dashboard')).toMatch(/Grafana Prod is off/);
    expect(lib.takenAway(project([]), 'mcp__somebody_else__x')).toBeUndefined();
    await lib.remove(prod.id);
    expect(store.data.tasks[0].allowedTools).toEqual([]);
    const { server: again } = await lib.addGrafana({ ...PROD, account: 'Prod' });
    expect(again.key).toBe('grafana-prod-2');
    expect(lib.takenAway(project([dev.id, again.id]), 'mcp__grafana-prod__update_dashboard')).toMatch(/removed/);
  });

  it('tells agents which account is which, once per change', async () => {
    const { dev, prod } = await both('read');
    const all = accountRules(lib, project([dev.id, prod.id]), 'task');
    expect(all).toContain('Grafana: Non-prod (tools mcp__grafana-non-prod__…, grafana-dev.example.com); Prod (tools mcp__grafana-prod__…, grafana.example.com, read only).');
    expect(all).toMatch(/ask which one before you use any/);
    const one = accountRules(lib, project([dev.id]), 'task');
    expect(one).toMatch(/Not yours to use: Prod; ask for it with its full name, like "Grafana Prod"/);
    expect(accountRules(lib, project([]), 'task')).toBe('');

    expect(accountNews(all, {}).news).toBe(''); // A new session reads them in its rules.
    const { told } = accountNews(all, {});
    expect(accountNews(all, { sessionId: 's', accountsTold: told }).news).toBe('');
    expect(accountNews(all, { sessionId: 's' }).news).toMatch(/^\[from the app\] Apps with several accounts/);
    expect(accountNews('', { sessionId: 's', accountsTold: told })).toMatchObject({ told: undefined, news: expect.stringMatching(/changed/) });
    expect(accountNews('', { sessionId: 's' }).news).toBe('');
    expect(accountStep(lib, 'Used update dashboard (grafana-prod)', 'mcp__grafana-prod__update_dashboard')).toBe('Grafana Prod: update dashboard');
  });

  it('a server you added yourself can have accounts too', async () => {
    const wiki = await lib.add({ name: 'Wiki', kind: 'remote', url: 'https://mcp.example.com/mcp', token: 'one' });
    const other = await lib.addAccount(wiki.id, { account: 'Work', current: 'Home', token: 'two' });
    expect(appGroups(lib.servers)).toMatchObject([{ name: 'Wiki', servers: [{ name: 'Wiki Home' }, { name: 'Wiki Work', url: wiki.url }] }]);
    expect(await secrets.get(`mcp:${wiki.id}:Authorization`)).toBe('Bearer one');
    expect(await secrets.get(`mcp:${other.id}:Authorization`)).toBe('Bearer two');
    // The group outlives the server it started from.
    await lib.remove(wiki.id);
    await lib.addAccount(other.id, { account: 'Third', url: 'https://mcp3.example.com/mcp' });
    expect(appGroups(lib.servers)).toHaveLength(1);
    const local = await lib.add({ name: 'Files', kind: 'local', command: 'node', args: ['a b.js'] });
    expect(await lib.addAccount(local.id, { account: 'B', current: 'A', secrets: { KEY: 'v' } })).toMatchObject({ command: 'node', args: ['a b.js'], secrets: ['KEY'] });
  });

  it('GitHub keeps to the one sign-in it borrows', async () => {
    await lib.addFromCatalog('github');
    await expect(lib.addFromCatalog('github', { account: 'Work', current: 'Home' })).rejects.toThrow(/one GitHub sign-in/);
    expect(lib.servers.map((s) => s.name)).toEqual(['GitHub']);
  });

  it('an access card for an app offers each of its accounts, or the one it names', async () => {
    const { dev, prod } = await both();
    const wiki = await lib.add({ name: 'Wiki', kind: 'remote', url: 'https://mcp.example.com/mcp' });
    const ids = (app: string) => serversNamed(app, lib.servers).map((s) => s.id);
    expect(ids('Grafana')).toEqual([dev.id, prod.id]);
    expect(ids('grafana prod')).toEqual([prod.id]);
    expect(ids('Grafana Staging')).toEqual([dev.id, prod.id]);
    expect(ids('the wiki')).toEqual([wiki.id]);
    expect(ids('Notion')).toEqual([]);
    expect(ids('')).toEqual([]);
  });
});

describe("programs that write a server's name their own way", () => {
  it('grafana_prod_… is Grafana Prod, not a tool of the Grafana beside it', () => {
    const servers = ['grafana', 'grafana-prod'];
    for (const title of ['Run mcp_grafana_prod_update_dashboard', 'Run mcp_grafana-prod_update_dashboard']) expect(permissionFor({ title }, '/', servers).name).toBe('mcp__grafana-prod__update_dashboard');
    expect(permissionFor({ title: 'Run mcp_grafana_update_dashboard' }, '/', servers).name).toBe('mcp__grafana__update_dashboard');
    expect(opencodeMcpTool('grafana_prod_update_dashboard', servers)).toBe('mcp__grafana-prod__update_dashboard');
  });
});

describe('importing two accounts from another tool', () => {
  it('shows both when only their secrets differ', () => {
    const entry = (url: string) => ({ command: 'mcp-grafana', env: { GRAFANA_URL: url } });
    fs.writeFileSync(path.join(tmp, '.claude.json'), JSON.stringify({ mcpServers: { 'graf-dev': entry(DEV.url), 'graf-prod': entry(PROD.url) } }));
    const have = [{ name: 'graf-dev', kind: 'local', command: 'mcp-grafana', args: [] } as unknown as McpServer];
    const seen = (h: McpServer[]) => foundView(h, tmp, {}).tools.flatMap((t) => t.servers.map((s) => [s.name, s.have]));
    expect(seen([])).toEqual([['graf-dev', false], ['graf-prod', false]]);
    expect(seen(have)).toEqual([['graf-dev', true], ['graf-prod', false]]);
  });
});

/** Tries tool calls through the app's permission check and records what the turn was told. */
class SpyEngine implements Engine {
  kind = 'fake' as const;
  calls: string[] = [];
  tasks: { system: string; prompt: string; servers: string[]; answers: string[] }[] = [];
  private lead = new FakeEngine();
  async run(req: TurnRequest) {
    if (req.role === 'lead') return this.lead.run(req);
    const answers: string[] = [];
    for (const name of this.calls) {
      req.onStep('Used x', name);
      const r = await req.canUseTool(name, { uid: 'checkout' });
      answers.push(r.allow ? 'allow' : 'deny: ' + r.message);
    }
    this.tasks.push({ system: req.system, prompt: req.prompt, servers: Object.keys(req.mcpServers || {}), answers });
    return { sessionId: 's' };
  }
}

describe('two accounts in the running app', () => {
  let spy: SpyEngine;
  let app: Awaited<ReturnType<typeof startApp>>;
  const api = async (method: string, p: string, body?: unknown): Promise<any> => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = (await r.json()) as any;
    if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
    return j;
  };
  const state = () => api('GET', '/api/state');
  const until = async <T>(fn: () => Promise<T | undefined | false>): Promise<T> => {
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      const v = await fn();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error('timed out');
  };

  beforeEach(async () => {
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    spy = new SpyEngine();
    app = await startApp({ dataDir: data, port: 0, engine: spy, secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true, openUrl: () => undefined });
  });
  afterEach(() => app.close());

  it('questions and steps name the account, and an answer for one never covers the other', async () => {
    app.mcp.probe = async () => TOOLS;
    app.mcp.grafanaCheck = async () => undefined;
    app.mcp.grafana = { ensure: async () => '/fake/mcp-grafana' } as unknown as GrafanaProgram;
    const { server: d } = await api('POST', '/api/mcp-catalog/grafana/form', DEV);
    const { server: pr } = await api('POST', '/api/mcp-catalog/grafana/form', { ...PROD, account: 'Prod', current: 'Non-prod', limit: 'ask' });
    const p = await api('POST', '/api/projects', { name: 'P' });
    expect(p.mcp).toEqual([d.id]);
    await api('PATCH', `/api/projects/${p.id}`, { mcp: [d.id, pr.id], commands: 'all' });
    await api('PATCH', `/api/mcp/${d.id}`, { limit: 'ask' });
    spy.calls = ['mcp__grafana-prod__search_dashboards', 'mcp__grafana-prod__update_dashboard', 'mcp__grafana-non-prod__update_dashboard'];
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build the thing' });
    const asked = () => until(async () => (await state()).tasks.find((t: any) => t.question?.kind === 'permission'));
    const first = await asked();
    expect(first.question.text).toBe('Use Grafana Prod: update_dashboard?');
    expect(first.question.detail).toContain('grafana.example.com');
    expect(first.steps).toEqual(['Grafana Prod: update dashboard']);
    await api('POST', `/api/tasks/${first.id}/answer`, { questionId: first.question.id, answer: 'Allow for this task' });
    // The same tool on the other account still asks.
    const second = await until(async () => {
      const t = await asked();
      return t.question.id !== first.question.id && t;
    });
    expect(second.question.text).toBe('Use Grafana Non-prod: update_dashboard?');
    await api('POST', `/api/tasks/${second.id}/answer`, { questionId: second.question.id, answer: 'Deny' });
    const turn = await until(async () => spy.tasks[0]);
    expect(turn.servers).toEqual(['grafana-non-prod', 'grafana-prod']);
    expect(turn.answers).toEqual(['allow', 'allow', 'deny: The owner said no.']);
    expect(turn.system).toContain('Apps with several accounts:');

    // Read only counts at once, also over "Allow for this task", and the next turn hears of the change.
    await api('PATCH', `/api/mcp/${pr.id}`, { limit: 'read' });
    spy.calls = ['mcp__grafana-prod__update_dashboard'];
    await until(async () => !(await state()).tasks[0].busy);
    await api('POST', `/api/tasks/${first.id}/messages`, { text: 'again' });
    const next = await until(async () => spy.tasks[1]);
    expect(next.answers[0]).toMatch(/Grafana Prod is read only/);
    expect(next.prompt).toMatch(/\[from the app\] Apps with several accounts:[\s\S]*read only/);
  });
});
