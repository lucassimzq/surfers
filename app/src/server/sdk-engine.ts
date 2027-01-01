import type { ChildProcessWithoutNullStreams } from 'node:child_process';
// The Agent SDK is loaded on the first turn that needs it, not at start (about 70 ms of the server's start-up).
import type { SDKMessage, SDKUserMessage, HookCallback, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { NO_ATTRIBUTION } from '../shared/pr-text.js';
import { friendlySpawnError, isEnoexec, spawnBin } from './cli-engine.js';
import type { Engine, TurnRequest, TurnResult } from './engine.js';
import { forwardMessage, freshFrom, lostSession, rulesFirst } from './engine.js';
import { claudeFolder } from './claude-folder.js';
import { ClaudeLive, userMessage } from './claude-live.js';
import type { AgentProcesses } from './agent-processes.js';
import { TOOLS_SERVER } from './tools-server.js';
import { isSignInError, signInLine } from './sign-in-errors.js';
import { TurnTiming } from './turn-timing.js';
import { MAC, isWin, killTree } from './platform.js';

/** Runs the app's own rules before Claude Code's. No decision leaves it to Claude Code, or to auto mode's check model. */
function preCheckHook(check: NonNullable<TurnRequest['preCheck']>): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    if (input.mcp_server?.source === 'sdk' && input.mcp_server.name === TOOLS_SERVER) return {};
    const d = check(input.tool_name, (input.tool_input || {}) as Record<string, unknown>);
    if (!d) return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: d.decision,
        ...(d.decision === 'deny' ? { permissionDecisionReason: d.message } : {}),
      },
    };
  };
}

const LEAD_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch'];

/**
 * The real engine: one Claude Agent SDK query per turn, resuming the session by id.
 * Type-checked against @anthropic-ai/claude-agent-sdk 0.3.322. Not run yet: it needs an API key.
 */
export class SdkEngine implements Engine {
  kind = 'sdk' as const;
  constructor(
    private procs?: AgentProcesses,
    /** Which Claude Code to run (yours, or the app's download). Without one the SDK looks next to itself. */
    private claudePath?: () => Promise<string | undefined>,
  ) {}

