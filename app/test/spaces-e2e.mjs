// Crews and Projects (owner's pick 2026-12-20), on the fake engine:
//   - a mini capsule on the sidebar's left edge picks Crews (who you talk to: crew with no repo, and groups) or
//     Projects (crew with a repo): two dots that grow into two round buttons when pointed at (owner's pick
//     2026-12-21), and it marks what waits in the other space;
//   - Projects lists each project as a heading you can fold, with its jobs under it: one line each, status and title,
//     what needs you first, then working, then ready, and the resolved ones behind one "Resolved" line;
//   - there is no row of job tabs any more, in the project's chat or in an open job;
//   - each space remembers what you had open, and the rail follows whatever opens (⌘K, a card in a chat);
//   - ⌘\ folds the list away: a rail with the two buttons and the dock stay, in one centre line, and a press on the
//     rail brings it back;
//   - every measure is taken from the page: faces, status marks, names and titles line up to the pixel, and each
//     icon is centred in its button from its drawn pixels.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/spaces-e2e.mjs   (or make spaces-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { measure, off } from './icon-ink.mjs';
import { routeScene } from './scene-route.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-spaces-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const repo = (name) => {
  const dir = path.join(root, name); fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  return dir;
};
const port = 8200 + Math.floor(Math.random() * 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
// Set when an agent of the app runs this; the server would quit at once.
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  assert.ok(r.ok, `${method} ${p}: ${await r.clone().text()}`);
  return r.json().catch(() => ({}));
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const near = (a, b, what, by = 0.5) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} vs ${b}`);
try {
  // Three crew you chat with, a group, and three projects.
  const movie = await api('POST', '/api/projects', { name: 'Movie' });
  await api('POST', '/api/projects', { name: 'Spending Tracker' });
  const carddy = await api('POST', '/api/projects', { name: 'Carddy' });
  const planner = await api('POST', '/api/projects', { name: 'Planner' });
  await api('POST', '/api/groups', { name: 'Family trip', members: [carddy.id, planner.id] });
  const surfers = await api('POST', '/api/projects', { name: 'Surfers', folders: [repo('surfers')] });
  const midway = await api('POST', '/api/projects', { name: 'Midway', folders: [repo('midway')] });
  const kiosk = await api('POST', '/api/projects', { name: 'Kioskuno', folders: [repo('kioskuno')] });

  const page = await (await browser.newContext({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  // The scene: more jobs than the fake engine makes, in every status, put on top of the real state. `real` is the job
  // the fake engine really ran (it can be opened); the rest only fill the list.
  let real = null;
  const extra = (pid, id, title, status, at) => ({ ...real, id, projectId: pid, title, status, createdAt: at, updatedAt: at, seenAt: at + 1, question: undefined });
  await routeScene(page, (s) => {
    if (!real) return;
    const t0 = real.createdAt;
    s.tasks = [
      ...s.tasks,
      extra(surfers.id, 'x-need', 'Sidebar search', 'needs', t0 - 10),
      extra(surfers.id, 'x-work1', 'Pinned row air', 'working', t0 - 20),
      extra(surfers.id, 'x-work2', 'A job with a very long title that has to be cut off before the edge of the list', 'working', t0 - 30),
      extra(surfers.id, 'x-ready', 'Bump deps', 'ready', t0 - 40),
      ...Array.from({ length: 24 }, (_, i) => extra(surfers.id, 'x-done' + i, 'Resolved job ' + (i + 1), 'done', t0 - 100 - i)),
      extra(midway.id, 'm-work', 'Wallet limits', 'working', t0 - 50),
      extra(midway.id, 'm-ready', 'Lobby reconnect', 'ready', t0 - 60),
      extra(kiosk.id, 'k-need', 'Receipt printer', 'needs', t0 - 70),
    ];
  });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await wait(250);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await wait(150);
  };
  const rail = (s) => page.locator(`.rail-btn[data-space="${s}"]`);
  // Pressing a list's button: the pointer opens the capsule on its way, and leaves again so the capsule closes.
  const away = async () => { await page.mouse.move(700, 500); await wait(450); };
  const go = async (s) => { await rail(s).click(); await away(); };
  const bg = (sel) => page.locator(sel).first().evaluate((el) => getComputedStyle(el).backgroundColor);
  const token = (name) => page.evaluate((n) => { const p = document.createElement('i'); p.style.background = `var(${n})`; document.querySelector('.rail').append(p); const c = getComputedStyle(p).backgroundColor; p.remove(); return c; }, name);
  const box = (sel) => page.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; });
  const boxes = (sel) => page.locator(sel).evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; }));
  const names = (sel) => page.locator(sel).allInnerTexts().then((l) => l.map((x) => x.trim()));
  const title = () => page.locator('.side-title').innerText();
  const noSideways = async (what) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll('.side, .side-col, .side-scroll')].some((e) => e.scrollWidth > e.clientWidth + 1)), false, `nothing runs off sideways (${what})`);

  // ---- Crews: who you talk to. No project, no job rows. ----
  await rail('crews').waitFor();
  await go('crews');
  await page.locator('.side .prow', { hasText: 'Movie' }).first().click();
  assert.equal(await title(), 'Crews');
  assert.equal(await rail('crews').getAttribute('aria-pressed'), 'true');
  assert.equal(await rail('projects').getAttribute('aria-pressed'), 'false');
  assert.deepEqual((await names('.side-scroll .prow-name')).sort(), ['Family trip', 'Movie', 'Spending Tracker']);
  assert.equal(await page.locator('.side .srow').count(), 0, 'no job rows in Crews');
  assert.equal(await page.locator('.job-strip, .job-tab').count(), 0, 'no job tabs');

  // The switch, closed: a 12x30 mini capsule on a 24px edge, centred on the first row's face, with two 4px dots.
  const face = await box('.side-scroll .prow .prow-av');
  const edge = await box('.rail');
  near(edge.w, 24, 'the edge is 24px wide');
  near(edge.l, 0, 'the edge starts at the window edge');
  const cap = await box('.rail-tabs');
  near(cap.l, 6, 'the mini capsule sits 6px in'); near(cap.w, 12, 'mini capsule width'); near(cap.h, 30, 'mini capsule height');
  near(cap.cy, face.cy, 'the mini capsule is centred on the first row\'s face');
  near(face.l - cap.r, 14, 'the faces start 14px after the mini capsule');
  assert.equal(await page.locator('.rail-tabs').evaluate((el) => getComputedStyle(el).borderTopLeftRadius), '999px', 'a capsule, closed and open');
  const dots = await boxes('.rail-btn');
  assert.equal(dots.length, 2);
  for (const d of dots) (near(d.w, 4, 'dot width'), near(d.h, 4, 'dot height'), near(d.cx, cap.cx, 'dots on the capsule\'s centre line'));
  near(dots[0].t - cap.t, 7, 'first dot 7px from the top'); near(cap.b - dots[1].b, 7, 'second dot 7px from the bottom'); near(dots[1].t - dots[0].b, 8, 'dots 8px apart');
  assert.equal(await bg('.rail-btn[data-space="crews"]'), await token('--ink'), 'the list you are in is the dark dot');
  assert.equal(await bg('.rail-btn[data-space="projects"]'), await token('--ink4'), 'the other dot is quiet');
  assert.equal(await page.locator('.rail-btn > svg').first().evaluate((el) => getComputedStyle(el).opacity), '0', 'no icons while it is small');
  await shoot('crews');
  // Pointed at, it grows into a 48x92 capsule with the two 40px buttons, 4px in and 4px apart; the dark dot is now
  // the selected button, level with the first row's face.
  await page.mouse.move(12, cap.cy);
  await wait(500);
  const open = await box('.rail-tabs');
  near(open.l, 6, 'open capsule left'); near(open.w, 48, 'open capsule width'); near(open.h, 92, 'open capsule height'); near(open.t, 50, 'open capsule top');
  const btns = await boxes('.rail-btn');
  for (const b of btns) (near(b.w, 40, 'button width'), near(b.h, 40, 'button height'), near(b.cx, open.cx, 'buttons on the capsule\'s centre line'));
  near(btns[0].t - open.t, 4, 'first button 4px in'); near(open.b - btns[1].b, 4, 'last button 4px in'); near(btns[1].t - btns[0].b, 4, 'buttons 4px apart');
  near(btns[0].t, face.t, 'the first button is level with the first row\'s face');
  assert.equal(await bg('.rail-btn[data-space="crews"]'), await token('--raised'), 'the selected button is filled');
  assert.equal(await page.locator('.rail-tabs').evaluate((el) => getComputedStyle(el).boxShadow !== 'none'), true, 'the open capsule floats');
  // The button's name shows beside it, not over the button under it.
  await page.mouse.move(btns[0].cx, btns[0].cy);
  await page.locator('.tip-bubble.on').waitFor({ timeout: 3000 });
  const tip = await box('.tip-bubble');
  assert.ok(tip.l >= open.r, `the tooltip sits right of the capsule (${tip.l} >= ${open.r})`);
  near(tip.cy, btns[0].cy, 'and level with its button', 1);
  await shoot('switch-open');
  await away();
  near((await box('.rail-tabs')).h, 30, 'and it shrinks back when the pointer leaves');
  // The keyboard opens it too, which is also how its icons are measured (the measuring moves the pointer away).
  await rail('projects').focus();
  await page.keyboard.press('Alt+Shift+Tab');
  await wait(500);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-space')), 'crews', 'Shift+Tab moves from Projects to Crews');
  near((await box('.rail-tabs')).h, 92, 'the keyboard opens the capsule');
  // Measuring moves the pointer away and drops the focus, so the capsule is held open for it.
  await page.locator('.rail-tabs').evaluate((el) => el.setAttribute('data-open', ''));
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await wait(250);
    const allm = await measure(page);
    const icons = allm.filter((m) => m.box.x + m.box.w <= 60 && m.box.y < 150);
    assert.ok(icons.length >= 2, `measured the two open buttons (${icons.length})`);
    assert.deepEqual(icons.filter((m) => off(m)).map((m) => `${m.what} dx ${m.dx?.toFixed(2)} dy ${m.dy?.toFixed(2)}`), [], `the open buttons' icons are centred (${scheme})`);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.locator('.rail-tabs').evaluate((el) => el.removeAttribute('data-open'));
  await page.evaluate(() => document.activeElement?.blur());
  await away();
  near((await box('.rail-tabs')).h, 30, 'and it shrinks back when the keyboard leaves');
  // The list: in the Mac app its name starts 16px after the traffic lights, and the buttons end where the rows do.
  const titleText = await page.locator('.side-title').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(); return { l: b.left, cy: b.top + b.height / 2 }; });
  near(titleText.l, 92, 'the list\'s name starts 16px after the traffic lights');
  near(face.l, 32, 'faces start 8px into the list');
  near(face.t, 54, 'the first face starts 8px under the top band');
  const plus = await box('.side-bar .iconbtn[aria-label="New"]');
  const search = await box('.side-bar .iconbtn[aria-label="Search"]');
  near(plus.cy, 23, 'New sits on the traffic lights\' line');
  near(search.cy, 23, 'Search sits on the traffic lights\' line');
  near(titleText.cy, 23, 'the list\'s name sits on the traffic lights\' line', 1);
  const row0 = await box('.side-scroll .prow');
  near(plus.r, row0.r, 'New ends where the rows end');
  await noSideways('Crews');

  // ---- Projects: a job starts in a project's chat; the fake engine runs it to Ready. ----
  await go('projects');
  assert.equal(await title(), 'Projects');
  assert.equal(await rail('projects').getAttribute('aria-pressed'), 'true');
  near((await box('.rail-tabs')).cy, (await box('.side-scroll .proj-head')).cy, 'in Projects the mini capsule is centred on the first heading');
  assert.equal(await bg('.rail-btn[data-space="projects"]'), await token('--ink'), 'and the lower dot is the dark one');
  assert.deepEqual((await names('.side-scroll .proj-head .prow-name')).sort(), ['Kioskuno', 'Midway', 'Surfers']);
  await page.locator('.proj-head', { hasText: 'Surfers' }).click();
  const msg = page.getByRole('textbox', { name: 'Message Surfers' });
  await msg.waitFor();
  await msg.fill('Fix the pin order');
  await msg.press('Enter');
  for (let i = 0; i < 300 && !real; i++) {
    const st = await api('GET', '/api/state');
    const t = st.tasks.find((x) => x.projectId === surfers.id && x.status === 'ready');
    if (t && !st.projects.find((p) => p.id === surfers.id).leadBusy) real = t;
    else await wait(100);
  }
  assert.ok(real, 'the job finished');
  await api('POST', `/api/projects/${surfers.id}/seen`).catch(() => {});
  const job = (id) => page.locator(`.srow.job[data-job="${id}"]`);
  await job('x-need').waitFor({ timeout: 15000 });
  await job(real.id).waitFor();
  // Rows slide in (row-in) and the pointer's highlight follows it: measure once both are still, pointer off the list.
  await page.mouse.move(900, 600);
  await wait(600);

  // Under Surfers: needs you, then working (newest started first), then ready (latest active first).
  const surfersBlock = page.locator('.pgroup.proj[data-project="Surfers"]');
  const order = await surfersBlock.locator('.srow.job[data-job]').evaluateAll((els) => els.map((e) => e.dataset.job));
  assert.deepEqual(order, ['x-need', 'x-work1', 'x-work2', real.id, 'x-ready']);
  // One line each: 32px, a status mark and a title, nothing under it.
  const rows = await boxes('.pgroup.proj[data-project="Surfers"] .srow.job[data-job]');
  for (const r of rows) near(r.h, 32, 'a job row is 32px');
  for (let i = 1; i < rows.length; i++) near(rows[i].t, rows[i - 1].b, 'job rows sit one under the other');
  assert.equal(await surfersBlock.locator('.srow.job .bmeta, .srow.job .srow-when, .srow.job .srow-main').count(), 0, 'no second line, time or preview on a job row');
  // The status mark sits under the project's face and the title under its name.
  const headFace = await box('.pgroup.proj[data-project="Surfers"] .proj-head .avatar');
  const headName = await page.locator('.pgroup.proj[data-project="Surfers"] .proj-head .prow-name').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; });
  const marks = await boxes('.pgroup.proj[data-project="Surfers"] .srow.job[data-job] > .sicon');
  const titles = await surfersBlock.locator('.srow.job[data-job] .srow-name').evaluateAll((els) => els.map((el) => { const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(); const p = el.closest('.srow').getBoundingClientRect(); return { l: b.left, dy: b.top + b.height / 2 - (p.top + p.height / 2) }; }));
  near(headFace.w, 24, 'a project\'s face is 24px');
  for (const m of marks) (near(m.cx, headFace.cx, 'status mark under the project\'s face'), near(m.w, 24, 'status box'));
  for (let i = 0; i < marks.length; i++) near(marks[i].cy, rows[i].cy, 'status mark on the row\'s middle');
  for (const t of titles) (near(t.l, headName, 'job title under the project\'s name'), near(t.dy, 0, 'job title on the row\'s middle', 1));
  // A long title is cut inside the row.
  const long = await page.locator('.srow.job[data-job="x-work2"] .srow-name').evaluate((el) => ({ cut: el.scrollWidth > el.clientWidth, r: el.getBoundingClientRect().right, row: el.closest('.srow').getBoundingClientRect().right }));
  assert.ok(long.cut && long.r <= long.row - 9.5, 'a long title is cut 10px before the row ends');
  // The heading: fold, face and name on one line, 38px tall; the fold is a 20px round target.
  const head = await box('.pgroup.proj[data-project="Surfers"] .proj-head');
  const fold = await box('.pgroup.proj[data-project="Surfers"] .proj-fold');
  near(head.h, 38, 'a project heading is 38px');
  near(fold.w, 20, 'fold width'); near(fold.h, 20, 'fold height');
  near(fold.cy, head.cy, 'fold on the heading\'s middle'); near(headFace.cy, head.cy, 'face on the heading\'s middle');
  near(rows[0].t - head.b, 2, 'the first job sits 2px under its heading');
  // No tabs anywhere.
  assert.equal(await page.locator('.job-strip, .job-tab, .job-more').count(), 0, 'no job tabs in the project\'s chat');
  await noSideways('Projects');
  await shoot('projects');

  // Resolved jobs fold into one line; open, it shows the latest 20 and offers the rest.
  const resolvedLine = surfersBlock.locator('.srow.job.fold', { hasText: 'Resolved' });
  assert.equal((await resolvedLine.locator('.proj-count').innerText()).trim(), '24');
  assert.equal(await resolvedLine.getAttribute('aria-expanded'), 'false');
  await resolvedLine.click();
  assert.equal(await surfersBlock.locator('.srow.job[data-job^="x-done"]').count(), 20);
  const all = surfersBlock.locator('.srow.job.more', { hasText: 'Show all 24' });
  await wait(500);
  const allText = await all.locator('.srow-name').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; });
  near(allText, headName, '"Show all" starts under the titles');
  await all.click();
  assert.equal(await surfersBlock.locator('.srow.job[data-job^="x-done"]').count(), 24);
  await shoot('projects-resolved');
  await resolvedLine.click();
  assert.equal(await surfersBlock.locator('.srow.job[data-job^="x-done"]').count(), 0);

  // ---- An open job: it takes the chat's place, its row is the current one, and there are no tabs over it. ----
  await job(real.id).click();
  await page.locator('.task-panel').waitFor();
  assert.equal(await job(real.id).getAttribute('aria-current'), 'page');
  assert.equal(await surfersBlock.locator('.proj-head').getAttribute('aria-current'), null, 'the heading lets go while a job is open');
  assert.equal(await page.locator('.job-strip, .job-tab, .job-more').count(), 0, 'no job tabs over an open job');
  await shoot('job-open');

  // ---- Each space remembers where you were; the rail brings you back. ----
  await go('crews');
  assert.equal(await title(), 'Crews');
  assert.equal((await page.locator('.side .prow[aria-current="page"] .prow-name').innerText()).trim(), 'Movie');
  assert.equal(await page.locator('.task-panel').count(), 0);
  // Something in Projects needs you (Sidebar search, Receipt printer): the rail says so while you are in Crews.
  assert.equal(await rail('projects').locator('.rail-dot').count(), 1, 'the rail marks what needs you in Projects');
  assert.match(await rail('projects').getAttribute('aria-label'), /2 need you/);
  assert.equal(await bg('.rail-btn[data-space="projects"]'), await token('--signal'), 'small, the Projects dot is yellow');
  await shoot('crews-with-mark');
  await page.mouse.move(12, 74);
  await wait(500);
  const dot = await box('.rail-btn[data-space="projects"] .rail-dot');
  const pb = await box('.rail-btn[data-space="projects"]');
  near(pb.r - dot.r, 7, 'open, the mark sits 7px in from the button\'s right'); near(dot.t - pb.t, 7, 'and 7px down from its top');
  assert.equal(await page.locator('.rail-btn[data-space="projects"] .rail-dot').evaluate((el) => getComputedStyle(el).opacity), '1');
  await shoot('switch-open-mark');
  await away();
  await go('projects');
  await page.locator('.task-panel').waitFor();
  assert.equal(await job(real.id).getAttribute('aria-current'), 'page', 'back in the job you left');
  assert.equal(await rail('projects').locator('.rail-dot, .rail-nb').count(), 0, 'no mark on the space you are in');

  // ---- Fold a project: its jobs go, the heading counts them and speaks for them. ----
  await page.locator('.pgroup.proj[data-project="Midway"] .proj-fold').click();
  assert.equal(await page.locator('.pgroup.proj[data-project="Midway"] .srow').count(), 0);
  assert.equal((await page.locator('.pgroup.proj[data-project="Midway"] .proj-count').innerText()).trim(), '2');
  assert.equal(await page.locator('.task-panel').count(), 1, 'folding does not open the project');
  await page.locator('.pgroup.proj[data-project="Kioskuno"] .proj-fold').click();
  assert.equal(await page.locator('.pgroup.proj[data-project="Kioskuno"] .proj-head .dot').count(), 1, 'a folded project shows that a job of its needs you');
  const counts = await boxes('.proj-head .proj-count');
  const firstHead = await box('.proj-head');
  for (const c of counts) near(c.r, firstHead.r - 10, 'the count ends 10px inside the heading');
  await shoot('projects-folded');
  await page.reload();
  await page.locator('.pgroup.proj[data-project="Midway"] .proj-head').waitFor();
  assert.equal(await page.locator('.pgroup.proj[data-project="Midway"] .srow').count(), 0, 'a fold is kept across a restart');
  assert.equal(await title(), 'Projects', 'and the list is the open job\'s');
  await page.locator('.pgroup.proj[data-project="Midway"] .proj-fold').click();
  await page.locator('.pgroup.proj[data-project="Kioskuno"] .proj-fold').click();
  assert.equal(await page.locator('.pgroup.proj[data-project="Midway"] .srow.job').count(), 2);

  // ---- The rail follows whatever opens: ⌘K to a crew lands in Crews. ----
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.type('Spending');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Message Spending Tracker' }).waitFor();
  assert.equal(await title(), 'Crews');
  assert.equal(await rail('crews').getAttribute('aria-pressed'), 'true');

  // ---- Hiding the open project keeps you in Projects, on the next project (not thrown into Crews). ----
  await go('projects');
  await page.locator('.pgroup.proj[data-project="Kioskuno"] .proj-head').click();
  await page.getByRole('textbox', { name: 'Message Kioskuno' }).waitFor();
  await page.locator('.pgroup.proj[data-project="Kioskuno"] .proj-head').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide from sidebar' }).click();
  await page.locator('.pgroup.proj[data-project="Kioskuno"]').waitFor({ state: 'detached' });
  assert.equal(await title(), 'Projects', 'still in Projects after hiding the open project');
  assert.equal(await rail('projects').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.side .proj-head[aria-current="page"], .side .srow.job[aria-current="page"]').count(), 1, 'another project is open');

  // ---- Every icon in the sidebar is centred in its button, from its pixels. ----
  await job(real.id).click();
  await page.locator('.task-panel').waitFor();
  await page.mouse.move(700, 500);
  await wait(400);
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await wait(250);
    const all = await measure(page);
    const side = all.filter((m) => m.box.x + m.box.w <= 292);
    assert.ok(side.length >= 10, `measured the sidebar's icons (${side.length})`);
    const bad = side.filter((m) => off(m));
    assert.deepEqual(bad.map((m) => `${m.what} dx ${m.dx?.toFixed(2)} dy ${m.dy?.toFixed(2)}`), [], `every sidebar icon is centred (${scheme})`);
  }
  await page.emulateMedia({ colorScheme: 'light' });

  // ---- ⌘\ folds the list away: the rail and the dock stay, on one centre line. ----
  await page.keyboard.press(`${MOD}+\\`);
  await wait(500);
  near((await box('.side')).w, 92, 'folded, the sidebar is the rail');
  assert.equal(await page.locator('.side-col').evaluate((el) => getComputedStyle(el).display), 'none');
  // Folded, the switch is a plain rail: the two 40px buttons, 6px apart, centred under the traffic lights (x 46).
  const after = await boxes('.rail-btn');
  for (const b of after) (near(b.w, 40, 'rail button width'), near(b.h, 40, 'rail button height'), near(b.cx, 46, 'rail button centre line'));
  near(after[0].t, 54, 'the first rail button starts 8px under the top band'); near(after[1].t - after[0].b, 6, 'gap between the rail buttons');
  const gear = await box('.side .side-gear');
  near(gear.cx, 46, 'the Settings gear sits on the rail\'s centre line');
  const me = await box('.side .me-btn');
  near(me.cx, 46, 'and so does your profile');
  await shoot('folded');
  // A press on the rail brings the list back.
  await go('crews');
  await wait(400);
  assert.equal(await page.locator('.side-col').evaluate((el) => getComputedStyle(el).display), 'flex');
  assert.equal(await title(), 'Crews');
  near((await box('.side')).w, 24 + 260, 'unfolded, the list is back at its width');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('spaces e2e ok. Screenshots in ' + shots);
} catch (e) {
  // What the window showed when it went wrong.
  for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {});
  throw e;
} finally {
  await browser.close();
  server.kill();
}
