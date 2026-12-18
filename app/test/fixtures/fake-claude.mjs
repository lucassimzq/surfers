#!/usr/bin/env node
// A stand-in for the `claude` command, for cli-engine tests. It speaks just enough of
// `claude -p --output-format stream-json`: reads one user message, calls the app's MCP
// endpoint (one app tool, then the permission tool for a Bash call), and prints messages.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import readline from 'node:readline';

const args = process.argv.slice(2);
// The command line as it was given, and the mode of each file it names, for the test that checks no secret is on it.
const given = [...args];
const files = {};
// Like Claude Code, take the long values from files too (the app passes them that way, cli-engine.ts).
{
  const fs = await import('node:fs');
  const path = await import('node:path');
  for (const name of ['--append-system-prompt-file', '--mcp-config', '--settings']) {
    const at = args.indexOf(name);
    if (at < 0 || args[at + 1].trimStart().startsWith('{')) continue;
    files[name] = { path: args[at + 1], mode: fs.statSync(args[at + 1]).mode & 0o777, dirMode: fs.statSync(path.dirname(args[at + 1])).mode & 0o777 };
  }
  const i = args.indexOf('--append-system-prompt-file');
  if (i >= 0) args.splice(i, 2, '--append-system-prompt', fs.readFileSync(args[i + 1], 'utf8'));
  for (const name of ['--mcp-config', '--settings']) {
    const at = args.indexOf(name);
    if (at >= 0 && !args[at + 1].trimStart().startsWith('{')) args[at + 1] = fs.readFileSync(args[at + 1], 'utf8');
  }
}
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
if (args[0] === '--version') {
  console.log('9.9.9 (Claude Code)');
  process.exit(0);
}
if (args[0] === 'doctor') {
  console.log('Claude Code doctor\n\nRunning: native (9.9.9)\nAuto-updates: enabled\nAuto-update channel: stable\n');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'logout') {
  if (process.env.FAKE_LOGOUT === 'fail') {
    console.error('Keychain is locked');
    process.exit(1);
  }
  (await import('node:fs')).rmSync(process.env.FAKE_AUTH_FILE, { force: true });
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  // FAKE_AUTH_FILE: the account it's signed in with, which `auth logout` deletes.
  const { existsSync, readFileSync } = await import('node:fs');
  const f = process.env.FAKE_AUTH_FILE;
  if (f) console.log(existsSync(f) ? readFileSync(f, 'utf8') : JSON.stringify({ loggedIn: false }));
  else console.log(JSON.stringify({ loggedIn: process.env.FAKE_SIGNED_OUT !== '1', authMethod: 'claude.ai' }));
  process.exit(0);
}
const flag = (n) => args[args.indexOf(n) + 1];
const sessionId = args.includes('--resume') ? flag('--resume') : 'fake-session-1';
if (sessionId === 'lost-session') {
  // What Claude Code 2.1 prints for --resume with a session it doesn't have (checked on a Mac, Nov 2026).
  console.error('No conversation found with session ID: lost-session');
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: sessionId, errors: ['No conversation found with session ID: lost-session'] });
  process.exit(0);
}
const rl = readline.createInterface({ input: process.stdin });
const first = await new Promise((r) => rl.once('line', r));
const msg = JSON.parse(first);
// The get_usage control request behind /usage: answered without a prompt or a model.
if (msg.type === 'control_request' && msg.request?.subtype === 'get_usage') {
  const resets = new Date(Date.now() + 2 * 3600_000).toISOString();
  out({
    type: 'control_response',
    response: { subtype: 'success', request_id: msg.request_id, response: { rate_limits_available: true, rate_limits: { five_hour: { utilization: 34, resets_at: resets }, seven_day: { utilization: 61, resets_at: resets }, seven_day_opus: null } } },
  });
  rl.close();
  process.exit(0);
}
// The initialize control request (the Agent SDK's handshake): its reply lists the models, in Claude Code 2.1's shape.
if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
  const e5 = ['low', 'medium', 'high', 'xhigh', 'max'];
  const models =
    process.env.FAKE_MODELS === 'none'
      ? []
      : [
          { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5', supportsEffort: true, supportedEffortLevels: e5 },
          { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'For complex work', supportsEffort: true, supportedEffortLevels: e5 },
          { value: 'nova', resolvedModel: 'claude-nova-6', displayName: 'Nova 6', description: 'A new one', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
          { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5', description: 'Fastest', supportsEffort: false },
          { value: 'claude-opus-4-8', resolvedModel: 'claude-opus-4-8', displayName: 'Opus 4.8', description: 'Older', supportsEffort: true, supportedEffortLevels: e5 },
        ];
  out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { commands: [], agents: [], models, account: {} } } });
  rl.close();
  process.exit(0);
}
const prompt = msg.message.content.find((c) => c.type === 'text').text;
out({ type: 'system', subtype: 'init', session_id: sessionId });
if (process.env.FAKE_LIMIT === '1') {
  // A plan limit reached mid-turn: the event, Claude Code's own notice, and an error result.
  out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor(Date.now() / 1000) + 3600, utilization: 1 }, session_id: sessionId });
  out({ type: 'assistant', parent_tool_use_id: null, error: 'rate_limit', message: { content: [{ type: 'text', text: "You've hit your limit" }] } });
  out({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your limit", session_id: sessionId });
  process.exit(1);
}
if (process.env.FAKE_OAUTH_EXPIRED === '1') {
  // What Claude Code says when its claude.ai sign-in has expired mid-session.
  out({ type: 'assistant', parent_tool_use_id: null, error: 'authentication_failed', message: { content: [{ type: 'text', text: 'OAuth token has expired. Please obtain a new token or refresh your existing token.' }] } });
  out({ type: 'result', subtype: 'success', is_error: true, result: 'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}', session_id: sessionId });
  process.exit(1);
}
if (process.env.FAKE_SIGNED_OUT === '1') {
  out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', session_id: sessionId });
  process.exit(1);
}
const cfg = JSON.parse(flag('--mcp-config')).mcpServers.surfers;
async function runTurn(turnPrompt, turnNum) {
  const client = new Client({ name: 'fake-claude', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } }));
  const tools = (await client.listTools()).tools.map((t) => t.name);
  out({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', name: 'mcp__surfers__remember', input: { text: turnPrompt } }] } });
  const saved = await client.callTool({ name: 'remember', arguments: { text: turnPrompt } });
  const tool = flag('--permission-prompt-tool').replace(/^mcp__surfers__/, '');
  const verdict = JSON.parse((await client.callTool({ name: tool, arguments: { tool_name: 'Bash', input: { command: 'npm test' }, tool_use_id: 't1' } })).content[0].text);
  await client.close();
  out({
    type: 'assistant',
    parent_tool_use_id: null,
    message: { content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, turn: turnNum, tools, saved: saved.content[0].text, verdict, apiKey: !!process.env.ANTHROPIC_API_KEY, tmp: [process.env.TMPDIR, process.env.TMP, process.env.TEMP], args, given, files }) }] },
  });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: sessionId });
}

await runTurn(prompt, 1);
if (process.env.FAKE_MULTI === '1') {
  let n = 1;
  for await (const line of rl) {
    if (!line.trim()) continue;
    const next = JSON.parse(line);
    if (next.type === 'control_request' && next.request?.subtype === 'interrupt') {
      out({ type: 'result', subtype: 'interrupted', is_error: true, result: 'Interrupted', session_id: sessionId });
      break;
    }
    if (next.type !== 'user') continue;
    const nextPrompt = next.message.content.find((c) => c.type === 'text').text;
    await runTurn(nextPrompt, ++n);
  }
}
rl.close();
