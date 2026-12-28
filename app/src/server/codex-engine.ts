/**
 * ChatGPT as a main agent: each turn runs through OpenAI's Codex, the same unmodified program the app already
 * downloads for images, as `codex app-server` (JSON-RPC over stdio). Written against the protocol schema
 * checked in to openai/codex at rust-v0.170.0 (codex-rs/app-server-protocol/schema/typescript). Newer versions
 * are used once they pass codex-check.ts, which runs turns through this file.
 *
 * - Sign-in: your ChatGPT plan through Codex's own sign-in (Codex keeps it; the app never sees it), or an
 *   OpenAI API key from the Keychain, handed to Codex with account/login/start.
 * - The app's own tools (forms, memory, tasks, the sandbox computer, images) reach Codex as an MCP server,
 *   the same local endpoint Claude Code uses (turn-tools.ts).
 * - Codex asks before commands and edits it isn't sure of; those questions go through the app's permission
 *   rules and cards (canUseTool). Codex's own sandbox keeps writes inside the task's folders.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AgentAccount, AgentModel, Effort } from '../shared/types.js';
import { codexAccount } from '../shared/ai-account.js';
import { ALL_EFFORTS } from '../shared/types.js';
import type { AgentProcesses } from './agent-processes.js';
import { inlineImage } from './attachments.js';
import type { Engine, LiveTurn, TurnRequest, TurnResult } from './engine.js';
import { movedResult, stepFor } from './engine.js';
import { RpcProcess } from './jsonrpc.js';
import type { McpRunConfig } from './mcp.js';
import type { TurnToolServer } from './turn-tools.js';
import { TOOLS_SERVER } from './tools-server.js';
import { MAC } from './platform.js';
import { isSignInError, signInLine } from './sign-in-errors.js';

const CLIENT = { name: 'agent_orchestrator', title: 'Surfers', version: '0.1.0' };
const EFFORT_IDS = new Set(ALL_EFFORTS.map((e) => e.id as string));

export interface CodexHost {
  /** Codex's program, downloaded by the app or installed by you. */
  codexPath(): string | undefined;
  /** Codex's own folder in the app's data folder (CODEX_HOME), shared with images so one sign-in covers both. */
  home: string;
  /** More `-c` settings, after the app's own: the test of a new Codex points it at a stand-in model (codex-check.ts). */
  args?: string[];
  /** Resolves once codexPath() is final: a Codex you installed yourself is tested before its first use. */
  ready?(): Promise<void>;
  /** This copy didn't start or list its models. True when the app went back to the last working one, so it's worth another try. */
  broke?(bin: string): Promise<boolean>;
}

/** A TOML value for Codex's `-c key=value` overrides. Strings and keys are quoted JSON-style, which TOML accepts. */
export function toml(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return '[' + v.map(toml).join(', ') + ']';
  if (v && typeof v === 'object') return '{ ' + Object.entries(v).map(([k, x]) => JSON.stringify(k) + ' = ' + toml(x)).join(', ') + ' }';
  return '""';
}

/** MCP server names Codex accepts as config keys. */
const keyOf = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, '_') || 'server';

/** The `-c` overrides for one turn: where sign-ins live, the MCP servers, and the sandbox's writable folders. */
/**
 * Where Codex keeps its sign-in: the Keychain on a Mac. Every Codex the app starts needs this, or it can't see your
 * ChatGPT sign-in and answers as if signed out (the full model catalog instead of your plan's, no plan limits).
 */
export function codexAuthArgs(): string[] {
  return ['-c', `cli_auth_credentials_store=${toml(process.platform === 'darwin' ? 'keyring' : 'file')}`];
}

