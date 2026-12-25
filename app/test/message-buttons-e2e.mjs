// Copy, Quote and … beside each bubble (MessageActions in src/ui/ui.tsx, message-keys.ts): every bubble of a reply has
// its own set, 8px off its own edge, level with its last line, inside the chat, in a crew chat, a task chat and a group
// thread, wide and narrow. Only the bubble you point at shows them, on the way to them too, and showing them moves
// nothing. Copy and Quote take that bubble alone, … can copy the whole reply, a reply being written keeps the same room,
// they stay in view beside a long bubble, and the keyboard works. Runs the built app on the fake engine in WebKit (what the Mac app runs in), or BROWSER=chrome.
// Run: npm run build && node test/message-buttons-e2e.mjs   (or make message-buttons-e2e). SHOTS=<dir> keeps pictures.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { routeScene } from './scene-route.mjs';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-msgbtn-'));
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const browser = process.env.BROWSER === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw.webkit.launch();
const port = testPort(5800, 400);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const call = async (method, p, body) => (await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined })).json();
const state = () => call('GET', '/api/state');
const until = async (what, f, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; ) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 80)); } throw new Error('never: ' + what); };
const idle = () => until('idle', async () => { const s = await state(); return !s.tasks.some((t) => t.busy) && !s.projects.some((p) => p.leadBusy) && !(s.queued || []).length && s; });

