#!/usr/bin/env node
// A stand-in for `claude -p --input-format stream-json` that stays open between turns, for the warm-pool tests: each
// user message on stdin is one turn that calls the app's `remember` tool and answers with what it saw, its process id
// and its turn number. FAKE_CLAUDE_DIE_AT_TURN=n crashes on the nth message, FAKE_CLAUDE_BG_AT_TURN=n starts a
// background command in the nth turn, FAKE_CLAUDE_STRAY=1 starts talking on its own after a turn.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fs from 'node:fs';
import readline from 'node:readline';

const args = process.argv.slice(2);
const flag = (n) => args[args.indexOf(n) + 1];
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const mcpArg = flag('--mcp-config');
const cfg = JSON.parse(mcpArg.trimStart().startsWith('{') ? mcpArg : fs.readFileSync(mcpArg, 'utf8')).mcpServers.surfers;
const sessionId = args.includes('--resume') ? flag('--resume') : 'warm-session-1';
let turn = 0;
let busy = Promise.resolve();

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.type !== 'user') return;
  busy = busy.then(() => run(msg));
});

async function run(msg) {
  turn++;
  if (String(turn) === process.env.FAKE_CLAUDE_DIE_AT_TURN) process.exit(3);
  const prompt = msg.message.content.find((c) => c.type === 'text').text;
  if (turn === 1) out({ type: 'system', subtype: 'init', session_id: sessionId });
  if (String(turn) === process.env.FAKE_CLAUDE_BG_AT_TURN) {
    out({ type: 'assistant', parent_tool_use_id: null, session_id: sessionId, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm run dev', run_in_background: true } }] } });
  }
  const client = new Client({ name: 'fake-claude-warm', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } }));
  const saved = await client.callTool({ name: 'remember', arguments: { text: prompt } });
  await client.close();
  out({ type: 'assistant', parent_tool_use_id: null, session_id: sessionId, message: { content: [{ type: 'text', text: JSON.stringify({ prompt, saved: saved.content[0].text, pid: process.pid, turn }) }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: sessionId });
  if (process.env.FAKE_CLAUDE_STRAY === '1') setTimeout(() => out({ type: 'assistant', parent_tool_use_id: null, session_id: sessionId, message: { content: [{ type: 'text', text: 'on my own' }] } }), 50);
}
