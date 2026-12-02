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
}

export class TurnToolServer {
  readonly secret = crypto.randomBytes(24).toString('hex');
  /** Set once the app's HTTP server is listening. */
  base = '';
  private turns = new Map<string, TurnTools>();

  /** Registers a turn's tools. Call the returned function when the turn ends. */
  open(t: TurnTools): { url: string; preCheckUrl: string; headers: Record<string, string>; close(): void } {
    if (!this.base) throw new Error('The app server is not listening yet');
    const key = crypto.randomBytes(32).toString('hex');
    this.turns.set(key, t);
    return {
      url: `${this.base}/surfers-tools/${key}`,
      preCheckUrl: `${this.base}/surfers-tools/${key}/pre-check`,
      headers: { 'x-surfers-tools': this.secret },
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
    for (const spec of t.tools) {
      server.registerTool(spec.name, { description: spec.description, inputSchema: spec.shape }, async (args: any) => {
        const out = await spec.run(args);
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
      async (args: { tool_name: string; input?: Record<string, unknown> }) => {
        const input = args.input || {};
        const p = args.tool_name.startsWith(`mcp__${t.server}__`) ? ({ allow: true } as const) : await t.canUseTool(args.tool_name, input);
        const reply = p.allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: p.message };
        return { content: [{ type: 'text' as const, text: JSON.stringify(reply) }] };
      },
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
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
