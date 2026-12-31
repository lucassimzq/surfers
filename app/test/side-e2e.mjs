// The sidebar's one list (owner's pick 2026-12-28, "Quiet top"), on the fake engine:
//   - at the top left only the button that closes it, on the traffic lights' line; you, Search and New at the foot;
//   - Pinned, Crews, Projects and Apps; all but Pinned fold, and a folded one still shows the chat you are in and says
//     what waits inside;
//   - a row is one line: a face, a name, and the yellow mark or a count, never both; its time and pin show on hover;
//   - it lists only who you talk to: a project's tasks are in its Work column (work-e2e), and its row says how much is
//     new there; pressing the yellow mark goes straight to the task that waits for you;
//   - what needs you further down is named by a small pill that goes there;
//   - every measure is taken from the page: faces, marks, names and titles line up to the pixel, and each icon is
//     centred in its button from its drawn pixels.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/side-e2e.mjs   (or make side-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { measure, off } from './icon-ink.mjs';
import { routeScene } from './scene-route.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-side-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const repo = (name) => {
  const dir = path.join(root, name); fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  return dir;
};
const port = testPort(8200, 300);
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
  const cards = await api('POST', '/api/projects', { name: 'Cards' });
  const planner = await api('POST', '/api/projects', { name: 'Planner' });
  await api('POST', '/api/groups', { name: 'Family trip', members: [cards.id, planner.id] });
  const surfers = await api('POST', '/api/projects', { name: 'Surfers', folders: [repo('surfers')] });
  const harbour = await api('POST', '/api/projects', { name: 'Harbour', folders: [repo('harbour')] });
  const lantern = await api('POST', '/api/projects', { name: 'Lantern', folders: [repo('lantern')] });

  const page = await (await browser.newContext({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  // The scene: more jobs than the fake engine makes, in every status, put on top of the real state. `real` is the job
  // the fake engine really ran (it can be opened); the rest only fill the list.
  let real = null;
  const extra = (pid, id, title, status, at) => ({ ...real, id, projectId: pid, title, status, createdAt: at, updatedAt: at, readyAt: status === 'ready' ? at : undefined, seenAt: at + 1, repliedAt: at, settled: undefined, question: undefined, summary: undefined });
  await routeScene(page, (s) => {
    if (!real) return;
    const t0 = real.createdAt;
    s.tasks = [
      ...s.tasks,
      extra(surfers.id, 'x-need', 'Sidebar search', 'needs', t0 - 10),
      extra(surfers.id, 'x-ready', 'Bump deps', 'ready', t0 - 40),
      extra(harbour.id, 'm-work', 'Map zoom', 'working', t0 - 50),
      extra(harbour.id, 'm-ready', 'Login reconnect', 'ready', t0 - 60),
      extra(lantern.id, 'k-need', 'Label printer', 'needs', t0 - 70),
    ];
    // Two replies in one of Harbour's tasks since you last looked, and a progress note, which never counts.
    const say = (n, role, more = {}) => ({ id: 'xw' + n, projectId: harbour.id, taskId: 'm-ready', role, text: 'Words ' + n, at: t0 - 58 + n, ...more });
    s.messages.push(say(1, 'assistant'), say(2, 'user'), say(3, 'assistant', { progress: true }), say(4, 'assistant'));
  });
  // The one-line list, Compact in Settings. Classic has its own test (side-classic-e2e).
  await page.addInitScript(() => window === top && localStorage.setItem('surfers-side-look', 'compact'));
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
  const away = async () => { await page.mouse.move(700, 500); await wait(450); };
  const crew = (name) => page.locator('.side .prow', { has: page.locator('.prow-name', { hasText: new RegExp('^' + name + '$') }) }).first();
  const sect = (x) => page.locator(`.side-scroll > section[data-section="${x}"]`);
  const box = (sel) => page.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; });
  const boxes = (sel) => page.locator(sel).evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; }));
  const names = (sel) => page.locator(sel).allInnerTexts().then((l) => l.map((x) => x.trim()));
  const textLeft = (l) => l.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; });
  const noSideways = async (what) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll('.side, .side-col, .side-scroll')].some((e) => e.scrollWidth > e.clientWidth + 1)), false, `nothing runs off sideways (${what})`);

  // ---- One list, in sections. ----
  await crew('Movie').waitFor();
  await crew('Movie').click();
  await away();
  assert.deepEqual(await names('.side-h-fold'), ['Crews', 'Projects'], 'no heading for what is empty');
  assert.deepEqual((await names('[data-section="crews"] .prow-name')).sort(), ['Family trip', 'Movie', 'Spending Tracker']);
  assert.deepEqual((await names('[data-section="projects"] .prow-name')).sort(), ['Harbour', 'Lantern', 'Surfers']);

  // The top left: beside the traffic lights (x 20-80, drawn by the Mac) one button and nothing else, 26px down on the
  // line of the chat's own pill.
  const toggle = await box('.side-toggle');
  near(toggle.l, 88, 'the sidebar\'s button starts 8px after the lights'); near(toggle.w, 36, 'its size'); near(toggle.cy, 26, 'on the top line');
  near((await box('.head-pill')).cy, 26, 'the chat\'s pill is on the top line');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.side button, .side-toggle')].filter((b) => b.getBoundingClientRect().top < 52).length), 1, 'one button in the top row');
  // The foot: you on the faces' line, Search and New at the right, 8px from the edges and from each other.
  const me0 = await box('.side .me-btn .avatar'), search = await box('.side-foot [aria-label="Search"]'), plus = await box('.side-foot [aria-label="New"]');
  near(me0.cx, 28, 'your face is on the faces\' line'); near(plus.cx, 246, 'New is on the marks\' line'); near(plus.l - search.r, 8, 'Search is 8px before New');
  near(plus.w, 36, 'New is 36px'); near(search.w, 36, 'Search is 36px'); near(820 - plus.b, 8, 'New sits as far from the bottom as from the side');
  near(me0.cy, plus.cy, 'your face and New are level'); near(search.cy, plus.cy, 'Search and New are level');
  assert.equal(await page.locator('.side-foot [data-usage-dock], .side-foot .ring').count(), 0, 'no plan usage at the bottom left');
  // The rows.
  const row0 = await box('[data-section="crews"] .prow'), face = await box('[data-section="crews"] .prow-av'), head0 = await box('[data-section="crews"] .side-h');
  near(row0.l, 8, 'rows start 8px in'); near(row0.r, 264, 'rows end 8px before the edge'); near(row0.h, 36, 'a row is 36px'); near(head0.t, 60, 'the first heading starts 8px under the top band');
  near(face.w, 24, 'a face is 24px');
  for (const f of await boxes('.side-scroll .prow-av')) near(f.cx, 28, 'every face centres 28px in');
  for (const n of await page.locator('.side-scroll .prow-name').all()) near(await textLeft(n), 52, 'every name starts at 52px');
  near(await textLeft(page.locator('.side .me-t b')), 52, 'and so does yours');
  for (const h of await page.locator('.side-h-fold > span').all()) near(await textLeft(h), 16, 'headings start where the faces do');
  // Names are quiet until a chat is the open one or has something for you.
  const look = (name) => crew(name).locator('.prow-name').evaluate((el) => { const c = getComputedStyle(el); return { weight: c.fontWeight, color: c.color }; });
  const quiet = await look('Spending Tracker'), current = await look('Movie');
  assert.deepEqual([quiet.weight, current.weight], ['400', '500']); assert.notEqual(quiet.color, current.color, 'the open one is darker');
  // Pointing at a row: when it last said something and the pin, at its end, and its last words beside it.
  assert.equal(await crew('Movie').locator('.prow-when').isVisible(), false, 'no time at rest');
  await crew('Movie').hover();
  assert.ok(await crew('Movie').locator('.prow-when').isVisible() && await crew('Movie').locator('.prow-pinbtn').isVisible(), 'the time and the pin show');
  near((await crew('Movie').boundingBox()).height, 36, 'the row keeps its height');
  await page.locator('.tip-bubble.on').waitFor();
  assert.ok((await page.locator('.tip-bubble').boundingBox()).x >= 264, 'the tip is beside the row, not over the next one');
  // + on a heading adds to that section, on the marks' line.
  await page.locator('[data-section="crews"] .side-h').hover();
  near((await box('[data-section="crews"] .side-h-add')).cx, 246, 'the heading\'s + is on the marks\' line');
  await page.locator('[data-section="crews"] .side-h-add').click();
  assert.deepEqual((await names('.ctx-menu [role=menuitem] > span:first-child, .ctx-menu [role=menuitem]')).map((x) => x.split('\n')[0]).filter((x, i, l) => l.indexOf(x) === i).slice(0, 2), ['New crew member', 'New group']);
  await page.keyboard.press('Escape');
  await page.locator('[data-section="projects"] .side-h').hover();
  await page.locator('[data-section="projects"] .side-h-add').click();
  await page.locator('.dialog h1', { hasText: 'New project' }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.dialog').waitFor({ state: 'detached' });
  // New at the foot has all three, and opens upwards.
  await page.locator('.side-foot [aria-label="New"]').click();
  await page.locator('.ctx-menu').waitFor();
  const menuText = await page.locator('.ctx-menu').innerText();
  for (const w of ['New crew member', 'New group', 'New project']) assert.ok(menuText.includes(w), w);
  await wait(300);
  assert.ok((await box('.ctx-menu')).b <= plus.t, 'the menu is above its button');
  await page.keyboard.press('Escape');
  await away();
  await shoot('list');
  await noSideways('the list');

  // ---- Projects: a job starts in a project's chat; the fake engine runs it to Ready. ----
  await crew('Surfers').click();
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
  await crew('Lantern').locator('.need-mark').waitFor({ timeout: 15000 });
  // ---- Projects are rows like any other: no task under them, whatever they are doing. ----
  await away();
  assert.equal(await page.locator('.side .wrow, .side .sicon').count(), 0, 'no tasks in the sidebar');
  for (const x of await boxes('[data-section="projects"] .prow')) near(x.h, 36, 'a project\'s row is as tall as any other');
  const inRow = (name, sel) => page.locator(`[data-project="${name}"] ${sel}`);
  assert.equal(await crew('Surfers').getAttribute('aria-current'), 'page');
  // The yellow mark says it needs you, and comes before any count; otherwise the row counts what is new in its tasks.
  for (const x of ['Surfers', 'Lantern']) {
    assert.deepEqual(await inRow(x, '.row-mark').evaluateAll((els) => els.map((e) => e.firstElementChild.className)), ['need-mark'], `one mark on ${x}, the yellow one`);
    near((await box(`[data-project="${x}"] .need-mark`)).cx, 246, 'on the marks\' line');
  }
  assert.equal((await inRow('Harbour', '.nb').innerText()).trim(), '2', 'Harbour counts what is new in its tasks');
  near((await box('[data-project="Harbour"] .nb')).cx, 246, 'counts are on the marks\' line');
  const count = await box('[data-project="Harbour"] .nb');
  assert.deepEqual([count.w, count.h], [18, 18], 'one digit sits on an 18px circle, as big as a status mark');
  assert.equal(await inRow('Harbour', '.nb > .num').evaluate((el) => getComputedStyle(el).fontVariantNumeric), 'normal', 'no fixed-width digits');
  assert.equal((await look('Harbour')).weight, '500', 'and its name stands out');
  await noSideways('Projects');
  await shoot('projects');
  // Pressing the mark goes straight to the task that waits; pressing the row opens the chat.
  await inRow('Lantern', '.need-mark').hover();
  await page.locator('.tip-bubble.on', { hasText: 'Label printer' }).waitFor();
  await calm(page);
  const ground = await inRow('Lantern', '.row-mark.go').evaluate((el) => { const b = getComputedStyle(el, '::before'); return { w: el.offsetWidth - 2 * parseFloat(b.left), on: b.backgroundColor !== 'rgba(0, 0, 0, 0)' }; });
  assert.ok(ground.on, 'it reads as a button under the pointer'); near(ground.w, 28, 'its round target is 28px');
  await inRow('Lantern', '.need-mark').click();
  await page.locator('.task-panel .task-pill', { hasText: 'Label printer' }).waitFor();
  assert.equal(await crew('Lantern').getAttribute('aria-current'), 'page', 'its project is the current row while its task is open');
  await crew('Lantern').click();
  await page.locator('.task-panel').waitFor({ state: 'detached' });
  await page.getByRole('textbox', { name: 'Message Lantern' }).waitFor();
  await crew('Surfers').click();
  await page.getByRole('textbox', { name: 'Message Surfers' }).waitFor();

  // ---- A folded section: the chat you are in stays, and the heading says what waits inside. ----
  const fold1 = (x) => sect(x).locator('.side-h-fold').click();
  await fold1('projects'); await away();
  assert.deepEqual(await names('[data-section="projects"] .prow-name'), ['Surfers'], 'the chat you are in stays');
  assert.equal(await sect('projects').locator('.side-h .need-mark').count(), 1, 'something folded away needs you');
  near((await box('[data-section="projects"] .side-h .need-mark')).cx, 246, 'the heading\'s mark is on the marks\' line');
  await fold1('crews'); await away();
  assert.equal(await sect('crews').locator('.prow').count(), 0);
  assert.equal(await sect('crews').locator('.row-mark').count(), 0, 'nothing waits in Crews');
  await shoot('folded');
  await page.reload();
  await sect('crews').waitFor();
  assert.equal(await sect('crews').locator('.prow').count(), 0, 'kept across a restart');
  await fold1('crews'); await fold1('projects');
  assert.equal(await sect('projects').locator('.prow').count(), 3);

  // ---- What needs you further down is named by a pill that goes there, in its own strip so it covers no row. ----
  await page.setViewportSize({ width: 1360, height: 300 });
  await away();
  await page.locator('.needs-below').waitFor();
  const pill = await box('.needs-below'), listBox = await box('.side-scroll');
  assert.ok(pill.t >= listBox.b, 'the pill is under the list, not over it');
  near(pill.cx, 136, 'and in the middle of the sidebar'); near(pill.h, 28, 'the pill is 28px');
  await shoot('needs-below');
  for (let i = 0; i < 4 && (await page.locator('.needs-below').count()); i++) { await page.locator('.needs-below').click(); await wait(600); }
  assert.equal(await page.locator('.needs-below').count(), 0, 'it goes once nothing below needs you');
  const lantern0 = await box('[data-project="Lantern"]'), list1 = await box('.side-scroll');
  assert.ok(lantern0.t >= list1.t && lantern0.b <= list1.b, 'what needs you came into view');
  await page.setViewportSize({ width: 1360, height: 820 });
  await page.locator('.side-scroll').evaluate((el) => (el.scrollTop = 0));

  // ---- ⌘K to a crew, and its row is the open one. ----
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.type('Spending');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Message Spending Tracker' }).waitFor();
  assert.equal(await crew('Spending Tracker').getAttribute('aria-current'), 'page');

  // ---- Hiding the open project lands on the next project (not thrown into Crews). ----
  await crew('Lantern').click();
  await page.getByRole('textbox', { name: 'Message Lantern' }).waitFor();
  await crew('Lantern').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide from sidebar' }).click();
  await page.locator('[data-project="Lantern"]').waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-section="projects"] .prow[aria-current="page"]').count(), 1, 'another project is open');

  // ---- Every icon in the sidebar is centred in its button, from its pixels. ----
  await crew('Surfers').click();
  await page.mouse.move(700, 500);
  await wait(400);
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await wait(250);
    const all = await measure(page);
    const side = all.filter((m) => m.box.x + m.box.w <= 272);
    assert.ok(side.length >= 10, `measured the sidebar's icons (${side.length})`);
    const bad = side.filter((m) => off(m));
    assert.deepEqual(bad.map((m) => `${m.what} dx ${m.dx?.toFixed(2)} dy ${m.dy?.toFixed(2)}`), [], `every sidebar icon is centred (${scheme})`);
  }
  await page.emulateMedia({ colorScheme: 'light' });

  // ---- You, at the bottom left, open Settings. ----
  await page.locator('.side-foot [data-open-settings]').click();
  await page.locator('.set-nav').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.set-nav').waitFor({ state: 'detached' });

  // ---- ⌘\ closes the sidebar and opens it again as it was. ----
  await page.keyboard.press(`${MOD}+\\`);
  await wait(300);
  assert.equal(await page.locator('.side').evaluate((el) => getComputedStyle(el).display), 'none', 'closed, the sidebar is gone');
  // What the list would say is on the button's corner, clear of its icon.
  const corner = await box('.side-toggle .side-need, .side-toggle .side-nb'), glyph = await box('.side-toggle > svg');
  assert.ok(Math.hypot(corner.cx - glyph.r, corner.cy - glyph.t) >= corner.w / 2 + 1.5, 'the mark is clear of the icon');
  assert.ok(corner.t >= 0, 'and inside the window');
  await shoot('closed');
  await page.keyboard.press(`${MOD}+\\`);
  await wait(300);
  near((await box('.side')).w, 272, 'open again, the list is back at its width');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('side e2e ok. Screenshots in ' + shots);
} catch (e) {
  // What the window showed when it went wrong.
  for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {});
  throw e;
} finally {
  await browser.close();
  server.kill();
}
