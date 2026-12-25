/**
 * JSON-RPC over a child process's stdin and stdout, one JSON message per line. Both agent protocols the app
 * speaks use it: Codex's app-server (which leaves out the "jsonrpc" field) and ACP, the Agent Client Protocol
 * that Grok Build and Gemini CLI speak (which keeps it).
 */
import type { ChildProcess } from 'node:child_process';
import { killTree, spawnProgram } from './platform.js';
import readline from 'node:readline';
import type { AgentProcesses } from './agent-processes.js';

export type RequestHandler = (method: string, params: any) => Promise<unknown>;

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export interface RpcOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Add "jsonrpc": "2.0" to what we send. ACP wants it; Codex's app-server doesn't. */
  jsonrpcField: boolean;
  procs?: AgentProcesses;
  /** Requests from the agent (permission prompts and the like). */
  onRequest?: RequestHandler;
  onNotification?: (method: string, params: any) => void;
}

export class RpcProcess {
  readonly child: ChildProcess;
  private next = 1;
  private waiting = new Map<number | string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private stderr: string[] = [];
  private closed = false;
  private told = false;
  readonly exited: Promise<number | null>;

  constructor(
    bin: string,
    args: string[],
    private o: RpcOptions,
  ) {
    this.child = spawnProgram(bin, args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'] });
    o.procs?.track(this.child.pid);
    this.child.stdin!.on('error', () => undefined); // it may exit before reading everything
    this.child.stderr!.setEncoding('utf8');
    this.child.stderr!.on('data', (s: string) => {
      this.stderr.push(s);
      if (this.stderr.length > 80) this.stderr.shift();
    });
    this.exited = new Promise((resolve) => {
      this.child.on('error', (e) => {
        this.stderr.push(e.message);
        this.finish(new RpcError("Couldn't start it: " + e.message));
        resolve(null);
      });
      this.child.on('close', (code) => {
        this.finish(new RpcError(this.lastWords() || `It stopped (code ${code}).`));
        resolve(code);
      });
    });
    const lines = readline.createInterface({ input: this.child.stdout! });
    lines.on('line', (line) => this.onLine(line));
  }

  /** It can still take a request: it hasn't ended, and stop() didn't tell it to (on Windows it takes a moment to go). */
  get running(): boolean {
    return !this.closed && !this.told && this.child.exitCode === null && this.child.signalCode === null;
  }

  /** The last lines it printed to stderr, for an error message. */
  lastWords(n = 3): string {
    return this.stderr
      .join('')
      .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
      .trim()
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .slice(-n)
      .join(' ')
      .slice(0, 400);
  }

  request<T = any>(method: string, params?: unknown, timeoutMs = 0): Promise<T> {
    if (this.closed) return Promise.reject(new RpcError(this.lastWords() || 'It already stopped.'));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      if (timeoutMs) timer = setTimeout(() => (this.waiting.delete(id), reject(new RpcError(`No answer to ${method} in ${Math.round(timeoutMs / 1000)} seconds.`))), timeoutMs);
      this.waiting.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.send({ id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  notify(method: string, params?: unknown) {
    this.send({ method, ...(params === undefined ? {} : { params }) });
  }

  stop() {
    this.told = true;
    if (this.child.exitCode === null && !this.child.killed) killTree(this.child);
  }

  private send(m: Record<string, unknown>) {
    if (this.closed) return;
    this.child.stdin!.write(JSON.stringify(this.o.jsonrpcField ? { jsonrpc: '2.0', ...m } : m) + '\n');
  }

  private finish(e: Error) {
    if (this.closed) return;
    this.closed = true;
    this.o.procs?.untrack(this.child.pid);
    for (const w of this.waiting.values()) w.reject(e);
    this.waiting.clear();
  }

  private onLine(line: string) {
    if (!line.trim()) return;
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return; // not a protocol line (some programs print a banner)
    }
    if (m && 'id' in m && m.id !== null && !('method' in m)) {
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      if (m.error) w.reject(new RpcError(String(m.error.message || 'Error'), m.error.code, m.error.data));
      else w.resolve(m.result);
      return;
    }
    if (m && typeof m.method === 'string' && 'id' in m && m.id !== null) {
      const handler = this.o.onRequest;
      const reply = (body: Record<string, unknown>) => this.send({ id: m.id, ...body });
      if (!handler) return reply({ error: { code: -32601, message: 'Method not found' } });
      handler(m.method, m.params).then(
        (result) => reply({ result: result ?? null }),
        (e: Error) => reply({ error: { code: e instanceof RpcError && e.code ? e.code : -32603, message: e.message } }),
      );
      return;
    }
    if (m && typeof m.method === 'string') this.o.onNotification?.(m.method, m.params);
  }
}
