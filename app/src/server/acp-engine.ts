/**
 * Grok, Gemini and Antigravity as main agents, through ACP (the Agent Client Protocol, agentclientprotocol.com): each turn
 * starts the maker's own unmodified program in its ACP mode and talks JSON-RPC to it over stdio.
 *
 * - Grok: xAI's Grok Build, `grok agent stdio` (docs in xai-org/grok-build, user guide 15: agent mode).
 *   Signs in with your SuperGrok or X Premium+ plan in its own flow (`grok login`, it keeps the token), or
 *   uses an xAI API key. The app's instructions go in as session rules (_meta.rules).
 * - Gemini: Google's Gemini CLI, `gemini --acp` (google-gemini/gemini-cli, docs/cli/acp-mode.md). API key only:
 *   Google's terms don't allow other apps to use a Google sign-in for Gemini CLI. It gets its own home folder
 *   in the app's data folder so your own Gemini setup is left alone. ACP has no system prompt, so the app's
 *   instructions start the first message of each conversation.
 * - Antigravity: Google's Antigravity CLI, `agy acp` (antigravity.ts). Signs in with your Google AI plan in its
 *   own browser flow and keeps the sign-in itself, or uses a Gemini API key. Like Gemini, the app's instructions
 *   start the first message; auto mode is its own `auto` mode.
 *
 * - OpenCode: `opencode acp` (opencode.ts), for OpenCode's own models, OpenRouter and Your own API. The app hands it the
 *   providers, permission rules and keys for each turn; model and effort are session config options. Like Gemini, the
 *   app's instructions start the first message. Run against OpenCode 2.4.5's free models (Dec 2026).
 *
 * Written against ACP schema 0.16 (the version Gemini CLI uses) and both programs' docs and code (Nov 2026).
 * Not run against either service yet.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentId, AgentModel, Effort, TokenUse } from '../shared/types.js';
import { AGENTS, ALL_EFFORTS, isOpencodeAgent } from '../shared/types.js';
import type { AgentProcesses } from './agent-processes.js';
import { inlineImage } from './attachments.js';
import type { Engine, TurnRequest, TurnResult } from './engine.js';
import { stepFor } from './engine.js';
import { RpcProcess } from './jsonrpc.js';
import type { McpRunConfig } from './mcp.js';
import type { TurnToolServer } from './turn-tools.js';
import { TOOLS_SERVER } from './tools-server.js';
import { clearTemp, isWin, MAC } from './platform.js';
import { codeTools, opencodeEnv, priceOf, SessionCosts, shellWrapper } from './opencode.js';

const PROTOCOL_VERSION = 1;
const EFFORT_IDS = new Set(ALL_EFFORTS.map((e) => e.id as string));

export type AcpAgent = 'grok' | 'gemini' | 'antigravity' | 'opencode';

/** What OpenCode is started with for one turn (opencode.ts opencodeSetup), with the model's price when known. */
export interface OpencodePrep {
  config: Record<string, unknown>;
  env: Record<string, string>;
  model: string;
  price?: { in: number; out: number };
}

export interface AcpSetup {
  agent: AcpAgent;
  /** Finds the program on this Mac. */
  find(): Promise<string | undefined>;
  /** The app's data folder, for Gemini's own home folder. */
  dataDir: string;
  /** Antigravity: signed in with a Google account, so it runs on the plan and the API key is left out. */
  signedIn?(): Promise<boolean>;
  /** OpenCode: the providers, keys and model for this turn's AI (OpenCode, OpenRouter or Your own API). */
  prepare?(req: { agent: AgentId; model: string; agentKey?: string; auto?: boolean; servers: string[] }): Promise<OpencodePrep>;
}

const LABEL: Record<AcpAgent, string> = { grok: 'Grok', gemini: 'Gemini', antigravity: 'Antigravity', opencode: 'OpenCode' };
/** Google's settings that would steer agy or Gemini CLI away from the sign-in or key the app picked. */
const GOOGLE_ENV = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_GEMINI_BASE_URL'];

/** The command line for one session. */
export function acpArgs(agent: AcpAgent, req: Pick<TurnRequest, 'model' | 'extraDirs' | 'writeRoots'>): string[] {
  if (agent === 'grok') return ['agent', ...(req.model ? ['--model', req.model] : []), 'stdio'];
  // OpenCode takes its model per session (session/set_config_option) and its folders from the session's cwd.
  if (agent === 'opencode') return ['acp'];
  const dirs = [...new Set([...(req.writeRoots || []), ...(req.extraDirs || [])])];
  // agy picks its model per session (session/set_config_option), not on the command line.
  if (agent === 'antigravity') return ['acp', ...dirs.flatMap((d) => ['--add-dir', d])];
  return ['--acp', ...(req.model ? ['--model', req.model] : []), ...(dirs.length ? ['--include-directories', dirs.join(',')] : [])];
}