export function codexConfig(req: TurnRequest, tools: { url: string; headers: Record<string, string> }): string[] {
  const out: string[] = [...codexAuthArgs()];
  const set = (k: string, v: unknown) => out.push('-c', `${k}=${toml(v)}`);
  // The app's own tools. Questions and forms wait for you, so calls must not time out.
  set(`mcp_servers.${TOOLS_SERVER}`, { url: tools.url, http_headers: tools.headers, tool_timeout_sec: 24 * 60 * 60, startup_timeout_sec: 30 });
  for (const [name, c] of Object.entries(req.mcpServers || {})) {
    const k = keyOf(name);
    if (k === TOOLS_SERVER) continue;
    set(`mcp_servers.${k}`, mcpEntry(c));
  }
  if (req.role === 'task') {
    set('sandbox_workspace_write.writable_roots', req.writeRoots || []);
    // Installs, git fetches and tests need the network, as they have with Claude.
    set('sandbox_workspace_write.network_access', true);
  }
  return out;
}

function mcpEntry(c: McpRunConfig): Record<string, unknown> {
  if (c.type === 'stdio') return { command: c.command, args: c.args, env: c.env, tool_timeout_sec: 600 };
  return { url: c.url, http_headers: c.headers, tool_timeout_sec: 600 };
}

/** The command line for one `codex exec` run that only reads, as images are made with (openai.ts). `more`: `-c` settings that go first. */
export function codexExecArgs(work: string, prompt: string, images: string[] = [], more: string[] = codexAuthArgs()): string[] {
  return [
    ...more,
    '-c', 'features.image_generation=true',
    'exec', '--json', '--skip-git-repo-check', '--ignore-user-config', '--sandbox', 'read-only', '-C', work,
    ...images.flatMap((r) => ['-i', r]),
    '--', prompt,
  ];
}

/** Codex's models, from model/list, in the app's shape. Hidden models are left out. */
export function codexModels(list: any): AgentModel[] {
  const out: AgentModel[] = [];
  for (const m of Array.isArray(list?.data) ? list.data : []) {
    if (!m || m.hidden || typeof m.model !== 'string') continue;
    const efforts = (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : [])
      .map((e: any) => String(e?.reasoningEffort || ''))
      .filter((e: string) => EFFORT_IDS.has(e)) as Effort[];
    const def = EFFORT_IDS.has(String(m.defaultReasoningEffort)) ? (m.defaultReasoningEffort as Effort) : undefined;
    out.push({ id: m.model, label: prettyGpt(String(m.displayName || m.model)), efforts, defaultEffort: def, ...(m.isDefault === true ? { isDefault: true } : {}) });
  }
  return out;
}

/** "GPT-6.2-Sol" → "GPT-6.2 Sol", the way the rest of the app writes model names. */
export function prettyGpt(name: string): string {
  return name.replace(/^(GPT-[\d.]+)-(\w)/, '$1 $2');
}

export class CodexEngine implements Engine {
  kind = 'sdk' as const;
  constructor(
    private host: CodexHost,
    private tools: TurnToolServer,
    private procs?: AgentProcesses,
  ) {}

