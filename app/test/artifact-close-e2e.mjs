// Closing an artifact really closes it (owner, 2026-12-29), on the fake engine in WebKit, the engine the Mac app uses.
// For a page, a document, a picture, a PDF and an App: Close and Esc from full screen leave nothing on the right and the
// Work column as it was; Dock to right and Full screen keep the same page running, at its place, with what was typed in
// it. Then: what was docked comes back as it was after another one closes over it, and switching chats keeps that.
// Run: npm run build && node test/artifact-close-e2e.mjs   (or make artifact-close-e2e; BROWSER=chrome for Chrome, SHOTS=<dir>)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-artclose-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const repo = (n) => {
  const dir = path.join(root, n); fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  return dir;
};
const port = testPort(7800, 400);
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env: { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body && JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw new Error(`${p}: ${j.error}`); return j;
};
const kind = process.env.BROWSER === 'chrome' ? 'chromium' : 'webkit';
const browser = await pw[kind].launch(kind === 'chromium' ? { channel: 'chrome' } : {});
try {
  const page = await (await browser.newContext({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 2 })).newPage();
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  const harbour = await api('POST', '/api/projects', { name: 'Harbour', folders: [repo('harbour')] });
  await api('POST', '/api/projects', { name: 'Lagoon', folders: [repo('lagoon')] });
  const asks = [['Page', 'make an artifact called "Page"'], ['Doc', 'make a Markdown doc called "Doc"'], ['Photo', 'make a picture called "Photo"'], ['Report', 'make a PDF called "Report"'], ['Tracker', 'make an artifact called "Tracker" as an App with 🏄']];
  for (const [title, text] of asks) {
    await api('POST', `/api/projects/${harbour.id}/messages`, { text });
    for (const end = Date.now() + 20_000; ; await new Promise((r) => setTimeout(r, 150))) {
      const s = await api('GET', '/api/state');
      if (s.messages.some((m) => m.role === 'artifact' && m.text === title) && !s.projects.find((p) => p.id === harbour.id).leadBusy) break;
      if (Date.now() > end) throw new Error('never made ' + title);
    }
  }
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const crew = (n) => page.locator('.side .prow', { hasText: n }).first().click();
  await crew('Harbour');
  await page.getByRole('heading', { name: 'Harbour', level: 1 }).waitFor();

  const aw = (title, mode = '') => page.locator(`.aw${mode && '.aw-' + mode}[aria-label="${title}"]`);
  const card = (title) => page.locator('.artifact-card', { hasText: title }).first();
  // A press by script: the chat holds itself at its end, so a card further up can't be scrolled to.
  const press = async (title) => { await card(title).evaluate((el) => el.click()); await aw(title, 'full').waitFor(); await calm(page); };
  const dock = async (title) => { await aw(title, 'full').getByRole('button', { name: 'Dock to right' }).click(); await aw(title, 'split').waitFor(); await calm(page); };
  // What the window looks like apart from the artifact: the chat's and the column's boxes.
  const layout = () => page.evaluate(() => ['.main', '#side-panel .panel-in'].map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && [r.x, r.y, r.width, r.height].map(Math.round).join(' '); }).join(' | '));
  const gone = async (what) => { await page.locator('.aw').waitFor({ state: 'detached' }); await calm(page); assert.equal(await page.locator('.aw-gutter').count(), 0, what + ': no panel left'); assert.equal(await layout(), rest, what + ': the chat and the column are as they were'); };

  await page.locator('#side-panel .panel-in').waitFor(); await calm(page);
  const rest = await layout();

  // Each kind's own scrolling part, and its place in it.
  const scroller = { Doc: '.aw-scroll', Photo: '.aw-scroll', Report: '.pdf-scroll' };
  const ready = { Page: null, Tracker: null, Doc: '.md-doc h1', Photo: 'img', Report: '.pdf-pg canvas' };
  for (const [title] of asks) {
    for (const how of ['Close', 'Esc']) {
      await press(title);
      if (how === 'Esc') await page.keyboard.press('Escape');
      else await aw(title).getByRole('button', { name: 'Close' }).click();
      await gone(`${title}, ${how} from full screen`);
    }

    // Docking and going back keep the very same page or document: marked, scrolled and typed in, it stays so.
    await press(title);
    const web = title === 'Page' || title === 'Tracker';
    let place, mark;
    if (web) {
      const f = page.frameLocator(`.aw[aria-label="${title}"] iframe`);
      await f.locator('#save').click();
      await f.locator('body').evaluate(() => { window.__same = 1; document.querySelector('main').style.paddingBottom = '2000px'; scrollTo(0, 240); });
      mark = async () => assert.deepEqual(await f.locator('body').evaluate(() => [window.__same, document.getElementById('saved').textContent, scrollY]), [1, 'Saved just now', 240], `${title} kept running, at its place`);
    } else {
      await aw(title).locator(ready[title]).first().waitFor();
      place = aw(title).locator(scroller[title]);
      await place.evaluate((el) => { el.__same = 1; el.scrollTop = 150; });
      await calm(page);
      const at = await place.evaluate((el) => el.scrollTop);
      assert.ok(at > 0, title + ' scrolls');
      mark = async () => {
        const now = await place.evaluate((el) => ({ same: el.__same, y: el.scrollTop, h: el.scrollHeight }));
        // A PDF is drawn to the panel's width, so its place is kept as a share of its height.
        assert.ok(now.same === 1 && now.y > 0 && (title === 'Report' || Math.abs(now.y - at) <= 1), `${title} kept, at its place: ${at} → ${JSON.stringify(now)}`);
      };
    }
    await dock(title); await mark();
    await aw(title).getByRole('button', { name: 'Full screen' }).click(); await aw(title, 'full').waitFor(); await calm(page); await mark();
    await dock(title); await mark();
    // Closing it there closes it too, and so does closing after going back to full screen.
    if (title === 'Page') {
      await aw(title).getByRole('button', { name: 'Full screen' }).click(); await aw(title, 'full').waitFor();
      await page.keyboard.press('Escape');
    } else await aw(title).getByRole('button', { name: 'Close' }).click();
    await gone(`${title}, closed after docking`);
    console.log('ok ', title);
  }

  // Esc inside the page itself is the same Esc.
  await press('Page');
  await page.frameLocator('.aw iframe').locator('h1').click();
  await page.keyboard.press('Escape');
  await gone('Esc from inside the page');

  // Another one docked before comes back as it was: the same page, not a new one.
  await press('Page'); await dock('Page');
  await page.frameLocator('.aw iframe').locator('body').evaluate(() => (window.__same = 2));
  const docked = await aw('Page').boundingBox();
  await press('Doc');
  assert.equal(await page.locator('.aw').count(), 2, 'the docked one waits under it');
  await page.keyboard.press('Escape');
  await aw('Doc').waitFor({ state: 'detached' });
  assert.deepEqual(await aw('Page', 'split').boundingBox(), docked);
  assert.equal(await page.frameLocator('.aw iframe').locator('body').evaluate(() => window.__same), 2, 'the docked page never reloaded');

  // Another chat has its own column, not a gap where Harbour's artifact would be; Harbour still has it docked.
  await crew('Lagoon');
  await page.getByRole('heading', { name: 'Lagoon', level: 1 }).waitFor(); await calm(page);
  assert.equal(await page.locator('.aw').count(), 0);
  assert.equal(await layout(), rest, 'the other chat keeps its own column');
  await crew('Harbour');
  await aw('Page', 'split').waitFor(); await calm(page);
  // Docking a second one takes the first one's place: one thing on the right.
  await press('Photo'); await dock('Photo');
  assert.equal(await page.locator('.aw').count(), 1);
  await aw('Photo').getByRole('button', { name: 'Close' }).click();
  await gone('the one docked last');
  // Full screen in one chat, away and back, then closed.
  await press('Tracker'); await crew('Lagoon'); await page.locator('.aw').waitFor({ state: 'detached' });
  await crew('Harbour'); await aw('Tracker', 'full').waitFor(); await page.keyboard.press('Escape');
  await gone('closed after switching chats');

  // The pair of buttons: the same height, line and icon size, each icon in the middle of its own box.
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await press('Page');
    const seen = await page.locator('.aw .aw-head button').evaluateAll((bs) => bs.map((b) => { const r = b.getBoundingClientRect(), i = b.querySelector('svg').getBoundingClientRect(); return { h: r.height, mid: r.y + r.height / 2, dy: i.y + i.height / 2 - r.y - r.height / 2, sw: b.querySelector('svg').getAttribute('stroke-width') }; }));
    for (const s of seen) assert.ok(s.h === 36 && s.mid === seen[0].mid && Math.abs(s.dy) < 0.01 && s.sw === seen[0].sw, JSON.stringify(seen));
    await page.screenshot({ path: path.join(shots, `full-${scheme}.png`) });
    await dock('Page');
    await page.screenshot({ path: path.join(shots, `docked-${scheme}.png`) });
    await aw('Page').getByRole('button', { name: 'Close' }).click(); await gone('shots');
    await page.screenshot({ path: path.join(shots, `closed-${scheme}.png`) });
  }
  assert.deepEqual(errors, []);
  console.log('artifact close e2e passed; screenshots in', shots);
} finally {
  await browser.close();
  server.kill();
}
