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
 * A resumed session of any of them gets the instructions again when they changed since (same-brain.ts).
 *
 * Written against ACP schema 0.16 (the version Gemini CLI uses) and both programs' docs and code (Nov 2026).
 * Not run against either service yet.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentModel, Effort } from '../shared/types.js';
import { ALL_EFFORTS } from '../shared/types.js';
import type { AgentProcesses } from './agent-processes.js';
import { inlineImage } from './attachments.js';
import type { Engine, TurnRequest, TurnResult } from './engine.js';
import { stepFor } from './engine.js';
import { RpcProcess } from './jsonrpc.js';
import type { McpRunConfig } from './mcp.js';
import type { TurnToolServer } from './turn-tools.js';
import { TOOLS_SERVER } from './tools-server.js';
import { clearTemp, MAC } from './platform.js';
import { acpContext, acpTurnUsage, rulesBlock, rulesUpdate } from './same-brain.js';
import { isSignInError, signInLine } from './sign-in-errors.js';
import { TurnTiming } from './turn-timing.js';
import { relayOptions, requestKey, TurnRelay, WarmRpc, type RpcTurn, type WarmPool } from './warm-pool.js';

const PROTOCOL_VERSION = 1;
const EFFORT_IDS = new Set(ALL_EFFORTS.map((e) => e.id as string));

export type AcpAgent = 'grok' | 'gemini' | 'antigravity';

export interface AcpSetup {
  agent: AcpAgent;
  /** Finds the program on this Mac. */
  find(): Promise<string | undefined>;
  /** The app's data folder, for Gemini's own home folder. */
  dataDir: string;
  /** Antigravity: signed in with a Google account, so it runs on the plan and the API key is left out. */
  signedIn?(): Promise<boolean>;
}

const LABEL: Record<AcpAgent, string> = { grok: 'Grok', gemini: 'Gemini', antigravity: 'Antigravity' };
/** Google's settings that would steer agy or Gemini CLI away from the sign-in or key the app picked. */
const GOOGLE_ENV = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_GEMINI_BASE_URL'];

