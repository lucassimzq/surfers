#!/usr/bin/env node
// A stand-in for an ACP agent (`grok agent stdio`, `gemini --acp` or `agy acp`), for acp-engine tests. It speaks just
// enough of the Agent Client Protocol (schema 0.16): hello, sign-in, sessions, one prompt that calls the
// app's MCP tool, asks to run a command and to edit a file, thinks and answers. Its log goes to FAKE_ACP_LOG.
// For a program kept open between turns: FAKE_ACP_DIE_AT=n crashes it on its nth prompt, FAKE_ACP_STILL_RUNNING leaves
// its command going when the turn ends, and FAKE_ACP_STRAY makes it start working by itself a moment after.
// FAKE_ACP_PLAIN: it only answers, with no tools and nothing to ask.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fs from 'node:fs';
import readline from 'node:readline';

const log = { args: process.argv.slice(2), env: { XAI_API_KEY: process.env.XAI_API_KEY || null, GEMINI_API_KEY: process.env.GEMINI_API_KEY || null, GEMINI_CLI_HOME: process.env.GEMINI_CLI_HOME || null, AGY_CLI_DISABLE_AUTO_UPDATE: process.env.AGY_CLI_DISABLE_AUTO_UPDATE || null, TMPDIR: process.env.TMPDIR }, calls: [] };
const save = () => process.env.FAKE_ACP_LOG && fs.writeFileSync(process.env.FAKE_ACP_LOG, JSON.stringify(log));
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
let next = 500;
const waiting = new Map();
const ask = (method, params) => new Promise((r) => { const id = next++; waiting.set(id, r); send({ id, method, params }); });
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });
let servers = [];
let prompts = 0;

async function prompt(p) {
  const s = p.sessionId;
  const text = p.prompt.find((c) => c.type === 'text').text;
  if (process.env.FAKE_ACP_PLAIN) {
    update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All good.' } });
    return { stopReason: 'end_turn' };
  }
  update(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking ' } });
  update(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'it over' } });
  const ao = servers.find((x) => x.name === 'surfers');
  const client = new Client({ name: 'fake-acp', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(ao.url), { requestInit: { headers: Object.fromEntries(ao.headers.map((h) => [h.name, h.value])) } }));
  update(s, { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'remember', kind: 'other', status: 'pending', rawInput: { text } });
  const own = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 'c1', title: 'remember', kind: 'other', rawInput: { text } }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
  const saved = await client.callTool({ name: 'remember', arguments: { text } });
  await client.close();
  update(s, { sessionUpdate: 'tool_call', toolCallId: 'c2', title: 'npm test', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' } });
  const cmd = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 'c2', title: 'npm test', kind: 'execute', rawInput: { command: 'npm test' } }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
  if (!process.env.FAKE_ACP_STILL_RUNNING) update(s, { sessionUpdate: 'tool_call_update', toolCallId: 'c2', kind: 'execute', status: 'completed' });
  update(s, { sessionUpdate: 'tool_call', toolCallId: 'c3', title: 'Edit hosts', kind: 'edit', status: 'pending', locations: [{ path: '/etc/hosts' }] });
  const edit = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 'c3', title: 'Edit hosts', kind: 'edit', locations: [{ path: '/etc/hosts' }] }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
  const body = JSON.stringify({ saved: saved.content[0].text, own: own.outcome.optionId, cmd: cmd.outcome.optionId, edit: edit.outcome.optionId, text, images: p.prompt.filter((c) => c.type === 'image').length });
  update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: body.slice(0, 10) } });
  update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: body.slice(10) } });
  if (process.env.FAKE_ACP_STRAY) setTimeout(() => update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'And another thing' } }), 50);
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
    case 'session/set_config_option': return reply({ configOptions: [] });
    case 'session/set_mode': return reply({});
    case 'logout': return reply({});
    case 'session/prompt':
      if (String(++prompts) === process.env.FAKE_ACP_DIE_AT) process.exit(3);
      return reply(await prompt(m.params));
    case 'session/cancel': return;
    default: return send({ id: m.id, error: { code: -32601, message: 'unknown ' + m.method } });
  }
});
