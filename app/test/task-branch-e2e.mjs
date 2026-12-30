// The tasks a message started, hanging under the reply in a project's chat (TaskBranch, owner's pick 2026-12-29):
//   - they show when the crew also replies in words, several share one line, and with no reply they stand under your message;
//   - a press opens the task, and Esc and Back both return to the very same place in the chat;
//   - nothing moves when a task changes, only a task that waits for you says so in words, and yellow is only for that;
//   - a task's full name in a reply opens it, and the line at the end doesn't repeat what the last reply already shows;
//   - it is all still there after a restart, and for a message really sent, while the crew works and after.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/task-branch-e2e.mjs   (or make task-branch-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { routeScene } from './scene-route.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-branch-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const repo = path.join(root, 'trips'); fs.mkdirSync(repo);
{
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t.t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\n'); g('add', '-A'); g('commit', '-qm', 'one');
}
const port = testPort(9100, 100);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  assert.ok(r.ok, `${method} ${p}: ${await r.clone().text()}`);
  return r.json().catch(() => ({}));
};
const near = (a, b, what, by = 0.5) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} vs ${b}`);
try {
  const trips = await api('POST', '/api/projects', { name: 'Trips', folders: [repo] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  let real = null;
  let scene = true;
  let now = { status: 'working' };
  const t0 = Date.now() - 3600e3;
  await routeScene(page, (s) => {
    if (!real || !scene) return;
    s.tasks = []; s.messages = [];
    let n = 0;
    const say = (role, text, more = {}) => { const id = 'm' + n; s.messages.push({ id, projectId: trips.id, role, text, at: t0 + n++ * 1000, ...more }); return id; };
    const task = (id, title, from, more = {}) => {
      s.tasks.push({ ...real, id, title, fromMessageId: from, status: 'working', createdAt: t0, updatedAt: t0, repliedAt: t0, readyAt: undefined, question: undefined, settled: undefined, line: 'Reading the planner', summary: undefined, ...more });
      say('card', '', { cardTaskId: id });
    };
    for (let i = 0; i < 6; i++) { say('user', 'Earlier question ' + i); say('assistant', 'An earlier answer, long enough to fill a line or two so that the chat scrolls. '.repeat(3)); }
    const a = say('user', 'Make the trip list easier to scan, and let me share a trip');
    task('list', 'Easier trip list', a, { status: 'ready', readyAt: t0 });
    task('share', 'Share a trip by link', a);
    say('assistant', 'Those are separate jobs, so I started one for each. The list comes first; sharing needs a small page of its own.');
    const b = say('user', 'Ask me before it deletes a trip');
    task('warn', 'Warn before deleting a trip', b, { status: 'done', line: 'Merged #12' });
    say('user', 'Where are we?');
    say('assistant', 'Easier trip list is ready. The sharing one is still being written, and `Easier trip list` in code stays code.');
    for (let i = 0; i < 3; i++) { say('user', 'Later question ' + i); say('assistant', 'A later answer. '.repeat(20)); }
    const c = say('user', 'The map is blank when I have no signal');
    task('map', 'Open saved routes with no signal', c, now);
    say('assistant', 'Routes are saved, but the map asks the network first.\n\nI started a task to make it open the saved copy.');
  });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  // The real thing first: a message that starts a task on the fake engine, as it is sent and once it is over.
  await api('POST', `/api/projects/${trips.id}/messages`, { text: 'Fix the planner' });
  scene = false;
  await page.locator('.main [data-branch] .branch-t').first().waitFor();
  for (let i = 0; i < 80 && !(real && !(await api('GET', '/api/state')).projects.find((p) => p.id === trips.id).leadBusy); i++) { real = (await api('GET', '/api/state')).tasks[0]; await new Promise((r) => setTimeout(r, 250)); }
  assert.ok(real, 'the fake engine started a task');
  assert.equal(await page.locator('.main [data-branch] .branch-t').count(), 1, 'a started task shows once');
  scene = true;

  const chat = page.locator('.main .chatcol');
  const row = (id) => chat.locator(`.branch-t[data-task="${id}"]`);
  const pill = page.locator('.task-pill');
  const load = async () => { await page.reload(); await row('map').waitFor(); await calm(page); };
  const poke = () => api('POST', `/api/projects/${trips.id}/seen`);
  await load();
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme }); await calm(page);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  const geo = (id) => row(id).evaluate((el) => {
    const r = el.getBoundingClientRect(), m = el.querySelector('.sicon').getBoundingClientRect(), reply = el.closest('.reply');
    const ab = reply && [...reply.querySelectorAll(':scope > .ab')].pop();
    const range = document.createRange(); if (ab) range.selectNodeContents(ab.querySelector('p'));
    const line = getComputedStyle(el, '::before');
    return { h: r.height, left: r.left, top: r.top, markCy: m.top + m.height / 2, cy: r.top + r.height / 2, markW: m.width, markLeft: m.left, words: ab && range.getClientRects()[0].left, under: ab && ab.getBoundingClientRect().bottom, line: line.content === 'none' ? null : { top: r.top + parseFloat(line.top), h: parseFloat(line.height), right: r.left + parseFloat(line.width) } };
  });

  // ---- Under the reply, on the reply's own edge, and one line for several. ----
  for (const id of ['map', 'list', 'share']) {
    const g = await geo(id);
    near(g.h, 20, id + ' is one 20px line'); near(g.markW, 12, id + ' has a 12px mark'); near(g.markCy, g.cy, id + "'s mark is centred on its line");
    near(g.left, g.words, id + "'s line starts where the reply's words start");
    near(g.line.top, g.under, id + "'s line comes out of the bubble"); near(g.line.top + g.line.h - 0.75, g.markCy, id + "'s line ends at the middle of its mark");
    near(g.markLeft - g.line.right, 2, id + "'s line stops just before its mark");
  }
  near((await geo('share')).top - (await geo('list')).top, 24, 'two tasks are 24px apart');
  const alone = await geo('warn');
  assert.equal(alone.line, null, 'with no reply there is no line'); near(alone.h, 20, 'and it is one line too');
  assert.equal(await row('warn').locator('.sicon').getAttribute('aria-label'), 'Merged');
  assert.equal(await row('share').locator('.sicon').getAttribute('aria-label'), 'Working');

  // ---- Nothing moves when a task changes, and only one that waits for you says so. ----
  const tall = () => page.evaluate(() => [document.querySelector('.main .scroll').scrollHeight, document.querySelector('.main .scroll').scrollTop]);
  const before = await tall();
  const states = [
    ['needs', { status: 'needs', question: { id: 'q', kind: 'question', text: 'Keep old copies?', options: ['Yes', 'No'] } }, 'Needs you'],
    ['ready', { status: 'ready', readyAt: t0 }, 'Ready'],
    ['merged', { status: 'ready', readyAt: t0, settled: { kind: 'merged', at: t0 } }, 'Merged'],
    ['working', { status: 'working' }, 'Working'],
  ];
  for (const [name, change, word] of states) {
    now = change; await poke();
    await row('map').locator(`.sicon[aria-label="${word}"]`).waitFor(); await calm(page);
    assert.deepEqual(await tall(), before, name + ' moves nothing');
    assert.equal(await row('map').locator('.branch-need').count(), name === 'needs' ? 1 : 0, name + ' says Needs you only when it does');
    assert.ok(!(await chat.locator('[data-told]').allInnerTexts()).some((x) => x.includes('Open saved routes')), name + " isn't said twice at the end");
    await shoot(name);
  }

  // ---- A press opens it, and both ways back lead to the same place. ----
  await page.mouse.move(700, 400); await page.mouse.wheel(0, -60); await page.waitForTimeout(200);
  for (let i = 0; i < 30; i++) { const b = await row('share').boundingBox(); if (b && b.y > 250 && b.y < 600) break; await page.mouse.wheel(0, -120); await page.waitForTimeout(80); }
  await page.waitForTimeout(1000); await calm(page);
  await shoot('several');
  for (const [how, back] of [['Esc', () => page.keyboard.press('Escape')], ['Back', () => page.locator('.task-panel .g-back').click()]]) {
    const at = (await tall())[1]; const y = (await row('share').boundingBox()).y;
    await row('share').click(); await pill.waitFor();
    assert.match(await pill.innerText(), /Share a trip by link/);
    await calm(page); await back(); await row('share').waitFor(); await calm(page);
    near((await tall())[1], at, how + ' keeps the scroll'); near((await row('share').boundingBox()).y, y, how + ' keeps the row in place');
  }

  // ---- A task's full name in a reply opens it. In code it is only code. ----
  const name = chat.locator('[data-open-task]');
  assert.equal(await name.count(), 1, 'one name to press'); assert.equal(await name.innerText(), 'Easier trip list');
  await name.click(); await pill.waitFor(); assert.match(await pill.innerText(), /Easier trip list/);
  await page.keyboard.press('Escape');

  // ---- All of it after a restart. ----
  await load();
  for (const id of ['map', 'list', 'share', 'warn']) assert.equal(await row(id).count(), 1, id + ' is there after a restart');
  // A long name in a narrow window is cut, never wider than the chat.
  await page.setViewportSize({ width: 900, height: 760 }); await calm(page);
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.main .branch')].every((b) => b.getBoundingClientRect().right <= document.querySelector('.main .chatcol').getBoundingClientRect().right)), 'it stays inside a narrow chat');
  assert.deepEqual(errors, [], 'no page errors');
  console.log('task branch e2e ok. Screenshots in ' + shots);
} catch (e) {
  for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {});
  console.error('Screenshots in ' + shots);
  throw e;
} finally {
  await browser.close();
  server.kill();
}
