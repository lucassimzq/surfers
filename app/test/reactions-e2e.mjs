// An emoji instead of a reply (src/ui/reaction.tsx): it lands on your bubble's corner, 22px, clear of the words and of
// the buttons beside it, and moves nothing; one that promises a reply says so under your message until the reply is
// there. You can put one on a reply from its … menu. In a crew chat and a group thread, light, dark and with reduced
// motion. Runs the built app on the fake engine in WebKit (what the Mac app runs in), or BROWSER=chrome.
// Run: npm run build && node test/reactions-e2e.mjs   (or make reactions-e2e). SHOTS=<dir> keeps pictures.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-react-'));
const browser = process.env.BROWSER === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw.webkit.launch();
const port = testPort(6200, 400);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const call = async (method, p, body) => (await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined })).json();
const until = async (what, f, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; ) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 60)); } throw new Error('never: ' + what); };
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  const p = await call('POST', '/api/projects', { name: 'Dev' });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.locator('.rail-btn[data-space="crews"]').click(); await page.getByRole('button', { name: /^Dev\b/ }).first().click();
  const send = (text) => call('POST', `/api/projects/${p.id}/messages`, { text });
  const shot = async (n) => { if (!process.env.SHOTS) return; for (const c of ['light', 'dark']) { await page.emulateMedia({ colorScheme: c }); await calm(page); await page.screenshot({ path: path.join(process.env.SHOTS, `react-${n}-${c}.png`) }); } await page.emulateMedia({ colorScheme: 'light' }); };
  const bubble = (text) => page.locator('.user-msg', { hasText: text }).last();
  /** The badge against its bubble, its words and the buttons beside it. */
  const measure = (row) => row.evaluate((el) => {
    const b = el.querySelector('.bubble, .ab'); const x = el.querySelector('.rx'); const br = b.getBoundingClientRect(); const xr = x.getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(b.querySelector('p')); const words = [...range.getClientRects()];
    const btns = [...b.querySelectorAll('.mact button')].filter((n) => n.offsetWidth).map((n) => n.getBoundingClientRect());
    // The badge is round: how far each rectangle stays from its middle, against its radius and ring.
    const off = (r) => Math.hypot(Math.max(r.left - (xr.left + 11), 0, xr.left + 11 - r.right), Math.max(r.top - (xr.top + 11), 0, xr.top + 11 - r.bottom)) - 11;
    return { left: xr.left - br.left, right: xr.right - br.right, top: xr.top - br.top, w: xr.width, h: xr.height, btn: Math.min(...btns.map(off)), ink: Math.min(...words.map((r) => off({ left: r.left, right: r.right, top: r.top + 5, bottom: r.bottom }))), y: br.top };
  });
  const near = (a, b, what) => assert.ok(Math.abs(a - b) < 0.1, `${what}: ${a}, not ${b}`);

  await send('hello'); await page.locator('.reply').first().waitFor();
  // Only an emoji: on the bubble's corner, nothing else in the chat, and nothing moved.
  await send('just react'); await bubble('just react').locator('.rx').waitFor(); await calm(page);
  const at = await measure(bubble('just react'));
  near(at.left, -9, 'left'); near(at.top, -13, 'top'); near(at.w, 22, 'width'); near(at.h, 22, 'height');
  assert.ok(at.btn > 0, `it touches a button (${at.btn})`); assert.ok(at.ink > 0, `it touches the words (${at.ink})`);
  assert.equal(await page.locator('.reply').count(), 1, 'an emoji drew a reply bubble');
  assert.equal(await page.locator('.chatcol .run').count(), 0, 'an emoji left a row about its work');
  assert.equal(await page.locator('.rx').last().getAttribute('aria-label'), 'Your crew reacted with 👍');
  // Taking the badge away moves nothing: it takes no room.
  const still = await page.evaluate(() => { const y = () => [...document.querySelectorAll('.bubble, .ab')].map((n) => n.getBoundingClientRect().top + ',' + n.getBoundingClientRect().left).join(' '); const a = y(); const x = document.querySelectorAll('.rx'); x.forEach((n) => (n.style.display = 'none')); const b = y(); x.forEach((n) => (n.style.display = '')); return a === b; });
  assert.ok(still, 'the badge moves the chat');
  console.log('ok  emoji only', JSON.stringify(at));

  // A promised reply: the line under your message, then the reply, with nothing between them.
  await send('react, then reply'); await page.locator('.sched-line', { hasText: 'Replies at' }).waitFor(); await shot('waits');
  await until('the reply', async () => (await page.locator('.reply').count()) >= 2); await page.locator('.sched-line', { hasText: 'Replies at' }).waitFor({ state: 'detached' });
  await calm(page); console.log('ok  promised reply came');
  // With another message between, the line stays and leads to the reply.
  await send('react, then reply'); await page.locator('.sched-line', { hasText: 'Replies at' }).waitFor(); await send('just react to this too');
  await page.locator('.sched-go').waitFor(); await calm(page); await page.locator('.sched-go').click(); console.log('ok  the line leads to the reply');

  // Your own emoji, from the … menu of a reply; the same one again takes it off.
  const reply = page.locator('.reply').first(); await reply.locator('.ab').first().hover(); await reply.getByRole('button', { name: 'Message menu' }).first().click();
  await page.locator('.ctx-react button').nth(4).waitFor(); await calm(page); await shot('menu');
  const row = await page.locator('.ctx-react').evaluate((r) => { const c = r.closest('.ctx-menu').getBoundingClientRect(); const b = [...r.querySelectorAll('button')].map((n) => n.getBoundingClientRect()); return { n: b.length, in: b.every((x) => x.left >= c.left && x.right <= c.right), tops: new Set(b.map((x) => x.top)).size, size: b[0].width + 'x' + b[0].height }; });
  assert.deepEqual(row, { n: 6, in: true, tops: 1, size: '32x32' });
  await page.getByRole('menuitemradio', { name: 'React with 🎉' }).click(); await reply.locator('.rx').waitFor(); await page.mouse.move(5, 5); await calm(page);
  const mine = await measure(reply); near(mine.right, 9, 'yours, right'); near(mine.top, -13, 'yours, top'); assert.ok(mine.btn > 0, `yours touches a button (${mine.btn})`);
  await shot('yours');
  await reply.locator('.ab').first().hover(); await reply.getByRole('button', { name: 'Message menu' }).first().click(); await page.getByRole('menuitemradio', { name: 'Take 🎉 off' }).click(); await reply.locator('.rx').waitFor({ state: 'detached' });
  console.log('ok  your own emoji');

  // Reduced motion: a 100ms fade, nothing grows.
  await page.emulateMedia({ reducedMotion: 'reduce' }); await send('just react again'); const calmRx = bubble('just react again').locator('.rx'); await calmRx.waitFor();
  assert.equal(await calmRx.evaluate((n) => { n.classList.add('fresh'); const c = getComputedStyle(n); return c.animationName + ' ' + c.animationDuration; }), 'fade 0.1s');
  assert.deepEqual(errors, []);
  console.log('All reactions checks passed');
} finally {
  await browser.close(); server.kill(); server.stdin.end();
}
