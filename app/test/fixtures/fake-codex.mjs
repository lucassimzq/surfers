#!/usr/bin/env node
// A stand-in for `codex app-server`, for codex-engine tests. It speaks just enough of the app-server
// protocol (rust-v0.170.0 schema): hello, account, thread, one turn that calls the app's MCP tool,
// asks to run a command, edits a file, thinks and answers. What it was given goes to FAKE_CODEX_LOG.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fs from 'node:fs';
import readline from 'node:readline';

const args = process.argv.slice(2);
const cfg = {};
for (let i = 0; i < args.length; i++) if (args[i] === '-c') { const [k, ...v] = args[++i].split('='); cfg[k] = v.join('='); }
const log = { args, env: { CODEX_HOME: process.env.CODEX_HOME, OPENAI_API_KEY: process.env.OPENAI_API_KEY || null, TMPDIR: process.env.TMPDIR }, calls: [] };
const save = () => process.env.FAKE_CODEX_LOG && fs.writeFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify(log));
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
let next = 1000;
const waiting = new Map();
const ask = (method, params) => new Promise((r) => { const id = next++; waiting.set(id, r); send({ id, method, params }); });
let account = process.env.FAKE_CODEX_ACCOUNT === 'none' ? null : { type: 'chatgpt', email: null, planType: 'plus', workspaceName: null };
let threadId = 'thr_1';

// Each turn gets its own id, as in Codex. FAKE_CODEX_DIE_AT_TURN=n: the app-server crashes when asked for its nth turn.
let turns = 0;

async function turn(params, turnId) {
  const n = (method, p) => send({ method, params: { threadId, turnId, ...p } });
  n('turn/started', { turn: { id: turnId, status: 'inProgress', items: [] } });
  // The app's own tool, over MCP.
  const ao = JSON.parse(cfg['mcp_servers.surfers'].replace(/ = /g, ': '));
  const client = new Client({ name: 'fake-codex', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(ao.url), { requestInit: { headers: ao.http_headers } }));
  n('item/started', { item: { type: 'mcpToolCall', id: 'i1', server: 'surfers', tool: 'remember', arguments: { text: 'x' }, status: 'inProgress' } });
  const saved = await client.callTool({ name: 'remember', arguments: { text: params.input[0].text } });
  await client.close();
  // A command it isn't sure of.
  n('item/started', { item: { type: 'commandExecution', id: 'i2', command: 'rm -rf build', cwd: '/', commandActions: [{ type: 'unknown', command: 'rm -rf build' }], status: 'inProgress' } });
  const cmd = await ask('item/commandExecution/requestApproval', { threadId, turnId, itemId: 'i2', kind: 'command', command: 'rm -rf build', startedAtMs: 0, environmentId: null });
  n('item/completed', { item: { type: 'commandExecution', id: 'i2', command: 'rm -rf build', cwd: '/', status: cmd.decision === 'accept' ? 'completed' : 'declined', ...(cmd.decision === 'accept' ? { exitCode: 0 } : {}) } });
  // An edit outside the sandbox.
  n('item/started', { item: { type: 'fileChange', id: 'i3', changes: [{ path: '/etc/hosts', kind: 'update', diff: '' }], status: 'inProgress' } });
  const edit = await ask('item/fileChange/requestApproval', { threadId, turnId, itemId: 'i3', startedAtMs: 0 });
  n('item/completed', { item: { type: 'reasoning', id: 'i4', summary: ['Looking at the build folder'], content: [] } });
  // Its token count after a call, twice (Codex sends it again with rate limits), then a summary when asked to.
  const usage = { total: { totalTokens: 1600, inputTokens: 1500, cachedInputTokens: 1000, outputTokens: 100, reasoningOutputTokens: 40 }, last: { totalTokens: 1250, inputTokens: 1200, cachedInputTokens: 1000, outputTokens: 50, reasoningOutputTokens: 20 }, modelContextWindow: 272000 };
  n('thread/tokenUsage/updated', { tokenUsage: usage });
  n('thread/tokenUsage/updated', { tokenUsage: usage });
  if (process.env.FAKE_CODEX_COMPACT) {
    n('item/started', { item: { type: 'contextCompaction', id: 'i6' } });
    n('thread/compacted', {});
  }
  n('item/completed', { item: { type: 'agentMessage', id: 'i5', text: JSON.stringify({ saved: saved.content[0].text, cmd: cmd.decision, edit: edit.decision, prompt: params.input[0].text, images: params.input.filter((x) => x.type === 'localImage').length }) } });
  if (process.env.FAKE_CODEX_FAIL) {
    n('turn/completed', { turn: { id: turnId, status: 'failed', error: { message: process.env.FAKE_CODEX_FAIL }, items: [] } });
  } else n('turn/completed', { turn: { id: turnId, status: 'completed', error: null, items: [] } });
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (m.jsonrpc) { send({ id: m.id, error: { code: -32600, message: 'no jsonrpc field please' } }); return; }
  if (m.id !== undefined && !m.method) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); return; }
  log.calls.push({ method: m.method, params: m.params });
  save();
  const reply = (result) => m.id !== undefined && send({ id: m.id, result });
  switch (m.method) {
    case 'initialize': return reply({ userAgent: 'fake-codex/0.170.0' });
    case 'initialized': return;
    case 'account/read': return reply({ account, userId: null, requiresOpenaiAuth: true });
    case 'account/login/start': account = { type: 'apiKey' }; return reply({ type: 'apiKey' });
    case 'model/list': return reply({ data: [
      { id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'ultra' }], defaultReasoningEffort: 'low', isDefault: true },
      { id: 'secret', model: 'secret', displayName: 'Secret', hidden: true, supportedReasoningEfforts: [], defaultReasoningEffort: 'low' },
    ], nextCursor: null });
    case 'thread/resume': if (m.params.threadId === 'gone') return send({ id: m.id, error: { code: -32000, message: 'no such thread' } }); threadId = m.params.threadId; return reply({ thread: { id: threadId } });
    case 'thread/start': threadId = 'thr_1'; return reply({ thread: { id: threadId } });
    case 'turn/start': {
      const id = 'turn_' + ++turns;
      if (String(turns) === process.env.FAKE_CODEX_DIE_AT_TURN) process.exit(3);
      reply({ turn: { id, status: 'inProgress', items: [] } });
      return turn(m.params, id);
    }
    case 'turn/interrupt': return reply({});
    default: return send({ id: m.id, error: { code: -32601, message: 'unknown ' + m.method } });
  }
});
