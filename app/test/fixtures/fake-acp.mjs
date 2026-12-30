#!/usr/bin/env node
// A stand-in for an ACP agent (`grok agent stdio`, `gemini --acp` or `agy acp`), for acp-engine tests. It speaks just
// enough of the Agent Client Protocol (schema 0.16): hello, sign-in, sessions, one prompt that calls the
// app's MCP tool, asks to run a command and to edit a file, thinks and answers. Its log goes to FAKE_ACP_LOG.
// For a program kept open between turns: FAKE_ACP_DIE_AT=n crashes it on its nth prompt, FAKE_ACP_STILL_RUNNING leaves
// its command going when the turn ends, and FAKE_ACP_STRAY makes it start working by itself a moment after.
// FAKE_ACP_PLAIN: it only answers, with no tools and nothing to ask.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';

const log = { args: process.argv.slice(2), env: { XAI_API_KEY: process.env.XAI_API_KEY || null, GEMINI_API_KEY: process.env.GEMINI_API_KEY || null, GEMINI_CLI_HOME: process.env.GEMINI_CLI_HOME || null, AGY_CLI_DISABLE_AUTO_UPDATE: process.env.AGY_CLI_DISABLE_AUTO_UPDATE || null, TMPDIR: process.env.TMPDIR }, opencode: Object.fromEntries(['OPENCODE_CONFIG_CONTENT', 'OPENCODE_API_KEY', 'OPENROUTER_API_KEY', 'OPENCODE_DISABLE_AUTOUPDATE', 'OPENCODE_CONFIG', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'SURFERS_XDG_CONFIG_HOME', 'SHELL', 'SURFERS_SHELL', 'SURFERS_API_KEY_KIMI'].map((k) => [k, process.env[k] ?? null])), calls: [] };
// Written aside and put in place whole: a test reads it while this still runs, and caught it half written on GitHub.
const save = () => {
  const to = process.env.FAKE_ACP_LOG;
  if (!to) return;
  fs.writeFileSync(`${to}.${process.pid}`, JSON.stringify(log));
  fs.renameSync(`${to}.${process.pid}`, to);
};
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
let next = 500;
const waiting = new Map();
const ask = (method, params) => new Promise((r) => { const id = next++; waiting.set(id, r); send({ id, method, params }); });
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });
let servers = [];
// OpenCode sends its own name for a tool along; the others don't.
const OPENCODE = !!process.env.OPENCODE_CONFIG_CONTENT;
const as = (name) => (OPENCODE ? { name } : {});
let prompts = 0;

