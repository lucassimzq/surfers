/**
 * Grok, Gemini and Antigravity as main agents, through ACP (the Agent Client Protocol, agentclientprotocol.com): each turn
 * starts the maker's own unmodified program in its ACP mode and talks JSON-RPC to it over stdio. Antigravity's stays
 * open for the conversation's next message (KeepOptions); the others stop when the turn ends.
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
 * - OpenCode: `opencode acp` (opencode.ts), for OpenCode's own models, OpenRouter and Your own API. The app hands it the
 *   providers, permission rules and keys for each turn; model and effort are session config options. Like Gemini, the
 *   app's instructions start the first message, and it stops when the turn ends. Run against OpenCode's free models.
 *
 * Written against ACP schema 0.16 (the version Gemini CLI uses) and both programs' docs and code (Nov 2026).
 * Not run against either service yet.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentId, AgentModel, Effort, TokenUse } from '../shared/types.js';
import { AGENTS, ALL_EFFORTS, isOpencodeAgent } from '../shared/types.js';
import type { AgentProcesses } from './agent-processes.js';
import { inlineImage } from './attachments.js';
import type { Engine, LiveTurn, MovedEnd, TurnRequest, TurnResult } from './engine.js';
import { LIVE_AGENTS } from '../shared/live.js';
import { movedResult, stepFor } from './engine.js';
import { type RequestHandler, RpcProcess } from './jsonrpc.js';
import { type KeepOptions, type KeptProgram, KeptPrograms } from './kept-programs.js';
import type { McpRunConfig } from './mcp.js';
import { NO_TURN, type TurnToolHandle, type TurnTools, type TurnToolServer } from './turn-tools.js';
import { TOOLS_SERVER } from './tools-server.js';
import { alive, clearTemp, isWin, killTree, MAC } from './platform.js';
import { folderInstructions, leftRunning, opencodeAsk, opencodeEnv, opencodeMcpTool, ownServers, priceOf, refusedPrompt, SessionCosts, shellWrapper, toolOf } from './opencode.js';
import { type FolderPrograms, folderPrograms } from './folder-programs.js';
import { isSignInError, signInLine } from './sign-in-errors.js';
import { TurnTiming } from './turn-timing.js';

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
  /** OpenRouter: what a key that works has left of its limit. Fails when OpenRouter refuses the key. */
  askKey?(key: string): Promise<{ left?: number }>;
  /** OpenCode: the providers, keys and model for this turn's AI (OpenCode, OpenRouter or Your own API). */
  prepare?(req: { agent: AgentId; model: string; agentKey?: string; servers: string[]; instructions: string[] }): Promise<OpencodePrep>;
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
  // OpenCode sends its own name for the tool along, the same through the whole call.
  const mcpTool = opencodeMcpTool(tc?.name, servers);
  if (mcpTool) return { name: mcpTool, inputs: [raw] };
  // Antigravity titles MCP tools "Run mcp_<server>_<tool>" with single underscores, so it only reads for servers we know.
  const agy = String(tc?.title || '').trim().match(/^(?:Run\s+)?mcp_(\S+)$/);
  if (agy) {
    const own = toolOf(agy[1], servers);
    if (own) return { name: own, inputs: [raw] };
  }
  // Since 2026-12 Antigravity calls them through one tool of its own, sent as something it runs ("MCP Tool finish").
  // Read as a command, the app's own tools were turned away, and other apps' tools missed their rules.
  if (typeof raw.ServerName === 'string' && typeof raw.ToolName === 'string' && raw.ServerName && raw.ToolName && raw.command === undefined && raw.cmd === undefined)
    return { name: `mcp__${raw.ServerName}__${raw.ToolName}`, inputs: [raw.Arguments && typeof raw.Arguments === 'object' ? raw.Arguments : {}] };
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

/** A tool of one of your own MCP servers, whatever it's called: one named like the app's is still asked about. */
const isYours = (name: string, servers: string[]) => servers.some((s) => s !== TOOLS_SERVER && name.startsWith(`mcp__${s}__`));

/** One plain step for the task's list, from an ACP tool call. `own` are the app's tool names, however the agent titles them. */
export function acpStep(tc: any, own: string[] = [], servers: string[] = []): { text: string; tool: string } | null {
  const p = permissionFor(tc, '/', servers);
  const first = p.inputs[0] || {};
  const mine = (tc?.kind === 'other' || !tc?.kind) && !isYours(p.name, servers) ? own.find((n) => p.name === n || p.name.endsWith('__' + n)) : undefined;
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

/** The turn a program works for: what it says and asks goes there. */
interface Turn {
  news(method: string, params: any): void;
  question: RequestHandler;
}

/** News that it is at work, not only about itself (its commands, its settings). */
const AT_WORK = new Set(['agent_message_chunk', 'agent_thought_chunk', 'tool_call']);

/** What a turn's questions led to so far. */
interface Asks {
  /** Allowed calls: OpenCode asks twice about one that also reaches outside its folder. */
  allowed: Set<string>;
  /** Why the latest calls were refused, for the AIs whose turn ends there, which aren't told by their own question. */
  refused: string[];
}
/** How often one turn goes on after a refusal. */
const MAX_REFUSALS = 8;
/** Goes with the result of a command OpenCode may have told about already, so its answer isn't said twice. */
const ALREADY = 'If your last message already covers this, reply with only: DONE';
const isDone = (text: string) => /^\W*done\W*$/i.test(text.trim());

/** Stops a command OpenCode moved aside, and what it started: OpenCode gives each one a process group of its own. */
function stopCommand(pid: number): void {
  try {
    if (!isWin) return void process.kill(-pid, 'SIGTERM');
  } catch {
    // Not a group: just the process.
  }
  killTree(pid);
}

/** The end of a file, or nothing when it can't be read. */
function tailOf(file: string, bytes = 8000): string | undefined {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, bytes));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      return buf.toString('utf8').trimEnd() || undefined;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/** The program with one conversation open. */
class AcpProgram implements KeptProgram {
  rpc?: RpcProcess;
  /** What it said it can do. */
  caps: any = {};
  /** None between turns: a program that starts working on its own then is stopped. */
  turn?: Turn;