/** The command line for one session. */
export function acpArgs(agent: AcpAgent, req: Pick<TurnRequest, 'model' | 'extraDirs' | 'writeRoots'>): string[] {
  if (agent === 'grok') return ['agent', ...(req.model ? ['--model', req.model] : []), 'stdio'];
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

/** A session's program kept for its next turn, with the capabilities it said it has. */
type AcpWarm = WarmRpc<{ caps: any }>;
const COLD = Symbol('cold');

export class AcpEngine implements Engine {
  kind = 'sdk' as const;
  constructor(
    private setup: AcpSetup,
    private tools: TurnToolServer,
    private procs?: AgentProcesses,
    /** Where a session's program waits for its next turn. Without one every turn starts a new one. */
    private pool?: WarmPool,
  ) {}

  get label() {
    return LABEL[this.setup.agent];
  }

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
  async open(req: Pick<TurnRequest, 'model' | 'extraDirs' | 'writeRoots' | 'agentKey' | 'env'>, cwd: string, o: Partial<ConstructorParameters<typeof RpcProcess>[2]> = {}): Promise<{ rpc: RpcProcess; init: any }> {
    const bin = await this.setup.find();
    if (!bin) throw new Error(`${this.label} isn’t installed on this ${MAC}. In Settings > AI, choose Install.`);
    if (this.setup.agent === 'gemini' && !req.agentKey) throw new Error('Gemini needs an API key. Add one in Settings > AI.');
    // Antigravity and Grok on your plan leave the API key out, so the plan (and its full model list) is what they use.
    const plan = (this.setup.agent === 'antigravity' || this.setup.agent === 'grok') && !!(await this.setup.signedIn?.());
    const key = plan ? undefined : req.agentKey;
    if (this.setup.agent === 'antigravity' && !plan && !key) throw new Error('Antigravity isn’t signed in. In Settings > AI, sign in with Google or add a Gemini API key.');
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
    const { rpc } = await this.open({ model: '', extraDirs: [], agentKey: key }, dir);
    try {
      return acpModels(await rpc.request('session/new', { cwd: dir, mcpServers: [] }, 60_000));
    } finally {
      rpc.stop();
      clearTemp(dir);
    }
  }

  async run(req: TurnRequest): Promise<TurnResult> {
    // The session's program from its last turn, when it was kept and nothing it was started with changed (warm-pool.ts).
    const key = this.pool ? requestKey(req, { agent: this.setup.agent, bin: await this.setup.find(), plan: !!(await this.setup.signedIn?.()) }) : '';
    const warm = key && req.sessionId ? this.pool!.take<AcpWarm>(`${this.setup.agent}:${req.sessionId}`, key) : undefined;
    if (warm) {
      const r = await this.turn(req, key, warm);
      if (r !== COLD) return r;
    }
    return (await this.turn(req, key)) as TurnResult;
  }

  /** One turn, in a new program or the kept `warm` one. COLD: the kept one failed before the turn began. */
  private async turn(req: TurnRequest, key: string, warm?: AcpWarm): Promise<TurnResult | typeof COLD> {
    const own = { tools: req.tools, canUseTool: req.canUseTool, server: TOOLS_SERVER, dropped: (name: string) => req.onToolDropped?.(name) };
    const turnTools = warm ? warm.tools : this.tools.open(own);
    if (warm) turnTools.rebind(own);
    const relay = warm ? warm.relay : new TurnRelay<RpcTurn>();
    const timing = new TurnTiming(warm ? 'acp_warm' : 'acp', req.role);
    let entry: AcpWarm | undefined = warm;
    let caps: any = warm?.state?.caps || {};
    let began = false;
    let keep = false;
    /** Commands started and not finished: still running at the turn's end means background work, so it isn't kept. */
    const running = new Set<string>();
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
    let rpc: RpcProcess | undefined = warm?.rpc;
    const stop = () => {
      if (rpc && sessionId) rpc.notify('session/cancel', { sessionId });
      setTimeout(() => rpc?.stop(), 1500);
    };
    req.signal.addEventListener('abort', stop, { once: true });
    try {
      relay.cur = {
        onNotification: (method, p) => {
          if (method !== 'session/update' || (sessionId && p?.sessionId && p.sessionId !== sessionId)) return;
          const u = p?.update || {};
          // How full the session is, also while an earlier one loads (same-brain.ts).
          if (u.sessionUpdate === 'usage_update') {
            const c = acpContext(u);
            if (c.window) req.onWindow?.(c.window);
            if (c.context) req.onContext?.(c.context);
            return;
          }
          if (loading) return;
          began = true;
          timing.replied();
          if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
            text += u.content.text || '';
            // Words as they are written, for the live bubble (M06); flush() still sends the whole block.
            if (u.content.text) req.onTextDelta?.(u.content.text);
            beat('Writing reply');
          } else if (u.sessionUpdate === 'agent_thought_chunk' && u.content?.type === 'text') {
            thought += u.content.text || '';
            beat('Thinking');
          } else if (u.sessionUpdate === 'tool_call') {
            flush();
            req.onActivity?.();
            const s = acpStep(u, req.tools.map((t) => t.name), Object.keys(req.mcpServers || {}));
            const callId = typeof u.toolCallId === 'string' ? u.toolCallId : undefined;
            if (callId && u.kind === 'execute' && u.status !== 'completed' && u.status !== 'failed') running.add(callId);
            if (s) req.onStep(s.text, s.tool, callId);
            if (u.kind === 'execute') req.onToolUse?.('Bash', permissionFor(u, req.cwd).inputs[0] || {}, callId);
            // Some agents report a call only once it is over. Only a failure is certain: some call a command that exited
            // non-zero "completed".
            if (s && callId && (u.status === 'completed' || u.status === 'failed')) req.onToolResult?.(callId, u.status === 'failed', u.status === 'failed');
          } else if (u.sessionUpdate === 'tool_call_update' && typeof u.toolCallId === 'string' && (u.status === 'completed' || u.status === 'failed')) {
            running.delete(u.toolCallId);
            req.onToolResult?.(u.toolCallId, u.status === 'failed', u.status === 'failed');
          }
        },
        onRequest: (method, p) => ((began = true), this.answer(method, p, req)),
      };
      // A kept program already has the session open with this turn's settings: straight to the prompt.
      let fresh = !warm;
      if (!rpc) {
        const opened = await this.open(req, req.cwd, relayOptions(relay));
        rpc = opened.rpc;
        timing.spawned();
        entry = new WarmRpc(rpc, turnTools, relay, (method, p) => method === 'session/update' && ['agent_message_chunk', 'agent_thought_chunk', 'tool_call'].includes(p?.update?.sessionUpdate));
        caps = opened.init?.agentCapabilities || {};
        const mcpServers = acpMcpServers(turnTools, req.mcpServers, caps.mcpCapabilities);
        const auto = req.role === 'task' && req.permissionMode === 'auto';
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
          if (!sessionId) return { error: `${this.label} didn’t start a conversation.` };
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
      }
      timing.ready();
      // Gemini and Antigravity have no place for the app's instructions but the conversation itself, so a new one starts
      // with them. A resumed or kept session (Grok's too) gets them again only when they changed since it last did.
      const lead = !fresh ? rulesUpdate(req) : this.setup.agent !== 'grok' ? rulesBlock(req.system) : '';
      // It couldn't open the earlier session (no session/load, or the load failed): the new one starts from the app's recap.
      const recap = fresh && req.sessionId ? req.fallback || '' : '';
      const prompt: any[] = [{ type: 'text', text: lead + recap + req.prompt }];
      if (caps.promptCapabilities?.image) {
        for (const f of (req.attachments || []).filter(inlineImage)) prompt.push({ type: 'image', mimeType: f.mime, data: fs.readFileSync(f.path).toString('base64') });
      }
      const done = await Promise.race([
        rpc.request('session/prompt', { sessionId, prompt }),
        rpc.exited.then(() => Promise.reject(new Error(rpc!.lastWords() || `${this.label} stopped.`))),
      ]);
      // The turn's tokens, when the agent reports them: one turn's use, so no session id (it counts in full).
      const used = acpTurnUsage(done);
      if (used) req.onTokens?.(undefined, used);
      // Antigravity says it ran out of quota as a plain reply ("⚠ Individual quota reached…") and ends the turn as
      // usual. That is an error, not the task's answer.
      const limit = limitNotice(text);
      if (limit) text = '';
      flush();
      if (limit && !req.signal.aborted) return { sessionId, error: this.friendly(limit) };
      if (req.signal.aborted || done?.stopReason === 'cancelled') return { sessionId, error: 'Stopped' };
      if (done?.stopReason === 'refusal') return { sessionId, error: `${this.label} declined to go on with this.` };
      if (done?.stopReason === 'max_tokens' || done?.stopReason === 'max_turn_requests') return { sessionId, error: `${this.label} stopped: it reached its length limit. Ask it to continue.` };
      keep = !!this.pool && !!key && done?.stopReason === 'end_turn' && !running.size;
      return { sessionId };
    } catch (e) {
      flush();
      if (req.signal.aborted) return { sessionId, error: 'Stopped' };
      // The kept program stopped before it said anything for this turn: a new one takes the turn, as if none was kept.
      if (warm && !began && !warm.alive()) return COLD;
      // ACP's auth_required is error -32000; the agents also pass on their API's 401s and "API key not valid".
      if ((e as { code?: number }).code === -32000 || isSignInError((e as Error).message)) {
        return { sessionId, error: signInLine(this.label, this.setup.agent === 'gemini' || req.agentKey ? 'key' : 'plan'), signIn: true };
      }
      return { sessionId, error: this.friendly((e as Error).message) };
    } finally {
      req.signal.removeEventListener('abort', stop);
      timing.end();
      if (keep && entry && sessionId && entry.alive()) {
        entry.state = { caps };
        entry.park();
        this.pool!.keep(`${this.setup.agent}:${sessionId}`, key, entry);
      } else if (entry) entry.dispose();
      else {
        rpc?.stop();
        turnTools.close();
      }
    }
  }

  /** The agent's questions: permission prompts go through the app's rules and cards. Nothing else is offered. */
  private async answer(method: string, p: any, req: TurnRequest): Promise<unknown> {
    if (method !== 'session/request_permission') throw Object.assign(new Error('Not supported: ' + method), { code: -32601 });
    const options: any[] = Array.isArray(p?.options) ? p.options : [];
    const pick = (kinds: string[]) => kinds.map((k) => options.find((o) => o?.kind === k)).find(Boolean);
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

  private friendly(text: string): string {
    if (/Settings > AI\b/.test(text)) return text; // already says what to do
    if (isSignInError(text)) return signInLine(this.label, this.setup.agent === 'gemini' ? 'key' : 'plan');
    if (/429|quota|rate limit|resource exhausted/i.test(text)) return `${this.label} says you’ve hit your limit for now: ` + text.trim().slice(0, 200);
    return text.trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 400) || `${this.label} stopped without saying why.`;
  }
}

/** A closing message that only says the agent's plan ran out ("⚠ Individual quota reached. … Resets in 4h"), or ''. */
export function limitNotice(text: string): string {
  const t = text.trim();
  if (!t || t.length > 400) return '';
  return /^⚠/.test(t) && /quota|usage limit|rate limit|resource exhausted|\b429\b/i.test(t) ? t : '';
}
