/**
 * The app's own tools for runs that go through your installed Claude Code (see cli-engine.ts).
 *
 * The Agent SDK runs these tools inside the app. A separate `claude` process can't, so each turn
 * gets a private MCP endpoint here: http://127.0.0.1:<app port>/surfers-tools/<turn key>. Claude Code
 * connects to it like any other MCP server. Besides the turn's tools it serves `approve`, which
 * Claude Code calls (through --permission-prompt-tool) whenever a tool needs your OK, and the
 * app's "before auto mode" rules, which Claude Code calls through an HTTP hook.
 *
 * A turn key is 32 random bytes and dies with its turn; every request also needs the per-launch secret.
 *
 * A call can wait on you for hours (a question, an OK for a command). A CLI gives up on a call it hears nothing
 * from: Claude Code after 300 seconds ("sent no response or progress for 300s; aborting"), whatever
 * MCP_TOOL_TIMEOUT says. So each reply is a stream that opens at once, and while a tool works on its answer the
 * call gets an MCP progress notification every few seconds (measured against Claude Code 2.1.332: a call held for
 * 335 seconds comes back with them, and is dropped at 300 without). cli-engine.ts also turns that limit off for
 * this server. If the connection closes anyway before a tool has answered, the turn hears about it (dropped), so
 * nothing keeps waiting for an answer nobody takes.
 */
import crypto from 'node:crypto';
import type http from 'node:http';
// The MCP server SDK is loaded on the first call from a Claude Code turn, not at start.
import { z } from 'zod';
import type { Permission, PreCheck, ToolSpec } from './engine.js';

export const TOOLS_PATH = /^\/surfers-tools\/([a-f0-9]{64})(\/pre-check)?$/;
export const APPROVE_TOOL = 'approve';

export interface TurnTools {
  tools: ToolSpec[];
  canUseTool(name: string, input: Record<string, unknown>): Promise<Permission>;
  preCheck?(name: string, input: Record<string, unknown>): PreCheck;
  /** The name the app's server has in this turn's MCP config, so its own tools skip the checks. */
  server: string;
  /** The connection closed while this tool was still working on its answer (it waited on you, say). */
  dropped?(name: string): void;
}

export interface TurnEndpoint {
  url: string;
  preCheckUrl: string;
  headers: Record<string, string>;
  /** The next turn's tools and checks, at the same address. Their names and inputs must be the same (warmKey). */
  rebind(t: TurnTools): void;
  /** Between turns: the same tools are listed, but calls do nothing and every check says no. */
  idle(): void;
  close(): void;
}

const ENDED = 'This turn has ended. Nothing was done.';

/** A turn's tools after it ended: listed the same, so a kept program's tool list doesn't change, but inert. */
function ended(t: TurnTools): TurnTools {
  return {
    server: t.server,
    tools: t.tools.map((s) => ({ ...s, run: async () => ENDED })),
    canUseTool: async () => ({ allow: false, message: ENDED }),
    preCheck: () => ({ decision: 'deny', message: ENDED }),
  };
}

/** How often a waiting call says it is still there. Well under the five minutes a CLI waits in silence. */
export const KEEP_ALIVE_MS = 15_000;

export class TurnToolServer {
  readonly secret = crypto.randomBytes(24).toString('hex');
  /** Set once the app's HTTP server is listening. */
  base = '';
  private turns = new Map<string, TurnTools>();
  /** Tests shorten it. */
  keepAliveMs = KEEP_ALIVE_MS;

  /**
   * Registers a turn's tools. Call close() when the turn ends. A program kept for the session's next turn
   * (warm-pool.ts) keeps the same address: idle() between turns, rebind() with the next turn's tools.
   */
  open(t: TurnTools): TurnEndpoint {
    if (!this.base) throw new Error('The app server is not listening yet');
    const key = crypto.randomBytes(32).toString('hex');
    this.turns.set(key, t);
    return {
      url: `${this.base}/surfers-tools/${key}`,
      preCheckUrl: `${this.base}/surfers-tools/${key}/pre-check`,
      headers: { 'x-surfers-tools': this.secret },
      rebind: (next) => void (this.turns.has(key) && this.turns.set(key, next)),
      idle: () => {
        const cur = this.turns.get(key);
        if (cur) this.turns.set(key, ended(cur));
      },
      close: () => void this.turns.delete(key),
    };
  }

  get size() {
    return this.turns.size;
  }