/** MCP servers in ACP's shape. Servers the agent can't reach that way are left out. */
export function acpMcpServers(tools: { url: string; headers: Record<string, string> }, extra: Record<string, McpRunConfig> = {}, caps: any = {}): any[] {
  const headers = (h: Record<string, string>) => Object.entries(h).map(([name, value]) => ({ name, value }));
  const out: any[] = [{ type: 'http', name: TOOLS_SERVER, url: tools.url, headers: headers(tools.headers) }];
  for (const [name, c] of Object.entries(extra)) {
    if (name === TOOLS_SERVER) continue;
    if (c.type === 'stdio') out.push({ name, command: c.command, args: c.args, env: Object.entries(c.env).map(([n, value]) => ({ name: n, value })) });
    else if (c.type === 'http' && caps?.http !== false) out.push({ type: 'http', name, url: c.url, headers: headers(c.headers) });
    else if (c.type === 'sse' && caps?.sse) out.push({ type: 'sse', name, url: c.url, headers: headers(c.headers) });
  }
  return out;
}

/** The models (and effort levels) an ACP agent offers, from its session/new answer. */
export function acpModels(resp: any): AgentModel[] {
  const opts: any[] = Array.isArray(resp?.configOptions) ? resp.configOptions : [];
  const selectOf = (o: any): any[] => (Array.isArray(o?.options) ? o.options.flatMap((x: any) => (Array.isArray(x?.options) ? x.options : [x])) : []);
  const effortOpt = opts.find((o) => o?.category === 'thought_level' || o?.id === 'reasoning_effort');
  const efforts = selectOf(effortOpt).map((x) => String(x?.value || '')).filter((e) => EFFORT_IDS.has(e)) as Effort[];
  const current = EFFORT_IDS.has(String(effortOpt?.currentValue)) ? (effortOpt.currentValue as Effort) : undefined;
  const modelOpt = opts.find((o) => o?.category === 'model' || o?.id === 'model');
  let models = selectOf(modelOpt).map((x) => ({ id: String(x?.value || ''), label: String(x?.name || x?.value || '') }));
  if (!models.length && Array.isArray(resp?.models?.availableModels)) {
    models = resp.models.availableModels.map((m: any) => ({ id: String(m?.modelId || ''), label: String(m?.name || m?.modelId || '') }));
  }
  return models.filter((m) => m.id).map((m) => ({ ...m, label: prettyModel(m.label), efforts, ...(current ? { defaultEffort: current } : {}) }));
}

