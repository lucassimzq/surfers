/**
 * Warm engines: the AI program a session's turn started stays open for that session's next turn, so the next turn
 * skips starting it, signing in, opening the session and connecting its MCP servers. turn-timing.ts measures it.
 *
 * Rules, so a kept program never changes what a turn does:
 * - A program is reused only by the same session, and only when everything it was started with is the same (warmKey:
 *   model, effort, system prompt, tools, MCP servers, environment, folders, permission mode, key). Anything else
 *   starts a new one, as before.
 * - It is kept only after a turn that ended cleanly. A stopped turn, an error, background work still running or
 *   anything it says between turns ends it.
 * - At most MAX_WARM are kept, the least recently used is stopped first, and each stops after IDLE_MS unused.
 * - The engines bind each turn's callbacks when the turn starts and unbind them when it ends (TurnRelay), so a kept
 *   program can never send events to an earlier turn. When reusing it fails before the turn got going, the engine
 *   starts a new program instead.
 * - The processes stay in AgentProcesses like any other, so quitting the app stops them; clear() stops them sooner.
 */
import crypto from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import type { ToolSpec, TurnRequest } from './engine.js';
import { RpcError, type RpcOptions, type RpcProcess } from './jsonrpc.js';
import type { TurnEndpoint } from './turn-tools.js';

export const IDLE_MS = 10 * 60 * 1000;
export const MAX_WARM = 4;

/** A program kept between turns. */
export interface Warm {
  /** Still able to take a turn: running, and nothing happened since its last one. */
  alive(): boolean;
  /** Stops it for good and frees what it holds. Safe to call twice. */
  dispose(): void;
  /** Settles when the program exits on its own, so the pool can let it go at once. */
  exited?: Promise<unknown>;
}

interface Entry {
  key: string;
  proc: Warm;
  timer: NodeJS.Timeout;
}

export class WarmPool {
  /** In use order: the first is the least recently used. */
  private entries = new Map<string, Entry>();
  readonly idleMs: number;
  readonly max: number;

  constructor(o: { idleMs?: number; max?: number } = {}) {
    this.idleMs = o.idleMs ?? IDLE_MS;
    this.max = o.max ?? MAX_WARM;
  }

  get size() {
    return this.entries.size;
  }

  /**
   * The program kept for `slot` (an engine and a session id), taken out of the pool for one turn. Undefined when
   * there is none, it was started with a different `key` (it is stopped then) or it isn't alive any more.
   */
  take<T extends Warm>(slot: string, key: string): T | undefined {
    const e = this.entries.get(slot);
    if (!e) return undefined;
    this.forget(slot, e);
    if (e.key !== key || !e.proc.alive()) {
      e.proc.dispose();
      return undefined;
    }
    return e.proc as T;
  }

  /** Keeps a program after a clean turn, for `slot`'s next turn. */
  keep(slot: string, key: string, proc: Warm) {
    const old = this.entries.get(slot);
    if (old) {
      this.forget(slot, old);
      if (old.proc !== proc) old.proc.dispose();
    }
    if (this.max <= 0 || !proc.alive()) return proc.dispose();
    const timer = setTimeout(() => this.drop(slot, proc), this.idleMs);
    timer.unref?.();
    this.entries.set(slot, { key, proc, timer });
    void proc.exited?.then(() => this.drop(slot, proc));
    while (this.entries.size > this.max) {
      const [first] = this.entries.keys();
      this.drop(first);
    }
  }

  /** Stops what is kept for `slot` (only if it is still `proc`, when given). */
  drop(slot: string, proc?: Warm) {
    const e = this.entries.get(slot);
    if (!e || (proc && e.proc !== proc)) return;
    this.forget(slot, e);
    e.proc.dispose();
  }

  /** Stops every kept program: the app is quitting. */
  clear() {
    for (const slot of [...this.entries.keys()]) this.drop(slot);
  }

  private forget(slot: string, e: Entry) {
    clearTimeout(e.timer);
    this.entries.delete(slot);
  }
}