async function prompt(p) {
  const s = p.sessionId;
  const text = p.prompt.find((c) => c.type === 'text').text;
  if (process.env.FAKE_ACP_PLAIN) {
    update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All good.' } });
    return { stopReason: 'end_turn' };
  }
  // FAKE_ACP_LATE_ERROR: the first prompt ends in a refusal, and the one after fails with this.
  if (process.env.FAKE_ACP_LATE_ERROR && prompts > 1) throw new Error(process.env.FAKE_ACP_LATE_ERROR);
  // OpenCode ends its turn at a refusal: FAKE_ACP_REFUSED names the tool it wants; it keeps wanting it with FAKE_ACP_STUBBORN.
  if (process.env.FAKE_ACP_REFUSED) {
    if (prompts > 1 && !process.env.FAKE_ACP_STUBBORN) {
      update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Heard: ' + text } });
      return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 1 } };
    }
    const rawInput = process.env.FAKE_ACP_REFUSED === 'shell' ? { command: 'npm run dev', background: true } : {};
    const r = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 'r' + prompts, name: process.env.FAKE_ACP_REFUSED, title: process.env.FAKE_ACP_REFUSED, kind: process.env.FAKE_ACP_REFUSED === 'shell' ? 'execute' : 'other', rawInput }, options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] });
    return { stopReason: r.outcome.optionId === 'reject' ? 'cancelled' : 'end_turn', usage: { inputTokens: 10, outputTokens: 1 } };
  }
  // A command OpenCode moves to the background at its timeout, which goes on after its answer. FAKE_ACP_LEFT is how many seconds it runs.
  if (process.env.FAKE_ACP_LEFT) {
    if (prompts > 1) {
      log.told = text;
      save();
      update(s, { sessionUpdate: 'agent_message_chunk', messageId: 'm2', content: { type: 'text', text: 'It printed late.' } });
      update(s, { sessionUpdate: 'agent_message_chunk', messageId: 'm3', content: { type: 'text', text: 'DONE' } });
      return { stopReason: 'end_turn' };
    }
    const out = process.env.FAKE_ACP_LOG + '.out';
    const c = spawn('/bin/sh', ['-c', `sleep ${process.env.FAKE_ACP_LEFT}; echo late > '${out}'`], { detached: true, stdio: 'ignore' });
    log.pid = c.pid;
    save();
    update(s, { sessionUpdate: 'tool_call', toolCallId: 'b1', name: 'shell', title: 'npm test', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' } });
    update(s, { sessionUpdate: 'tool_call_update', toolCallId: 'b1', status: 'completed', rawOutput: { metadata: { status: 'running', shellID: 'sh_1', pid: c.pid } }, content: [{ type: 'content', content: { type: 'text', text: `Command moved to the background (shell ID: sh_1).\nPID: ${c.pid}\nOutput is streaming to: ${out}` } }] });
    update(s, { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Still running.' } });
    return { stopReason: 'end_turn' };
  }
  // OpenCode's MCP tools: each announced bare, then with its input, then asked about twice.
  if (process.env.FAKE_ACP_TOOLS) {
    const said = {};
    for (const name of JSON.parse(process.env.FAKE_ACP_TOOLS)) {
      const call = { toolCallId: 'm-' + name, name, title: name, kind: 'other' };
      update(s, { sessionUpdate: 'tool_call', ...call, status: 'pending', rawInput: {} });
      update(s, { sessionUpdate: 'tool_call_update', toolCallId: call.toolCallId, title: name, kind: 'other', status: 'in_progress', rawInput: { a: 1 } });
      said[name] = [];
      for (let i = 0; i < 2; i++) said[name].push((await ask('session/request_permission', { sessionId: s, toolCall: { ...call, rawInput: { a: 1 } }, options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] })).outcome.optionId);
    }
    update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(said) } });
    return { stopReason: 'end_turn' };
  }
  update(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking ' } });
  update(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'it over' } });
  const ao = servers.find((x) => x.name === 'surfers');
  const client = new Client({ name: 'fake-acp', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(ao.url), { requestInit: { headers: Object.fromEntries(ao.headers.map((h) => [h.name, h.value])) } }));
  update(s, { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'remember', kind: 'other', status: 'pending', rawInput: { text } });
  const own = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 'c1', ...as('surfers_remember'), title: 'remember', kind: 'other', rawInput: { text } }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
  const saved = await client.callTool({ name: 'remember', arguments: { text } });
  await client.close();
  update(s, { sessionUpdate: 'tool_call', toolCallId: 'c2', title: 'npm test', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' } });
  const cmd = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 'c2', ...as('shell'), title: 'npm test', kind: 'execute', rawInput: { command: 'npm test' } }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
  if (!process.env.FAKE_ACP_STILL_RUNNING) update(s, { sessionUpdate: 'tool_call_update', toolCallId: 'c2', kind: 'execute', status: 'completed' });
  update(s, { sessionUpdate: 'tool_call', toolCallId: 'c3', title: 'Edit hosts', kind: 'edit', status: 'pending', locations: [{ path: '/etc/hosts' }] });
  const edit = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 'c3', ...as('edit'), title: 'Edit hosts', kind: 'edit', locations: [{ path: '/etc/hosts' }], ...(OPENCODE ? { rawInput: { path: '/etc/hosts' } } : {}) }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
  const body = JSON.stringify({ saved: saved.content[0].text, own: own.outcome.optionId, cmd: cmd.outcome.optionId, edit: edit.outcome.optionId, text, images: p.prompt.filter((c) => c.type === 'image').length });
  update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: body.slice(0, 10) } });
  update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: body.slice(10) } });
  if (process.env.FAKE_ACP_STRAY) setTimeout(() => update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'And another thing' } }), 50);
  // OpenCode reports how full the session is and its running cost, and the turn's tokens in the answer.
  if (process.env.FAKE_ACP_USAGE) {
    update(s, { sessionUpdate: 'usage_update', used: 5130, size: 200000, cost: { amount: Number(process.env.FAKE_ACP_USAGE), currency: 'USD' } });
    return { stopReason: 'end_turn', usage: { inputTokens: 3744, outputTokens: 73, thoughtTokens: 7, totalTokens: 10224, cachedReadTokens: 6400 } };
  }
  return { stopReason: process.env.FAKE_ACP_STOP || 'end_turn' };
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (m.jsonrpc !== '2.0') return;
  if (m.id !== undefined && !m.method) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); return; }
  log.calls.push({ method: m.method, params: m.params });
  save();
  const reply = (result) => m.id !== undefined && send({ id: m.id, result });
  switch (m.method) {
    case 'initialize': return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, mcpCapabilities: { http: true, sse: false } }, authMethods: [] });
    // agy's Google sign-in: FAKE_ACP_OAUTH=fail refuses it, FAKE_ACP_OAUTH=hang never finishes (you never came back).
    case 'authenticate':
      if (m.params?.methodId === 'oauth-personal') {
        if (process.env.FAKE_ACP_OAUTH === 'hang') return;
        return process.env.FAKE_ACP_OAUTH === 'fail' ? send({ id: m.id, error: { code: -32000, message: 'Sign-in was cancelled.' } }) : reply({ _meta: { antigravity: { tier: { name: 'Google AI Pro' } } } });
      }
      return m.params?._meta?.['api-key'] === 'AIzaGOOD' ? reply({}) : send({ id: m.id, error: { code: -32000, message: 'Authentication required.' } });
    case 'session/new':
      servers = m.params.mcpServers;
      return reply({ sessionId: 'ses_new', configOptions: [
        { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'grok-4.6', options: [{ value: 'grok-4.6', name: 'grok-4.6' }, { value: 'grok-4.6-mini', name: 'Grok 4.6 Mini' }] },
        { id: 'reasoning_effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'medium', options: [{ value: 'minimal', name: 'Minimal' }, { value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
      ] });
    case 'session/load':
      servers = m.params.mcpServers;
      update(m.params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD HISTORY' } });
      return m.params.sessionId === 'gone' ? send({ id: m.id, error: { code: -32000, message: 'no session' } }) : reply({});
    // FAKE_ACP_BAD_MODEL: that model can't be picked (a name the provider doesn't know).
    case 'session/set_config_option':
      if (m.params?.configId === 'model' && m.params?.value === process.env.FAKE_ACP_BAD_MODEL) return send({ id: m.id, error: { code: -32602, message: 'Unknown model' } });
      return reply({ configOptions: [] });
    case 'session/set_mode': return reply({});
    case 'logout': return reply({});
    case 'session/prompt':
      if (String(++prompts) === process.env.FAKE_ACP_DIE_AT) process.exit(3);
      // FAKE_ACP_PROMPT_ERROR: the turn fails the way OpenCode reports a provider's refusal.
      if (process.env.FAKE_ACP_PROMPT_ERROR) return send({ id: m.id, error: { code: -32603, message: process.env.FAKE_ACP_PROMPT_ERROR } });
      return prompt(m.params).then(reply, (e) => send({ id: m.id, error: { code: -32603, message: e.message } }));
    case 'session/cancel': return;
    default: return send({ id: m.id, error: { code: -32601, message: 'unknown ' + m.method } });
  }
});