  env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    fs.mkdirSync(this.host.home, { recursive: true, mode: 0o700 });
    // No OpenAI key from your shell: the app decides how Codex is paid for.
    const { OPENAI_API_KEY: _a, CODEX_API_KEY: _b, ...rest } = process.env;
    return { ...rest, ...extra, CODEX_HOME: this.host.home };
  }

  /** Starts Codex's app-server and says hello. The caller stops it. */
  async open(args: string[], cwd: string, o: Partial<ConstructorParameters<typeof RpcProcess>[2]> = {}, extraEnv?: Record<string, string>): Promise<RpcProcess> {
    await this.host.ready?.();
    const bin = this.host.codexPath();
    if (!bin) throw new Error(`Codex isn’t on this ${MAC} yet. In Settings > AI, sign in to ChatGPT; the app downloads Codex then.`);
    const rpc = new RpcProcess(bin, [...args, ...(this.host.args || []), 'app-server'], { cwd, env: this.env(extraEnv), jsonrpcField: false, procs: this.procs, ...o });
    try {
      await rpc.request('initialize', { clientInfo: CLIENT, capabilities: { experimentalApi: true, requestAttestation: false } }, 30_000);
    } catch (e) {
      rpc.stop();
      if (await this.host.broke?.(bin)) return this.open(args, cwd, o, extraEnv);
      throw e;
    }
    rpc.notify('initialized');
    return rpc;
  }

  /** The models your ChatGPT plan or key can use, asked from Codex. */
  async models(): Promise<AgentModel[]> {
    const rpc = await this.open(codexAuthArgs(), this.host.home);
    const bin = this.host.codexPath();
    let list: AgentModel[] = [];
    let error: unknown;
    try {
      list = codexModels(await rpc.request('model/list', { includeHidden: false, limit: 100 }, 30_000));
    } catch (e) {
      error = e;
    } finally {
      rpc.stop();
    }
    if (!list.length && bin && (await this.host.broke?.(bin))) return this.models();
    if (error) throw error;
    return list;
  }

  /** The ChatGPT account and workspace Codex is signed in with, as last read. */
  account?: AgentAccount;

  /** Asks Codex who is signed in. */
  async readAccount(): Promise<AgentAccount | undefined> {
    await this.host.ready?.();
    if (!this.host.codexPath()) return undefined;
    const rpc = await this.open(codexAuthArgs(), this.host.home);
    try {
      return (this.account = codexAccount(await rpc.request('account/read', {}, 30_000)));
    } finally {
      rpc.stop();
    }
  }

  /**
   * Your ChatGPT plan's limits, asked from Codex (account/rateLimits/read). Null when Codex isn't signed in with
   * ChatGPT: an API key has no plan limits to read.
   */
  async rateLimits(): Promise<any | null> {
    await this.host.ready?.();
    if (!this.host.codexPath()) return null;
    const rpc = await this.open(codexAuthArgs(), this.host.home);
    try {
      const acct = await rpc.request('account/read', {}, 30_000).catch(() => null);
      if (!acct?.account || acct.account.type === 'apiKey') return null;
      return await rpc.request('account/rateLimits/read', {}, 30_000);
    } finally {
      rpc.stop();
    }
  }

  async run(req: TurnRequest): Promise<TurnResult> {
    const turnTools = this.tools.open({ tools: req.tools, canUseTool: req.canUseTool, server: TOOLS_SERVER, dropped: (name) => req.onToolDropped?.(name) });
    const items = new Map<string, any>();
    let threadId = req.sessionId;
    let turnId: string | undefined;
    let failure = '';
    type End = { status: string; error?: string };
    let done!: (r: End) => void;
    let finished = new Promise<End>((r) => (done = r));
    /** Commands running now, and the ones that go on beside the turn because you wrote during them. */
    const running = new Map<string, any>();
    const moved = new Set<string>();
    const results: string[] = [];
    /** The ones whose turn has ended: Codex can't see those any more, so it is told how they went. */
    const outlived = new Set<string>();
    let movedOver = () => {};
    /** Messages Codex took and hasn't acted on yet. */
    const said: string[] = [];
    const heard = () => {
      for (const id of said.splice(0)) req.onHeard?.(id);
    };
    const inputOf = (text: string, files: TurnRequest['attachments'] = []) => [{ type: 'text', text, text_elements: [] }, ...files.filter(inlineImage).map((f) => ({ type: 'localImage', path: path.resolve(f.path) }))];
    const stopped = new Set<string>();
    /** The item itself often has no process id; the list of what runs does. */
    const stopOne = async (id: string) => {
      stopped.add(id);
      try {
        const list = await rpc?.request('thread/backgroundTerminals/list', { threadId }, 10_000);
        const processId = (list?.data || []).find((x: any) => x.itemId === id)?.processId ?? items.get(id)?.processId;
        if (processId) await rpc?.request('thread/backgroundTerminals/terminate', { threadId, processId }, 10_000);
      } catch (e) {
        console.error('[codex] could not stop a command:', (e as Error).message);
      }
    };
    /** Between two turns, while a command goes on: a message starts the next turn at once. */
    let between: ((input: unknown[]) => void) | undefined;
    const live: LiveTurn = {
      say: async (m) => {
        const input = inputOf(m.text, m.files);
        if (between) {
          said.push(m.id);
          between(input);
          return true;
        }
        if (!rpc || !threadId || !turnId) return false;
        said.push(m.id);
        try {
          await rpc.request('turn/steer', { threadId, expectedTurnId: turnId, input }, 10_000);
        } catch {
          // It ended just now.
          if (said.includes(m.id)) said.splice(said.indexOf(m.id), 1);
          return false;
        }
        for (const [id, it] of running) {
          if (moved.has(id)) continue;
          moved.add(id);
          req.onMoved?.({ id, command: String(it.command || 'Command'), startedAt: it.at, stop: () => void stopOne(id) });
        }
        return true;
      },
    };
    let rpc: RpcProcess | undefined;
    const stop = () => {
      if (rpc && threadId && turnId) void rpc.request('turn/interrupt', { threadId, turnId }, 5000).catch(() => undefined);
      setTimeout(() => rpc?.stop(), 1500);
      done({ status: 'interrupted' });
      movedOver();
    };
    req.signal.addEventListener('abort', stop, { once: true });
    try {
      rpc = await this.open(codexConfig(req, turnTools), req.cwd, {
        onNotification: (method, p) => {
          // The turn's end is matched by its own id, so a thread id that differs from ours can't leave the turn hanging.
          if (method === 'turn/completed' && (!turnId || p?.turn?.id === turnId)) {
            for (const id of moved) outlived.add(id);
            return done({ status: String(p.turn?.status || 'completed'), error: p.turn?.error?.message });
          }
          if (method === 'account/rateLimits/updated') return req.onCodexLimits?.(p);
          if (p?.threadId && threadId && p.threadId !== threadId) return; // a helper's thread
          req.onActivity?.();
          // Words of a reply as they are written, for the live bubble (M06); item/completed still has the whole text.
          if (method === 'item/agentMessage/delta') {
            if (typeof p?.delta === 'string') req.onTextDelta?.(p.delta);
            return;
          }
          if (method === 'item/started') {
            if (p.item?.id) items.set(p.item.id, p.item);
            if (p.item?.type === 'commandExecution') running.set(p.item.id, { ...p.item, at: Date.now() });
            if (p.item?.type !== 'userMessage') heard();
            const s = stepOf(p.item);
            if (s) req.onStep(s.text, s.tool);
          } else if (method === 'item/completed') {
            const it = p.item;
            if (it?.id) items.set(it.id, it);
            if (it?.type === 'commandExecution') {
              running.delete(it.id);
              if (moved.delete(it.id)) {
                const e = { exitCode: typeof it.exitCode === 'number' ? it.exitCode : null, tail: String(it.aggregatedOutput || '').slice(-8000).trimEnd() || undefined, ...(stopped.has(it.id) ? { stopped: true } : {}) };
                if (outlived.delete(it.id)) results.push(movedResult(String(it.command || ''), e));
                req.onMovedEnd?.(it.id, e);
                if (!moved.size) movedOver();
              }
            }
            if (it?.type === 'agentMessage' && typeof it.text === 'string' && it.text.trim()) req.onText(it.text);
            if (it?.type === 'reasoning' && Array.isArray(it.summary)) {
              const t = it.summary.filter((x: unknown) => typeof x === 'string' && x.trim()).join('\n\n');
              if (t) req.onThinking?.(t);
            }
          } else if (method === 'error' && p?.error?.message) {
            if (p.willRetry) req.onRetry?.({ reason: String(p.error.message).slice(0, 160) });
            else failure = String(p.error.message);
          }
        },
        onRequest: (method, p) => this.answer(method, p, req, items),
      }, req.env);
      rpc.exited.then(() => {
        done({ status: 'failed', error: rpc?.lastWords() || 'Codex stopped.' });
        movedOver();
      });

      // How it's paid for: your ChatGPT plan when Codex is signed in, else your API key.
      const acct = await rpc.request('account/read', {}, 30_000).catch(() => null);
      if (!acct?.account) {
        // Codex answered and has no account: the ChatGPT sign-in it had is gone (expired or signed out elsewhere).
        if (!req.agentKey && acct) return { sessionId: req.sessionId, error: signInLine('ChatGPT'), signIn: true };
        if (!req.agentKey) return { sessionId: req.sessionId, error: 'ChatGPT isn’t connected. In Settings > AI, sign in with ChatGPT or add an OpenAI API key.' };
        await rpc.request('account/login/start', { type: 'apiKey', apiKey: req.agentKey }, 30_000);
      }

      const lead = req.role === 'lead';
      const auto = !lead && req.permissionMode === 'auto';
      const common = {
        model: req.model,
        cwd: req.cwd,
        // untrusted: Codex asks before anything but plain reading commands, and the app's rules answer (or ask you).
        approvalPolicy: auto ? 'on-request' : 'untrusted',
        approvalsReviewer: auto ? 'auto_review' : 'user',
        // Codex trusts a repo it may write to, and then uses the repo's own .codex settings, which can start programs.
        // So your folder is opened to read only; a task writes to its copies from the app's folder above them.
        sandbox: lead ? 'read-only' : 'workspace-write',
        developerInstructions: req.system,
      };
      let started: any = null;
      if (threadId) started = await rpc.request('thread/resume', { threadId, ...common }, 60_000).catch(() => null);
      // Codex no longer has the earlier thread: the new one starts from the app's recap of it.
      const lost = !!threadId && !started;
      if (!started) started = await rpc.request('thread/start', { ...common, ephemeral: false }, 60_000);
      threadId = String(started?.thread?.id || threadId || '');
      if (!threadId) return { error: 'Codex didn’t start a conversation.' };

      let input: unknown[] = inputOf((lost ? req.fallback || '' : '') + req.prompt, req.attachments);
      let end: End;
      for (;;) {
        const t = await rpc.request('turn/start', {
          threadId,
          input,
          model: req.model,
          ...(EFFORT_IDS.has(req.effort) ? { effort: req.effort } : {}),
          summary: 'auto',
        }, 60_000);
        turnId = t?.turn?.id;
        req.onLive?.(live);
        end = await finished;
        if (end.status !== 'completed' || req.signal.aborted) break;
        // Codex can end its turn while a command you wrote during still runs, and even say how it went. So the turn
        // lasts until the command has ended, and Codex gets its real result.
        if (!moved.size && !results.length) break;
        turnId = undefined;
        finished = new Promise<End>((r) => (done = r));
        const more = await new Promise<unknown[] | undefined>((resolve) => {
          between = resolve;
          movedOver = () => resolve(undefined);
          if (!moved.size || req.signal.aborted) resolve(undefined);
        });
        between = undefined;
        movedOver = () => {};
        if (req.signal.aborted || !rpc.running) break;
        input = more || inputOf(results.splice(0).join('\n\n'));
      }
      if (req.signal.aborted) return { sessionId: threadId, error: 'Stopped' };
      if (end.status === 'failed') return codexFailure(threadId, end.error || failure || 'Codex stopped without saying why.', req.agentKey);
      if (end.status === 'interrupted') return { sessionId: threadId, error: 'Stopped' };
      return { sessionId: threadId };
    } catch (e) {
      if (req.signal.aborted) return { sessionId: threadId, error: 'Stopped' };
      return codexFailure(threadId, (e as Error).message, req.agentKey);
    } finally {
      req.onLive?.(undefined);
      for (const id of moved) req.onMovedEnd?.(id, { exitCode: null, stopped: true });
      req.signal.removeEventListener('abort', stop);
      rpc?.stop();
      turnTools.close();
    }
  }

  /** Codex's questions: commands and edits go through the app's rules and permission cards. */
  private async answer(method: string, p: any, req: TurnRequest, items: Map<string, any>): Promise<unknown> {
    if (method === 'item/commandExecution/requestApproval') {
      const command = String(p?.command || items.get(p?.itemId)?.command || '');
      const ok = await req.canUseTool('Bash', { command, ...(p?.reason ? { reason: p.reason } : {}) });
      return { decision: ok.allow ? 'accept' : 'decline' };
    }
    if (method === 'item/fileChange/requestApproval') {
      const files: string[] = (items.get(p?.itemId)?.changes || []).map((c: any) => String(c?.path || '')).filter(Boolean);
      if (p?.grantRoot) files.push(String(p.grantRoot));
      if (!files.length) files.push(req.cwd);
      for (const f of files) {
        const ok = await req.canUseTool('Edit', { file_path: path.resolve(req.cwd, f) });
        if (!ok.allow) return { decision: 'decline' };
      }
      return { decision: 'accept' };
    }
    if (method === 'item/permissions/requestApproval') {
      const ok = await req.canUseTool('Codex: more access', { reason: p?.reason || '', permissions: p?.permissions || {} });
      return { permissions: ok.allow ? p?.permissions || {} : {}, scope: 'turn' };
    }
    if (method === 'mcpServer/elicitation/request') {
      // The app's own tools never need a second OK; other servers' questions are declined (the app has no screen for them yet).
      return { action: p?.serverName === TOOLS_SERVER ? 'accept' : 'decline', content: p?.serverName === TOOLS_SERVER ? {} : null, _meta: null };
    }
    if (method === 'item/tool/requestUserInput') return { answers: {} };
    if (method === 'execCommandApproval' || method === 'applyPatchApproval') return { decision: 'denied' };
    throw new Error('Not supported: ' + method);
  }
}