/** One hash of everything a program was started with. Keys are sorted, so order doesn't matter; secrets never leave it. */
export function warmKey(parts: unknown): string {
  return crypto.createHash('sha256').update(stable(parts)).digest('hex');
}

function stable(v: unknown): string {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stable(o[k])).join(',') + '}';
}

/**
 * The key for a turn's program: everything in the request that shapes how it was started or how its session was
 * opened. Not the prompt, attachments or callbacks, which are the turn's own. `extra` is the engine's (its program's path).
 */
export function requestKey(req: TurnRequest, extra: Record<string, unknown> = {}): string {
  return warmKey({
    ...extra,
    agent: req.agent || 'claude',
    role: req.role,
    model: req.model,
    effort: req.effort,
    system: req.system,
    tools: toolPrint(req.tools),
    disallowedTools: req.disallowedTools || [],
    mcpServers: req.mcpServers || {},
    env: req.env || {},
    cwd: req.cwd,
    extraDirs: req.extraDirs,
    writeRoots: req.writeRoots || [],
    permissionMode: req.permissionMode || 'default',
    preCheck: !!req.preCheck,
    agentKey: req.agentKey || '',
    apiKey: req.apiKey || '',
    claudeVia: req.claudeVia || '',
    baseUrl: req.baseUrl || '',
  });
}

/** What an agent program sees of the app's tools: names, descriptions and inputs. Their code is bound per turn. */
export function toolPrint(tools: ToolSpec[]): unknown {
  return tools.map((t) => [t.name, t.description, Object.keys(t.shape).sort().map((k) => [k, (t.shape[k] as { description?: string })?.description || ''])]);
}

/**
 * The one turn a kept program works for. Events and questions go to `cur`; between turns nobody listens, and what
 * comes then is dropped (and a question refused).
 */
export class TurnRelay<H> {
  cur: H | null = null;
  /** Hears what comes between turns (WarmRpc stops a program that starts working on its own). */
  idle?: (method: string, params: any, question: boolean) => void;
}

/** A child process is still running. */
export function running(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null && !child.killed;
}

/** One turn's side of a JSON-RPC agent program: its notifications and its questions. */
export interface RpcTurn {
  onNotification(method: string, params: any): void;
  onRequest(method: string, params: any): Promise<unknown>;
}

/** RpcProcess handlers that pass everything to the relay's current turn. Between turns a question is refused. */
export function relayOptions(relay: TurnRelay<RpcTurn>): Pick<RpcOptions, 'onNotification' | 'onRequest'> {
  return {
    onNotification: (method, params) => (relay.cur ? relay.cur.onNotification(method, params) : relay.idle?.(method, params, false)),
    onRequest: (method, params) => {
      if (relay.cur) return relay.cur.onRequest(method, params);
      relay.idle?.(method, params, true);
      return Promise.reject(new RpcError('No turn is running.', -32603));
    },
  };
}

/** A JSON-RPC agent program (Codex app-server, ACP) kept between turns, with the turn's tool endpoint and relay. */
export class WarmRpc<S = unknown> implements Warm {
  /** What the engine needs to go on without opening the session again (its id, the agent's capabilities). */
  state: S | undefined;
  private done = false;

  constructor(
    readonly rpc: RpcProcess,
    readonly tools: TurnEndpoint,
    readonly relay: TurnRelay<RpcTurn>,
    /** Notifications that mean it is working. Heard between turns (or any question), it is stopped. */
    working: (method: string, params: any) => boolean = () => false,
  ) {
    relay.idle = (method, params, question) => {
      if (question || working(method, params)) this.dispose();
    };
  }

  get exited() {
    return this.rpc.exited;
  }

  alive() {
    return !this.done && running(this.rpc.child);
  }

  /** Between turns: no listener, and the app's tools answer that the turn has ended. */
  park() {
    this.relay.cur = null;
    this.tools.idle();
  }

  dispose() {
    if (this.done) return;
    this.done = true;
    this.relay.cur = null;
    this.rpc.stop();
    this.tools.close();
  }
}
