#!/usr/bin/env node
// Stand-ins for the four AIs whose running turn takes a message, each the way the real one did it (checked on a Mac on
// 2026-12-25: Claude Code 2.1.358, Codex 0.170.0, Grok 2.0.25, Antigravity 1.6.4). The first prompt runs a command for
// FAKE_COMMAND_MS inside the turn; a message sent meanwhile is answered with "Answer: <its last line>".
// Every line it was sent goes to FAKE_LIVE_LOG.
import fs from 'node:fs';
import readline from 'node:readline';

const args = process.argv.slice(2);
const MS = Number(process.env.FAKE_COMMAND_MS || 1200);
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const lastLine = (t) => t.trim().split('\n').pop();
const lines = (fn) => readline.createInterface({ input: process.stdin }).on('line', (l) => {
  if (process.env.FAKE_LIVE_LOG) fs.appendFileSync(process.env.FAKE_LIVE_LOG, l + '\n');
  fn(JSON.parse(l));
});
const COMMAND = 'npm test';
/** The command, and what ends it early. */
const command = () => {
  let end;
  const over = new Promise((r) => {
    const t = setTimeout(() => r('passed'), MS);
    end = () => (clearTimeout(t), r('stopped'));
  });
  return { over, end: () => end() };
};

if (args[0] === '-p') claude();
else if (args.includes('app-server')) codex();
else acp(args[0] === 'agent');

function claude() {
  const session_id = 'live-1';
  const say = (text) => out({ type: 'assistant', session_id, parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } });
  const result = () => out({ type: 'result', subtype: 'success', is_error: false, session_id, result: 'ok' });
  const queue = [];
  let asideNow; // moves the command to the background
  let idle = false;
  let cmd;
  let first = true;
  const read = () => {
    for (const m of queue.splice(0)) {
      out({ type: 'user', isReplay: true, uuid: m.uuid, session_id, message: m.message });
      say('Answer: ' + lastLine(m.message.content.at(-1).text));
    }
  };
  lines(async (m) => {
    if (m.type === 'control_request') {
      if (m.request.subtype === 'initialize') out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [], models: [] } } });
      if (m.request.subtype === 'background_tasks') asideNow?.();
      if (m.request.subtype === 'stop_task') cmd?.end();
      return;
    }
    if (!first) {
      queue.push(m);
      // Between two turns a message starts one at once.
      if (idle) (read(), result());
      return;
    }
    first = false;
    out({ type: 'user', isReplay: true, uuid: 'u0', session_id, message: m.message });
    if (/^quick/.test(m.message.content.at(-1).text)) {
      say('Quick reply.');
      return result();
    }
    out({ type: 'assistant', session_id, parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: COMMAND } }] } });
    cmd = command();
    // Said a moment after the call, as with the real one; before it, moving the command does nothing.
    await wait(150);
    out({ type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'tu1', description: COMMAND, is_backgrounded: false, task_type: 'local_bash', session_id });
    const aside = await Promise.race([new Promise((r) => (asideNow = () => r(true))), cmd.over.then(() => false)]);
    asideNow = undefined;
    if (aside) {
      out({ type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { is_backgrounded: true }, session_id });
      read();
      result();
      idle = true;
    }
    const how = await cmd.over;
    out({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: how === 'passed' ? 'completed' : 'stopped', summary: how === 'passed' ? `Background command "${COMMAND}" completed (exit code 0)` : 'stopped', session_id });
    if (!aside) read();
    await wait(50);
    if (how === 'passed') say('The tests passed.');
    result();
    idle = true;
  }).on('close', () => process.exit(0));
}