  /** Handles a request to /surfers-tools/...; returns false if the path isn't ours. */
  handle(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): boolean {
    const m = pathname.match(TOOLS_PATH);
    if (!m) return false;
    const given = req.headers['x-surfers-tools'];
    const t = this.turns.get(m[1]);
    if (typeof given !== 'string' || !safeEqual(given, this.secret) || !t) {
      req.resume();
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Not allowed' }));
      return true;
    }
    if (m[2]) void this.preCheck(req, res, t);
    else void this.mcp(req, res, t);
    return true;
  }

  /** Claude Code's PreToolUse HTTP hook: the app's own rules run before auto mode's check model. */
  private async preCheck(req: http.IncomingMessage, res: http.ServerResponse, t: TurnTools) {
    let out: Record<string, unknown> = {};
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const name = String(body.tool_name || '');
      if (t.preCheck && !name.startsWith(`mcp__${t.server}__`)) {
        const d = t.preCheck(name, (body.tool_input || {}) as Record<string, unknown>);
        if (d) {
          out = {
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: d.decision,
              ...(d.decision === 'deny' ? { permissionDecisionReason: d.message } : {}),
            },
          };
        }
      }
    } catch {
      // A broken request leaves the decision to Claude Code, the same as no rule.
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
  }

  /** One stateless MCP exchange: a fresh server and transport per request, as the MCP SDK suggests. */
  private async mcp(req: http.IncomingMessage, res: http.ServerResponse, t: TurnTools) {
    const [{ McpServer }, { StreamableHTTPServerTransport }] = await Promise.all([import('@modelcontextprotocol/sdk/server/mcp.js'), import('@modelcontextprotocol/sdk/server/streamableHttp.js')]);
    const server = new McpServer({ name: t.server, version: '0.1.0' });
    // The tools this request is still working on, so a connection that closes early can say which were cut off.
    const pending = new Set<string>();
    const tracked = async <T>(name: string, extra: any, work: () => Promise<T>): Promise<T> => {
      pending.add(name);
      // "Still here", in the protocol's own words, for a client that asked to hear of progress.
      const token = extra?._meta?.progressToken;
      let n = 0;
      const still =
        token === undefined
          ? undefined
          : setInterval(() => void extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: ++n, message: 'Waiting' } }).catch(() => undefined), this.keepAliveMs);
      still?.unref?.();
      try {
        return await work();
      } finally {
        if (still) clearInterval(still);
        pending.delete(name);
      }
    };
    for (const spec of t.tools) {
      server.registerTool(spec.name, { description: spec.description, inputSchema: spec.shape }, async (args: any, extra: any) => {
        const out = await tracked(spec.name, extra, async () => spec.run(args));
        if (typeof out === 'string') return { content: [{ type: 'text' as const, text: out }] };
        return { content: [{ type: 'text' as const, text: out.text }, ...(out.image ? [{ type: 'image' as const, data: out.image, mimeType: 'image/jpeg' }] : [])] };
      });
    }
    // Claude Code asks this before any tool that needs your OK. The reply is the JSON it expects.
    server.registerTool(
      APPROVE_TOOL,
      {
        description: 'Asks the person using Surfers whether a tool call may run. Called by Claude Code, not by the model.',
        inputSchema: { tool_name: z.string(), input: z.record(z.string(), z.unknown()).optional(), tool_use_id: z.string().optional() },
      },
      async (args: { tool_name: string; input?: Record<string, unknown> }, extra: any) => {
        const input = args.input || {};
        const p = args.tool_name.startsWith(`mcp__${t.server}__`) ? ({ allow: true } as const) : await tracked(APPROVE_TOOL, extra, () => t.canUseTool(args.tool_name, input));
        const reply = p.allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: p.message };
        return { content: [{ type: 'text' as const, text: JSON.stringify(reply) }] };
      },
    );
    // A stream, not one JSON body: its headers go out at once and the result follows when the tool has it.
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    // A comment line in the stream as well: MCP clients skip it, and the connection itself counts as alive.
    const beat = setInterval(() => {
      if (pending.size && res.headersSent && !res.writableEnded && !res.destroyed) res.write(': waiting\n\n');
    }, this.keepAliveMs);
    beat.unref?.();
    res.on('close', () => {
      clearInterval(beat);
      for (const name of pending) t.dropped?.(name);
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Tool server failed' }));
    }
  }
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function readBody(req: http.IncomingMessage, max = 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) {
        reject(new Error('Too big'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