  /** Starts Claude Code the way the SDK would, but keeps its process id so a quit or the next start can stop it. */
  private spawner(timing?: TurnTiming) {
    const procs = this.procs;
    if (!procs) return {};
    return {
      spawnClaudeCodeProcess: (o: SpawnOptions) => {
        const child = spawnBin(o.command, o.args, { cwd: o.cwd, env: o.env, signal: o.signal, stdio: ['pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams;
        // Windows: the signal ends only claude.exe; what it started (shells, dev servers) would keep ports and the copy's folder.
        if (isWin) o.signal?.addEventListener('abort', () => void killTree(child), { once: true });
        timing?.spawned();
        child.stderr.resume(); // never let a full stderr pipe block it
        procs.track(child.pid);
        child.on('exit', () => procs.untrack(child.pid));
        return child;
      },
    };
  }

  async run(req: TurnRequest): Promise<TurnResult> {
    const r = await this.once(req);
    // Claude Code doesn't have the earlier session (cleared, or made on another Mac): a new one starts from the recap.
    if (r.lost && req.sessionId) return this.once(freshFrom(req));
    return r;
  }

  private async once(req: TurnRequest): Promise<TurnResult> {
    if (!req.apiKey) return { error: 'Add your Claude API key in Settings first.' };
    const exe = await this.claudePath?.();
    if (this.claudePath && !exe) return { error: `Claude Code isn’t on this ${MAC} yet. Settings > AI shows its download.` };
    const { query, createSdkMcpServer, tool } = await import('@anthropic-ai/claude-agent-sdk');
    const server = createSdkMcpServer({
      name: TOOLS_SERVER,
      version: '0.1.0',
      tools: req.tools.map((t) =>
        tool(t.name, t.description, t.shape, async (args) => {
          const out = await t.run(args);
          if (typeof out === 'string') return { content: [{ type: 'text' as const, text: out }] };
          return { content: [{ type: 'text' as const, text: out.text }, ...(out.image ? [{ type: 'image' as const, data: out.image, mimeType: out.mime || 'image/jpeg' }] : [])] };
        }, t.atHand ? { alwaysLoad: true } : undefined),
      ),
    });
    // What the folder it starts in may set (never its settings file), and the app's rules, asked first in every mode.
    const folder = claudeFolder(req);
    const first = rulesFirst(req);
    const abort = new AbortController();
    let activeQuery: { interrupt?: () => Promise<unknown>; backgroundTasks?: () => Promise<unknown>; stopTask?: (id: string) => Promise<unknown> } | null = null;
    let killTimer: NodeJS.Timeout | null = null;
    const onAbort = () => {
      endInput();
      if (activeQuery?.interrupt) {
        void activeQuery.interrupt().catch(() => undefined);
        killTimer = setTimeout(() => abort.abort(), 1500);
        killTimer.unref?.();
      } else {
        abort.abort();
      }
    };
    let sessionId = req.sessionId;
    let signIn = false;
    const timing = new TurnTiming('sdk', req.role);
    // The prompt is one user message, any images first, sent as a stream.
    // The stream stays open until the turn's result, so the run is not cut short when input ends.
    // What you write while it works goes in the same way (claude-live.ts).
    const input: SDKUserMessage[] = [userMessage(req.prompt, req.attachments) as unknown as SDKUserMessage];
    let inputOver = false;
    let next = () => {};
    const endInput = () => {
      inputOver = true;
      next();
    };
    const live = new ClaudeLive(req, {
      write: (m) => {
        input.push(m as unknown as SDKUserMessage);
        next();
      },
      control: (r) => void (r.subtype === 'stop_task' ? activeQuery?.stopTask?.(String(r.task_id)) : activeQuery?.backgroundTasks?.())?.catch(() => undefined),
      over: endInput,
    });
    async function* messages(): AsyncIterable<SDKUserMessage> {
      for (;;) {
        while (input.length) yield input.shift()!;
        if (inputOver) return;
        await new Promise<void>((r) => (next = r));
      }
    }
    req.signal.addEventListener('abort', onAbort, { once: true });
    if (req.signal.aborted) {
      endInput();
      return { sessionId, error: 'Stopped' };
    }
    try {
      const q = query({
        prompt: messages(),
        options: {
          cwd: req.cwd,
          additionalDirectories: folder.addDirs,
          model: req.model || undefined,
          effort: req.effort === 'ultra' ? 'max' : req.effort,
          // Summarized thinking, shown inside the phases of a run.
          thinking: { type: 'adaptive', display: 'summarized' },
          // Words as they are written, shown in a live bubble (M06, live-text.ts).
          includePartialMessages: true,
          extraArgs: { 'replay-user-messages': null },
          resume: req.sessionId,
          abortController: abort,
          ...this.spawner(timing),
          ...(exe ? { pathToClaudeCodeExecutable: exe } : {}),
          // Never the user's global settings, so their allow rules cannot skip the permission checks below.
          settingSources: folder.sources,
          // No "Co-Authored-By: Claude" or "Generated with Claude Code" in commits and pull requests.
          settings: { ...NO_ATTRIBUTION, ...folder.settings, ...(first ? { disableAllHooks: false } : {}) },
          systemPrompt: { type: 'preset', preset: 'claude_code', append: req.system + folder.system },
          tools: req.role === 'lead' && !req.fullTools ? LEAD_TOOLS : { type: 'preset', preset: 'claude_code' },
          // Only the app's own server and the ones you switched on in Settings: never a repo's .mcp.json or ~/.claude.
          mcpServers: { ...(req.mcpServers || {}), [TOOLS_SERVER]: server },
          strictMcpConfig: true,
          disallowedTools: [...(req.disallowedTools || []), ...folder.deny],
          allowedTools: req.tools.map((t) => `mcp__${TOOLS_SERVER}__${t.name}`),
          // 'default' keeps every decision with canUseTool; 'auto' lets the SDK's check model approve what it is sure of.
          permissionMode: req.permissionMode === 'auto' ? 'auto' : 'default',
          ...(first ? { hooks: { PreToolUse: [{ hooks: [preCheckHook(first)] }] } } : {}),
          env: { ...process.env, ...req.env, ...folder.env, ANTHROPIC_API_KEY: req.apiKey, CLAUDE_AGENT_SDK_CLIENT_APP: 'surfers/0.1.0', ...(req.baseUrl ? { ANTHROPIC_BASE_URL: req.baseUrl } : {}) },
          canUseTool: async (name, input, opts) => {
            if (opts.mcpServer?.source === 'sdk' && opts.mcpServer.name === TOOLS_SERVER) return { behavior: 'allow', updatedInput: input };
            const p = await req.canUseTool(name, input);
            return p.allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: p.message };
          },
        },
      });
      activeQuery = q as unknown as typeof activeQuery;
      req.onLive?.(live);
      for await (const m of q as AsyncIterable<SDKMessage>) {
        if ('session_id' in m && m.session_id) sessionId = m.session_id;
        timing.saw(m);
        live.saw(m);
        // A rejected key isn't a reply: the chat says it with its own card (sign-in-errors.ts).
        const keyRefused = (m.type === 'assistant' && (m as { error?: string }).error === 'authentication_failed') || (m.type === 'result' && m.is_error && isSignInError('result' in m ? String(m.result) : ''));
        if (keyRefused) signIn = true;
        else forwardMessage(m, req);
        // A command you wrote during still runs, or a message waits to be read: Claude Code goes on by itself.
        if (m.type === 'result' && (signIn || m.is_error || req.signal.aborted || live.ended())) endInput();
        if (m.type === 'result' && signIn) return { sessionId, error: signInLine('Claude', 'key'), signIn: true };
        if (m.type === 'result' && m.subtype !== 'success') {
          if (req.signal.aborted || abort.signal.aborted) return { sessionId, error: 'Stopped' };
          if (lostSession(m)) return { lost: true, error: 'The run stopped: ' + m.subtype.replace(/_/g, ' ') };
          return { sessionId, error: 'The run stopped: ' + m.subtype.replace(/_/g, ' ') };
        }
      }
      if (req.signal.aborted || abort.signal.aborted) return { sessionId, error: 'Stopped' };
      return { sessionId };
    } catch (e) {
      endInput();
      if (req.signal.aborted || abort.signal.aborted) return { sessionId, error: 'Stopped' };
      if (signIn || isSignInError((e as Error).message)) return { sessionId, error: signInLine('Claude', 'key'), signIn: true };
      return { sessionId, error: isEnoexec(e) ? friendlySpawnError(e) : (e as Error).message };
    } finally {
      timing.end();
      endInput();
      req.onLive?.(undefined);
      live.close();
      if (killTimer) clearTimeout(killTimer);
      req.signal.removeEventListener('abort', onAbort);
    }
  }
}