function codex() {
  let n = 0;
  let turnId;
  let cmd;
  const note = (method, p) => out({ method, params: { threadId: 'thr_1', turnId, ...p } });
  const say = (text) => note('item/completed', { item: { type: 'agentMessage', id: 'm' + Math.random(), text } });
  const done = () => {
    const id = turnId;
    turnId = undefined;
    out({ method: 'turn/completed', params: { threadId: 'thr_1', turn: { id, status: 'completed', error: null } } });
  };
  lines(async (m) => {
    const reply = (result) => m.id !== undefined && out({ id: m.id, result });
    if (m.method === 'account/read') return reply({ account: { type: 'chatgpt' } });
    if (m.method === 'thread/start') return reply({ thread: { id: 'thr_1' } });
    if (m.method === 'thread/backgroundTerminals/list') return reply({ data: [{ itemId: 'c1', processId: '77', command: COMMAND }], nextCursor: null });
    if (m.method === 'thread/backgroundTerminals/terminate') return cmd.end(), reply({});
    if (m.method === 'turn/steer') {
      if (m.params.expectedTurnId !== turnId) return out({ id: m.id, error: { code: -32000, message: 'no active turn' } });
      reply({ turnId });
      note('item/started', { item: { type: 'agentMessage', id: 'a', text: '' } });
      say('Answer: ' + lastLine(m.params.input[0].text));
      // Seen for real: it says how the command went, and ends its turn, before the command has ended.
      await wait(100);
      say('All passed.');
      return done();
    }
    if (m.method !== 'turn/start') return reply({});
    turnId = 'turn_' + ++n;
    reply({ turn: { id: turnId } });
    if (n > 1) return say('Answer: ' + lastLine(m.params.input[0].text).slice(0, 40) + (/exit code 0/.test(m.params.input[0].text) ? ' (real result)' : '')), done();
    const item = { type: 'commandExecution', id: 'c1', processId: null, command: `/bin/zsh -lc '${COMMAND}'`, commandActions: [] };
    note('item/started', { item: { ...item, status: 'inProgress' } });
    const mine = turnId;
    cmd = command();
    const how = await cmd.over;
    note('item/completed', { item: { ...item, status: 'completed', aggregatedOutput: 'ok 12\n', exitCode: how === 'passed' ? 0 : 143 } });
    if (turnId === mine) (say('The tests passed.'), done());
  });
}

function acp(grok) {
  const send = (m) => out({ jsonrpc: '2.0', ...m });
  const sessionId = 'ses_live';
  const update = (u) => send({ method: 'session/update', params: { sessionId, update: u } });
  const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  const busy = (id) => grok && send({ method: '_x.ai/queue/changed', params: { sessionId, entries: [], ...(id ? { runningPromptId: id } : {}) } });
  let first = true;
  let cmd;
  let aside;
  let isAside = false;
  let endFirst;
  const interjected = [];
  lines(async (m) => {
    const reply = (result) => m.id !== undefined && send({ id: m.id, result });
    if (m.method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: {}, mcpCapabilities: { http: true } } });
    if (m.method === 'session/new') return reply({ sessionId });
    if (grok && m.method === '_x.ai/terminal/background' && process.env.FAKE_NO_ASIDE !== '1') {
      send({ method: '_x.ai/task_backgrounded', params: { sessionId, update: { tool_call_id: 'c1', task_id: 'c1' } } });
      isAside = true;
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', kind: 'execute', status: 'completed' });
      reply({});
      return aside();
    }
    if (grok && m.method === '_x.ai/interject' && process.env.FAKE_NO_ASIDE !== '1') return interjected.push(m.params.text), reply({ status: 'queued' });
    if (grok && m.method === '_x.ai/task/kill') return cmd.end(), reply({});
    if (m.method !== 'session/prompt') return m.method === 'session/cancel' ? undefined : send({ id: m.id, error: { code: -32601, message: 'unknown' } });
    const text = m.params.prompt[0].text;
    if (!first) {
      // Antigravity: the first prompt is over the moment there is another, and the work goes on in that one.
      endFirst?.();
      say('Answer: ' + lastLine(text));
      if (!grok && cmd) {
        await cmd.over;
        await wait(20);
        say(' And the tests passed.');
      }
      return reply({ stopReason: 'end_turn' });
    }
    first = false;
    busy('p1');
    update({ sessionUpdate: 'tool_call', toolCallId: 'c1', kind: 'execute', title: COMMAND, status: 'in_progress', rawInput: { command: COMMAND } });
    cmd = command();
    const over = cmd.over.then((how) => {
      if (isAside) send({ method: '_x.ai/task_completed', params: { sessionId, update: { task_snapshot: { task_id: 'c1', command: COMMAND, output: 'ok 12\n', exit_code: how === 'passed' ? 0 : 143 } } } });
      else update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', kind: 'execute', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Command exited with code 0.\n\nCommand output:\nok 12\n' } }] });
    });
    const how = await Promise.race([over.then(() => 'over'), new Promise((r) => (aside = () => r('aside'))), new Promise((r) => (endFirst = () => r('handed on')))]);
    if (how === 'aside') {
      await wait(50);
      for (const t of interjected.splice(0)) say('Answer: ' + lastLine(t));
      busy();
      reply({ stopReason: 'end_turn' });
      await over;
      await wait(50);
      busy('remote-turn-1');
      say('The tests passed.');
      return busy();
    }
    if (how === 'over') say('The tests passed.');
    busy();
    reply({ stopReason: 'end_turn' });
  });
}
