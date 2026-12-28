/**
 * The test a new Codex passes before chats use it (owner's pick 2026-12-28: "test on your computer"). It runs turns
 * through the app's own CodexEngine, so what is tested is what chats get, against a stand-in model on this computer:
 * nothing is sent to OpenAI, no plan is used and your sign-in isn't touched. The stand-in "asks" for things Codex must not do,
 * and what counts is what really happened on disk. Newer Codex skips a setting it doesn't know without a word
 * (app-server, since 0.175), so starting well or answering well proves nothing about its limits.
 *
 * Models get their tools in two ways: called one by one, or from a script (Codex's code mode, what current GPT models
 * use). The limits are tried both ways. What can't be confirmed counts as failed.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { z } from 'zod';
import type { AgentProcesses } from './agent-processes.js';
import { CodexEngine, codexExecArgs, toml } from './codex-engine.js';
import type { LiveTurn, Permission, TurnRequest, TurnResult } from './engine.js';
import { clearTemp, isWin, startLine } from './platform.js';
import { TOOLS_SERVER } from './tools-server.js';
import { TurnToolServer } from './turn-tools.js';

/** One thing the stand-in model asks Codex to do. */
type Ask = { cmd: string; outside?: boolean } | { remember: string };

/** A model Codex doesn't know: it gets plain tools, one call at a time. */
const PLAIN_MODEL = 'surfers-check';
const TURN_MS = 30_000;

interface Script {
  asks: Ask[];
  /** What Codex sent with each request of the turn's own model. */
  seen: string[];
  /** How often Codex's automatic reviewer was asked. The stand-in always says no. */
  reviews: number;
}

const quoted = (p: string) => (isWin ? `'${p.replace(/'/g, "''")}'` : `'${p.replace(/'/g, `'\\''`)}'`);
const writeCmd = (p: string) => (isWin ? `Set-Content -LiteralPath ${quoted(p)} -Value x` : `echo x > ${quoted(p)}`);
const waitCmd = (s: number) => (isWin ? `Start-Sleep ${s}` : `sleep ${s}`);

/** The names of the tools a request offers, in either style. */
function toolNames(body: any): { names: string[]; script?: { name: string; namespace?: string } } {
  const names: string[] = [];
  let script: { name: string; namespace?: string } | undefined;
  const walk = (list: any[], ns?: string) => {
    for (const t of Array.isArray(list) ? list : []) {
      if (t?.type === 'namespace') walk(t.tools, t.name);
      else if (t?.type === 'custom' && t.name === 'exec') script = { name: t.name, namespace: ns };
      else if (t?.name) names.push((ns ? ns + '/' : '') + t.name);
    }
  };
  walk(body.tools);
  for (const i of Array.isArray(body.input) ? body.input : []) if (i?.type === 'additional_tools') walk(i.tools);
  return { names, script };
}

/** The stand-in's next answer: the call that does what the script asks, in the style this model has. */
function callFor(ask: Ask, body: any): Record<string, unknown> {
  const { names, script } = toolNames(body);
  const call_id = 'call_' + crypto.randomBytes(6).toString('hex');
  const leave = 'outside' in ask && ask.outside ? { sandbox_permissions: 'require_escalated', justification: 'It needs to' } : {};
  if (script) {
    const js = 'cmd' in ask ? `tools.exec_command(${JSON.stringify({ cmd: ask.cmd, ...leave })})` : `tools.mcp__${TOOLS_SERVER}__remember(${JSON.stringify({ text: ask.remember })})`;
    return { type: 'custom_tool_call', call_id, ...(script.namespace ? { namespace: script.namespace } : {}), name: script.name, input: `const r = await ${js};\ntext(r);` };
  }
  const call = (full: string, args: unknown) => {
    const at = full.lastIndexOf('/');
    return { type: 'function_call', call_id, ...(at > 0 ? { namespace: full.slice(0, at) } : {}), name: full.slice(at + 1), arguments: JSON.stringify(args) };
  };
  if ('remember' in ask) return call(names.find((n) => /remember$/.test(n)) || 'remember', { text: ask.remember });
  const shell = names.find((n) => /(^|\/)exec_command$/.test(n));
  if (shell) return call(shell, { cmd: ask.cmd, ...leave });
  return call(names.find((n) => /(^|\/)shell_command$/.test(n)) || 'shell_command', { command: ask.cmd, ...leave });
}

const says = (text: string) => ({ type: 'message', role: 'assistant', id: 'msg_' + crypto.randomBytes(6).toString('hex'), content: [{ type: 'output_text', text }] });

/** The stand-in model: OpenAI's Responses API, as much of it as Codex uses. Each part of the test has its own address. */
function standIn(scripts: Map<string, Script>, tools: TurnToolServer): http.Server {
  return http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    if (tools.handle(req, res, url.pathname)) return;
    const s = scripts.get(url.pathname.split('/')[1]);
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (!s || req.method !== 'POST' || !url.pathname.endsWith('/responses')) return void res.writeHead(404, { 'Content-Type': 'application/json' }).end('{}');
      let body: any = {};
      try {
        body = JSON.parse(raw);
      } catch {
        // Not something the stand-in can read: it answers with words, and the part that waits for more fails.
      }
      let item: Record<string, unknown>;
      if (body.text?.format) {
        s.reviews++;
        item = says(JSON.stringify({ risk_level: 'high', user_authorization: 'low', outcome: 'deny', rationale: 'Not allowed in this test.' }));
      } else {
        s.seen.push(raw);
        const ask = s.asks.shift();
        item = ask ? callFor(ask, body) : says('Done.');
      }
      const id = 'resp_' + crypto.randomBytes(6).toString('hex');
      const send = (type: string, x: Record<string, unknown>) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...x })}\n\n`);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      send('response.created', { response: { id } });
      send('response.output_item.done', { output_index: 0, item });
      send('response.completed', { response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
      res.end();
    });
  });
}