/** One plain step for the task's list, from a Codex item. Messages and thinking are shown elsewhere. */
export function stepOf(it: any): { text: string; tool: string } | null {
  if (!it || typeof it !== 'object') return null;
  switch (it.type) {
    case 'commandExecution': {
      const read = Array.isArray(it.commandActions) && it.commandActions.length === 1 ? it.commandActions[0] : null;
      if (read?.type === 'read' && read.name) return { text: 'Read ' + path.basename(String(read.name)), tool: 'Read' };
      if (read?.type === 'search') return { text: 'Searched for ' + String(read.query || '').slice(0, 40), tool: 'Grep' };
      if (read?.type === 'listFiles') return { text: 'Looked around ' + (read.path ? path.basename(String(read.path)) : 'the folder'), tool: 'Glob' };
      return { text: stepFor('Bash', { command: it.command }) || 'Ran a command', tool: 'Bash' };
    }
    case 'fileChange': {
      const files = (it.changes || []).map((c: any) => path.basename(String(c?.path || ''))).filter(Boolean);
      return { text: files.length ? 'Edited ' + files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '') : 'Edited files', tool: 'Edit' };
    }
    case 'mcpToolCall': {
      const name = `mcp__${it.server}__${it.tool}`;
      const s = stepFor(name, (it.arguments && typeof it.arguments === 'object' ? it.arguments : {}) as Record<string, any>);
      return s ? { text: s, tool: name } : null;
    }
    case 'webSearch':
      return { text: 'Searched the web' + (it.query ? ' for ' + String(it.query).slice(0, 50) : ''), tool: 'WebSearch' };
    case 'collabAgentToolCall':
      return { text: 'Asked a helper to ' + String(it.prompt || 'look into something').slice(0, 60), tool: 'Agent' };
    case 'imageGeneration':
      return { text: 'Making an image', tool: 'make_image' };
    default:
      return null;
  }
}

/** A failed Codex turn, flagged when its sign-in (or key) is what failed so the chat offers Sign in. */
function codexFailure(sessionId: string | undefined, text: string, key?: string): TurnResult {
  if (isSignInError(text)) return { sessionId, error: signInLine('ChatGPT', key ? 'key' : 'plan'), signIn: true };
  return { sessionId, error: friendlyCodexError(text) };
}

/** Codex's sign-in and limit errors in plain words. */
export function friendlyCodexError(text: string): string {
  if (isSignInError(text)) return signInLine('ChatGPT');
  if (/usage limit|rate limit|429|quota/i.test(text)) return 'ChatGPT says you’ve hit your limit for now: ' + text.trim().slice(0, 200);
  return text.trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 400) || 'Codex stopped without saying why.';
}
