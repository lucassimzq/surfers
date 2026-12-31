// Moving between places (DESIGN.md, Motion), on the fake engine, looking at every frame:
//   - the open row's ground goes from the old row to the new one in the sidebar and in the Work column: it starts on the
//     old one, its front edge is ahead of its back edge, it never goes past, and ends on the new row to the pixel;
//   - a crew member's chat comes in from the side its row is on, and the message box never moves;
//   - opening a task and coming back only fade the words: nothing slides, the message box stays, and what you had read
//     in the chat doesn't come in again;
//   - a task that changes its state travels to its new section, and the others make room;
//   - picking again meanwhile goes on from where things are, and leaves nothing behind;
//   - with reduced motion none of it moves.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome.
// Run: npm run build && node test/places-e2e.mjs   (or make places-e2e)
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
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-places-'));
const repo = path.join(root, 'kl'); fs.mkdirSync(repo);
const g = (...a) => execFileSync('git', a, { cwd: repo });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'a.txt'), 'x\n'); g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@t.t', 'commit', '-qm', 'one');
const port = testPort(9150, 100);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  assert.ok(r.ok, `${method} ${p}: ${await r.clone().text()}`);
  return r.json().catch(() => ({}));
};
const near = (a, b, what, by = 1) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} vs ${b}`);
try {
  const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'];
  const ids = {};
  for (const n of names) ids[n] = (await api('POST', '/api/projects', n === 'Echo' ? { name: n, folders: [repo] } : { name: n })).id;
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' })).newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  const status = { t1: 'working', t2: 'working', t3: 'ready', t4: 'ready' };
  await routeScene(page, (s) => {
    const real = s.tasks.find((t) => t.projectId === ids.Echo);
    if (!real) return;
    const t0 = real.createdAt;
    const extra = (id, title, i) => ({ ...real, id, title, status: status[id], busy: false, createdAt: t0 - i, updatedAt: t0 - i, readyAt: status[id] === 'ready' ? t0 - i : undefined, seenAt: Date.now(), repliedAt: t0 - i, settled: undefined, question: undefined, summary: 'Done.', line: undefined });
    s.tasks = [...s.tasks, extra('t1', 'First', 10), extra('t2', 'Second', 20), extra('t3', 'Third', 30), extra('t4', 'Fourth', 40)];
  });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const row = (n) => page.locator('.side .prow', { hasText: n }).first();
  const go = async (n) => { await row(n).click(); await calm(page); };
  const say = async (text) => { await page.locator('.main .composer .rich').first().click(); await page.keyboard.type(text); await page.keyboard.press('Enter'); };
  for (const n of ['Alpha', 'Delta']) {
    await go(n);
    await say('hello there');
    await page.locator('.main .reply').first().waitFor();
  }
  await go('Echo');
  await say('Fix the map');
  await page.locator('#side-panel .wrow').first().waitFor();
  await page.locator('#side-panel .wrow[data-section="ready"]').nth(2).waitFor();
  await calm(page);

  // Every frame from here: where the moving ground, the words and the message box are, and what plays.
  await page.evaluate(() => {
    const at = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, b: r.bottom }; };
    window.film = async (act, ms = 900) => {
      const frames = [];
      let on = true;
      const t0 = performance.now();
      const look = () => {
        const main = document.querySelector('.task-panel') || document.querySelector('.main:not(.g-main-away)');
        const words = main?.querySelector('.col .scroll');
        const w = words && getComputedStyle(words);
        frames.push({
          t: performance.now() - t0,
          side: at(document.querySelector('.side-scroll > .travel-drop')),
          work: at(document.querySelector('.work > .travel-drop')),
          box: at(main?.querySelector('.composer')),
          fade: w ? Number(w.opacity) : null,
          shift: w && w.transform !== 'none' ? new DOMMatrix(w.transform).f || new DOMMatrix(w.transform).e : 0,
          plays: document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.target?.closest?.('.main .chatcol')).map((a) => a.effect.target.className + ':' + (a.animationName || 'js')),
          rows: Object.fromEntries([...document.querySelectorAll('.work .wrow')].map((r) => [r.dataset.task, r.getBoundingClientRect().top])),
        });
        if (on) requestAnimationFrame(look);
      };
      act();
      requestAnimationFrame(look);
      await new Promise((r) => setTimeout(r, ms));
      on = false;
      return frames;
    };
    window.press = (sel, text) => {
      const el = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(text));
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, isPrimary: true }));
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
      el.click();
    };
  });
  const film = (sel, text, ms) => page.evaluate(([s, t, m]) => window.film(() => window.press(s, t), m), [sel, text, ms]);
  const rectOf = (loc) => loc.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, b: r.bottom }; });

  /** The ground's way from one row to the other. */
  const travels = (frames, key, from, to, what) => {
    const seen = frames.filter((f) => f[key]).map((f) => ({ t: f.t, ...f[key] }));
    assert.ok(seen.length > 5, `${what}: the ground travels (${seen.length} frames)`);
    assert.ok(!frames[frames.length - 1][key], `${what}: and is gone after`);
    const down = to.y > from.y;
    near(seen[seen.length - 1].y, to.y, `${what}: its top ends on the row`);
    near(seen[seen.length - 1].b, to.b, `${what}: its bottom ends on the row`);
    near(seen[0].x, to.x, `${what}: in line with the row`);
    let longest = 0;
    for (const [i, s] of seen.entries()) {
      longest = Math.max(longest, s.b - s.y);
      const lo = Math.min(from.y, to.y) - 1, hi = Math.max(from.b, to.b) + 1;
      assert.ok(s.y >= lo && s.b <= hi, `${what}: never past the rows`);
      if (i) assert.ok(down ? s.y >= seen[i - 1].y - 0.6 && s.b >= seen[i - 1].b - 0.6 : s.y <= seen[i - 1].y + 0.6 && s.b <= seen[i - 1].b + 0.6, `${what}: never back`);
    }
    assert.ok(longest > Math.max(from.b - from.y, to.b - to.y) + 2, `${what}: it stretches on the way`);
  };
  const still = (frames, what) => {
    const boxes = frames.map((f) => f.box).filter(Boolean);
    assert.ok(boxes.length === frames.length, `${what}: the message box is there in every frame`);
    for (const b of boxes) { near(b.y, boxes[0].y, `${what}: the message box stays`, 0.6); near(b.x, boxes[0].x, `${what}: the message box stays`, 0.6); }
  };

  // 1. Another crew member: down the list, then up.
  await go('Alpha');
  const order = await page.locator('.side .prow').evaluateAll((els) => els.map((e) => e.querySelector('.prow-name')?.textContent));
  const [hi, lo] = order.indexOf('Alpha') < order.indexOf('Delta') ? ['Alpha', 'Delta'] : ['Delta', 'Alpha'];
  await go(hi);
  const top = await rectOf(row(hi)), low = await rectOf(row(lo));
  let f = await film('.side .prow', lo);
  travels(f, 'side', top, low, 'down the sidebar');
  still(f, 'down the sidebar');
  assert.ok(f.slice(0, 4).some((x) => x.shift > 4), 'the chat comes from below');
  near(f[f.length - 1].shift, 0, 'and rests in its place', 0.01);
  assert.equal(f[f.length - 1].fade, 1);
  f = await film('.side .prow', hi);
  travels(f, 'side', low, top, 'up the sidebar');
  assert.ok(f.slice(0, 4).some((x) => x.shift < -4), 'the chat comes from above');

  // 2. Picked again and again meanwhile: it ends where you ended, with nothing left over.
  await page.evaluate(([a, b]) => { let i = 0; const go = () => { window.press('.side .prow', i % 2 ? a : b); if (++i < 7) setTimeout(go, 70); }; go(); }, [hi, lo]);
  await page.waitForTimeout(600);
  await calm(page);
  assert.equal(await page.locator('.travel-drop, [data-bare]').count(), 0, 'nothing is left over');
  assert.equal(await page.locator('.side .prow[aria-current=page] .prow-name').textContent(), lo);
  assert.notEqual(await page.locator('.side .prow[aria-current=page]').evaluate((e) => getComputedStyle(e).backgroundColor), 'rgba(0, 0, 0, 0)', 'the open row has its ground');

  // 3. Opening a task and coming back.
  await go('Echo');
  f = await film('.work .wrow-t', 'Third');
  still(f, 'opening a task');
  assert.ok(f.every((x) => Math.abs(x.shift) < 0.01), 'opening a task: nothing slides');
  assert.ok(f.some((x) => x.fade < 1), 'opening a task: its words fade in');
  await page.locator('.task-panel').waitFor();
  await calm(page);
  const third = await rectOf(page.locator('.work .wrow', { hasText: 'Third' })), fourth = await rectOf(page.locator('.work .wrow', { hasText: 'Fourth' }));
  f = await film('.work .wrow-t', 'Fourth');
  assert.ok(f.some((x) => x.work), 'from task to task the ground travels in the list');
  void third; void fourth;
  still(f, 'from task to task');
  f = await film('.side .prow', 'Echo');
  assert.equal(await page.locator('.task-panel').count(), 0, 'back in the chat');
  still(f, 'coming back');
  assert.ok(f.every((x) => Math.abs(x.shift) < 0.01), 'coming back: nothing slides');
  assert.deepEqual([...new Set(f.flatMap((x) => x.plays))], [], 'coming back: nothing in the chat comes in again');

  // 4. A task gets ready: it travels, and the others make room.
  const nudge = () => api('POST', `/api/projects/${ids.Alpha}/seen`);
  const before = await page.locator('.work .wrow').evaluateAll((els) => Object.fromEntries(els.map((r) => [r.dataset.task, r.getBoundingClientRect().top])));
  await page.mouse.move(700, 300);
  const filming = page.evaluate(() => window.film(() => {}, 2500));
  await page.waitForTimeout(150);
  status.t2 = 'ready';
  await nudge();
  f = await filming;
  const end = f[f.length - 1].rows;
  assert.ok(end.t2 < before.t2 - 20, 'it is in the section above now');
  const way = f.map((x) => x.rows.t2).filter((y) => y !== undefined);
  assert.ok(way.some((y) => y < before.t2 - 4 && y > end.t2 + 4), 'it is seen on the way');
  for (let i = 1; i < way.length; i++) assert.ok(way[i] <= way[i - 1] + 0.6, 'and never goes back: ' + way.map((y) => Math.round(y)).join(' '));
  near(way[way.length - 1], end.t2, 'it ends in its place');

  // 5. Resolved: it fades where it was and leaves nothing.
  status.t4 = 'done';
  await nudge();
  await page.locator('.work .wrow[data-task=t4]').waitFor({ state: 'detached' });
  await calm(page);
  assert.equal(await page.locator('.row-gone').count(), 0, 'nothing is left of it');

  // 6. Reduced motion.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  f = await film('.side .prow', hi, 500);
  assert.ok(f.every((x) => !x.side && Math.abs(x.shift) < 0.01), 'reduced motion: nothing travels');
  assert.deepEqual(errors, []);
  console.log('places-e2e passed');
} finally {
  await browser.close();
  server.kill();
}
