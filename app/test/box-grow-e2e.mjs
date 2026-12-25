// The message box grows and shrinks as one movement: height, corners, text and buttons together, frame by frame.
// Runs the built app on the fake engine in WebKit (what the Mac app runs in), or BROWSER=chrome. It records what every
// painted frame looks like while you type onto a new line, press Shift+Return, paste, delete, send, attach and remove
// a file and change chats, in a crew's chat, a task's and a group's, and checks:
//   - no step: the box's top edge never moves more in one frame than a movement of that length should
//   - the corners are round and the same at every height, and the buttons stay concentric with them
//   - the first line rides with the top edge, and nothing jumps sideways
//   - the chat above stays at its end on every frame
//   - with Reduce motion everything changes at once
// Run: npm run build && node test/box-grow-e2e.mjs   (or make box-grow-e2e)
// TRACE=1 prints every frame, BUILD=<folder> runs another build (to compare with an older one), ONLY=a,b picks cases, PARTS="crew task group reduce" picks chats.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
import { calm } from './calm.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const strict = process.env.SMOOTH_STRICT !== '0';
const APP = process.env.BUILD || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-grow-'));
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = testPort(5800, 400);
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome', args: ['--use-mock-keychain'] }) : await pw[engine].launch();
const post = async (p, body) => {
  const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify(body) });
  assert.ok(r.ok, `${p}: ${r.status}`);
  return r.json().catch(() => ({}));
};
const state = async () => (await fetch(base + '/api/state', { headers: { 'x-surfers-token': 'e2e' } })).json();
const until = async (f, what) => {
  for (let i = 0; i < 200; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('never happened: ' + what);
};

/** In the page: records each painted frame of the message box `box` until stop(). */
const recorder = () => {
  window.__rec = (box) => {
    const out = [];
    let on = true;
    const scroll = box.closest('.col').querySelector('.scroll');
    const t0 = performance.now();
    const look = () => {
      const b = box.getBoundingClientRect();
      const cs = getComputedStyle(box);
      const rich = box.querySelector('.rich');
      const first = rich.firstElementChild?.getBoundingClientRect();
      const last = rich.lastElementChild?.getBoundingClientRect();
      const plus = box.querySelector('.attach')?.getBoundingClientRect();
      const sends = box.querySelectorAll('.send'); const send = sends[sends.length - 1].getBoundingClientRect();
      const r = (n) => Math.round(n * 100) / 100;
      const host = box.querySelector('.rich-host').getBoundingClientRect();
      out.push({
        t: Math.round(performance.now() - t0), h: r(b.height), radius: r(Math.min(parseFloat(cs.borderTopLeftRadius), b.height / 2)),
        bottom: r(b.bottom), textTop: r(first.top - b.top), textX: r(first.left - b.left), lastUp: r(b.bottom - last.bottom), inView: first.top >= host.top - 1,
        plusL: plus ? r(plus.left - b.left) : 0, plusB: plus ? r(b.bottom - plus.bottom) : 0, sendR: r(b.right - send.right), sendB: r(b.bottom - send.bottom),
        gap: r(scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop), empty: !rich.textContent, moving: box.hasAttribute('data-moving'),
      });
    };
    // After the paint, so it reads what was drawn and not what a later script is about to change.
    const ch = new MessageChannel();
    ch.port1.onmessage = look;
    const tick = () => { if (!on) return; ch.port2.postMessage(0); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    window.__stop = () => ((on = false), out);
  };
};

const fails = [];
const note = (ok, m) => { if (!ok) fails.push(m); };
const parts = (process.env.PARTS || 'crew task group reduce').split(' ');
const only = process.env.ONLY?.split(',');
/** Records `act` in the box and checks every frame of it. */
async function film(page, box, where, name, act, { steps = false, still = false, wait = 520, sent = false } = {}) {
  if (only && !only.includes(name)) { await act(); await page.waitForTimeout(400); return []; }
  await calm(page);
  await page.waitForFunction(() => !document.querySelector('.composer[data-moving]'));
  await page.waitForTimeout(120);
  await box.evaluate((el) => window.__rec(el));
  await page.waitForTimeout(60);
  await act();
  await page.waitForTimeout(wait);
  const f = await page.evaluate(() => window.__stop());
  const label = `${where}: ${name}`;
  const from = f[0].h, to = f[f.length - 1].h;
  const i0 = f.findIndex((x, i) => i && x.h !== f[i - 1].h);
  let iN = f.length - 1; while (iN > 0 && f[iN].h === f[iN - 1].h) iN--;
  // When the drawn corners change after the height has stopped, or are off from what they rest at.
  let rN = f.length - 1; while (rN > 0 && f[rN].radius === f[rN - 1].radius) rN--;
  const balloon = Math.max(...f.map((x) => x.radius - Math.min(22, x.h / 2)));
  let step = 0; for (let i = 1; i < f.length; i++) step = Math.max(step, Math.abs(f[i].h - f[i - 1].h) / Math.max(1, (f[i].t - f[i - 1].t) / 16.7));
  const span = Math.max(...f.map((x) => x.h)) - Math.min(...f.map((x) => x.h));
  const gap = Math.max(...f.map((x) => x.gap));
  console.log(`${label.padEnd(40)} ${from} → ${to}  ${i0 < 0 ? 'no change' : `${f[iN].t - f[i0 - 1].t}ms, biggest step ${Math.round(step)} of ${span}px`}, corners off by up to ${balloon.toFixed(1)}px${rN > iN + 1 ? `, still changing ${f[rN].t - f[iN].t}ms after` : ''}, chat off its end by ${gap}px`);
  if (process.env.TRACE) for (const x of f.slice(Math.max(0, i0 - 2), Math.max(iN, rN) + 3)) console.log('   ', JSON.stringify(x));
  note(balloon < 0.1, `${label}: the corners were ${balloon.toFixed(1)}px off`);
  if (!sent) note(gap <= 1, `${label}: the chat left its end by ${gap}px`);
  // Nothing between the heights it rests at (several changes each count for themselves).
  if (still) note(f.every((x, i) => !i || i === f.length - 1 || x.h === f[i - 1].h || x.h === f[i + 1].h || x.h === from), `${label}: should change at once`);
  else if (strict && !steps && span > 4) note(step <= span * 0.42 + 1, `${label}: stepped ${Math.round(step)} of ${span}px in one frame`);
  if (strict && !still && span > 4 && !steps) note(iN - i0 >= 6, `${label}: only ${iN - i0 + 1} frames of movement`);
  // The bottom edge and the buttons never leave their corner by more than the pixel the padding differs by.
  for (const k of ['bottom', 'plusL', 'plusB', 'sendR', 'sendB']) {
    const v = f.map((x) => x[k]);
    if (!sent) note(Math.max(...v) - Math.min(...v) <= 1.01, `${label}: ${k} moved ${Math.min(...v)} to ${Math.max(...v)}`);
  }
  return f;
}

async function cases(page, box, where, name, { still = false } = {}) {
  const field = box.getByRole('textbox', { name });
  const press = (k) => () => page.keyboard.press(k);
  await field.click();
  const w = await field.evaluate((el) => el.clientWidth);
  // Up to just before the line wraps, then over it.
  const words = 'how the box grows as you write a longer message than it can hold ';
  await page.keyboard.insertText((words.repeat(6)).slice(0, Math.floor(w / 8)));
  while (!(await box.evaluate((el) => el.classList.contains('is-expanded')))) { await page.keyboard.type('a'); }
  await page.keyboard.press('Backspace'); for (let i = 0; i < 8; i++) await page.keyboard.press('Backspace');
  await page.waitForTimeout(400);
  const o = { still };
  const ride = (f, l) => {
    if (still || !f.length) return;
    // The first line keeps its place under the top edge while the box moves.
    const v = f.filter((x) => x.inView && !x.empty).map((x) => x.textTop);
    note(Math.max(...v) - Math.min(...v) <= 2.01, `${where}: ${l}: the first line left the top edge (${Math.min(...v)} to ${Math.max(...v)})`);
    let dx = 0; for (let i = 1; i < f.length; i++) dx = Math.max(dx, Math.abs(f[i].textX - f[i - 1].textX) / Math.max(1, (f[i].t - f[i - 1].t) / 16.7));
    note(!strict || dx <= 13, `${where}: ${l}: the text jumped ${dx}px sideways`);
  };
  ride(await film(page, box, where, 'type over the edge', () => page.keyboard.type('mmmmmmmm', { delay: 5 }), o), 'typing');
  ride(await film(page, box, where, 'delete back', async () => { for (let i = 0; i < 12; i++) await page.keyboard.press('Backspace'); }, o), 'deleting');
  ride(await film(page, box, where, 'shift+return', press('Shift+Enter'), o), 'Shift+Return');
  ride(await film(page, box, where, 'one more line', press('Shift+Enter'), o), 'one more line');
  ride(await film(page, box, where, 'line removed', press('Backspace'), o), 'line removed');
  await film(page, box, where, 'paste', () => page.keyboard.insertText('one long pasted text that goes on and on '.repeat(14)), o);
  await film(page, box, where, 'delete all', async () => { await page.keyboard.press('Meta+a'); await page.keyboard.press('Backspace'); }, o);
  // Typing on right after a paste: the caret is past the box's edge for a moment, and nothing may scroll to show it.
  await box.evaluate((el) => {
    window.__pushed = 0; window.__watch = true;
    const f = () => { for (let e = el; e; e = e.parentElement) window.__pushed = Math.max(window.__pushed, e.scrollTop); if (window.__watch) requestAnimationFrame(f); };
    f();
  });
  await page.keyboard.insertText('a long pasted text that goes on and on '.repeat(40)); await page.keyboard.type('and typing', { delay: 8 }); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('more', { delay: 8 });
  await page.waitForTimeout(350);
  const pushed = await page.evaluate(() => ((window.__watch = false), window.__pushed));
  note(pushed === 0, `${where}: typing after a paste moved the window by ${pushed}px`);
  await page.keyboard.press('Meta+a'); await page.keyboard.press('Backspace'); await page.waitForTimeout(400);
  // Grow, shrink and grow again before it has settled.
  await page.keyboard.type('hi');
  const f = await film(page, box, where, 'turn around', async () => {
    await page.keyboard.press('Shift+Enter'); await page.waitForTimeout(70); await page.keyboard.press('Backspace'); await page.waitForTimeout(70); await page.keyboard.press('Shift+Enter');
  }, { ...o, steps: true });
  if (!still && f.length && strict) { let s = 0; for (let i = 1; i < f.length; i++) s = Math.max(s, Math.abs(f[i].h - f[i - 1].h) / Math.max(1, (f[i].t - f[i - 1].t) / 16.7)); note(s <= 24, `${where}: turn around: stepped ${s}px`); }
  await page.keyboard.press('Meta+a'); await page.keyboard.press('Backspace'); await page.keyboard.type('hi');
}

try {
  const project = await post('/api/projects', { name: 'KL', folders: [dir] });
  await post('/api/projects', { name: 'Notes', folders: [] });
  // A chat with a repo is under Projects, one without under Crews.
  const go = async (page, space, n) => {
    await page.locator(`.rail-btn[data-space=${space}]`).click();
    await page.getByRole('button', { name: new RegExp('^' + n + '\\b') }).first().click();
    await page.getByRole('heading', { name: n, level: 1 }).waitFor();
  };
  const open = async (reducedMotion) => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2, reducedMotion })).newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (e) => { if (!/ResizeObserver loop/.test(e.message)) fails.push('page error: ' + e.message); });
    await page.addInitScript(recorder);
    await page.goto(`${base}/?t=e2e`);
    await go(page, 'projects', 'KL');
    return page;
  };
  const page = await open('no-preference');
  const box = page.locator('.composer:visible').first();
  const field = page.getByRole('textbox', { name: 'Message KL' });
  for (let i = 0; i < 3; i++) { await field.fill('what is this project about? ' + i); await field.press('Enter'); await until(async () => { const s = await state(); return !s.projects.find((p) => p.name === 'KL').busy; }, 'the reply'); await page.waitForTimeout(700); }
  if (parts.includes('crew')) {
  await cases(page, box, 'crew chat', 'Message KL');
  const file = path.join(root, 'notes.txt'); fs.writeFileSync(file, 'hello');
  await film(page, box, 'crew chat', 'attach a file', () => page.locator('input[type=file]').first().setInputFiles(file));
  await film(page, box, 'crew chat', 'new line under a file', () => page.keyboard.press('Shift+Enter'));
  await film(page, box, 'crew chat', 'remove the file', () => page.locator('.pend-x').first().click());
  // A saved draft of several lines: changing chats shows it as it is, at once.
  await field.click();
  await film(page, box, 'crew chat', 'send', () => page.keyboard.press('Enter'), { sent: true, wait: 700 });
  await page.waitForTimeout(1500);
  await field.click(); await page.keyboard.type('a'); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('b'); await page.waitForTimeout(400);
  const tall = (await box.boundingBox()).height;
  await go(page, 'crews', 'Notes');
  note(Math.abs((await page.locator('.composer:visible').first().boundingBox()).height - 42) < 1, 'an empty chat opens with a one-line box');
  await go(page, 'projects', 'KL');
  note((await page.locator('.composer:visible').first().boundingBox()).height === tall, 'a saved draft opens at its full height at once');
  }

  // A task's chat.
  if (parts.includes('task')) {
  await field.fill('Fix the typo in the README'); await field.press('Enter');
  const task = await until(async () => (await state()).tasks.find((t) => t.projectId === project.id), 'a task');
  await until(async () => !(await state()).tasks.find((t) => t.id === task.id).busy, 'the task to rest');
  await page.locator('.crew-chat .wrow').first().click();
  const tbox = page.locator('.task-focus .composer, .task-panel .composer').first();
  await tbox.waitFor(); await page.waitForTimeout(600);
  await cases(page, tbox, 'task chat', /./);
  }

  // A group's chat, and one you have scrolled up in: what you read stays where it is.
  if (parts.includes('group')) {
    const group = await post('/api/groups', { name: 'Harbour', members: [project.id] });
    for (let i = 0; i < 8; i++) await post(`/api/groups/${group.id}/messages`, { text: `@KL ${i} ${'what is this project about and what would you change? '.repeat(6)}` });
    await page.locator('.rail-btn[data-space=crews]').click();
    await page.getByRole('button', { name: /^Harbour\b/ }).first().click();
    const gbox = page.locator('.composer:visible').first();
    // Every reply is in: one arriving would put the chat back at its end under the wheel below.
    let seen = -1;
    await until(async () => { const n = (await state()).messages.length; const same = n === seen && !(await state()).projects.some((p) => p.busy); seen = n; await page.waitForTimeout(700); return same; }, 'the group to rest');
    await cases(page, gbox, 'group chat', /./);
    const sc = page.locator('.col:has(.composer:visible) .scroll').first();
    await page.waitForTimeout(600); // the box is at rest again
    const b = await sc.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.wheel(0, -30); await page.waitForTimeout(100); await page.mouse.wheel(0, -200); await page.waitForTimeout(1200);
    const away = await sc.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    note(away > 100, `reading further up: the chat is only ${away}px from its end`);
    const watch = () => sc.evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      const row = [...el.firstElementChild.children].find((x) => x.getBoundingClientRect().top > top + 40);
      const y = [];
      window.__row = y;
      const ch = new MessageChannel();
      ch.port1.onmessage = () => y.push(row.getBoundingClientRect().top);
      const f = () => { ch.port2.postMessage(0); if (y.length < 60) requestAnimationFrame(f); };
      f();
    });
    await gbox.getByRole('textbox').click();
    for (const k of ['Shift+Enter', 'Backspace']) {
      await watch(); await page.keyboard.press(k); await page.waitForTimeout(1200);
      const y = await page.evaluate(() => window.__row);
      const moved = Math.max(...y) - Math.min(...y);
      console.log(`group chat, reading further up: ${k} moved the row you read ${moved}px`);
      note(y.length > 20 && moved <= 1, `reading further up: ${k} moved the chat ${moved}px`);
    }
  }
  await page.close();

  if (parts.includes('reduce')) {
  const calmPage = await open('reduce');
  await cases(calmPage, calmPage.locator('.composer:visible').first(), 'reduce motion', 'Message KL', { still: true });
  }
} catch (e) {
  if (process.env.SHOTS) for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: path.join(process.env.SHOTS, `box-grow-${parts.join('-')}.png`) });
  fails.push(String(e.stack));
} finally { await browser.close(); server.kill(); }
if (fails.length) { console.error('\n' + fails.join('\n')); process.exitCode = 1; }
else console.log(`The message box moves as one (${engine}).`);
