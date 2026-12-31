// What you press becomes what opens (owner's pick 2026-12-30, "Flow"), on the fake engine in WebKit, every frame:
// an artifact's page starts on its card and only grows until it fills its place, takes a press on the way, closes back
// onto the card and turns round where it is when you close it halfway; the page inside is laid out once. A menu grows
// out of its button and its filled row lands on the row. Work and Details come from the side you went to. With reduced
// motion nothing travels.
// Run: npm run build && node test/grow-e2e.mjs   (or make grow-e2e; BROWSER=chrome for Chrome, TRACE=1 prints frames)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-grow-'));
const dir = path.join(root, 'harbour'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = testPort(8600, 400);
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env: { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body && JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw new Error(`${p}: ${j.error}`); return j;
};
const kind = process.env.BROWSER === 'chrome' ? 'chromium' : 'webkit';
const browser = await pw[kind].launch(kind === 'chromium' ? { channel: 'chrome' } : {});
let n = 0;
const ok = (s) => console.log(`${++n}. ${s}`);
try {
  const page = await (await browser.newContext({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 2, reducedMotion: 'no-preference' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  const p = await api('POST', '/api/projects', { name: 'Harbour', folders: [dir] });
  await api('POST', '/api/projects', { name: 'Lagoon', folders: [dir] });
  await api('POST', `/api/projects/${p.id}/messages`, { text: 'make an artifact called "Trip"' });
  for (const end = Date.now() + 20_000; ; await new Promise((r) => setTimeout(r, 150))) {
    const s = await api('GET', '/api/state');
    if (s.messages.some((m) => m.role === 'artifact') && !s.projects.find((x) => x.id === p.id).leadBusy) break;
    if (Date.now() > end) throw new Error('never made the artifact');
  }
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.locator('.side .prow', { hasText: 'Harbour' }).first().click();
  const card = page.locator('[data-artifact]').first();
  await card.waitFor(); await calm(page);

  // Every frame until `stop`: the box of what `sel` finds, and its size as laid out.
  const film = (sel) => page.evaluate((sel) => {
    window.__film = [];
    const go = () => {
      const el = document.querySelector(sel);
      const r = el?.getBoundingClientRect();
      window.__film.push(el ? { x: r.x, y: r.y, w: r.width, h: r.height, lw: el.offsetWidth, lh: el.offsetHeight, o: +getComputedStyle(el).opacity } : null);
      window.__filming = requestAnimationFrame(go);
    };
    window.__filming = requestAnimationFrame(go);
  }, sel);
  const cut = async () => {
    const f = await page.evaluate(() => (cancelAnimationFrame(window.__filming), window.__film));
    if (process.env.TRACE) console.log(f.map((x) => x && [x.x, x.y, x.w].map(Math.round).join(',') + ':' + x.o.toFixed(2)).join('  '));
    return f.filter(Boolean);
  };
  const close = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} and ${b}`);
  const full = page.locator('.aw-full');
  const steady = (f, up, what) => { for (let i = 1; i < f.length; i++) assert.ok(up ? f[i].w >= f[i - 1].w - 0.6 : f[i].w <= f[i - 1].w + 0.6, `${what}: frame ${i} went the other way, ${f[i - 1].w} to ${f[i].w}`); };

  // ---- An artifact ----
  const at = await card.boundingBox();
  await film('.aw-full'); await card.click(); await full.waitFor(); await calm(page);
  let f = await cut();
  const end = f.at(-1);
  close(f[0].x, at.x, 40, 'it starts at the card, across'); close(f[0].y, at.y, 60, 'and down');
  assert.ok(f[0].w < end.w * 0.75, `it starts small: ${f[0].w} of ${end.w}`);
  steady(f, true, 'opening');
  assert.ok(f.every((x) => x.lw === end.lw && x.lh === end.lh), 'the page is laid out once, at its full size');
  close(end.w, end.lw, 0.01, 'at rest it is its own size'); assert.equal(end.o, 1);
  ok('an artifact grows out of its card and is laid out once');

  await film('.aw-full'); await page.keyboard.press('Escape'); await full.waitFor({ state: 'detached' }); f = await cut();
  steady(f, false, 'closing'); close(f.at(-1).x, at.x, 40, 'it ends at the card, across'); close(f.at(-1).y, at.y, 60, 'and down');
  ok('it goes back into the card');

  await card.click(); await full.waitFor(); await film('.aw-full');
  await page.waitForFunction(() => window.__film.length > 1 && window.__film.at(-1)?.w > window.__film.find(Boolean).w + 30, null, { polling: 'raf' });
  await page.keyboard.press('Escape'); await full.waitFor({ state: 'detached' }); f = await cut();
  const top = f.reduce((m, x, i) => (x.w > f[m].w ? i : m), 0);
  steady(f.slice(0, top + 1), true, 'opening, before the turn'); steady(f.slice(top), false, 'after the turn');
  for (let i = 1; i < f.length; i++) assert.ok(Math.abs(f[i].w - f[i - 1].w) < end.w * 0.45, `no jump at the turn: ${f[i - 1].w} to ${f[i].w}`);
  ok('closed on its way, it turns round where it is');

  // Closing, it is already out of the way: the chat under it takes a press at once.
  await card.click(); await full.waitFor(); await calm(page); await page.keyboard.press('Escape');
  assert.ok(await page.evaluate(() => { const b = document.querySelector('.main .composer .rich').getBoundingClientRect(); return !document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('.aw'); }), 'the message box takes a press while the page closes');
  await full.waitFor({ state: 'detached' }); await calm(page);
  ok('nothing waits for it to close');

  // Off to another chat while it closes, and back: nothing of it is left over the chat.
  await card.click(); await full.waitFor(); await calm(page);
  const other = await page.locator('.side .prow', { hasText: 'Lagoon' }).first().boundingBox();
  await page.mouse.move(other.x + 80, other.y + other.height / 2);
  await page.keyboard.press('Escape'); await page.mouse.down(); await page.mouse.up();
  await page.getByRole('heading', { name: 'Lagoon', level: 1 }).waitFor();
  await page.locator('.side .prow', { hasText: 'Harbour' }).first().click();
  await card.waitFor(); await calm(page);
  assert.equal(await page.locator('.aw').count(), 0, 'nothing is left of it after a visit to another chat');
  ok('leaving the chat while it closes leaves nothing behind');

  // ---- A menu ----
  const add = page.locator('.side-foot [aria-label="New"]'); const b = await add.boundingBox();
  await film('.ctx-menu'); await add.click(); await page.locator('.ctx-menu').waitFor(); await calm(page); f = await cut();
  const m = f.at(-1);
  assert.ok(f[0].w < m.w * 0.9, `a menu starts small: ${f[0].w} of ${m.w}`); steady(f, true, 'a menu');
  close(m.w, m.lw, 0.01, 'a menu at rest is its own size');
  // It stays put where the button is: the edge nearest the button moves least.
  close(f[0].y + f[0].h, m.y + m.h, Math.max(24, b.height), 'it grows up from its button');
  await page.keyboard.press('Escape'); await page.locator('.ctx-menu').waitFor({ state: 'detached' });
  await add.click(); await page.locator('.ctx-menu').waitFor(); await page.keyboard.press('ArrowDown'); await calm(page);
  const off = await page.evaluate(() => document.querySelector('.ctx-menu .glide-hl').getBoundingClientRect().top - document.activeElement.getBoundingClientRect().top);
  close(off, 0, 0.5, 'a row picked while the menu still opens is filled where it lands');
  await page.keyboard.press('Escape'); await page.locator('.ctx-menu').waitFor({ state: 'detached' });
  ok('a menu grows out of its button, and its filled row is on its row');

  // ---- Reduced motion ----
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await film('.aw-full'); await card.click(); await full.waitFor(); await calm(page); f = await cut();
  assert.deepEqual(f.filter((x) => Math.abs(x.w - end.w) > 1 || Math.abs(x.x - end.x) > 1), [], 'with reduced motion the page is simply there');
  await page.keyboard.press('Escape'); await full.waitFor({ state: 'detached' });
  await film('.ctx-menu'); await add.click(); await page.locator('.ctx-menu').waitFor(); await calm(page); f = await cut();
  assert.ok(f.every((x) => Math.abs(x.w - m.w) < 1), 'and so is a menu');
  ok('with reduced motion nothing travels');
  assert.deepEqual(errors, []);
  console.log('PASS');
} finally {
  await browser.close();
  server.kill();
}
