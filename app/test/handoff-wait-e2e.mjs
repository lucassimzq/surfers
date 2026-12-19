// A task passes a request to its lead while the lead's AI is out of usage (SURFERS_FAKE_USAGE=limited on the fake
// engine), the way it stalled before:
// - the task's chat shows the waiting card ("<lead> is waiting on Claude", the reset time, Run <lead> on <AI>);
// - the lead's chat shows the limit card naming the request, and the request is not quiet news any more;
// - tapping Run <lead> on <AI> in the task sends the request to the lead on that AI right away, and the task's card
//   turns into the usual "Passed to …" line.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/handoff-wait-e2e.mjs   (or make handoff-wait-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-handoff-wait-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');

const servers = new Set();
// A failed step never leaves a server behind.
process.on('exit', () => servers.forEach((x) => x.kill()));
async function start(extra) {
  const port = 7300 + Math.floor(Math.random() * 300);
  const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', ...extra };
  delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
  delete env.AO_PARENT_PIPE;
  const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
  servers.add(server);
  server.once('exit', () => servers.delete(server));
  await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  return { port, server };
}
const stop = (server) => new Promise((r) => { server.once('exit', r); server.kill(); });

let port;
const call = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  assert.ok(r.ok, `${method} ${p}: ${text}`);
  return text ? JSON.parse(text) : null;
};
async function until(ok, ms = 30000, what = 'it') {
  const end = Date.now() + ms;
  let v;
  while (!(v = await ok())) {
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await new Promise((r) => setTimeout(r, 400));
  }
  return v;
}

// 1. With usage left: the lead starts a task, which then moves to Gemini (so it keeps working when Claude is out).
const step = (x) => process.env.E2E_STEPS && console.log('·', x);
let { port: p1, server } = await start({});
step('started');
port = p1;
const proj = await call('POST', '/api/projects', { name: 'KL', folders: [dir] });
await call('POST', `/api/accounts/claude/via`, { via: 'claude-code' });
await call('POST', `/api/projects/${proj.id}/messages`, { text: 'build the screen fix' });
step('asked the lead');
const task = await until(async () => (await call('GET', '/api/state')).tasks.find((t) => t.projectId === proj.id && !t.busy), 30000, 'the task');
// Gemini connects with a key (the fake engine doesn't check it).
await call('POST', '/api/accounts', { name: 'gemini', value: 'AIza' + 'e2e'.repeat(11) });
await call('PATCH', `/api/tasks/${task.id}`, { agent: 'gemini' });
// One turn on Gemini first, so the task has a session there (a fresh one starts from the handover).
await call('POST', `/api/tasks/${task.id}/messages`, { text: 'carry on' });
await until(async () => {
  const s = await call('GET', '/api/state');
  return s.tasks.find((t) => t.id === task.id)?.sessionId && !s.tasks.find((t) => t.id === task.id).busy;
}, 30000, 'the turn on Gemini');
step('task on gemini');
await stop(server);

// 2. Claude out of usage, Gemini connected: the task passes an "other repo" ask on.
({ port, server } = await start({ SURFERS_FAKE_USAGE: 'limited' }));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  await until(async () => (await call('GET', '/api/state')).usage?.claude?.limitedUntil, 30000, 'Claude out of usage');
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'light' })).newPage();
  const shoot = async (name, el) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(250);
      await (el || page).screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  await call('POST', `/api/tasks/${task.id}/messages`, { text: 'Fix the Open PR card in the other repo' });
  step('asked the task');
  const held = await until(async () => (await call('GET', '/api/state')).projects.find((x) => x.id === proj.id).heldHandoffs?.length, 30000, 'the held request');
  assert.equal(held, 1);
  const st = await call('GET', '/api/state');
  const lead = st.projects.find((x) => x.id === proj.id);
  assert.ok(!lead.pending.some((x) => x.includes('[from task')), 'the request is not quiet news');
  const card = st.messages.find((m) => m.projectId === proj.id && !m.taskId && m.blocked);
  assert.equal(card?.blocked.why, 'limit');
  assert.equal(card.blocked.requests?.[0]?.taskId, task.id);

  step('held');
  // DUMP=<dir>: the state and the AI list as they are now, for the iPhone's screenshots (HandoffWaitShotsTests).
  if (process.env.DUMP) {
    fs.mkdirSync(process.env.DUMP, { recursive: true });
    fs.writeFileSync(path.join(process.env.DUMP, 'state.json'), JSON.stringify(st));
    fs.writeFileSync(path.join(process.env.DUMP, 'agents.json'), JSON.stringify(await call('GET', '/api/agents')));
  }
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const leadCard = page.locator('.block-card[data-blocked="limit"]').first();
  await leadCard.waitFor();
  assert.match(await leadCard.innerText(), /The request from ".+" is saved and sends then by itself/);
  assert.match(await leadCard.innerText(), /Run on Gemini instead/);
  await shoot('lead-card', page);

  // The task: its waiting card says until when and offers the lead on Gemini.
  // Its card in the crew's chat (the sidebar lists no tasks) opens it at Overview; its talk is under Talk.
  await page.locator('.wcard', { hasText: task.title }).first().click();
  await page.getByRole('tab', { name: 'Talk' }).click();
  const wait = page.locator('.handoff-wait');
  await wait.waitFor();
  const words = await wait.innerText();
  assert.match(words, /KL is waiting on Claude/);
  assert.match(words, /goes to KL by itself at \d{1,2}:\d{2}/);
  await shoot('task-card', page);

  // One tap: the lead runs on Gemini and takes the request now.
  await wait.getByRole('button', { name: /Run KL on Gemini/ }).click();
  await until(async () => {
    const s = await call('GET', '/api/state');
    const p = s.projects.find((x) => x.id === proj.id);
    return p.agent === 'gemini' && !p.heldHandoffs?.length && s.messages.some((m) => m.taskId === task.id && m.handoff?.kind === 'started');
  }, 30000, 'the lead to take it on Gemini');
  await page.locator('.handoff-wait').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: /KL started/ }).first().waitFor();
  await shoot('task-after', page);
  console.log('handoff-wait-e2e: ok. Screenshots in', shots);
} finally {
  await browser.close();
  await stop(server);
}
