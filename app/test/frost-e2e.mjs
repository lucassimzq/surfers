// A page your crew makes takes shape behind frost and clears when it's ready (owner's pick 2026-12-31), on the fake
// engine in WebKit, every frame: its card stands in the chat while the page is written, the finished one takes its place
// in the same spot, there is never more or less than one, and the frost lifts once. It has no edge of its own, is not
// there when you come back, goes with a stopped turn, and with reduced motion it only fades.
// Run: npm run build && node test/frost-e2e.mjs   (or make frost-e2e; BROWSER=chrome for Chrome, SHOTS=<dir> saves pictures)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-frost-'));
const dir = path.join(root, 'harbour'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = testPort(9000, 400);
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env: { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_FAKE_PAGE_MS: '2200', SURFERS_FAKE_STREAM_MS: '1', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body && JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw new Error(`${p}: ${j.error}`); return j;
};
const kind = process.env.BROWSER === 'chrome' ? 'chromium' : 'webkit';
const browser = await pw[kind].launch(kind === 'chromium' ? { channel: 'chrome' } : {});
let n = 0;
const ok = (s) => console.log(`${++n}. ${s}`);
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }); };
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 2, reducedMotion: 'no-preference', colorScheme: process.env.LIGHT ? 'light' : 'dark' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  const p = await api('POST', '/api/projects', { name: 'Harbour', folders: [dir] });
  await api('POST', '/api/projects', { name: 'Lagoon', folders: [dir] });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.locator('.side .prow', { hasText: 'Harbour' }).first().click();
  const box = page.getByRole('textbox', { name: 'Message Harbour' });
  await box.waitFor();
  // A chat much taller than the window, so nothing is near the top of it.
  for (let i = 1; i <= 3; i++) {
    await box.fill('long answer'); await box.press('Enter');
    await page.waitForFunction((i) => [...document.querySelectorAll('.reply[data-msg]')].filter((x) => x.textContent.includes('That is all for now.')).length === i, i, { timeout: 15_000 });
  }
  assert.ok(await page.evaluate(() => { const s = document.querySelector('[aria-label="Chat"] .scroll'); return s.scrollHeight > s.clientHeight + 600; }), 'the chat is long');

  // Every frame: the cards you can see, and the frost on them.
  const film = (where = '[aria-label="Chat"]') => page.evaluate((where) => {
    window.__film = [];
    const go = () => {
      const all = [...document.querySelectorAll(where + ' .art-card')].filter((c) => !c.matches('.waits'));
      const last = all.at(-1);
      const r = last?.getBoundingClientRect();
      const view = last?.querySelector('.art-view');
      const blur = view ? +(/blur\(([\d.]+)px\)/.exec(getComputedStyle(view).filter)?.[1] ?? 0) : 0;
      window.__film.push({ t: performance.now(), end: last ? Math.round(last.closest('.scroll').scrollHeight - last.closest('.scroll').clientHeight - last.closest('.scroll').scrollTop) : 0, cards: all.length, making: !!last?.matches('.making'), x: r?.x, w: r?.width, h: r?.height, blur, drawn: !!last?.querySelector('iframe.on') });
      window.__filming = requestAnimationFrame(go);
    };
    window.__filming = requestAnimationFrame(go);
  }, where);
  const cut = () => page.evaluate(() => (cancelAnimationFrame(window.__filming), window.__film));
  const cleared = (id) => page.waitForFunction((id) => { const c = [...document.querySelectorAll('.art-card[data-artifact]')].at(-1); return c && c.dataset.artifact !== id && !c.matches('.waits') && !c.querySelector('.frost') && c.querySelector('iframe.on'); }, id, { timeout: 15_000 });
  const check = (film, before, where) => {
    const f = film.slice(film.findIndex((x) => x.cards > before));
    assert.ok(f[0].making, `${where}: the card being made comes first`);
    assert.ok(f.every((x) => x.cards === before + 1), `${where}: always one card, never two or none: ${[...new Set(f.map((x) => x.cards))]}`);
    const swap = f.findIndex((x) => !x.making);
    assert.ok(swap > 20, `${where}: the finished card takes over`);
    const a = f[swap - 1], b = f[swap];
    for (const k of ['x', 'w', 'h']) assert.ok(Math.abs(a[k] - b[k]) < 0.6, `${where}: it stands in the same place (${k}: ${a[k]} and ${b[k]})`);
    assert.ok(a.drawn, `${where}: the page was drawn while it was written`);
    assert.ok(f.slice(0, swap).every((x) => x.blur === 14), `${where}: frosted all the while`);
    assert.equal(b.blur, 14, `${where}: still frosted as it takes over`);
    for (let i = swap + 1; i < f.length; i++) assert.ok(f[i].blur <= f[i - 1].blur + 0.01, `${where}: the frost only lifts (frame ${i}: ${f[i - 1].blur} to ${f[i].blur})`);
    assert.equal(f.at(-1).blur, 0, `${where}: and is gone`);
  };

  await film();
  await box.fill('make an artifact called "Tide times"'); await box.press('Enter');
  await page.locator('[data-making] iframe.on').waitFor();
  const card = page.locator('[data-making]');
  assert.equal(await card.locator('b').textContent(), 'Tide times');
  assert.equal(await card.getAttribute('aria-label'), 'Making Tide times');
  await shot(page, 'making');
  await page.waitForFunction(() => document.querySelector('.art-thumb.lifts'));
  await page.waitForTimeout(260); await shot(page, 'lifting');
  await cleared(); await page.waitForTimeout(300);
  check(await cut(), 0, 'chat');
  await shot(page, 'clear');
  ok('a page takes shape behind frost, the finished card takes its place without a jump, and the frost lifts once');

  assert.equal(await page.evaluate(() => { const c = document.querySelector('.art-card .art-thumb'); const s = getComputedStyle(c); return s.borderTopWidth + ' ' + s.boxShadow + ' ' + getComputedStyle(c, '::before').content; }), '0px none none');
  await page.locator('.side .prow', { hasText: 'Lagoon' }).first().click();
  await page.locator('.side .prow', { hasText: 'Harbour' }).first().click();
  await page.locator('.art-card').waitFor();
  assert.equal(await page.locator('.art-thumb.frost').count(), 0);
  ok('it has no edge of its own, and coming back finds a clear card');

  // Stopped halfway: the card goes with the turn.
  await box.fill('make an artifact called "Never done"'); await box.press('Enter');
  await page.locator('[data-making]').waitFor();
  await page.getByRole('button', { name: /^Stop/ }).first().click();
  await page.locator('[data-making]').waitFor({ state: 'detached', timeout: 9000 });
  assert.equal(await page.locator('.art-card').count(), 1);
  ok('a turn you stop takes its unfinished page with it');

  // A task of its own: made while you look at it.
  await page.waitForTimeout(300);
  await box.fill('build an artifact in a task'); await box.press('Enter');
  await page.locator('#side-panel .wrow-t').first().click({ timeout: 15_000 });
  await page.locator('.task-panel').waitFor();
  await film('.task-panel');
  await page.waitForFunction(() => document.querySelector('.task-panel .art-card[data-artifact]:not(.waits)') && !document.querySelector('.task-panel .frost'), null, { timeout: 15_000 });
  await page.waitForTimeout(200);
  const f = (await cut()).filter((x) => x.cards);
  check(f, 0, 'task');
  ok('a task’s page does the same');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.side .prow', { hasText: 'Lagoon' }).first().click();
  const other = page.getByRole('textbox', { name: 'Message Lagoon' });
  await other.fill('make an artifact called "Calm"'); await other.press('Enter');
  await page.waitForFunction(() => document.querySelector('.art-thumb.lifts'));
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.art-thumb.lifts .art-view')).transitionDuration), '0.1s');
  await cleared();
  ok('with reduced motion it only fades');
  assert.deepEqual(errors, []);
  console.log('frost-e2e: all good');
} finally {
  await browser.close();
  server.kill();
}