  /** OpenCode: what it was started with. */
  prep?: OpencodePrep;

  constructor(readonly tools: TurnToolHandle) {}

  onNotification = (method: string, p: any) => {
    if (this.turn) this.turn.news(method, p);
    else if (AT_WORK.has(p?.update?.sessionUpdate)) this.stop();
  };

  onRequest: RequestHandler = async (method, p) => {
    if (this.turn) return this.turn.question(method, p);
    this.stop();
    throw new Error('No turn is running.');
  };

  get ended() {
    return this.rpc?.exited ?? Promise.resolve();
  }

  alive() {
    return !!this.rpc?.running;
  }

  stop() {
    this.rpc?.stop();
    this.tools.close();
  }
}

export class AcpEngine implements Engine {
  kind = 'sdk' as const;
  private kept?: KeptPrograms<AcpProgram>;
  /** Goes up with every sign-in, sign-out and new version (renew). */
  private build = 0;

  constructor(
    private setup: AcpSetup,
    private tools: TurnToolServer,
    private procs?: AgentProcesses,
    /** Leaves the program open for the conversation's next message, which then skips starting it. */
    keep?: KeepOptions,
  ) {
    if (keep) this.kept = new KeptPrograms(keep);
  }

  /** Signed in or out, or updated: programs still open have the old sign-in or version, so no later turn uses one. A turn going on ends in peace. */
  renew(): void {
    this.build++;
    this.kept?.clear();
  }

  release(sessionId: string): void {
    this.kept?.stop(sessionId);
  }

  get label() {
    return LABEL[this.setup.agent];
  }

  /** The name a turn's errors use: OpenRouter or Your own API when OpenCode runs them, so you know which to check. */
  private labelOf(agent?: AgentId) {
    return this.setup.agent === 'opencode' && agent && isOpencodeAgent(agent) ? AGENTS[agent].label : this.label;
  }

  /** Each OpenCode session's running cost, so a turn's own cost can be worked out. */
  private costs = new SessionCosts();

