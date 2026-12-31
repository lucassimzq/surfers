// What an agent is doing is a small shape in its own cat's fur beside the words (owner's pick 2026-12-31, "Their coat"),
// on the fake engine in WebKit, every frame: a lead turn and a task's. The mark sits dead centre in the round end of the
// pill and never moves, its shape is the one its words ask for, it flows from one to the next with no jump, stays at
// least 0.9s in each, wears the project's own cat, and stands still with reduced motion.
// Run: npm run build && node test/work-mark-e2e.mjs   (or make work-mark-e2e; BROWSER=chrome for Chrome, SHOTS=<dir> saves pictures)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-mark-'));
const dir = path.join(root, 'harbour'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = testPort(9400, 200);
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env: { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_FAKE_NOTE_MS: '1300', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body && JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw new Error(`${p}: ${j.error}`); return j;
};
const kind = process.env.BROWSER === 'chrome' ? 'chromium' : 'webkit';
const browser = await pw[kind].launch(kind === 'chromium' ? { channel: 'chrome' } : {});
let n = 0;
const ok = (s) => console.log(`${++n}. ${s}`);
/** Every frame of the marks on screen, from now until cut(). */
const film = (page) => page.evaluate(() => {
  window.__film = [];
  const go = () => {
    const el = [...document.querySelectorAll('.work-pill .work-mark')].at(-1);
    if (el) {
      const pill = el.closest('.work-pill');
      const a = pill.getBoundingClientRect();
      const d = el.querySelector('.wm-coat').getAttribute('d') || '';
      window.__film.push({ t: performance.now(), job: el.dataset.job, words: pill.querySelector('.shimmer-text').textContent, still: el.hasAttribute('data-rest'),
        // From the layout, so the little rocking and the pill's own way in don't count.
        x: el.parentElement === pill ? getComputedStyle(pill).paddingLeft : '', w: getComputedStyle(el).width, h: a.height, text: pill.querySelector('.wp-words').offsetLeft, top: pill.offsetHeight / 2, d });
    }
    window.__filming = requestAnimationFrame(go);
  };
  window.__filming = requestAnimationFrame(go);
});
const cut = (page) => page.evaluate(() => (cancelAnimationFrame(window.__filming), window.__film));
const points = (d) => (d.match(/-?[\d.]+/g) || []).map(Number);
const check = (frames, where) => {
  assert.ok(frames.length > 60, `${where}: the mark is there (${frames.length} frames)`);
  const jobs = [];
  for (const f of frames) if (jobs.at(-1)?.job !== f.job) jobs.push({ job: f.job, t: f.t, words: f.words });
  for (const f of frames) {
    assert.equal(f.x, '10px', where); assert.equal(f.w, '20px', where); assert.equal(f.text, 37, `${where}: the words start where they did`);
  }
  jobs.slice(1).forEach((j, i) => i && assert.ok(j.t - jobs[i].t > 850, `${where}: ${jobs[i].job} stayed ${Math.round(j.t - jobs[i].t)} ms`));
  let far = 0;
  frames.slice(1).forEach((f, i) => {
    const a = points(frames[i].d); const b = points(f.d);
    if (f.t - frames[i].t > 40 || a.length !== b.length) return; // a frame was dropped
    far = Math.max(far, ...b.map((v, k) => Math.abs(v - a[k])));
  });
  assert.ok(far < 3.6, `${where}: no jump between two frames (${far.toFixed(2)} of 24)`);
  return { jobs: jobs.map((j) => j.job), far };
};
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2, reducedMotion: 'no-preference', colorScheme: process.env.LIGHT ? 'light' : 'dark' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  await api('POST', '/api/projects', { name: 'Harbour', folders: [dir], avatar: 'calico' });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.locator('.side .prow', { hasText: 'Harbour' }).first().click();
  const box = page.getByRole('textbox', { name: 'Message Harbour' });
  await box.waitFor();

  await film(page);
  await box.fill('show me progress notes'); await box.press('Enter');
  await page.locator('.work-mark[data-job="think"][data-rest]').first().waitFor();
  assert.equal(await page.locator('.work-mark').last().evaluate((e) => getComputedStyle(e.querySelector('.wm-coat')).fill), 'rgb(255, 251, 244)', 'in the calico’s own white');
  assert.equal(await page.locator('.work-mark').last().evaluate((e) => getComputedStyle(e).animationName), 'wm-rock', 'it rocks a little');
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'mark-lead.png') });
  await page.waitForFunction(() => document.querySelector('.reply[data-msg]') && !document.querySelector('.work-pill'), null, { timeout: 30_000 });
  const lead = check(await cut(page), 'a lead turn');
  if (process.env.TRACE) console.log(lead);
  assert.equal(lead.jobs[0], 'think');
  assert.ok(lead.jobs.includes('read') || lead.jobs.includes('make'), `the shape follows the work: ${lead.jobs}`);
  ok('a lead turn: the calico’s head, in the middle of the pill, gone with the reply');

  await box.fill('Fix the pin order with progress notes'); await box.press('Enter');
  await page.locator('#side-panel .wrow-t').first().click();
  await film(page);
  await page.waitForFunction(() => !document.querySelector('.work-pill') && window.__film.length > 60, null, { timeout: 40_000 });
  const frames = await cut(page);
  const task = check(frames, 'a task');
  if (process.env.TRACE) console.log(task, [...new Set(frames.map((f) => f.job + ' · ' + f.words))]);
  assert.ok(frames.some((f) => /^Now/.test(f.words) && f.job === 'make'), 'a note doesn’t hide that it is editing');
  assert.ok(new Set(task.jobs).size > 2, `the shape follows the work: ${task.jobs}`);
  ok(`a task: ${task.jobs.join(', ')}, each flowing into the next`);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const again = page.getByRole('textbox').last();
  await film(page);
  await again.fill('Fix it once more with progress notes'); await again.press('Enter');
  await page.locator('.work-mark').first().waitFor();
  assert.equal(await page.locator('.work-mark').last().evaluate((e) => getComputedStyle(e).animationName), 'none');
  await page.waitForFunction(() => !document.querySelector('.work-pill') && window.__film.length > 20, null, { timeout: 40_000 });
  const calm = await cut(page);
  assert.ok(calm.every((f) => f.still), 'no frame between two shapes');
  ok('with reduced motion it stands still and only swaps');
  assert.deepEqual(errors, []);
  console.log('work mark ok');
} finally {
  await browser.close(); server.kill();
}