/** "grok-4.6" → "Grok 4.6", "anthropic/claude-sonnet-5" → "Claude Sonnet 5", "gemini-3.1-pro-preview" → "Gemini 3.1 Pro Preview". Names that already read well stay. */
export function prettyModel(s: string): string {
  if (/\s/.test(s)) return s;
  const base = s.includes('/') ? s.split('/').pop() || s : s;
  if (!/^[a-z]/.test(base)) return base;
  return base
    .split('-')
    .map((w) => (/^\d/.test(w) ? w : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}

/**
 * What a permission question is about, in the names the app's rules use (Bash, Edit, WebFetch, mcp__server__tool),
 * from an ACP tool call: its kind, its input and the files it touches.
 */
export function permissionFor(tc: any, cwd: string, servers: string[] = []): { name: string; inputs: Record<string, unknown>[] } {
  const raw = (tc?.rawInput && typeof tc.rawInput === 'object' ? tc.rawInput : {}) as Record<string, any>;
  const mcp = tc?._meta?.['gemini-cli']?.mcp;
  if (mcp?.server_name && mcp?.tool_name) return { name: `mcp__${mcp.server_name}__${mcp.tool_name}`, inputs: [raw] };
  // Antigravity titles MCP tools "Run mcp_<server>_<tool>" with single underscores, so it only reads for servers we know.
  const agy = String(tc?.title || '').trim().match(/^(?:Run\s+)?mcp_(\S+)$/);
  if (agy) {
    const s = [TOOLS_SERVER, ...servers].sort((a, b) => b.length - a.length).find((n) => agy[1].startsWith(n + '_') && agy[1].length > n.length + 1);
    if (s) return { name: `mcp__${s}__${agy[1].slice(s.length + 1)}`, inputs: [raw] };
  }
  const files: string[] = (Array.isArray(tc?.locations) ? tc.locations : []).map((l: any) => String(l?.path || '')).filter(Boolean);
  const named = String(raw.file_path || raw.path || raw.absolute_path || raw.target_file || '');
  if (named) files.push(named);
  switch (tc?.kind) {
    case 'execute':
      return {
        name: 'Bash',
        inputs: [
          {
            command: String(raw.command || raw.cmd || tc?.title || ''),
            ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
            ...(typeof raw.toolSummary === 'string' ? { toolSummary: raw.toolSummary } : {}),
          },
        ],
      };
    case 'edit':
    case 'delete':
    case 'move':
      return { name: 'Edit', inputs: (files.length ? files : [cwd]).map((f) => ({ file_path: path.resolve(cwd, f) })) };
    case 'read':
      return { name: 'Read', inputs: [{ file_path: files[0] ? path.resolve(cwd, files[0]) : cwd }] };
    case 'search':
      return { name: 'Grep', inputs: [raw] };
    case 'fetch':
      return { name: 'WebFetch', inputs: [{ url: String(raw.url || tc?.title || '') }] };
    case 'think':
      return { name: 'TodoWrite', inputs: [raw] };
    default: {
      // Grok names MCP tools "server/tool" or "mcp__server__tool" in the title; anything else is asked about by title.
      const t = String(tc?.title || 'a tool');
      const m = t.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/) || t.match(/^([\w-]+)\/([\w-]+)$/);
      return { name: m ? `mcp__${m[1]}__${m[2]}` : t, inputs: [raw] };
    }
  }
}

/** One plain step for the task's list, from an ACP tool call. `own` are the app's tool names, however the agent titles them. */
export function acpStep(tc: any, own: string[] = [], servers: string[] = []): { text: string; tool: string } | null {
  const p = permissionFor(tc, '/', servers);
  const first = p.inputs[0] || {};
  const mine = tc?.kind === 'other' || !tc?.kind ? own.find((n) => p.name === n || p.name.endsWith('__' + n)) : undefined;
  if (mine) {
    const s = stepFor(`mcp__${TOOLS_SERVER}__` + mine, first as Record<string, any>);
    return s ? { text: s, tool: `mcp__${TOOLS_SERVER}__` + mine } : null;
  }
  if (p.name === 'TodoWrite') return null;
  if (p.name.startsWith('mcp__')) {
    const s = stepFor(p.name, first as Record<string, any>);
    return s ? { text: s, tool: p.name } : null;
  }
  const s = ['Bash', 'Edit', 'Read', 'WebFetch'].includes(p.name) ? stepFor(p.name, first as Record<string, any>) : null;
  const title = String(tc?.title || '').trim();
  return { text: s && !/^(Read|Edited) $/.test(s) ? s : title.slice(0, 80) || 'Used a tool', tool: p.name };
}

export class AcpEngine implements Engine {
  kind = 'sdk' as const;
  constructor(
    private setup: AcpSetup,
    private tools: TurnToolServer,
    private procs?: AgentProcesses,
  ) {}

  get label() {
    return LABEL[this.setup.agent];
  }

  /** The name a turn's errors use: OpenRouter or Your own API when OpenCode runs them, so you know which to check. */
  private labelOf(agent?: AgentId) {
    return this.setup.agent === 'opencode' && agent && isOpencodeAgent(agent) ? AGENTS[agent].label : this.label;
  }

  /** Each OpenCode session's running cost, so a turn's own cost can be worked out. */
  private costs = new SessionCosts();

  /** Gemini's own home folder, set to use an API key, so it never touches your ~/.gemini. */
  private geminiHome(): string {
    const home = path.join(this.setup.dataDir, 'gemini', 'home');
    const dir = path.join(home, '.gemini');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'settings.json');
    if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }, null, 2));
    return home;
  }

  env(key?: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
    if (this.setup.agent === 'grok') {
      delete env.XAI_API_KEY;
      if (key) env.XAI_API_KEY = key;
    } else if (this.setup.agent === 'antigravity') {
      for (const k of GOOGLE_ENV) delete env[k];
      // The app installs agy and updates it on Install; agy shouldn't replace itself in the middle of a turn.
      env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
      if (key) env.GEMINI_API_KEY = key;
    } else {
      for (const k of GOOGLE_ENV) delete env[k];
      env.GEMINI_CLI_HOME = this.geminiHome();
      if (key) env.GEMINI_API_KEY = key;
    }
    return env;
  }

  /** Starts the program, says hello and signs in. The caller stops it. */
  async open(req: Pick<TurnRequest, 'model' | 'extraDirs' | 'writeRoots' | 'agentKey' | 'env'> & Partial<Pick<TurnRequest, 'agent' | 'permissionMode' | 'role' | 'mcpServers'>>, cwd: string, o: Partial<ConstructorParameters<typeof RpcProcess>[2]> = {}): Promise<{ rpc: RpcProcess; init: any; prep?: OpencodePrep }> {
    const bin = await this.setup.find();
    if (!bin) throw new Error(`${this.label} isn’t installed on this ${MAC}. In Settings, Agents and models, choose Install.`);
    if (this.setup.agent === 'opencode') {
      if (!this.setup.prepare) throw new Error('OpenCode can’t run here.');
      const prep = await this.setup.prepare({ agent: req.agent || 'opencode', model: req.model, agentKey: req.agentKey, auto: req.role === 'task' && req.permissionMode === 'auto', servers: Object.keys(req.mcpServers || {}) });
      const home = path.join(this.setup.dataDir, 'opencode');
      // Commands get your own folders back through this shell (opencode.ts); Windows has no XDG folders to give back.
      const env = opencodeEnv({ ...process.env, ...req.env }, home, prep, isWin ? process.env.SHELL || '' : shellWrapper(home));
      if (isWin) for (const k of ['SHELL', 'SURFERS_SHELL']) if (!env[k]) delete env[k];
      const rpc = new RpcProcess(bin, acpArgs('opencode', req), { cwd, env, jsonrpcField: true, procs: this.procs, ...o });
      try {
        const init = await rpc.request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'surfers', title: 'Surfers', version: '0.1.0' } }, 60_000);
        return { rpc, init, prep };
      } catch (e) {
        rpc.stop();
        throw e;
      }
    }
    if (this.setup.agent === 'gemini' && !req.agentKey) throw new Error('Gemini needs an API key. Add one in Settings, Agents and models.');
    // Antigravity and Grok on your plan leave the API key out, so the plan (and its full model list) is what they use.
    const plan = (this.setup.agent === 'antigravity' || this.setup.agent === 'grok') && !!(await this.setup.signedIn?.());
    const key = plan ? undefined : req.agentKey;
    if (this.setup.agent === 'antigravity' && !plan && !key) throw new Error('Antigravity isn’t signed in. In Settings, Agents and models, sign in with Google or add a Gemini API key.');
    const rpc = new RpcProcess(bin, acpArgs(this.setup.agent, req), { cwd, env: this.env(key, req.env), jsonrpcField: true, procs: this.procs, ...o });
    try {
      const init = await rpc.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'surfers', title: 'Surfers', version: '0.1.0' },
      }, 60_000);
      if (this.setup.agent !== 'grok' && key) await rpc.request('authenticate', { methodId: 'gemini-api-key', _meta: { 'api-key': key } }, 60_000);
      return { rpc, init };
    } catch (e) {
      rpc.stop();
      throw e;
    }
  }

  /**
   * Antigravity's Google sign-in: agy opens your browser and waits for you there. Resolves once you've signed in,
   * rejects if it failed or `signal` stopped it (Cancel). Never run by tests against the real agy.
   */
  async signIn(signal: AbortSignal): Promise<void> {
    const bin = await this.setup.find();
    if (!bin) throw new Error('Install Antigravity CLI first.');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-signin-'));
    const rpc = new RpcProcess(bin, acpArgs(this.setup.agent, { model: '', extraDirs: [] }), { cwd: dir, env: this.env(), jsonrpcField: true, procs: this.procs });
    const stop = () => rpc.stop();
    signal.addEventListener('abort', stop, { once: true });
    try {
      await rpc.request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'surfers', title: 'Surfers', version: '0.1.0' } }, 60_000);
      await rpc.request('authenticate', { methodId: 'oauth-personal' }, 10 * 60 * 1000);
    } catch (e) {
      if (signal.aborted) throw new Error('Stopped');
      throw new Error(/denied|cancel/i.test((e as Error).message) ? 'The sign-in was cancelled in the browser.' : (e as Error).message.slice(0, 240) || 'The sign-in didn’t finish.');
    } finally {
      signal.removeEventListener('abort', stop);
      rpc.stop();
      clearTemp(dir);
    }
  }

  /** Antigravity's sign-out, through agy's own ACP logout. */
  async signOut(): Promise<void> {
    const bin = await this.setup.find();
    if (!bin) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-signout-'));
    const rpc = new RpcProcess(bin, acpArgs(this.setup.agent, { model: '', extraDirs: [] }), { cwd: dir, env: this.env(), jsonrpcField: true, procs: this.procs });
    try {
      await rpc.request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'surfers', title: 'Surfers', version: '0.1.0' } }, 60_000);
      await rpc.request('logout', {}, 30_000);
    } finally {
      rpc.stop();
      clearTemp(dir);
    }
  }

  /** The models this agent offers: a throwaway session in an empty folder, read, then stopped. */
  async models(key?: string): Promise<AgentModel[]> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-models-'));
    const { rpc } = await this.open({ model: '', extraDirs: [], agentKey: key, agent: this.setup.agent === 'opencode' ? 'opencode' : undefined }, dir);
    try {
      return acpModels(await rpc.request('session/new', { cwd: dir, mcpServers: [] }, 60_000));
    } finally {
      rpc.stop();
      clearTemp(dir);
    }
  }

  async run(req: TurnRequest): Promise<TurnResult> {
    const turnTools = this.tools.open({ tools: req.tools, canUseTool: req.canUseTool, server: TOOLS_SERVER });
    let sessionId = req.sessionId;
    let loading = false;
    let text = '';
    let thought = '';
    const flush = () => {
      if (thought.trim()) req.onThinking?.(thought.trim());
      if (text.trim()) req.onText(text.trim());
      text = '';
      thought = '';
    };
    let lastBeat = 0;
    const beat = (detail?: string) => {
      const now = Date.now();
      if (now - lastBeat >= 1000) {
        lastBeat = now;
        req.onActivity?.(detail);
      }
    };
    let rpc: RpcProcess | undefined;
    // OpenCode: its running session total (usage_update), and how full the session is.
    let costTotal: number | undefined;
    const pendingTools = new Map<string, any>();
    const label = this.labelOf(req.agent);
    const stop = () => {
      if (rpc && sessionId) rpc.notify('session/cancel', { sessionId });
      setTimeout(() => rpc?.stop(), 1500);
    };
    req.signal.addEventListener('abort', stop, { once: true });
    try {
      const opened = await this.open(req, req.cwd, {
        onNotification: (method, p) => {
          if (method !== 'session/update' || loading || (sessionId && p?.sessionId && p.sessionId !== sessionId)) return;
          const u = p?.update || {};
          if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
            text += u.content.text || '';
            // Words as they are written, for the live bubble (M06); flush() still sends the whole block.
            if (u.content.text) req.onTextDelta?.(u.content.text);
            beat('Writing reply');
          } else if (u.sessionUpdate === 'agent_thought_chunk' && u.content?.type === 'text') {
            thought += u.content.text || '';
            beat('Thinking');
          } else if (u.sessionUpdate === 'usage_update' && this.setup.agent === 'opencode') {
            if (typeof u.used === 'number' && u.used > 0) req.onContext?.(u.used);
            if (typeof u.size === 'number' && u.size > 0) req.onWindow?.(u.size);
            if (typeof u.cost?.amount === 'number') costTotal = u.cost.amount;
          } else if (u.sessionUpdate === 'tool_call') {
            flush();
            req.onActivity?.();
            // OpenCode announces a tool before its input is known ("read", {}): the step waits for the update with it.
            if (this.setup.agent === 'opencode' && !hasInput(u)) return void pendingTools.set(String(u.toolCallId), u);
            const s = acpStep(u, req.tools.map((t) => t.name), Object.keys(req.mcpServers || {}));
            if (s) req.onStep(s.text, s.tool);
          } else if (u.sessionUpdate === 'tool_call_update' && pendingTools.has(String(u.toolCallId))) {
            const first = pendingTools.get(String(u.toolCallId));
            const merged = { ...first, ...u, kind: u.kind || first.kind, title: u.title || first.title, rawInput: hasInput(u) ? u.rawInput : first.rawInput };
            if (!hasInput(merged) && u.status !== 'completed' && u.status !== 'failed') return;
            pendingTools.delete(String(u.toolCallId));
            // A Code Mode script: one step per MCP tool it calls, in the app's own words ("Saved a note to memory").
            const called = typeof merged.rawInput?.code === 'string' ? codeTools(merged.rawInput.code) : [];
            if (called.length) {
              for (const name of called) req.onStep(stepFor(name, {}) || `Used ${name.split('__').pop()}`, name);
              return;
            }
            // A script that only looks up which tools there are: nothing to show.
            if (typeof merged.rawInput?.code === 'string') return;
            const s = acpStep(merged, req.tools.map((t) => t.name), Object.keys(req.mcpServers || {}));
            if (s) req.onStep(s.text, s.tool);
          }
        },
        onRequest: (method, p) => this.answer(method, p, req),
      });
      rpc = opened.rpc;
      const caps = opened.init?.agentCapabilities || {};
      const mcpServers = acpMcpServers(turnTools, req.mcpServers, caps.mcpCapabilities);
      const auto = req.role === 'task' && req.permissionMode === 'auto';
      let fresh = true;
      let newSession: any;
      if (sessionId && caps.loadSession) {
        loading = true;
        // Its answer may carry the session's options (model, effort), the same as a new session's.
        const ok = await rpc.request('session/load', { sessionId, cwd: req.cwd, mcpServers }, 120_000).then((r) => ((newSession = r), true), () => false);
        loading = false;
        fresh = !ok;
      }
      if (fresh) {
        const meta = this.setup.agent === 'grok' ? { _meta: { rules: req.system, ...(auto ? { autoMode: true } : {}) } } : {};
        const s = (newSession = await rpc.request('session/new', { cwd: req.cwd, mcpServers, ...meta }, 120_000));
        sessionId = String(s?.sessionId || '');
        if (!sessionId) return { error: `${label} didn’t start a conversation.` };
      }
      if (this.setup.agent === 'opencode') {
        // OpenCode takes its model and effort per session, as config options.
        const opts: any[] = Array.isArray(newSession?.configOptions) ? newSession.configOptions : [];
        const optId = (cat: string, id: string) => opts.find((o) => o?.category === cat || o?.id === id)?.id;
        const model = opened.prep?.model;
        if (model) {
          const r: any = await rpc.request('session/set_config_option', { sessionId, configId: optId('model', 'model') || 'model', value: model }, 15_000).catch((e) => ({ error: e }));
          if (r?.error) return { sessionId, error: `${label} couldn’t switch to ${req.model}: ${String((r.error as Error).message || '').slice(0, 200)}` };
          // The effort choices belong to the model, so they're read from the answer to the switch.
          const after: any[] = Array.isArray(r?.configOptions) ? r.configOptions : opts;
          const effortId = after.find((o) => o?.category === 'thought_level' || o?.id === 'effort')?.id;
          if (effortId && EFFORT_IDS.has(req.effort)) await rpc.request('session/set_config_option', { sessionId, configId: effortId, value: req.effort }, 15_000).catch(() => undefined);
        }
      }
      if (this.setup.agent === 'grok') {
        const opts: any[] = Array.isArray(newSession?.configOptions) ? newSession.configOptions : [];
        const optId = (cat: string, id: string) => opts.find((o) => o?.category === cat || o?.id === id)?.id;
        if (req.model) await rpc.request('session/set_config_option', { sessionId, configId: optId('model', 'model') || 'model', value: req.model }, 15_000).catch(() => undefined);
        if (EFFORT_IDS.has(req.effort)) await rpc.request('session/set_config_option', { sessionId, configId: optId('thought_level', 'reasoning_effort') || 'reasoning_effort', value: req.effort }, 15_000).catch(() => undefined);
      }
      if (this.setup.agent === 'antigravity') {
        // agy takes its model, effort and auto mode per session.
        const opts: any[] = Array.isArray(newSession?.configOptions) ? newSession.configOptions : [];
        const optId = (cat: string, id: string) => opts.find((o) => o?.category === cat || o?.id === id)?.id;
        const set = (configId: string | undefined, value: string) => (configId ? rpc!.request('session/set_config_option', { sessionId, configId, value }, 15_000).catch(() => undefined) : undefined);
        if (req.model) await set(optId('model', 'model') || 'model', req.model);
        if (EFFORT_IDS.has(req.effort)) await set(optId('thought_level', 'reasoning_effort'), req.effort);
        if (auto) await rpc.request('session/set_mode', { sessionId, modeId: 'auto' }, 15_000).catch(() => undefined);
      }
      // Gemini and Antigravity have no place for the app's instructions but the conversation itself, so a new one starts with them.
      const lead = fresh && this.setup.agent !== 'grok' ? `<instructions from Surfers>\n${req.system}\n</instructions from Surfers>\n\n` : '';
      // It couldn't open the earlier session (no session/load, or the load failed): the new one starts from the app's recap.
      const recap = fresh && req.sessionId ? req.fallback || '' : '';
      const prompt: any[] = [{ type: 'text', text: lead + recap + req.prompt }];
      if (caps.promptCapabilities?.image) {
        for (const f of (req.attachments || []).filter(inlineImage)) prompt.push({ type: 'image', mimeType: f.mime, data: fs.readFileSync(f.path).toString('base64') });
      }
      const done = await Promise.race([
        rpc.request('session/prompt', { sessionId, prompt }),
        rpc.exited.then(() => Promise.reject(new Error(rpc!.lastWords() || `${label} stopped.`))),
      ]);
      if (this.setup.agent === 'opencode') this.tokens(done?.usage, sessionId!, fresh, costTotal, opened.prep?.price, req);
      // Antigravity says it ran out of quota as a plain reply ("⚠ Individual quota reached…") and ends the turn as
      // usual. That is an error, not the task's answer.
      const limit = limitNotice(text);
      if (limit) text = '';
      flush();
      if (limit && !req.signal.aborted) return { sessionId, error: this.friendly(limit, req.agent) };
      if (req.signal.aborted || done?.stopReason === 'cancelled') return { sessionId, error: 'Stopped' };
      if (done?.stopReason === 'refusal') return { sessionId, error: `${label} declined to go on with this.` };
      if (done?.stopReason === 'max_tokens' || done?.stopReason === 'max_turn_requests') return { sessionId, error: `${label} stopped: it reached its length limit. Ask it to continue.` };
      return { sessionId };
    } catch (e) {
      flush();
      if (req.signal.aborted) return { sessionId, error: 'Stopped' };
      return { sessionId, error: this.friendly((e as Error).message, req.agent) };
    } finally {
      req.signal.removeEventListener('abort', stop);
      rpc?.stop();
      turnTools.close();
    }
  }

  /** The agent's questions: permission prompts go through the app's rules and cards. Nothing else is offered. */
  private async answer(method: string, p: any, req: TurnRequest): Promise<unknown> {
    if (method !== 'session/request_permission') throw Object.assign(new Error('Not supported: ' + method), { code: -32601 });
    const options: any[] = Array.isArray(p?.options) ? p.options : [];
    const pick = (kinds: string[]) => kinds.map((k) => options.find((o) => o?.kind === k)).find(Boolean);
    // OpenCode asks about a Code Mode script that calls MCP tools: each tool it calls, except the app's own, through the app's rules.
    const code = this.setup.agent === 'opencode' && typeof p?.toolCall?.rawInput?.code === 'string' ? codeTools(p.toolCall.rawInput.code) : [];
    if (code.length) {
      let ok = true;
      for (const name of code.filter((n) => !n.startsWith(`mcp__${TOOLS_SERVER}__`))) {
        if (!(await req.canUseTool(name, {})).allow) {
          ok = false;
          break;
        }
      }
      const o = ok ? pick(['allow_once', 'allow_always']) : pick(['reject_once', 'reject_always']);
      return o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : { outcome: { outcome: 'cancelled' } };
    }
    const what = permissionFor(p?.toolCall, req.cwd, Object.keys(req.mcpServers || {}));
    // The app's own tools never need a second OK, however the agent names them.
    const title = String(p?.toolCall?.title || '');
    // Only for tool calls of no known kind: a command or edit that mentions "remember" is still a command or edit.
    const known = ['Bash', 'Edit', 'Read', 'Grep', 'WebFetch', 'TodoWrite'].includes(what.name);
    const ours = !known && req.tools.some((t) => what.name === t.name || what.name.endsWith('__' + t.name) || title === t.name || title.endsWith('/' + t.name) || title.endsWith('__' + t.name));
    let allow = what.name.startsWith(`mcp__${TOOLS_SERVER}__`) || ours;
    if (!allow) {
      allow = true;
      for (const input of what.inputs) {
        const r = await req.canUseTool(what.name, input);
        if (!r.allow) {
          allow = false;
          break;
        }
      }
    }
    const o = allow ? pick(['allow_once', 'allow_always']) : pick(['reject_once', 'reject_always']);
    return o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : { outcome: { outcome: 'cancelled' } };
  }

  /**
   * OpenCode's tokens for the turn (session/prompt's usage) with its cost: OpenCode's own figure when it has one, else
   * the model's listed price. Reported as a turn on its own (no session id), so it counts in full.
   */
  private tokens(usage: any, sessionId: string, fresh: boolean, costTotal: number | undefined, price: OpencodePrep['price'], req: TurnRequest) {
    if (!usage || typeof usage !== 'object') return;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
    const cacheRead = n(usage.cachedReadTokens);
    const t: TokenUse = { input: n(usage.inputTokens), cacheWrite: n(usage.cachedWriteTokens), cacheRead, output: n(usage.outputTokens) + n(usage.thoughtTokens) };
    if (!t.input && !t.output && !t.cacheRead) return;
    const own = this.costs.turn(sessionId, costTotal, fresh);
    const cost = own || priceOf(t, price);
    req.onTokens?.(undefined, cost ? { ...t, cost } : t);
  }

  private friendly(text: string, agent?: AgentId): string {
    if (/Settings, Agents and models/.test(text)) return text; // already says what to do
    if (this.setup.agent === 'opencode') return opencodeTrouble(text, agent);
    if (/auth|401|403|sign.?in|log.?in|api key|credential|unauthori[sz]ed/i.test(text)) {
      if (this.setup.agent === 'grok') return 'Grok isn’t signed in. In Settings, Agents and models, sign in with Grok or add an xAI API key.';
      if (this.setup.agent === 'antigravity') return 'Antigravity isn’t signed in. In Settings, Agents and models, sign in with Google or add a Gemini API key.';
      return 'Gemini didn’t accept the API key. Check it in Settings, Agents and models.';
    }
    if (/429|quota|rate limit|resource exhausted/i.test(text)) return `${this.label} says you’ve hit your limit for now: ` + text.trim().slice(0, 200);
    return text.trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 400) || `${this.label} stopped without saying why.`;
  }
}