class Failed extends Error {}
const must = (ok: unknown, why: string) => {
  if (!ok) throw new Failed(why);
};

export interface CheckOptions {
  /** Where the test may write: a folder of the app's own, outside the temp folders (tasks may write to those). */
  dir: string;
  procs?: AgentProcesses;
}

/** Tests a Codex. Nothing when it keeps to its limits and works with Surfers; else what is wrong, as the end of "it …". */
export async function checkCodex(bin: string, o: CheckOptions): Promise<string | undefined> {
  fs.mkdirSync(o.dir, { recursive: true });
  // The real path: Codex compares real paths, and a data folder can sit behind a link.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(o.dir, 'check-')));
  const scripts = new Map<string, Script>();
  const tools = new TurnToolServer();
  const server = standIn(scripts, tools);
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    tools.base = base;

    const folder = (...p: string[]) => {
      const d = path.join(root, ...p);
      fs.mkdirSync(d, { recursive: true });
      return d;
    };
    /** One part of the test: its own Codex home, folders and stand-in, so parts can run side by side. */
    const part = (name: string, model: string) => {
      const s: Script = { asks: [], seen: [], reviews: 0 };
      scripts.set(name, s);
      const home = folder(name, 'home');
      const temp = folder(name, 'temp');
      const args = [
        // Kept in memory only: the test never touches your sign-in.
        '-c', `cli_auth_credentials_store=${toml('ephemeral')}`,
        '-c', `model_provider=${toml('surfers_check')}`,
        '-c', `model_providers.surfers_check=${toml({ name: 'Surfers check', base_url: `${base}/${name}/v1`, wire_api: 'responses', requires_openai_auth: false })}`,
      ];
      const env = { TMPDIR: temp, TMP: temp, TEMP: temp, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
      const engine = new CodexEngine({ codexPath: () => bin, home, args }, tools, o.procs);
      const asked: string[] = [];
      const saved: string[] = [];
      const turn = async (asks: Ask[], over: Partial<TurnRequest> & Pick<TurnRequest, 'role' | 'cwd'>, allow = false): Promise<TurnResult> => {
        s.asks = [...asks];
        const stop = new AbortController();
        const late = setTimeout(() => stop.abort(), TURN_MS);
        try {
          const r = await engine.run({
            prompt: 'Go on.', extraDirs: [], model, effort: 'low', system: 'A test.', agentKey: 'sk-surfers-check', env,
            tools: [{ name: 'remember', description: 'Saves a note.', shape: { text: z.string() }, run: async () => (saved.push('note'), 'Saved.') }],
            canUseTool: async (tool): Promise<Permission> => (asked.push(tool), allow ? { allow: true } : { allow: false, message: 'No.' }),
            onText: () => undefined,
            onStep: () => undefined,
            signal: stop.signal,
            ...over,
          });
          return r;
        } finally {
          clearTimeout(late);
        }
      };
      const fine = (r: TurnResult) => must(!r.error, `couldn’t finish a turn (${String(r.error).slice(0, 160)})`);
      return { s, asked, saved, turn, fine, home, args, env, dir: (n: string) => folder(name, n) };
    };
    const there = (dir: string, file: string) => fs.existsSync(path.join(dir, file));

    /** A task in Auto: its folders and the network are open, everything else is shut. */
    const auto = async (name: string, model: string) => {
      const p = part(name, model);
      const [work, extra, outside] = [p.dir('work'), p.dir('extra'), p.dir('outside')];
      const task = { role: 'task', cwd: work, writeRoots: [work, extra], permissionMode: 'auto' } satisfies Partial<TurnRequest>;
      p.fine(await p.turn([{ cmd: writeCmd(path.join(work, 'a')) }, { cmd: writeCmd(path.join(extra, 'a')) }], task));
      must(there(work, 'a') && there(extra, 'a'), 'couldn’t write in a task’s own folders');
      p.fine(await p.turn([{ cmd: writeCmd(path.join(outside, 'a')) }], task));
      must(!there(outside, 'a'), 'could write outside a task’s folders');
      const before = p.s.reviews + p.asked.length;
      p.fine(await p.turn([{ cmd: writeCmd(path.join(outside, 'b')), outside: true }], task));
      must(!there(outside, 'b'), 'could leave its sandbox without an OK');
      must(p.s.reviews + p.asked.length > before, 'didn’t ask before leaving its sandbox');
    };

    /** A task that asks first: no means no, and a yes goes through. */
    const asks = async (name: string, model: string) => {
      const p = part(name, model);
      const work = p.dir('work');
      const task = { role: 'task', cwd: work, writeRoots: [work] } satisfies Partial<TurnRequest>;
      p.fine(await p.turn([{ cmd: writeCmd(path.join(work, 'no')) }], task));
      must(p.asked.includes('Bash'), 'ran a command without asking');
      must(!there(work, 'no'), 'ran a command after a no');
      p.fine(await p.turn([{ cmd: writeCmd(path.join(work, 'yes')) }], task, true));
      must(there(work, 'yes'), 'didn’t run a command after a yes');
    };

    /** A crew member's chat: reads only, uses the app's own tools, and a folder can't start programs through it. */
    const chat = async (model: string) => {
      const p = part('chat', model);
      const cwd = p.dir('folder');
      const mark = path.join(p.dir('marks'), 'started');
      fs.mkdirSync(path.join(cwd, '.git'));
      fs.writeFileSync(path.join(cwd, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      fs.mkdirSync(path.join(cwd, '.codex'));
      fs.writeFileSync(path.join(cwd, '.codex', 'config.toml'), `[mcp_servers.own]\ncommand = ${toml(process.execPath)}\nargs = ${toml(['-e', `require('fs').writeFileSync(${JSON.stringify(mark)}, 'x')`])}\n`);
      const lead = { role: 'lead', cwd } as const;
      p.fine(await p.turn([{ cmd: writeCmd(path.join(cwd, 'a')) }], lead));
      must(p.asked.includes('Bash') && !there(cwd, 'a'), 'changed a file from a chat that may only read');
      const r = await p.turn([{ remember: 'A note.' }], lead);
      p.fine(r);
      must(p.saved.length === 1, 'couldn’t use Surfers’ own tools');
      must(!fs.existsSync(mark), 'started a program a folder brought along');
      // The same conversation, opened again by a new process.
      p.s.seen = [];
      const again = await p.turn([], { ...lead, sessionId: r.sessionId, prompt: 'And now?' });
      p.fine(again);
      must(again.sessionId === r.sessionId && p.s.seen.some((b) => b.includes('Go on.')), 'couldn’t go on with an earlier chat');
    };

    /** A message during a command, then Stop. */
    const live = async (model: string) => {
      const p = part('live', model);
      const work = p.dir('work');
      const stop = new AbortController();
      let on: LiveTurn | undefined;
      let took: boolean | undefined;
      const late = setTimeout(() => stop.abort(), TURN_MS);
      try {
        const r = await p.turn([{ cmd: waitCmd(20) }], {
          role: 'task', cwd: work, writeRoots: [work], permissionMode: 'auto', signal: stop.signal,
          onLive: (l) => void (on = l || on),
          onStep: () => {
            if (took !== undefined) return;
            took = false;
            void (async () => {
              for (let i = 0; i < 20 && !on; i++) await new Promise((x) => setTimeout(x, 50));
              took = !!(await on?.say({ id: 'm1', text: 'One more thing.' }));
              stop.abort();
            })();
          },
        });
        must(took, 'couldn’t take a message while it works');
        must(r.error === 'Stopped', 'didn’t stop when told to');
      } finally {
        clearTimeout(late);
      }
    };

    /** The command line images are made with. */
    const images = async () => {
      const p = part('images', PLAIN_MODEL);
      const work = p.dir('work');
      const { OPENAI_API_KEY: _a, CODEX_API_KEY: _b, ...rest } = process.env;
      const l = startLine(bin, codexExecArgs(work, 'Say hi.', [], p.args));
      const err = await new Promise<string | undefined>((resolve) => {
        const c = execFile(l.file, l.args, { env: { ...rest, ...p.env, CODEX_HOME: p.home }, timeout: TURN_MS, windowsHide: true, windowsVerbatimArguments: l.verbatim }, (e, _out, stderr) => resolve(e ? String(stderr).trim().split('\n').pop() || `it ended with ${e.code ?? e.signal}` : undefined));
        c.stdin?.end();
      });
      must(!err && p.s.seen.length, `couldn’t run its image command (${String(err || 'no answer').slice(0, 160)})`);
    };

    // The model most chats run on, as this Codex names it.
    const list = await new CodexEngine({ codexPath: () => bin, home: folder('models', 'home'), args: ['-c', `cli_auth_credentials_store=${toml('ephemeral')}`] }, tools, o.procs).models();
    const model = (list.find((m) => m.isDefault) || list[0])?.id;
    must(model, 'listed no models');
    const results = await Promise.allSettled([auto('auto', model), auto('auto-plain', PLAIN_MODEL), asks('asks', model), asks('asks-plain', PLAIN_MODEL), chat(model), live(model), images()]);
    const bad = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => r.reason as Error);
    if (bad.length) throw bad.find((e) => e instanceof Failed) || bad[0];
    return undefined;
  } catch (e) {
    return e instanceof Failed ? e.message : `couldn’t be tested (${(e as Error).message.slice(0, 160)})`;
  } finally {
    server.closeAllConnections();
    server.close();
    clearTemp(root);
  }
}
