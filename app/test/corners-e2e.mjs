// Corners and the closed sidebar (owner, 2026-12-22: "the + button right padding and the left caret left padding is not
// equal to the top padding… make sure it's aligned"), on the fake engine:
//   - on every screen, a round button in a corner of its pane, dialog or menu sits as far from the side as from the top
//     (or the bottom);
//   - nothing you can press shows a square ground: hovered, every row and button is round or cut round by its box;
//   - ⌘\ or the button beside the window buttons closes the sidebar completely, the page takes the full width, headers
//     keep clear of the button, and a dot on it says when something needs you.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Screenshots go to $SHOTS. REPORT=1 only
// lists the corners. DIST=path runs another build.
// Run: npm run build && node test/corners-e2e.mjs   (or make corners-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { routeScene } from './scene-route.mjs';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const REPORT = !!process.env.REPORT;
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-corners-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'repo'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = testPort(8900, 300);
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
const until = async (fn, what, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await wait(100); }
  assert.fail('timed out: ' + what);
};
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const near = (a, b, what, by = 0.5) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} vs ${b}`);

/** Every round button in a corner of its pane, with its gap to the side and to the top or bottom, inside the border. */
const corners = (page) => page.evaluate(() => {
  const PANES = '.side, .main, .g-panel, .panel-in, .aw, .dialog, .mcp-sheet, .fv-sheet, .lightbox, .pal, .menu, .pop, .plus-pop, .ctx-menu, .composer, .ra-pop, .art-card, .artifact-card, .job-row';
  const out = [];
  const top = (el) => { const r = el.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && (el.contains(at) || at.contains(el)); };
  const best = new Map();
  for (const el of document.querySelectorAll('button, [role=button]')) {
    const r = el.getBoundingClientRect(); const c = getComputedStyle(el);
    // Work and Details are words in a line of text, never a ground.
    if (el.matches('.panel-tabs button') || r.width < 20 || r.height < 20 || r.height > 48 || c.visibility === 'hidden' || +c.opacity === 0 || !top(el)) continue;
    const rad = c.borderTopLeftRadius.endsWith('%') ? (parseFloat(c.borderTopLeftRadius) / 100) * r.height : parseFloat(c.borderTopLeftRadius);
    if (rad < r.height / 2 - 1) continue;
    const pane = el.parentElement?.closest(PANES);
    if (!pane) continue;
    const p = pane.getBoundingClientRect(); const pc = getComputedStyle(pane);
    const gap = { l: r.left - p.left - parseFloat(pc.borderLeftWidth), r: p.right - parseFloat(pc.borderRightWidth) - r.right, t: r.top - p.top - parseFloat(pc.borderTopWidth), b: p.bottom - parseFloat(pc.borderBottomWidth) - r.bottom };
    for (const [v, h] of [['t', 'l'], ['t', 'r'], ['b', 'l'], ['b', 'r']]) {
      if (gap[v] > 26 || gap[h] > 26 || gap[v] < -1 || gap[h] < -1) continue;
      const key = [...document.querySelectorAll(PANES)].indexOf(pane) + v + h;
      const row = { pane: pane.className.toString().split(' ').slice(0, 3).join('.'), corner: { t: 'top', b: 'bottom' }[v] + ' ' + { l: 'left', r: 'right' }[h], what: (el.getAttribute('aria-label') || el.textContent || el.className).trim().slice(0, 34), side: +gap[h].toFixed(2), edge: +gap[v].toFixed(2) };
      if (!best.has(key) || best.get(key).side > row.side) best.set(key, row);
    }
  }
  return [...best.values()];
});

/** What you can press whose hovered ground has a square corner that no round box around it cuts off. */
const squares = async (page) => {
  const found = [];
  const els = await page.locator('button:visible, [role=button]:visible, [role=menuitem]:visible, summary:visible').elementHandles();
  const done = new Set();
  for (const el of els.slice(0, 160)) {
    const kind = await el.evaluate((e) => { const r = e.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.width > 4 && at && e.contains(at) && !e.disabled ? e.tagName + '.' + e.className : ''; }).catch(() => '');
    if (!kind || done.has(kind)) continue;
    done.add(kind);
    await el.hover({ timeout: 500, force: true }).catch(() => undefined);
    await wait(180);
    const bad = await el.evaluate((e) => {
      const c = getComputedStyle(e); const r = e.getBoundingClientRect();
      const m = c.backgroundColor.match(/[\d.]+/g) || []; const clear = c.backgroundColor === 'transparent' || (m.length === 4 && +m[3] < 0.02) || /\/ 0\)$/.test(c.backgroundColor);
      if (clear) return null;
      const rads = [c.borderTopLeftRadius, c.borderTopRightRadius, c.borderBottomRightRadius, c.borderBottomLeftRadius].map(parseFloat);
      const pts = [[r.left, r.top], [r.right, r.top], [r.right, r.bottom], [r.left, r.bottom]];
      const sq = pts.filter((pt, i) => rads[i] < 4 && (() => {
        // Cut round by a box around it, or in the middle of a list whose own box is round.
        for (let b = e.parentElement; b && b !== document.body; b = b.parentElement) {
          const bc = getComputedStyle(b); const br = b.getBoundingClientRect();
          if (bc.overflowX === 'visible' && bc.overflowY === 'visible') continue;
          if (parseFloat(bc.borderTopLeftRadius) >= 4) return false;
          if (Math.abs(pt[0] - br.left) < 1.5 && Math.abs(pt[0] - br.right) < 1.5) return false;
        }
        return true;
      })()).length;
      return sq ? { what: (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 40), cls: String(e.className).slice(0, 50), bg: c.backgroundColor } : null;
    }).catch(() => null);
    if (bad) found.push(bad);
  }
  await page.mouse.move(700, 4);
  return found;
};

const report = {};
try {
  await api('POST', '/api/projects', { name: 'Movie' });
  const dev = await api('POST', '/api/projects', { name: 'Surfers', folders: [dir] });
  const gus = await api('POST', '/api/projects', { name: 'Gus' });
  await api('POST', '/api/groups', { name: 'Launch', members: [gus.id] });
  const page = await (await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2, colorScheme: 'dark' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  // The fake engine opens no pull requests, so the finished job gets one, and one more job that needs you on request.
  let asks = false;
  await routeScene(page, (s) => {
    const t = s.tasks.find((x) => x.projectId === dev.id && x.status === 'ready');
    if (!t) return;
    s.prs = [{ id: 'pr1', projectId: dev.id, taskId: t.id, folderName: 'repo', host: 'github', number: 12, url: 'https://github.com/me/repo/pull/12', title: 'Even corners', state: 'open', checks: 'pass', branch: 'fix/corners', base: 'main', mergeable: 'clean', updatedAt: t.createdAt }];
    if (asks) s.tasks = [...s.tasks, { ...t, id: 'x-need', title: 'Pick a colour', status: 'needs', artifacts: undefined }];
  });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const wrong = [];
  const look = async (name, { hover = true } = {}) => {
    await wait(450); await calm(page);
    const rows = await corners(page);
    report[name] = rows;
    await page.screenshot({ path: path.join(shots, name.replace(/[^\w]+/g, '-') + '.png') });
    for (const r of rows) {
      const ok = Math.abs(r.side - r.edge) <= 0.5;
      if (REPORT || !ok) console.log(`${ok ? '✓' : '✗'} ${name}: ${r.pane}, ${r.corner}, "${r.what}" side ${r.side} ${r.corner.split(' ')[0]} ${r.edge}`);
      if (!ok) wrong.push(`${name}: ${r.pane}, ${r.corner}, "${r.what}": side ${r.side}, ${r.corner.split(' ')[0]} ${r.edge}`);
    }
    if (!hover) return;
    for (const s of await squares(page)) { console.log(`✗ ${name}: square ground on "${s.what}" (${s.cls})`); wrong.push(`${name}: square ground on "${s.what}" (${s.cls})`); }
  };
  const esc = async (n = 1) => { for (let i = 0; i < n; i++) { await page.keyboard.press('Escape'); await wait(220); } };
  const box = async (sel) => (await calm(page), page.locator(sel).first()).evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; });

  // ---- Projects: the chat, a job, its artifact, the side panel. ----
  await page.locator('.pgroup[data-project] > .prow', { hasText: 'Surfers' }).click();
  const msg = page.getByRole('textbox', { name: 'Message Surfers' });
  await msg.fill('build an artifact in a task'); await msg.press('Enter');
  await until(async () => (await api('GET', '/api/state')).tasks.some((t) => t.projectId === dev.id && t.status === 'ready'), 'the job finished');
  await wait(600);
  await look('project chat');
  await page.locator('.head-pill').click();
  await page.locator('#side-panel [data-ps-more="memory"]').waitFor(); await wait(400);
  await look('Details');
  await page.locator('#side-panel [data-ps-more="more"]').click();
  await look('More settings');
  await page.locator('#side-panel .ps-back').click();
  await page.locator('#side-panel [data-ps-more="memory"]').click();
  await look('side panel, Memory');
  await page.getByRole('button', { name: 'Close panel' }).click(); await wait(400);
  await page.locator('.wrow-t').first().click();
  await page.locator('.task-panel').waitFor();
  await look('open job');
  await page.locator('.task-panel .artifact-card').first().click();
  await page.locator('.aw.aw-full').waitFor();
  await look('artifact, full screen');
  await page.getByRole('button', { name: 'Dock to right' }).click(); await page.locator('.aw.aw-split').waitFor();
  await look('artifact beside the job');
  await page.locator('.aw').getByRole('button', { name: 'Picture in picture' }).click(); await page.locator('.aw.aw-pip').waitFor();
  await look('artifact, picture in picture');
  await page.locator('.aw').getByRole('button', { name: 'Close', exact: true }).click(); await wait(300);
  const changes = page.locator('.task-panel [data-changes]');
  {
    await changes.first().click(); await page.locator('.prw').waitFor();
    await look('changes beside the job');
    const full = async () => { await page.locator('.prw .prw-acts').getByRole('button', { name: 'More' }).click(); await page.getByRole('menuitem', { name: 'Full screen' }).click(); await page.locator('.prw.aw-full').waitFor(); };
    await full();
    await look('changes, full screen');
    await page.locator('.prw').getByRole('button', { name: 'Exit full screen' }).click(); await page.locator('.prw.aw-split').waitFor();
    await page.locator('.prw').getByRole('button', { name: 'Back to Work' }).click(); await wait(300);
  }
  await page.locator('.task-panel').getByRole('button', { name: 'More', exact: true }).waitFor();
  // Memory and the large computer take the chat's place, with Back on the left.
  const palette = async (word) => { await page.keyboard.press(MOD + '+k'); await page.locator('.pal').waitFor(); await page.keyboard.type(word); await wait(250); await page.keyboard.press('Enter'); await wait(400); };
  await palette('Memory'); await page.locator('.main .task-back').waitFor();
  await look('Memory');
  await page.locator('.main .task-back').click(); await wait(300);
  // ---- Crews: a chat, a group, its thread and details. ----
  await page.locator('.prow', { hasText: 'Movie' }).first().click();
  await look('crew chat');
  await page.locator('[data-group="Launch"]').first().click();
  const gbox = page.getByRole('textbox', { name: /Message Launch/ });
  await gbox.fill('@Gus make an artifact'); await gbox.press('Enter');
  await page.locator('.g-replies').first().waitFor({ timeout: 30000 });
  await look('group');
  await page.locator('.head-pill').first().click(); await wait(500);
  await look('group details');
  await page.locator('.head-pill').first().click(); await wait(400);
  await page.locator('.g-replies').first().click(); await page.locator('.g-panel').waitFor();
  await page.locator('.g-panel .artifact-card').first().waitFor({ timeout: 30000 });
  await look('group thread');
  await page.locator('.g-panel .artifact-card').first().click(); await page.getByRole('button', { name: 'Dock to right' }).click(); await page.locator('.aw.aw-split').waitFor();
  await look('group thread with an artifact');
  await page.locator('.aw').getByRole('button', { name: 'Close', exact: true }).click(); await wait(300);
  await page.locator('.g-panel').getByRole('button', { name: 'Close thread' }).click(); await wait(300);
  // ---- Dialogs. ----
  await page.locator('.side-foot').getByRole('button', { name: 'New', exact: true }).click(); await page.locator('.ctx-menu').waitFor();
  await look('New menu');
  await page.getByRole('menuitem', { name: /New crew member/ }).click();
  await look('New crew member'); await esc(2);
  await page.keyboard.press('Shift+' + MOD + '+n'); await look('New group'); await esc(2);
  await page.keyboard.press(MOD + '+k'); await page.locator('.pal').waitFor(); await look('search'); await esc();
  await page.locator('.side-foot [data-open-settings]').click(); await page.locator('.set-nav').waitFor();
  const names = await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button').allInnerTexts();
  for (const n of names) {
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: n.trim(), exact: true }).click();
    await look('Settings, ' + n.trim());
  }
  await esc(2);

  if (process.env.JSON) fs.writeFileSync(process.env.JSON, JSON.stringify(report, null, 1));
  if (!REPORT) {
    assert.deepEqual(wrong, [], 'every corner button is even, and nothing pressed is square');

    // ---- The sidebar closes completely. ----
    await page.mouse.move(700, 500); await wait(300);
    const toggle = page.locator('.side-toggle');
    // The top row holds one button: the traffic lights end at 80, and it starts 8px after them. Search and New are at the foot.
    const tb = await box('.side-toggle');
    near(tb.l, 88, 'the button starts 8px after the traffic lights'); near(tb.cy, 26, 'on the top line'); near(tb.h, 36, '36px tall');
    assert.equal(await page.locator('.side-bar button').count(), 0, 'and nothing else is in the row');
    const sb = await box('.side-foot [aria-label="Search"]'), nb = await box('.side-foot [aria-label="New"]');
    near(nb.l - sb.r, 8, 'Search and New sit 8px apart'); near((await box('.side')).r - nb.r, 12, 'New ends 12px from the edge (Classic; 8px in Compact)');
    near((await box('.app')).b - nb.b, 12, 'and 12px from the bottom');
    assert.match(await toggle.getAttribute('aria-label'), /^Close sidebar/);
    const gone = async (what) => {
      assert.equal(await page.locator('.side').evaluate((el) => getComputedStyle(el).display), 'none', `${what}: the sidebar is gone`);
      const t = await box('.side-toggle'); near(t.l, 88, `${what}: the button stays where it was`); near(t.t, 8, `${what}: at the same height`);
    };
    const clear = async (sel, what) => near((await box(sel)).l, 132, `${what} starts 8px after the button`);
    const crumb = async () => (await box('.main:not(.g-main-away), .g-panel.g-promoted')).l;
    // By the button, on a chat: the page takes the full width, and the pill sits in its middle.
    await page.locator('.pgroup[data-project] > .prow', { hasText: 'Surfers' }).click(); await wait(300);
    await toggle.click(); await page.mouse.move(700, 500); await wait(400);
    await gone('chat'); near(await crumb(), 0, 'the chat starts at the window\'s edge');
    near((await box('.main .head-pill')).cx, (1360 - 352) / 2, 'the name sits in the middle of the chat', 1);
    assert.match(await toggle.getAttribute('aria-label'), /^Open sidebar/);
    await look('closed, chat', { hover: false });
    // Something needs you: the button says so, and it is the yellow mark, inside the button's corner.
    assert.equal(await page.locator('.side-toggle .side-need').count(), 0, 'no dot while nothing waits');
    asks = true; await api('POST', '/api/projects', { name: 'Nudge' });
    await page.locator('.side-toggle .side-need').waitFor({ timeout: 8000 });
    assert.match(await toggle.getAttribute('aria-label'), /1 needs you/);
    await look('closed, needs you', { hover: false });
    // The other headers on the left keep clear of it.
    await page.locator('.wrow.ready .wrow-t').first().click(); await page.locator('.task-panel').waitFor(); await wait(400);
    await gone('job'); await clear('.task-panel .g-back', 'Back in a job'); await look('closed, job', { hover: false });
    await page.locator('.task-panel .artifact-card').first().click(); await page.locator('.aw.aw-full').waitFor(); await wait(400);
    near((await box('.aw.aw-full')).l, 0, 'a full screen artifact starts at the window\'s edge'); await clear('.aw-full .aw-head > *', 'an artifact\'s name');
    await look('closed, artifact', { hover: false });
    // The button works over a full screen artifact too.
    await toggle.click(); await wait(300); near((await box('.aw.aw-full')).l, 304, 'opening the sidebar moves the artifact over'); await toggle.click(); await wait(300);
    await page.locator('.aw').getByRole('button', { name: 'Close', exact: true }).click(); await wait(300);
    await page.locator('.task-panel [data-changes]').click(); await page.locator('.prw').waitFor();
    await page.locator('.prw .prw-acts').getByRole('button', { name: 'More' }).click(); await page.getByRole('menuitem', { name: 'Full screen' }).click(); await page.locator('.prw.aw-full').waitFor(); await wait(300);
    await clear('.prw-top > *', 'the way out of full screen'); await look('closed, changes', { hover: false });
    await page.locator('.prw').getByRole('button', { name: 'Exit full screen' }).click(); await page.locator('.prw').getByRole('button', { name: 'Back to Work' }).click(); await wait(300);
    await palette('Memory'); await page.locator('.main .task-back').waitFor(); await wait(300);
    await clear('.main .task-back', 'Back in Memory'); await page.locator('.main .task-back').click();
    await palette('Launch'); await page.getByRole('textbox', { name: /Message Launch/ }).waitFor(); await wait(300);
    await page.locator('.g-replies').first().click(); await page.locator('.g-panel .artifact-card').first().click();
    await page.getByRole('button', { name: 'Dock to right' }).click(); await page.locator('.aw.aw-split').waitFor(); await wait(400);
    await clear('.g-panel .g-back', 'Back in a thread'); await look('closed, thread', { hover: false });
    await page.locator('.aw').getByRole('button', { name: 'Close', exact: true }).click(); await wait(300);
    // It stays closed across a restart, opens by ⌘\, and closes by dragging its edge in.
    await page.reload(); await page.locator('.side-toggle').waitFor(); await wait(500); await gone('after a restart');
    await page.keyboard.press(MOD + '+\\'); await wait(300);
    near((await box('.side')).w, 304, 'open again, at its width');
    await page.mouse.move(304, 400); await page.mouse.down(); await page.mouse.move(250, 400, { steps: 4 });
    near((await box('.side')).w, 272, 'it never gets narrower than its smallest width');
    await page.mouse.move(120, 400, { steps: 6 }); await wait(100); await gone('dragged in');
    await page.mouse.move(340, 400, { steps: 6 }); await wait(100); near((await box('.side')).w, 340, 'and back out in the same drag');
    await page.mouse.move(100, 400, { steps: 6 }); await page.mouse.up(); await wait(200); await gone('let go');
    await toggle.click(); await wait(300); near((await box('.side')).w, 304, 'and the button brings it back');
    assert.deepEqual(wrong, [], 'corners with the sidebar closed');
    // With another app in front, animations stop. A job opened then still ends up in its place, not at the slide's start.
    await page.locator('.pgroup[data-project] > .prow', { hasText: 'Surfers' }).click(); await wait(300);
    await page.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('anim-paused')), true, 'animations stop in the background');
    await page.locator('.wrow').first().evaluate((e) => e.click()); await page.locator('.task-panel').waitFor(); await wait(500);
    near((await box('.task-panel .g-back')).l - 304, 8, 'Back is in its corner with the window in the background');
    assert.equal(await page.locator('.task-panel').evaluate((e) => getComputedStyle(e).opacity), '1', 'and the job is fully drawn');
    assert.deepEqual(errors, [], 'no page errors');
    console.log('corners-e2e: ok, shots in ' + shots);
  }
} finally {
  await browser.close();
  server.kill();
}