/** A tool call that already says what it works on: some input, or files it touches. */
const hasInput = (tc: any) => {
  const r = tc?.rawInput;
  // OpenCode's shell starts out knowing only its folder ({ cwd }): the command comes in the next update.
  if (tc?.kind === 'execute') return typeof r?.command === 'string' && !!r.command.trim();
  return (!!r && typeof r === 'object' && Object.keys(r).length > 0) || (Array.isArray(tc?.locations) && tc.locations.length > 0);
};

/** OpenCode's errors in plain words, naming the AI to check: OpenCode, OpenRouter or Your own API. */
export function opencodeTrouble(text: string, agent?: AgentId): string {
  const a = agent && isOpencodeAgent(agent) ? agent : 'opencode';
  const where = 'Check it in Settings, AI & Usage.';
  if (/\b402\b|insufficient (credits|balance|funds)|out of credit|payment required/i.test(text)) {
    if (a === 'openrouter') return 'Your OpenRouter credit ran out. Top up at openrouter.ai/settings/credits, then try again.';
    if (a === 'opencode') return 'Your OpenCode Console balance ran out. Top up at opencode.ai, then try again.';
    return 'The endpoint says the account is out of credit. Top it up, then try again.';
  }
  if (/\b(401|403)\b|unauthori[sz]ed|invalid.{0,20}(api.?key|token)|authentication/i.test(text)) {
    if (a === 'openrouter') return `OpenRouter didn’t accept the key. ${where}`;
    if (a === 'opencode') return `OpenCode didn’t accept the key. ${where}`;
    return `The endpoint didn’t accept the key. ${where}`;
  }
  if (/\b404\b/.test(text) && a === 'custom') return `The endpoint didn’t find that model or URL. ${where}`;
  if (/\b429\b|rate.?limit|too many requests/i.test(text)) return `${AGENTS[a].label} says you’ve hit a rate limit for now: ${text.trim().slice(0, 200)}`;
  if (/ECONNREFUSED|fetch failed|ENOTFOUND|connect/i.test(text) && a === 'custom') return `Couldn’t reach the endpoint. If it runs on this ${MAC}, check it’s running. ${where}`;
  return text.replace(/^Internal error:\s*/i, '').trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 400) || `${AGENTS[a].label} stopped without saying why.`;
}

/** A closing message that only says the agent's plan ran out ("⚠ Individual quota reached. … Resets in 4h"), or ''. */
export function limitNotice(text: string): string {
  const t = text.trim();
  if (!t || t.length > 400) return '';
  return /^⚠/.test(t) && /quota|usage limit|rate limit|resource exhausted|\b429\b/i.test(t) ? t : '';
}