const PARA = 'The pill now says what it needs from you, so you can read it without opening the pull request. It keeps its place over the message box and its width while the words change, so the row next to it stays still.';
const SAID = [
  ['user', 'Ok'], ['user', 'Also check the narrow window'],
  ['user', PARA],
  ['assistant', 'Two things.'],
  ['assistant', PARA + '\n\n> [!WARNING] Your Mac runs its own copy\n> The update replaces **that** copy. ' + PARA + '\n\nIf it still shows an older version, use Check now.'],
  ['assistant', PARA],
  ['assistant', 'This is the change:\n\n```css\n.pr-pill { min-width: 0; max-width: min(100%, 420px); overflow: hidden; text-overflow: ellipsis; }\n```\n\nIt now shrinks with the box.'],
  ['assistant', '| Window | Before | Now |\n| --- | --- | --- |\n| Wide | Fits | Fits |\n| Narrow | Over the edge | Fits |'],
  ['assistant', 'Which one?\n\n> [!CHOOSE] Pick one\n> - A · Left: on the left\n> - B · Right: on the right'],
  ['user', 'A · Left'],
  ['assistant', Array.from({ length: 34 }, (_, i) => `- Line ${i + 1}`).join('\n')],
  ['user', 'Merge it'], ['assistant', 'Merged. Nothing else is waiting on you.'],
];
let scene = null;
try {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  await routeScene(page, (s) => {
    s.settings = { ...s.settings, tipsSeen: ['first-task', 'first-ask'] };
    if (scene) s.messages = [...s.messages, ...SAID.map(([role, text], i) => ({ id: `${scene.key}-${i}`, projectId: scene.pid, ...(scene.taskId ? { taskId: scene.taskId } : {}), role, text, at: Date.now() - 60_000 + i * 1000 }))];
  });
  const kl = await call('POST', '/api/projects', { name: 'KL', folders: [dir] });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.locator('.rail-btn[data-space="projects"]').click(); await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const shot = async (n) => { if (!process.env.SHOTS) return; for (const c of ['light', 'dark']) { await page.emulateMedia({ colorScheme: c }); await page.waitForTimeout(250); await page.screenshot({ path: path.join(process.env.SHOTS, `${n}-${c}.png`) }); } await page.emulateMedia({ colorScheme: 'light' }); };
  const poke = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

  /** Every message with buttons: how they sit against their own bubble and the chat. */
  const look = (sel) => page.locator(sel).evaluate((box) => {
    const col = box.querySelector('.chatcol'); const cs = getComputedStyle(col); const cr = col.getBoundingClientRect();
    const view = box.getBoundingClientRect();
    return {
      room: col.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), sideways: box.scrollWidth - box.clientWidth, tall: box.scrollHeight,
      rows: [...box.querySelectorAll('.mact')].map((m) => {
        const mine = m.classList.contains('mine'); const card = m.parentElement.classList.contains('choose'); const bubble = m.parentElement.getBoundingClientRect();
        const all = [...m.querySelectorAll('button')].filter((b) => b.offsetWidth).map((b) => b.getBoundingClientRect());
        const left = Math.min(...all.map((r) => r.left)), right = Math.max(...all.map((r) => r.right));
        const mid = all[0].top + all[0].height / 2;
        return { text: m.parentElement.textContent.slice(0, 24), mine, card, n: all.length, gap: mine ? bubble.left - right : left - bubble.right, up: bubble.bottom - mid, over: Math.max(0, bubble.top - all[0].top, all[0].bottom - bubble.bottom), mid, x: left, inside: left >= cr.left && right <= cr.right, size: [...new Set(all.map((r) => r.width + 'x' + r.height))].join(), pinned: bubble.bottom > view.bottom - 60, top: bubble.top, w: bubble.width, bottom: view.bottom };
      }),
    };
  });
  const check = async (sel, where, min = SAID.length) => {
    await calm(page);
    const l = await look(sel);
    assert.ok(l.rows.length >= min, `${where}: ${l.rows.length} messages have buttons`);
    assert.equal(l.sideways, 0, `${where}: nothing scrolls sideways`);
    for (const r of l.rows) {
      const at = `${where}, “${r.text}”: `;
      assert.equal(r.n, l.room < 732 ? 1 : 3, at + `buttons with ${l.room}px`);
      assert.equal(r.size, '28x28', at + 'size');
      assert.ok(Math.abs(r.gap - 8) <= 0.05, at + `8px off the bubble (${r.gap})`);
      assert.ok(r.inside, at + 'inside the chat');
      assert.equal(r.over, 0, at + 'no taller than the bubble');
      if (!r.pinned) assert.ok(Math.abs(r.up - (r.mine ? 18 : r.card ? 28 : 20)) <= 0.05, at + `level with the last line (${r.up})`);
    }
    const bare = await page.locator(sel).evaluate((b) => [...b.querySelectorAll('.reply[data-msg]:not(.news):not(.run-msg) > .ab:not(.work), .reply[data-msg] > .choose')].filter((x) => x.querySelectorAll(':scope > .mact').length !== 1).length);
    assert.equal(bare, 0, `${where}: one set on every bubble`);
    return l;
  };

  // ---------- a crew chat ----------
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.fill('Fix the login button on Safari'); await box.press('Enter');
  await page.locator('.wrow .sicon[aria-label="Ready"]').first().waitFor({ timeout: 20000 });
  const t = (await idle()).tasks[0];
  scene = { key: 'lead', pid: kl.id }; await poke();
  const chat = '[aria-label="Chat"] .chatbody > .scroll';
  await page.locator(chat).getByText('Merged. Nothing else').waitFor();
  const wide = await check(chat, 'crew chat');
  const card = await page.locator(chat).evaluate((b) => { const c = b.querySelector('.ab.work').getBoundingClientRect(), d = b.closest('.chatbody').querySelector('.composer').getBoundingClientRect(); return [c.right, d.right]; });
  assert.ok(Math.abs(card[0] - card[1]) <= 0.5, `a job card still ends where the message box does (${card})`);

  // Showing them moves nothing, and they go again.
  const last = page.locator(chat + ' .reply > .ab:not(.work)').last();
  const faint = (l) => l.locator('.mact-row').evaluate((e) => getComputedStyle(e).opacity);
  assert.equal(await faint(last), '0', 'hidden until you point at the message');
  const gap = () => page.locator(chat).evaluate((b) => b.scrollHeight - b.clientHeight - b.scrollTop);
  await until('the chat at its end', async () => (await gap()) < 0.5);
  const before = await last.boundingBox();
  await page.mouse.move(before.x + 40, before.y + 20); await calm(page);
  assert.equal(await faint(last), '1');
  assert.deepEqual(await last.boundingBox(), before); assert.equal((await look(chat)).tall, wide.tall, 'nothing moved');
  await shot('crew-wide');
  // Across the gap to the buttons they stay.
  await last.getByRole('button', { name: 'Quote in reply' }).hover(); await calm(page);
  assert.equal(await faint(last), '1');

  // A reply in three bubbles: each has its own set, and only the one under the pointer shows.
  const three = page.locator(chat + ' .reply', { hasText: 'Your Mac runs its own copy' });
  await page.locator(chat).hover(); await page.mouse.wheel(0, -40); await page.waitForTimeout(100);
  await three.evaluate((r) => { const b = r.closest('.scroll'); b.scrollTop += r.getBoundingClientRect().top - b.getBoundingClientRect().top - 140; });
  const bubbles = three.locator(':scope > .ab'); assert.equal(await bubbles.count(), 3);
  const lit = () => three.locator('.mact-row').evaluateAll((l) => l.map((e) => getComputedStyle(e).opacity).join(''));
  await page.evaluate(() => { window.__copied = []; navigator.clipboard.writeText = async (t) => { window.__copied.push(t); }; });
  const copied = () => page.evaluate(() => window.__copied.pop());
  for (const i of [0, 1, 2]) {
    const b = await bubbles.nth(i).boundingBox(); const y = b.y + b.height - 20;
    await page.mouse.move(b.x + 40, y); await calm(page);
    assert.equal(await lit(), [0, 1, 2].map((n) => +(n === i)).join(''), 'only this bubble');
    // Straight across to Copy, a few pixels at a time: they never go.
    for (let x = b.x + b.width - 6; x <= b.x + b.width + 22; x += 4) { await page.mouse.move(x, y); assert.equal((await lit())[i], '1', `still there ${Math.round(x - b.x - b.width)}px past the edge`); }
    if (i === 1) await shot('crew-split');
    await page.mouse.click(b.x + b.width + 22, y);
    assert.equal(await until('copied', copied), [PARA, '> **Your Mac runs its own copy**\n> The update replaces **that** copy. ' + PARA, 'If it still shows an older version, use Check now.'][i], 'Copy takes this bubble alone');
  }
  const menu = page.getByRole('menu');
  await bubbles.nth(2).getByRole('button', { name: 'Message menu' }).click(); await menu.waitFor();
  assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), ['Copy', 'Quote in reply', 'Copy whole reply', 'Move to a thread']);
  await shot('crew-split-menu');
  await menu.getByRole('menuitem', { name: 'Copy whole reply' }).click();
  const whole = await until('copied', copied); assert.ok(whole.startsWith(PARA) && whole.includes('that** copy') && whole.endsWith('use Check now.'), 'the whole reply');
  await bubbles.nth(1).hover({ position: { x: 30, y: 12 } }); await bubbles.nth(1).getByRole('button', { name: 'Quote in reply' }).click();
  await until('the quote', async () => (await box.innerText()).includes('The update replaces')); assert.ok(!(await box.innerText()).includes('Check now'), 'Quote takes this bubble alone');
  await box.fill('');
  // The choice card has a set too.
  const pick = page.locator(chat + ' .choose').first(); await pick.hover({ position: { x: 30, y: 12 } }); await calm(page); await shot('crew-choice');
  assert.equal(await faint(pick), '1');
  await page.locator('.jump-down').click(); await until('the chat at its end', async () => (await gap()) < 0.5);
  // The toast sits over the last message: pressing … under it would scroll the chat, and a scroll closes the menu.
  await page.locator('.toast').first().waitFor({ state: 'detached' });
  await last.hover();

  // The … menu.
  const more = last.getByRole('button', { name: 'Message menu' });
  await more.click();
  await menu.waitFor();
  assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), ['Copy', 'Quote in reply', 'Move to a thread']);
  assert.match(await menu.locator('.ctx-head').innerText(), /\d:\d\d/, 'the time');
  await page.mouse.move(5, 400); await calm(page);
  assert.equal(await faint(last), '1', 'they stay while the menu is open');
  await shot('crew-menu');
  await menu.getByRole('menuitem', { name: 'Quote in reply' }).click();
  await until('the quote', async () => (await box.innerText()).includes('Merged. Nothing else'));
  await box.fill('');

  // The keyboard.
  const on = () => page.evaluate(() => { const b = document.activeElement; return [b.getAttribute('aria-label'), b.closest('.mact')?.parentElement.textContent.slice(0, 8) || '']; });
  // Quote puts the cursor in the box a frame or two later (focusEnd): let it, or it takes the keyboard back.
  await box.focus(); await page.waitForTimeout(250);
  assert.ok(await box.evaluate((e) => e.contains(document.activeElement)));
  await page.keyboard.press('Shift+Tab');
  assert.deepEqual(await on(), ['Copy', 'Merged. ']); await calm(page); assert.equal(await faint(last), '1', 'shown on keyboard focus');
  await page.keyboard.press('ArrowRight'); assert.equal((await on())[0], 'Quote in reply');
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter'); await menu.waitFor();
  await page.keyboard.press('Escape'); assert.equal((await on())[0], 'Message menu', 'Escape closes only the menu');
  await page.keyboard.press('ArrowUp'); assert.deepEqual(await on(), ['Copy', 'Merge it']);
  await page.keyboard.press('ArrowLeft'); assert.equal((await on())[0], 'Quote in reply', 'left is left on your messages too');
  await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp'); await page.waitForTimeout(300);
  const seen = await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(), v = document.activeElement.closest('.scroll').getBoundingClientRect(); return r.top >= v.top && r.bottom <= v.bottom; });
  assert.ok(seen, 'the chat follows the keyboard');
  await page.keyboard.press('Escape'); await until('back in the box', () => box.evaluate((e) => e.contains(document.activeElement)));

  // A long reply with its end further down: the buttons wait 36px over the end of the view.
  const long = page.locator(chat + ' .ab', { hasText: 'Line 34' });
  await page.locator(chat).hover(); await page.mouse.wheel(0, -40); await page.waitForTimeout(100);
  await page.locator(chat).evaluate((b) => { const w = [...b.querySelectorAll('.ab')].find((x) => x.textContent.includes('Line 34')); b.scrollTop += w.getBoundingClientRect().top - b.getBoundingClientRect().top - 120; });
  await page.waitForTimeout(300);
  const mid = (await look(chat)).rows.find((r) => r.text.includes('Line 1'));
  assert.ok(Math.abs(mid.bottom - 36 - 14 - mid.mid) <= 0.5, `in view beside a long reply (${mid.bottom - mid.mid})`);
  await long.hover({ position: { x: 40, y: 200 } }); await shot('crew-long');
  await page.locator(chat).evaluate((b) => { const w = [...b.querySelectorAll('.ab')].find((x) => x.textContent.includes('This is the change')); b.scrollTop += w.getBoundingClientRect().top - b.getBoundingClientRect().top - 120; });
  await page.locator(chat + ' .ab', { hasText: 'This is the change' }).hover({ position: { x: 60, y: 12 } }); await shot('crew-code');

  // Narrow, and with the side panel open.
  await page.setViewportSize({ width: 960, height: 760 }); await check(chat, 'crew chat, narrow');
  await page.locator(chat + ' .reply > .ab:not(.work)').last().hover(); await shot('crew-narrow');
  await page.locator('.head-pill').first().click(); await page.waitForTimeout(500); await check(chat, 'crew chat, narrow with the panel');
  await page.locator('.head-pill').first().click();
  await page.setViewportSize({ width: 1440, height: 860 });

  // A reply being written has the same room as when it is done, and no buttons.
  scene = null; await poke();
  await page.evaluate(() => {
    const w = (window.__live = { right: 0, buttons: 0 });
    const f = () => { for (const a of document.querySelectorAll('.live-reply .ab')) w.right = Math.max(w.right, a.getBoundingClientRect().right); w.buttons += document.querySelectorAll('.live-reply .mact').length; requestAnimationFrame(f); };
    f();
  });
  await box.fill('Please give me a long answer'); await box.press('Enter');
  const done = page.locator(chat + ' .reply[data-msg]', { hasText: 'That is all for now.' }); await done.waitFor({ timeout: 20000 }); await idle(); await calm(page);
  const live = await page.evaluate(() => window.__live); const saved = await done.evaluate((r) => Math.max(...[...r.querySelectorAll(':scope > .ab')].map((a) => a.getBoundingClientRect().right)));
  assert.equal(live.buttons, 0);
  assert.ok(live.right > 0 && Math.abs(live.right - saved) <= 0.5, `written as wide as it ends up (${live.right} vs ${saved})`);

  // ---------- a task chat ----------
  scene = { key: 'task', pid: kl.id, taskId: t.id };
  await page.locator('.wrow').first().click();
  const task = '[aria-label="Task"] .chatbody > .scroll';
  await poke(); await page.locator(task).getByText('Merged. Nothing else').waitFor();
  await check(task, 'task chat');
  await page.locator(task + ' .reply > .ab:not(.work)').last().hover(); await page.locator(task + ' .reply > .ab:not(.work)').last().getByRole('button', { name: 'Message menu' }).click(); await menu.waitFor();
  assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), ['Copy', 'Quote in reply']);
  await shot('task-wide'); await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 960, height: 760 }); await check(task, 'task chat, narrow');
  await page.setViewportSize({ width: 1440, height: 860 });

  // ---------- a group thread ----------
  scene = null; await poke();
  const group = await call('POST', '/api/groups', { name: 'Harbour', members: [kl.id] });
  await call('POST', `/api/groups/${group.id}/messages`, { text: '@KL what is this about?' });
  await idle();
  await page.locator('.rail-btn[data-space="crews"]').click(); await page.getByRole('button', { name: /^Harbour\b/ }).first().click();
  await page.locator('.g-replies').last().click(); await page.locator('.g-thread-body .reply > .ab').first().waitFor();
  await check('.g-thread-body > .scroll', 'group thread', 1);
  await page.locator('.g-thread-body .reply > .ab').last().hover(); await shot('group-thread');
  assert.deepEqual(errors, []);
  console.log('Message buttons sit beside every bubble, level with its last line, and move nothing.');
} catch (e) {
  if (process.env.SHOTS) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(process.env.SHOTS, 'message-buttons-failed.png') });
  throw e;
} finally { await browser.close(); server.kill(); }