  /**
   * Gemini's own home folder, so it never touches your ~/.gemini: set to use an API key, and to leave a folder's own
   * settings, tool servers and hooks alone (folder trust, which nobody grants here).
   */
  private geminiHome(): string {
    const home = path.join(this.setup.dataDir, 'gemini', 'home');
    const dir = path.join(home, '.gemini');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'settings.json');
    let have: any = {};
    try {
      have = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
    } catch {
      // Not there yet, or unreadable: written below.
    }
    const s = have.security || {};
    if (!s.auth?.selectedType || s.folderTrust?.enabled !== true) {
      fs.writeFileSync(file, JSON.stringify({ ...have, security: { ...s, auth: { selectedType: 'gemini-api-key', ...s.auth }, folderTrust: { ...s.folderTrust, enabled: true } } }, null, 2));
    }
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
  async open(
    req: Pick<TurnRequest, 'model' | 'extraDirs' | 'writeRoots' | 'agentKey' | 'env'> & Partial<Pick<TurnRequest, 'agent' | 'permissionMode' | 'role' | 'mcpServers'>>,
    cwd: string,
    o: Partial<ConstructorParameters<typeof RpcProcess>[2]> = {},
  ): Promise<{ rpc: RpcProcess; init: any; prep?: OpencodePrep }> {
    const bin = await this.setup.find();
    if (!bin) throw new Error(`${this.label} isn’t installed on this ${MAC}. In Settings > AI, choose Install.`);
    if (this.setup.agent === 'opencode') return this.openOpencode(bin, req, cwd, o);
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

  /** Starts OpenCode for one turn, with that turn's providers, keys and rules (opencode.ts). Nothing to sign in to. */
  private async openOpencode(bin: string, req: Parameters<AcpEngine['open']>[0], cwd: string, o: Partial<ConstructorParameters<typeof RpcProcess>[2]>): Promise<{ rpc: RpcProcess; init: any; prep: OpencodePrep }> {
    if (!this.setup.prepare) throw new Error('OpenCode can’t run here.');
    const prep = await this.setup.prepare({ agent: req.agent || 'opencode', model: req.model, agentKey: req.agentKey, servers: Object.keys(req.mcpServers || {}), instructions: folderInstructions([cwd, ...(req.writeRoots || [])]) });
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
      this.renew();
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
    this.renew();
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
    const { rpc } = await this.open({ model: '', extraDirs: [], agentKey: key, ...(this.setup.agent === 'opencode' ? { agent: 'opencode' as const } : {}) }, dir);
    try {
      return acpModels(await rpc.request('session/new', { cwd: dir, mcpServers: [] }, 60_000));
    } finally {
      rpc.stop();
      clearTemp(dir);
    }
  }

  async run(req: TurnRequest): Promise<TurnResult> {
    const key = this.kept ? await this.keyFor(req) : '';
    const open = req.sessionId ? this.kept?.take(req.sessionId, key) : undefined;
    // One that failed before it got going leaves the message to a new one.
    return (open && (await this.turn(req, key, open))) || (await this.turn(req, key))!;
  }

  /**
   * Everything the program was started with and its conversation opened with. A turn that needs any of it different
   * (another model, folder, tool or key) gets a new program, so one left open never changes what a turn is.
   */
  private async keyFor(req: TurnRequest): Promise<string> {
    const bin = (await this.setup.find()) || '';
    const what = [
      this.build,
      bin,
      // You may have updated it yourself.
      fs.statSync(bin, { throwIfNoEntry: false })?.mtimeMs,
      !!(await this.setup.signedIn?.()),
      req.agentKey,
      req.cwd,
      acpArgs(this.setup.agent, req),
      req.role,
      req.model,
      req.effort,
      req.permissionMode,
      Object.entries(req.env || {}).sort(([x], [y]) => (x < y ? -1 : 1)),
      req.mcpServers,
      req.tools.map((t) => [t.name, t.description, Object.keys(t.shape)]),
      // A folder's own programs that changed are asked about again, and only a new program starts them.
      this.brings(req).map((own) => [own.dir, own.id]),
    ];
    return crypto.createHash('sha256').update(JSON.stringify(what)).digest('hex');
  }

  /** The programs this turn's folders bring that the agent would start: only Antigravity does (folder-programs.ts). */
  private brings(req: TurnRequest): FolderPrograms[] {
    return this.setup.agent === 'antigravity' ? folderPrograms([req.cwd, ...(req.writeRoots || []), ...req.extraDirs]) : [];
  }

  /** Starts the program and opens the conversation in it: the one it was given, or a new one (`fresh`). */
  private async begin(req: TurnRequest, program: AcpProgram, timing: TurnTiming): Promise<{ sessionId: string; fresh: boolean }> {
    const { rpc, init, prep } = await this.open(req, req.cwd, { onNotification: program.onNotification, onRequest: program.onRequest });
    program.rpc = rpc;
    program.prep = prep;
    timing.spawned();
    const caps = (program.caps = init?.agentCapabilities || {});
    let mcpServers = acpMcpServers(program.tools, req.mcpServers, caps.mcpCapabilities);
    if (prep) mcpServers = ownServers(mcpServers, path.join(this.setup.dataDir, 'opencode'), Object.keys(prep.env));
    const auto = req.role === 'task' && req.permissionMode === 'auto';
    let sessionId = req.sessionId || '';
    let fresh = true;
    let newSession: any;
    if (sessionId && caps.loadSession) {
      // Its answer may carry the session's options (model, effort), the same as a new session's.
      fresh = !(await rpc.request('session/load', { sessionId, cwd: req.cwd, mcpServers }, 120_000).then((r) => ((newSession = r), true), () => false));
    }
    if (fresh) {
      const meta = this.setup.agent === 'grok' ? { _meta: { rules: req.system, ...(auto ? { autoMode: true } : {}) } } : {};
      const s = (newSession = await rpc.request('session/new', { cwd: req.cwd, mcpServers, ...meta }, 120_000));
      sessionId = String(s?.sessionId || '');
      if (!sessionId) throw new Error(`${this.labelOf(req.agent)} didn’t start a conversation.`);
    }
    if (this.setup.agent === 'opencode' && prep?.model) {
      // OpenCode takes its model and effort per session, as config options.
      const opts: any[] = Array.isArray(newSession?.configOptions) ? newSession.configOptions : [];
      const configId = opts.find((o) => o?.category === 'model' || o?.id === 'model')?.id || 'model';
      const r: any = await rpc.request('session/set_config_option', { sessionId, configId, value: prep.model }, 15_000).catch((e) => {
        throw new Error(`${this.labelOf(req.agent)} couldn’t switch to ${req.model || prep.model}: ${String((e as Error).message || '').slice(0, 200)}`);
      });
      // The effort choices belong to the model, so they're read from the answer to the switch.
      const after: any[] = Array.isArray(r?.configOptions) ? r.configOptions : opts;
      const effortId = after.find((o) => o?.category === 'thought_level' || o?.id === 'effort')?.id;
      if (effortId && EFFORT_IDS.has(req.effort)) await rpc.request('session/set_config_option', { sessionId, configId: effortId, value: req.effort }, 15_000).catch(() => undefined);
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
      const set = (configId: string | undefined, value: string) => (configId ? rpc.request('session/set_config_option', { sessionId, configId, value }, 15_000).catch(() => undefined) : undefined);
      if (req.model) await set(optId('model', 'model') || 'model', req.model);
      if (EFFORT_IDS.has(req.effort)) await set(optId('thought_level', 'reasoning_effort'), req.effort);
      if (auto) await rpc.request('session/set_mode', { sessionId, modeId: 'auto' }, 15_000).catch(() => undefined);
    }
    timing.ready();
    return { sessionId, fresh };
  }

  /** One turn, in a new program or in the one left `open`. Undefined: that one failed before it did anything for this turn. */
  private async turn(req: TurnRequest, key: string, open?: AcpProgram): Promise<TurnResult | undefined> {
    const mine: TurnTools = { tools: req.tools, canUseTool: req.canUseTool, server: TOOLS_SERVER, dropped: (name) => req.onToolDropped?.(name) };
    const program = open || new AcpProgram(this.tools.open(mine));
    open?.tools.swap(mine);
    const build = this.build;
    const timing = new TurnTiming('acp', req.role);
    if (open) timing.warm();
    let sessionId = req.sessionId;
    /** It has said or asked something for this turn. */
    let began = false;
    /** The turn ended as it should, so the program can stay open. */
    let well = false;
    let stale = false;
    const question: RequestHandler = (method, p) => {
      began = true;
      return this.answer(method, p, req, asks);
    };
    const asks: Asks = { allowed: new Set(), refused: [] };
    let refusals = 0;
    /** Commands still going. One that outlives the turn ends with the program, as before: then it isn't left open. */
    const going = new Set<string>();
    let text = '';
    let thought = '';
    /** The message the words belong to, where the AI says so (OpenCode). */
    let saying: unknown;
    /** How often the app sent OpenCode on: after a refusal, or with the result of a command it left running. */
    let nudges = 0;
    const flush = () => {
      if (thought.trim()) req.onThinking?.(thought.trim());
      if (text.trim() && !(nudges && isDone(text))) req.onText(text.trim());
      text = '';
      thought = '';
    };
    const grok = this.setup.agent === 'grok';
    const opencode = this.setup.agent === 'opencode';
    const label = this.labelOf(req.agent);
    /** OpenCode's running cost for the conversation, and its tool calls announced before their input is known. */
    let costTotal: number | undefined;
    const unsaid = new Map<string, any>();
    /** Prompts it hasn't answered yet. Antigravity ends the first at once when you send another: its turn goes on in that. */
    let asking = 0;
    let last: { stopReason?: string; usage?: unknown } | undefined;
    /** What each prompt of the turn used (OpenCode). */
    const used: any[] = [];
    let counted = false;
    const count = (isNew: boolean) => {
      if (opencode && !counted) this.tokens(used, sessionId!, isNew, costTotal, program.prep?.price, req);
      counted = true;
    };
    /** Commands OpenCode moved aside at their timeout, by call. It says nothing when one ends, so its process is watched. */
    const left = new Map<string, { pid: number; timer: NodeJS.Timeout }>();
    let wrong: Error | undefined;
    /** Grok's own word that it is at work: it starts a turn by itself when a background command ends. */
    let busy = false;
    /** The commands going now, and the ones that go on beside the turn because you wrote during them. */
    const commands = new Map<string, string>();
    /** When each command started. */
    const since = new Map<string, number>();
    const asked = new Set<string>();
    const moved = new Map<string, { command: string; task?: string; outlived?: boolean }>();
    const results: string[] = [];
    let endedMidTurn = false;
    const said: string[] = [];
    let changed = () => {};
    /** Waits until it is so, or for `ms`. */
    const until = async (so: () => boolean, ms?: number) => {
      const stopAt = ms === undefined ? Infinity : Date.now() + ms;
      while (!so() && !req.signal.aborted && Date.now() < stopAt) {
        await new Promise<void>((r) => {
          const t = ms === undefined ? undefined : setTimeout(r, Math.max(1, stopAt - Date.now()));
          changed = () => (clearTimeout(t), r());
        });
      }
    };
    const ended = (id: string, e: MovedEnd) => {
      const c = moved.get(id);
      if (!c) return;
      moved.delete(id);
      if (c.outlived) results.push(movedResult(c.command, e));
      else endedMidTurn = true;
      req.onMovedEnd?.(id, e);
      changed();
    };
    const move = (id: string, task?: string) => {
      if (moved.has(id)) return;
      const command = commands.get(id) || 'Command';
      moved.set(id, { command, task });
      // Antigravity has no way to stop one command; its Stop is the whole turn's.
      req.onMoved?.({ id, command, startedAt: since.get(id), ...(task ? { stop: () => void program.rpc?.request('_x.ai/task/kill', { sessionId, taskId: task }, 10_000).catch(() => undefined) } : {}) });
    };
    /** Keeps the turn going until a command OpenCode moved aside has ended, then gives it the result. */
    const watch = (id: string, on: { pid: number; file?: string }) => {
      const command = commands.get(id) || 'Command';
      let stopped = false;
      moved.set(id, { command, outlived: true });
      req.onMoved?.({ id, command, startedAt: since.get(id), stop: () => ((stopped = true), stopCommand(on.pid)) });
      const timer = setInterval(() => {
        if (alive(on.pid)) return;
        clearInterval(timer);
        left.delete(id);
        // OpenCode wakes for it by itself too, but never says when it is through: the app's message has an answer to wait for.
        ended(id, { exitCode: null, ...(stopped ? { stopped } : {}), tail: on.file ? tailOf(on.file) : undefined });
        results.push(ALREADY);
      }, 500);
      left.set(id, { pid: on.pid, timer });
    };
    const send = (prompt: any[], first = false) => {
      asking++;
      void program.rpc!.request('session/prompt', { sessionId, prompt }).then(
        (r) => {
          last = r;
          if (r?.usage) used.push(r.usage);
        },
        (e) => {
          // One you sent mid-turn that it wouldn't take: the turn goes on, and the app gives it the message again after.
          // OpenCode only gets the app's own: what goes wrong with one is what went wrong with the turn.
          if (first || opencode) wrong = e;
        },
      ).finally(() => {
        asking--;
        changed();
      });
    };
    const blocks = (words: string, files: TurnRequest['attachments'] = []) => {
      // OpenCode takes a message that starts with / as a command of its own ("/review"), and answers nothing.
      const out: any[] = [{ type: 'text', text: opencode && /^\s*\//.test(words) ? '[Message]\n' + words : words }];
      if (program.caps.promptCapabilities?.image) for (const f of files.filter(inlineImage)) out.push({ type: 'image', mimeType: f.mime, data: fs.readFileSync(f.path).toString('base64') });
      return out;
    };
    const live: LiveTurn = {
      say: async (m) => {
        const rpc = program.rpc;
        if (!rpc?.running) return false;
        if (grok && (asking || busy)) {
          // Grok reads a message at the end of the command it is in, so that goes to the background first. Both calls
          // are Grok's own (its terminal app uses them) and not in ACP: one that refuses leaves the message for later.
          for (const id of going) {
            asked.add(id);
            await rpc.request('_x.ai/terminal/background', { sessionId, terminalId: id }, 5_000).catch(() => asked.delete(id));
          }
          said.push(m.id);
          const ok = await rpc.request('_x.ai/interject', { sessionId, text: m.text }, 10_000).then(() => true, () => false);
          if (!ok && said.includes(m.id)) said.splice(said.indexOf(m.id), 1);
          return ok;
        }
        said.push(m.id);
        // Antigravity moves a command aside by itself after about ten seconds.
        for (const id of going) move(id);
        send(blocks(m.text, m.files));
        changed();
        return true;
      },
    };
    /** Its words are saved when it does something else. While a command goes on beside it, that can be minutes. */
    let settle: NodeJS.Timeout | undefined;
    let lastBeat = 0;
    const beat = (detail?: string) => {
      const now = Date.now();
      if (now - lastBeat >= 1000) {
        lastBeat = now;
        req.onActivity?.(detail);
      }
    };
    const stop = () => {
      changed();
      if (sessionId) program.rpc?.notify('session/cancel', { sessionId });
      setTimeout(() => program.rpc?.stop(), 1500);
    };
    req.signal.addEventListener('abort', stop, { once: true });
    try {
      // Antigravity starts what a folder brings as soon as it opens it, so that is settled first.
      for (const own of this.brings(req)) {
        const ok = (await req.mayStart?.(own)) || { allow: false, message: `${path.basename(own.dir)} brings programs that Antigravity would start (${own.files[0]}), so it didn’t open the folder.` };
        if (req.signal.aborted) return { sessionId, error: 'Stopped' };
        if (!ok.allow) return { sessionId, error: ok.message };
      }
      let fresh = false;
      if (!open) {
        // What it says while it opens an earlier conversation is that conversation over again.
        program.turn = { news: () => undefined, question };
        ({ sessionId, fresh } = await this.begin(req, program, timing));
      }
      // Stopped before there was anything to stop.
      if (req.signal.aborted) return { sessionId, error: 'Stopped' };
      const rpc = program.rpc!;
      program.turn = {
        question,
        news: (method, p) => {
          if (p?.sessionId && p.sessionId !== sessionId) return;
          if (method === '_x.ai/queue/changed') {
            busy = !!p?.runningPromptId;
            return changed();
          }
          if (method === '_x.ai/task_backgrounded' && asked.has(String(p?.update?.tool_call_id))) return move(String(p.update.tool_call_id), String(p.update.task_id || ''));
          if (method === '_x.ai/task_completed') {
            const s = p?.update?.task_snapshot || {};
            for (const [id, c] of [...moved]) {
              if (c.task !== s.task_id) continue;
              const code = s.exit_code ?? s.exitCode;
              ended(id, { exitCode: typeof code === 'number' ? code : null, ...(s.explicitly_killed ? { stopped: true } : {}), tail: typeof s.output === 'string' ? s.output.slice(-8000).trimEnd() || undefined : undefined });
            }
            return;
          }
          if (method !== 'session/update') return;
          const u = p?.update || {};
          if (AT_WORK.has(u.sessionUpdate)) {
            began = true;
            for (const id of said.splice(0)) req.onHeard?.(id);
            timing.replied();
          }
          if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
            if (opencode && u.messageId !== saying && text) flush();
            saying = u.messageId;
            text += u.content.text || '';
            // Words as they are written, for the live bubble (M06); flush() still sends the whole block.
            if (u.content.text) req.onTextDelta?.(u.content.text);
            beat('Writing reply');
            clearTimeout(settle);
            if (moved.size) settle = setTimeout(flush, /[.!?:)\]*`]\s*$/.test(text) ? 1200 : 5000);
          } else if (u.sessionUpdate === 'agent_thought_chunk' && u.content?.type === 'text') {
            thought += u.content.text || '';
            beat('Thinking');
          } else if (opencode && u.sessionUpdate === 'usage_update') {
            if (typeof u.used === 'number' && u.used > 0) req.onContext?.(u.used);
            if (typeof u.size === 'number' && u.size > 0) req.onWindow?.(u.size);
            if (typeof u.cost?.amount === 'number') costTotal = u.cost.amount;
          } else if (opencode && (u.sessionUpdate === 'tool_call' || unsaid.has(String(u.toolCallId)))) {
            if (u.sessionUpdate === 'tool_call') flush();
            req.onActivity?.();
            this.opencodeStep(u, unsaid, req);
          } else if (u.sessionUpdate === 'tool_call') {
            flush();
            req.onActivity?.();
            const s = acpStep(u, req.tools.map((t) => t.name), Object.keys(req.mcpServers || {}));
            if (s) req.onStep(s.text, s.tool);
          }
          if (u.kind === 'execute' && u.toolCallId && u.status !== 'completed' && u.status !== 'failed') {
            going.add(String(u.toolCallId));
            const raw = u.rawInput || {};
            const command = String(raw.command || raw.cmd || raw.CommandLine || u.title || '');
            if (command) {
              commands.set(String(u.toolCallId), command);
              if (!since.has(String(u.toolCallId))) since.set(String(u.toolCallId), Date.now());
            }
          }
          if (u.toolCallId && (u.status === 'completed' || u.status === 'failed')) {
            const id = String(u.toolCallId);
            going.delete(id);
            const on = opencode ? leftRunning(u) : undefined;
            if (on) {
              if (!left.has(id)) watch(id, on);
              return;
            }
            // Grok calls it completed as soon as it has moved aside; task_completed says when it really ends.
            if (moved.has(id) && !moved.get(id)!.task) {
              const out = (Array.isArray(u.content) ? u.content : []).map((c: any) => c?.content?.text || '').join('\n');
              // Antigravity can say failed first and send the output after.
              const code = /exited with code (-?\d+)/.exec(out)?.[1];
              ended(id, { exitCode: code !== undefined ? Number(code) : u.status === 'completed' ? 0 : null, tail: out.replace(/^[\s\S]*?Command output:\n/, '').trimEnd() || undefined });
            }
          }
        },
      };
      // Gemini and Antigravity have no place for the app's instructions but the conversation itself, so a new one starts with them.
      const lead = fresh && this.setup.agent !== 'grok' ? `<instructions from Surfers>\n${req.system}\n</instructions from Surfers>\n\n` : '';
      // It couldn't open the earlier session (no session/load, or the load failed): the new one starts from the app's recap.
      const recap = fresh && req.sessionId ? req.fallback || '' : '';
      void rpc.exited.then(() => {
        wrong ??= new Error(rpc.lastWords() || `${label} stopped.`);
        changed();
      });
      send(blocks(lead + recap + req.prompt, req.attachments), true);
      if (LIVE_AGENTS.has(this.setup.agent)) req.onLive?.(live);
      // The turn lasts until every message was answered, and every command you wrote during has ended and it knows how.
      for (;;) {
        await until(() => !asking || !!wrong);
        if (wrong) throw wrong;
        // OpenCode and Grok end their turn at a refusal, without the reason: they get that and go on. Not for ever, if all it wants is refused.
        if (!req.signal.aborted && last?.stopReason === 'cancelled' && asks.refused.length && refusals < MAX_REFUSALS) {
          refusals++;
          flush();
          send(blocks(refusedPrompt(asks.refused.splice(0))));
          continue;
        }
        if (req.signal.aborted || last?.stopReason !== 'end_turn' || limitNotice(text)) break;
        flush();
        for (const c of moved.values()) c.outlived = true;
        if (moved.size) {
          await until(() => !moved.size || !!asking || busy || !!wrong);
          if (wrong) throw wrong;
          if (moved.size || asking) {
            await until(() => !busy || !!asking || !!wrong);
            continue;
          }
          endedMidTurn = true;
        }
        // Grok starts a turn about it by itself; another AI is told.
        if (grok && (endedMidTurn || results.length)) await until(() => busy || !!asking || !!wrong, results.length ? 4_000 : 1_500);
        endedMidTurn = false;
        if (busy) {
          results.length = 0;
          await until(() => !busy || !!wrong);
          flush();
          continue;
        }
        if (asking) continue;
        if (!results.length) break;
        if (opencode) nudges++;
        send(blocks(results.splice(0).join('\n\n')));
      }
      if (opencode && req.signal.aborted && asking) {
        // Stopped: its answer still says what the turn used, for a moment.
        await new Promise<void>((r) => {
          const t = setTimeout(r, 1000);
          changed = () => void (asking || (clearTimeout(t), r()));
        });
      }
      const done = last;
      count(fresh);
      // Antigravity says it ran out of quota as a plain reply ("⚠ Individual quota reached…") and ends the turn as
      // usual. That is an error, not the task's answer.
      const limit = limitNotice(text);
      if (limit) text = '';
      flush();
      if (limit && !req.signal.aborted) return { sessionId, error: this.friendly(limit, req.agent) };
      if (!req.signal.aborted && done?.stopReason === 'cancelled' && refusals) return { sessionId, error: `${label} kept asking for things that weren’t allowed. Tell it another way to go, or allow them.` };
      if (req.signal.aborted || done?.stopReason === 'cancelled') return { sessionId, error: 'Stopped' };
      if (done?.stopReason === 'refusal') return { sessionId, error: `${label} declined to go on with this.` };
      if (done?.stopReason === 'max_tokens' || done?.stopReason === 'max_turn_requests') return { sessionId, error: `${label} stopped: it reached its length limit. Ask it to continue.` };
      well = true;
      return { sessionId };
    } catch (e) {
      flush();
      if (req.signal.aborted) return { sessionId, error: 'Stopped' };
      if (open && !began) {
        stale = true;
        return undefined;
      }
      if (opencode) {
        if (sessionId) count(false);
        const trouble = opencodeTrouble((e as Error).message, req.agent, !!req.agentKey);
        // Refused with an OpenRouter key: only OpenRouter knows whether that's the key, or what it may do.
        const key = trouble.signIn && req.agent === 'openrouter' && req.agentKey ? await this.setup.askKey?.(req.agentKey).catch(() => undefined) : undefined;
        return { sessionId, ...(key ? { error: openrouterRefusal(key.left) } : trouble) };
      }
      // ACP's auth_required is error -32000; the agents also pass on their API's 401s and "API key not valid".
      if ((e as { code?: number }).code === -32000 || isSignInError((e as Error).message)) {
        return { sessionId, error: signInLine(this.label, this.setup.agent === 'gemini' || req.agentKey ? 'key' : 'plan'), signIn: true };
      }
      return { sessionId, error: this.friendly((e as Error).message, req.agent) };
    } finally {
      req.signal.removeEventListener('abort', stop);
      clearTimeout(settle);
      req.onLive?.(undefined);
      for (const id of moved.keys()) req.onMovedEnd?.(id, { exitCode: null, stopped: true });
      for (const c of left.values()) {
        clearInterval(c.timer);
        stopCommand(c.pid);
      }
      if (!stale) timing.end();
      program.turn = undefined;
      if (this.kept && !req.oneOff && sessionId && well && !going.size && build === this.build) {
        program.tools.swap(NO_TURN);
        this.kept.put(sessionId, key, program);
      } else program.stop();
    }
  }

  /** The agent's questions: permission prompts go through the app's rules and cards. Nothing else is offered. */
  private async answer(method: string, p: any, req: TurnRequest, asks: Asks): Promise<unknown> {
    if (method !== 'session/request_permission') throw Object.assign(new Error('Not supported: ' + method), { code: -32601 });
    const options: any[] = Array.isArray(p?.options) ? p.options : [];
    const pick = (kinds: string[]) => kinds.map((k) => options.find((o) => o?.kind === k)).find(Boolean);
    const servers = Object.keys(req.mcpServers || {});
    const opencode = this.setup.agent === 'opencode';
    const what = opencode ? opencodeAsk(p?.toolCall, req.cwd, servers) : permissionFor(p?.toolCall, req.cwd, servers);
    if ('refuse' in what) {
      asks.refused.push(what.refuse);
      const o = pick(['reject_once', 'reject_always']);
      return o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : { outcome: { outcome: 'cancelled' } };
    }
    // The app's own tools never need a second OK, however the agent names them.
    const title = String(p?.toolCall?.title || '');
    // Only for tool calls of no known kind: a command or edit that mentions "remember" is still a command or edit.
    const known = ['Bash', 'Edit', 'Read', 'Glob', 'Grep', 'WebFetch', 'TodoWrite'].includes(what.name);
    const ours = !opencode && !known && !isYours(what.name, servers) && req.tools.some((t) => what.name === t.name || what.name.endsWith('__' + t.name) || title === t.name || title.endsWith('/' + t.name) || title.endsWith('__' + t.name));
    const call = opencode && p?.toolCall?.toolCallId ? JSON.stringify([p.toolCall.toolCallId, what]) : '';
    let allow = what.name.startsWith(`mcp__${TOOLS_SERVER}__`) || ours || (!!call && asks.allowed.has(call));
    if (!allow) {
      allow = true;
      for (const input of what.inputs) {
        // In auto mode OpenCode has no check of its own, so it asks about the same things as always: the app's rules
        // still refuse, or ask you, and what they leave open goes ahead.
        const rule = opencode && req.role === 'task' && req.permissionMode === 'auto' && req.preCheck ? req.preCheck(what.name, input) || { decision: 'allow' as const } : undefined;
        const r = rule?.decision === 'allow' ? ({ allow: true } as const) : await req.canUseTool(what.name, input);
        if (!r.allow) {
          asks.refused.push(opencode ? r.message : `${what.name}: ${r.message}`);
          allow = false;
          break;
        }
      }
      if (allow && call) asks.allowed.add(call);
    }
    const o = allow ? pick(['allow_once', 'allow_always']) : pick(['reject_once', 'reject_always']);
    return o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : { outcome: { outcome: 'cancelled' } };
  }

  /**
   * OpenCode announces a tool before its input is known ("read", {}): the step waits for the update that has it.
   */
  private opencodeStep(u: any, unsaid: Map<string, any>, req: TurnRequest) {
    const id = String(u.toolCallId);
    const first = unsaid.get(id) || {};
    const tc = { ...first, ...u, kind: u.kind || first.kind, title: u.title || first.title, rawInput: hasInput(u) ? u.rawInput : first.rawInput || u.rawInput };
    if (!hasInput(tc) && u.status !== 'completed' && u.status !== 'failed') return void unsaid.set(id, tc);
    unsaid.delete(id);
    const s = acpStep(tc, req.tools.map((t) => t.name), Object.keys(req.mcpServers || {}));
    if (s) req.onStep(s.text, s.tool);
  }

  /**
   * OpenCode's tokens for the turn (each session/prompt's usage) with its cost: OpenCode's own figure when it has one, else
   * the model's listed price. Reported as a turn on its own (no session id), so it counts in full.
   */
  private tokens(used: any[], sessionId: string, fresh: boolean, costTotal: number | undefined, price: OpencodePrep['price'], req: TurnRequest) {
    const n = (k: string) => used.reduce((sum, u) => sum + (typeof u?.[k] === 'number' && Number.isFinite(u[k]) && u[k] > 0 ? u[k] : 0), 0);
    const t: TokenUse = { input: n('inputTokens'), cacheWrite: n('cachedWriteTokens'), cacheRead: n('cachedReadTokens'), output: n('outputTokens') + n('thoughtTokens') };
    if (!t.input && !t.output && !t.cacheRead) return;
    const own = this.costs.turn(sessionId, costTotal, fresh);
    const cost = own || priceOf(t, price);
    req.onTokens?.(undefined, cost ? { ...t, cost } : t);
  }

  private friendly(text: string, agent?: AgentId): string {
    if (/Settings > AI\b/.test(text)) return text; // already says what to do
    if (this.setup.agent === 'opencode') return opencodeTrouble(text, agent).error;
    if (isSignInError(text)) return signInLine(this.label, this.setup.agent === 'gemini' ? 'key' : 'plan');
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

/**
 * OpenCode's errors in plain words, naming the AI to check: OpenCode, OpenRouter or Your own API. A refused OpenRouter or
 * OpenCode key is `signIn`, so the chat shows its Update API key card. Your own API's endpoints each have a key of their
 * own, so one refused key only fails the turn: the other endpoints still work.
 */
export function opencodeTrouble(text: string, agent?: AgentId, onKey = false): { error: string; signIn?: true } {
  const a = agent && isOpencodeAgent(agent) ? agent : 'opencode';
  const label = AGENTS[a].label;
  const say = (error: string) => ({ error });
  if (/Settings > AI\b/.test(text)) return say(text); // already says what to do
  if (/\b402\b|insufficient (credits|balance|funds)|out of credit|payment required/i.test(text)) {
    if (a === 'openrouter') return say('Your OpenRouter credit ran out. Top up at openrouter.ai/settings/credits, then try again.');
    if (a === 'opencode') return say('Your OpenCode Console balance ran out. Top up at opencode.ai, then try again.');
    return say('The endpoint says the account is out of credit. Top it up, then try again.');
  }
  // OpenCode says the same for a key that is wrong and one that may not do this (401 and 403): "provider authentication required".
  if (isSignInError(text) || /\b403\b|authentication/i.test(text)) {
    if (a === 'custom') return say('The endpoint refused the key, or the key may not use this model. Check it in Settings > AI.');
    if (onKey) return { error: signInLine(label, 'key'), signIn: true };
    if (a === 'openrouter') return say('OpenRouter needs a key. Add one in Settings > AI.');
    return say('OpenCode’s free models turned this down. Try again, pick another model, or add a key in Settings > AI.');
  }
  if (/\b404\b/.test(text) && a === 'custom') return say('The endpoint didn’t find that model or URL. Check it in Settings > AI.');
  if (/\b429\b|rate.?limit|too many requests|quota/i.test(text)) return say(`${label} says you’ve hit a limit for now: ${text.trim().slice(0, 200)}`);
  if (/ECONNREFUSED|fetch failed|ENOTFOUND|connect/i.test(text) && a === 'custom') return say(`Couldn’t reach the endpoint (network error). If it runs on this ${MAC}, check it’s running, or check it in Settings > AI.`);
  return say(text.replace(/^Internal error:\s*/i, '').trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 400) || `${label} stopped without saying why.`);
}

/** OpenRouter turned a turn down although the key works. */
export const openrouterRefusal = (left: number | undefined) =>
  left !== undefined && left <= 0
    ? 'The spending limit on your OpenRouter key is used up. Change it at openrouter.ai/settings/keys, or wait until it starts over.'
    : 'OpenRouter turned this down, though your key works. The key may not use this model, or a content filter said no. Try another model.';

/** A closing message that only says the agent's plan ran out ("⚠ Individual quota reached. … Resets in 4h"), or ''. */
export function limitNotice(text: string): string {
  const t = text.trim();
  if (!t || t.length > 400) return '';
  return /^⚠/.test(t) && /quota|usage limit|rate limit|resource exhausted|\b429\b/i.test(t) ? t : '';
}
