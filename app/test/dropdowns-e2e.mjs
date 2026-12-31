// A press on an open dropdown's own button closes it (owner, 2026-12-22: "now when I keep clicking it, it keeps
// reopening it, which is quite stupid"), on the fake engine. On every screen this presses every button that opens
// something (it says so with aria-haspopup or aria-expanded): the first press opens it, the second closes it and it
// stays closed, the third opens it again, and Esc closes it. The mouse is held down for a moment, as a hand does.
// What floats has the keyboard while it is open (native-feel-e2e.mjs has the rest of how a menu behaves).
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. DIST=path runs another build.
// Run: npm run build && node test/dropdowns-e2e.mjs   (or make dropdowns-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { routeScene } from './scene-route.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-dropdowns-'));
const dir = path.join(root, 'repo'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = testPort(9300, 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', SURFERS_GH: 'off' };
// Set when an agent of the app runs this; the server would quit at once.
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', [path.join(process.env.DIST || 'dist', 'server/main.js')], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  assert.ok(r.ok, `${method} ${p}: ${await r.clone().text()}`);
  return r.json().catch(() => ({}));
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const until = async (fn, what, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await wait(100); }
  assert.fail('timed out: ' + what);
};
// Everything that floats: menus and popovers, wherever they are drawn.
const FLOATS = '.ctx-menu, .menu, .pop, .plus-pop, .prw-pop, .ra-pop, .dock-pop';
try {
  await api('POST', '/api/projects', { name: 'Movie' });
  const dev = await api('POST', '/api/projects', { name: 'Surfers', folders: [dir] });
  const gus = await api('POST', '/api/projects', { name: 'Gus' });
  await api('POST', '/api/groups', { name: 'Launch', members: [gus.id] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  // Several pull requests, so the pull request view has its own switcher; and a reply with a link in it.
  await routeScene(page, (s) => {
    const t = s.tasks.find((x) => x.projectId === dev.id && x.status === 'ready');
    if (!t) return;
    s.prs = Array.from({ length: 7 }, (_, i) => ({ id: 'pr' + i, projectId: dev.id, taskId: t.id, folderName: 'repo', host: 'github', number: 12 + i, url: 'https://github.com/me/repo/pull/' + (12 + i), title: 'Change ' + (i + 1), state: 'open', checks: 'pass', branch: 'fix/' + i, base: 'main', mergeable: 'clean', updatedAt: t.createdAt }));
    s.messages.push({ id: 'x-link', projectId: dev.id, role: 'assistant', text: 'It is on [the site](https://example.com/a).', at: Date.now() - 1000 });
  });
  // Compact: its headings have a + with a menu of their own, which Classic doesn't.
  await page.addInitScript(() => window === top && localStorage.setItem('surfers-side-look', 'compact'));
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);

  const wrong = [];
  const tried = new Map();
  const press = async (b) => { await page.mouse.move(b.x, b.y); await page.mouse.down(); await wait(70); await page.mouse.up(); await wait(280); };
  /** Presses every opener in `scope` whose float isn't checked yet. `only` picks them. */
  const all = async (screen, only = '[aria-haspopup="menu"], [aria-haspopup="dialog"], [aria-haspopup="listbox"], .pill[aria-expanded], .me-btn[aria-expanded], .su-strip', atLeast = 1) => {
    const els = await page.locator(only).elementHandles();
    let n = 0;
    for (const el of els) {
      const b = await el.evaluate((e) => {
        const r = e.getBoundingClientRect(); const x = r.left + Math.min(r.width / 2, 60), y = r.top + r.height / 2;
        const at = document.elementFromPoint(x, y);
        return r.width && !e.disabled && at && (e.contains(at)) ? { x, y, name: (e.getAttribute('aria-label') || e.textContent || e.className).trim().slice(0, 40) } : null;
      }).catch(() => null);
      if (!b) continue;
      const floats = () => page.locator(FLOATS).evaluateAll((l) => l.filter((x) => x.getBoundingClientRect().width && !x.classList.contains('closing') && !x.classList.contains('leaving')).length);
      const said = () => el.getAttribute('aria-expanded').catch(() => null);
      const was = await floats();
      const steps = [];
      for (const want of [true, false, true]) { await press(b); steps.push([(await floats()) > was, await said(), want]); }
      const inside = await page.evaluate((f) => !!document.activeElement?.closest(f), FLOATS + ', .ctx-wrap');
      await page.keyboard.press('Escape'); await wait(280);
      const left = (await floats()) > was;
      // A pill that opens a pane beside the chat has no float; there what it says must turn on and off.
      const pane = steps.every((s) => !s[0]);
      if (!pane && !inside) wrong.push(`${screen}: "${b.name}" opened without taking the keyboard`);
      const bad = steps.some(([up, says, want]) => (!pane && up !== want) || (says !== null || pane ? says !== String(want) : false)) || (!pane && left);
      n++;
      tried.set(`${screen}: ${b.name}`, !bad);
      console.log(`${bad ? '✗' : '✓'} ${screen}: "${b.name}"${bad ? ' ' + JSON.stringify(steps) + (left ? ' and Esc left it open' : '') : ''}`);
      if (bad) { wrong.push(`${screen}: "${b.name}" ${JSON.stringify(steps)}`); await page.keyboard.press('Escape'); await wait(200); }
      if (pane && (await said()) === 'true') await press(b);
    }
    if (n < atLeast) wrong.push(`${screen}: found ${n} openers, expected at least ${atLeast}`);
  };

  // ---- A project's chat, its job, its pull requests, its settings. ----
  await page.locator('.pgroup[data-project] > .prow', { hasText: 'Surfers' }).click();
  const msg = page.getByRole('textbox', { name: 'Message Surfers' });
  await msg.fill('build an artifact in a task'); await msg.press('Enter');
  await until(async () => (await api('GET', '/api/state')).tasks.some((t) => t.projectId === dev.id && t.status === 'ready'), 'the job finished');
  await page.locator('.lnk-btn').first().waitFor(); await wait(500);
  await all('project chat', undefined, 4);
  await page.locator('.head-pill').click(); await page.locator('#side-panel [data-ps-more="more"]').waitFor(); await wait(500);
  await all('Details', '#side-panel [aria-haspopup="menu"], #side-panel [data-model-picker][aria-expanded]', 1);
  await page.locator('#side-panel [data-ps-more="more"]').click(); await wait(400);
  await all('More settings', '#side-panel [aria-haspopup="menu"]', 1);
  await page.getByRole('button', { name: 'Close panel' }).click(); await wait(400);
  await page.locator('.wrow-t').first().click(); await page.locator('.task-panel').waitFor(); await wait(500);
  await all('open job', '.task-panel [aria-haspopup="menu"], .task-panel [aria-haspopup="dialog"], .task-panel .pill[aria-expanded]', 4);
  await page.locator('.task-panel [data-changes]').click(); await page.locator('.prw').waitFor(); await wait(400);
  await all('pull requests', '.prw [aria-haspopup]', 1);
  await page.locator('.prw').getByRole('button', { name: 'Back to Work' }).click(); await wait(300);
  await page.locator('.task-panel .artifact-card').first().click(); await page.locator('.aw.aw-full').waitFor(); await wait(400);
  await all('artifact', '.aw [aria-haspopup]', 1);
  await page.locator('.aw').getByRole('button', { name: 'Close', exact: true }).click(); await wait(300);
  // ---- A group and its thread. ----
  await page.locator('[data-group="Launch"]').first().click();
  const gbox = page.getByRole('textbox', { name: /Message Launch/ });
  await gbox.fill('@Gus make an artifact'); await gbox.press('Enter');
  await page.locator('.g-replies').first().waitFor(); await page.locator('.g-replies').first().click();
  await page.locator('.g-panel .artifact-card').first().waitFor(); await wait(500);
  await all('group thread', '.g-panel [aria-haspopup="menu"], .g-panel .pill[aria-expanded]', 2);
  // The model of a crew member you tag, over the message box.
  await page.locator('.g-panel').getByRole('button', { name: 'Close thread' }).click(); await wait(300);
  // ---- Settings: each AI's More. ----
  await page.locator('.side-foot [data-open-settings]').click(); await page.locator('.set-nav').waitFor(); await wait(400);
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI', exact: true }).click(); await wait(500);
  await all('Settings, AI', '.setwin [aria-haspopup="menu"]', 1);
  await page.keyboard.press('Escape'); await wait(300);

  // Another button's menu still opens in one press while a menu is up, and a right-click moves a row's menu.
  const row = page.locator('.side-scroll .prow').first();
  await row.click({ button: 'right' }); await page.locator('.ctx-menu').waitFor();
  const first = await page.locator('.ctx-menu').boundingBox();
  const rb = await row.boundingBox();
  await page.mouse.click(rb.x + 60, rb.y + 30, { button: 'right' }); await wait(300);
  const second = await page.locator('.ctx-menu').boundingBox();
  assert.ok(second && Math.abs(second.x - first.x) > 5, 'a second right-click on a row opens its menu at the pointer again');
  const plus = await page.locator('.side-foot [aria-label="New"]').boundingBox();
  await press({ x: plus.x + 18, y: plus.y + 18 });
  assert.equal(await page.getByRole('menuitem', { name: /New crew member/ }).count(), 1, 'pressing another menu button opens that one');
  await page.keyboard.press('Escape');

  console.log(`${tried.size} dropdowns pressed`);
  assert.deepEqual(wrong, [], 'every dropdown closes on its own button');
  assert.deepEqual(errors, [], 'no page errors');
  console.log('dropdowns-e2e: ok');
} finally {
  await browser.close();
  server.kill();
}
