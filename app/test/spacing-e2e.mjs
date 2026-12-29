// The room between things in a chat, and the font (DESIGN.md, "Type" and "Room"): what belongs together sits 8px apart,
// a message's own ending 12px under it, a new thing 28px on. The time under a message is 6px clear of it and of what
// follows, on the left edge of whatever ends the message, and the pointer can reach it. All words start 16px in. Measured
// in a crew chat and a task chat, wide and narrow, in WebKit (what the Mac app draws with), or BROWSER=chrome.
// Run: npm run build && node test/spacing-e2e.mjs   (or make spacing-e2e). SHOTS=<dir> keeps pictures.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { routeScene } from './scene-route.mjs';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-spacing-'));
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const browser = process.env.BROWSER === 'chrome' ? await pw.chromium.launch({ channel: 'chrome', ignoreDefaultArgs: ['--hide-scrollbars'] }) : await pw.webkit.launch();
const port = testPort(8600, 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const call = async (method, p, body) => (await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined })).json();
const state = () => call('GET', '/api/state');
const until = async (what, f, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; ) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 80)); } throw new Error('never: ' + what); };

const T0 = Date.now() - 600_000;
const run = (i, more = {}) => ['run', '', { run: { phases: [{ title: 'Looking at the code', state: 'done', startedAt: T0, endedAt: T0 + 87_000, steps: ['Read search.ts'] }], live: false, startedAt: T0 + i, endedAt: T0 + i + 87_000, ...more } }];
const SAID = [
  ['user', 'Can we search inside messages?'], ['user', 'Words with accents too'],
  run(1), ['assistant', 'First the index.'], ['assistant', '**It works.**\n\nTwo things changed, and the second one needs a word more than fits on a single line of this chat, so it wraps.\n\n- Names\n- Messages, old ones too, which takes a moment the first time and is quick from then on in every chat\n\n| Chat | Before | Now |\n| --- | --- | --- |\n| Long | 480 ms | 38 ms |\n\n```ts\nconst index = new Map();\n```\n\n> [!WARNING] Slower first start\n> It reads every message once.\n\nThat is all.\n\n```ts\nexport const buildIndex = (messages: Message[]) => messages.reduce((index, m) => add(index, m), new Map());\n```'],
  run(2), ['assistant', 'The nightly check is green.'],
  ['user', 'Go on'], run(3, { cut: true }), ['system', 'Stopped. Send a message to go on.'],
  ['user', 'Which one?'], run(4), ['assistant', 'Two ways.\n\n> [!CHOOSE] Where should results open?\n> - A · In a list: under the search\n> - B · In the chat'],
];
let scene = null; let steps = null;
try {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 2000 }, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  page.setDefaultTimeout(10_000);
  const errors = []; page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  await routeScene(page, (s) => {
    s.settings = { ...s.settings, tipsSeen: ['first-task', 'first-ask'] };
    if (!scene) return;
    s.messages = [...s.messages.filter((m) => m.projectId !== scene.pid), ...SAID.map(([role, text, more], i) => ({ id: `${scene.key}-${String(i).padStart(2, '0')}`, projectId: scene.pid, ...(scene.taskId ? { taskId: scene.taskId } : {}), role, text, at: T0 + i * 1000, ...more }))].slice(0, scene.upTo);
    for (const t of s.tasks) if (t.id === scene.taskId) Object.assign(t, { nextSteps: steps, nextIdea: undefined, report: undefined });
  });
  const kl = await call('POST', '/api/projects', { name: 'KL', folders: [dir] });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.fill('Fix the login button on Safari'); await box.press('Enter');
  const t = await until('the task ready', async () => { const s = await state(); return !s.projects.some((p) => p.leadBusy) && s.tasks.find((x) => x.status === 'ready' && !x.busy); });
  const poke = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const shot = async (n) => { if (!process.env.SHOTS) return; for (const c of ['light', 'dark']) { await page.emulateMedia({ colorScheme: c }); await page.waitForTimeout(250); await page.screenshot({ path: path.join(process.env.SHOTS, `spacing-${n}-${c}.png`) }); } await page.emulateMedia({ colorScheme: 'light' }); };

  // ---------- the font: the computer's own, and only the motto's comes with the app ----------
  const font = await page.evaluate(() => ({ body: getComputedStyle(document.body).fontFamily, box: getComputedStyle(document.querySelector('.composer [contenteditable], .composer textarea')).fontFamily, shipped: [...new Set([...document.fonts].map((f) => f.family.replace(/["']/g, '')))] }));
  assert.match(font.body, /^-apple-system/); assert.equal(font.box, font.body); assert.deepEqual(font.shipped, ['Pacifico']);

  /** What stands in the column, top to bottom: the gap over each, and where its words start. */
  const column = (sel) => page.locator(sel).evaluate((col) => {
    let end; const out = [];
    for (const e of col.children) {
      const q = e.getBoundingClientRect(); if (!q.height) continue;
      const lefts = new Set(); const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      // Words that start a line of their own: not list items, a warning's title (its mark stands first) or an option's name.
      while (w.nextNode()) { const n = w.currentNode, p = n.parentElement; if (!n.nodeValue.trim() || p.closest('.under, .mact, li, .callout-title, .choice, .choose-q, td + td, th + th, .btn')) continue; const r = document.createRange(); r.selectNodeContents(n); for (const x of r.getClientRects()) if (x.width > 1) lefts.add(Math.round((x.left - q.left) * 10) / 10); }
      out.push({ is: e.className.replace(' fresh', '').trim(), text: e.textContent.slice(0, 22), gap: end === undefined ? null : Math.round((q.top - end) * 100) / 100, words: Math.min(...lefts), h: q.height });
      end = q.bottom;
    }
    return out;
  });
  const near = (a, b, what, by = 0.06) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a}, not ${b}`);
  const check = async (sel, where) => {
    await calm(page);
    const all = await column(sel); const at = (text) => { const i = all.findIndex((x) => x.text.startsWith(text)); assert.ok(i >= 0, `${where}: “${text}” shows`); return all[i]; };
    near(at('Words with accents').gap, 8, `${where}: your two messages in a row`);
    near(at('First the index').gap, 28, `${where}: an answer under your message`);
    near(at('It works').gap, 8, `${where}: two messages of one turn`);
    near(at('The nightly check').gap, 28, `${where}: the next turn`);
    near(at('Go on').gap, 36, `${where}: your message after an answer`);
    near(at('Stopped after').gap, 28, `${where}: a stopped turn`);
    near(at('Stopped. Send').gap, 8, `${where}: two quiet lines`);
    near(at('Can we search').h, 40, `${where}: a message of one line`);
    for (const x of all.filter((x) => /^(reply|run|sys|told)/.test(x.is) && !/task-end/.test(x.is))) near(x.words, 16, `${where}, “${x.text}”: words start`, 0.6);
    // Table and code: as much room over the first line as under the last.
    const even = await page.locator(sel).evaluate((col) => [...col.querySelectorAll('.ab:is(:has(> .md-table), :has(> .code-box))')].map((b) => { const q = b.getBoundingClientRect(); const cells = [...b.querySelectorAll('td, th, pre code')]; const rows = cells.flatMap((c) => { const r = document.createRange(); r.selectNodeContents(c); return [...r.getClientRects()].filter((x) => x.width > 1); }); return { table: !!b.querySelector('table'), over: Math.min(...rows.map((r) => r.top)) - q.top, under: q.bottom - Math.max(...rows.map((r) => r.bottom)) }; }));
    assert.equal(even.length, 3); for (const e of even) near(e.over, e.under, `${where}: room over and under ${e.table ? 'the table' : 'the code'}`, 1);
  };

  /** The time under a message while you point at it, against what it hangs under and what comes next. */
  const under = async (msg, where, left) => {
    const el = msg.locator(':scope > .under'); await calm(page);
    const m = await el.evaluate((u) => { const own = u.parentElement.getBoundingClientRect(), a = u.firstElementChild.getBoundingClientRect(), z = u.lastElementChild.getBoundingClientRect(); const mine = u.parentElement.classList.contains('user-msg'); const last = [...u.parentElement.children].filter((e) => e !== u && e.getBoundingClientRect().height).pop().getBoundingClientRect(); const first = u.parentElement.querySelector('.next-card, .next') ? u.parentElement.querySelector('.btn, .next button').getBoundingClientRect() : last; let n = u.parentElement.nextElementSibling; while (n && !n.getBoundingClientRect().height) n = n.nextElementSibling; return { shown: getComputedStyle(u).opacity, over: Math.min(a.top, z.top) - own.bottom, next: n ? n.getBoundingClientRect().top - Math.max(a.bottom, z.bottom) : 99, left: a.left - first.left, right: last.right - z.right, mine }; });
    assert.equal(m.shown, '1', `${where}: it shows`);
    near(m.over, 6, `${where}: clear of what it hangs under`); assert.ok(m.next >= 5.9, `${where}: clear of what follows (${m.next})`);
    if (m.mine) near(m.right, 16, `${where}: on the words' right edge`); else near(m.left, left, `${where}: on the left edge of what ends the message`);
  };
  const reply = (sel, text) => page.locator(sel + ' > .reply', { hasText: text });

  // ---------- a crew chat ----------
  scene = { key: 'lead', pid: kl.id }; await poke();
  const chat = '[aria-label="Chat"] .chatcol';
  await page.locator(chat).getByText('Where should results open?').waitFor();
  for (const [name, width] of [['wide', 1440], ['narrow', 900]]) {
    await page.setViewportSize({ width, height: 2000 });
    // A narrow window folds the Work column away first.
    if (name === 'narrow') await page.waitForFunction(() => document.querySelector('#side-panel').getBoundingClientRect().left >= innerWidth);
    await check(chat, 'crew chat, ' + name);
    const long = reply(chat, 'That is all.'); await long.locator('.ab').last().hover(); await under(long, 'crew chat, ' + name, 16);
    await reply(chat, 'Two ways.').locator('.ab').first().hover(); await under(reply(chat, 'Two ways.'), 'under a choice card, ' + name, 16);
    const mine = page.locator(chat + ' > .user-msg', { hasText: 'Go on' }); await mine.locator('.bubble').hover(); await under(mine, 'your message, ' + name);
    // In a burst only the last one says when.
    const mid = reply(chat, 'First the index.'); await mid.locator('.ab').hover(); await calm(page); assert.equal(await mid.locator('.under').isVisible(), false);
  }
  await page.setViewportSize({ width: 1440, height: 2000 });
  await page.waitForFunction(() => document.querySelector('#side-panel').getBoundingClientRect().right <= innerWidth); await calm(page);
  // The pointer gets from the message to the line, and a press opens the work 12px over its answer.
  const green = reply(chat, 'The nightly check'); const b = await green.locator('.ab').boundingBox();
  for (let y = b.y + b.height - 4; y <= b.y + b.height + 14; y += 2) { await page.mouse.move(b.x + 40, y); assert.equal(await green.evaluate((e) => e.matches(':hover')), true, `still on it ${y - b.y - b.height}px under the message`); }
  await shot('crew');
  await page.mouse.click(b.x + 40, b.y + b.height + 14); await page.locator(chat + ' > .run', { hasText: 'Looking at the code' }).waitFor(); await calm(page);
  near((await column(chat)).find((x) => x.text.startsWith('The nightly')).gap, 12, 'an opened turn over its answer');

  // ---------- a task: Merge and Changes under the answer, or in a row of their own ----------
  const task = '.task-panel .chatcol';
  steps = [{ label: 'Merge', recommended: true }, { label: 'Take screenshots' }];
  scene = { key: 'task', pid: kl.id, taskId: t.id, upTo: undefined };
  SAID.splice(-3); // ends in the stopped turn, which a task's buttons don't hang under
  SAID.push(['user', 'Merge?'], run(5), ['assistant', 'Ready when you are.']);
  await page.locator('#side-panel .wrow-t').first().click(); await poke();
  await page.locator(task).getByText('Ready when you are.').waitFor();
  await check(task, 'task');
  const last = reply(task, 'Ready when you are.'); await last.locator('.next-card .btn').first().waitFor(); await last.locator('.ab').hover(); await under(last, 'under the buttons', 0);
  const card = await last.evaluate((r) => r.querySelector('.next-card').getBoundingClientRect().top - r.querySelector('.ab').getBoundingClientRect().bottom); near(card, 12, 'the buttons under their answer');
  await shot('task');

  steps = undefined; await poke();
  const end = page.locator(task + ' > .task-end');
  if (await end.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
    await calm(page); near((await column(task)).pop().gap, 12, 'a row of its own under the answer it ends');
    for (const [over, on] of [['the answer', last.locator('.ab')], ['the buttons', end.locator('.btn').first()]]) { await on.hover(); await under(end, `under the row, pointing at ${over}`, 0); }
    assert.equal(await last.locator('.under').count(), 0, 'and not behind it');
    await shot('task-row');
  } else throw new Error('the task has no row of buttons of its own');
  assert.deepEqual(errors, []);
  console.log('Spacing ok: together 8, its ending 12, a new thing 28, words 16 in, the time clear of both.');
} catch (e) {
  if (process.env.SHOTS) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(process.env.SHOTS, 'spacing-failed.png') });
  throw e;
} finally { await browser.close(); server.kill(); }
