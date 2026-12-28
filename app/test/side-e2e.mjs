// The sidebar's one list (owner's pick 2026-12-28, "Quiet top"), on the fake engine:
//   - at the top left only the button that closes it, on the traffic lights' line; you, Search and New at the foot;
//   - Pinned, Crews, Projects and Apps; all but Pinned fold, and a folded one still shows the chat you are in and says
//     what waits inside;
//   - a row is one line: a face, a name, and the yellow mark or a count, never both; its time and pin show on hover;
//   - a project shows its tasks under it: all of them in the one you are in, only what needs you in the others; what
//     rests waits behind one line;
//   - what needs you further down is named by a small pill that goes there;
//   - every measure is taken from the page: faces, marks, names and titles line up to the pixel, and each icon is
//     centred in its button from its drawn pixels.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/side-e2e.mjs   (or make side-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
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
  // Replies that come in that job while you look at the list.
  let later = 0;
  // Where a job of the scene is now, once it moved on.
  const nowAt = {};
  const extra = (pid, id, title, status, at) => ({ ...real, id, projectId: pid, title, status, createdAt: at, updatedAt: at, readyAt: status === 'ready' ? at : undefined, seenAt: at + 1, repliedAt: at, settled: undefined, question: undefined, summary: undefined });
  await routeScene(page, (s) => {
    if (!real) return;
    const t0 = real.createdAt;
    s.tasks = [
      ...s.tasks,
      extra(surfers.id, 'x-need', 'Sidebar search', 'needs', t0 - 10),
      extra(surfers.id, 'x-work1', 'Pinned row air', 'working', t0 - 20),
      extra(surfers.id, 'x-work2', 'A job with a very long title that has to be cut off before the edge of the list', 'working', t0 - 30),
      extra(surfers.id, 'x-ready', 'Bump deps', 'ready', t0 - 40),
      { ...extra(surfers.id, 'x-old', 'Windows installer icon', 'needs', t0 - 61 * 864e5) },
      { ...extra(surfers.id, 'x-merged', 'Smart links', 'ready', t0 - 864e5), settled: { kind: 'merged', at: t0 } },
      { ...extra(surfers.id, 'x-stop', 'Ship to TestFlight', 'needs', t0 - 3.5 * 36e5), question: { id: 'q1', kind: 'error', text: 'The signing profile has expired. Renew it.', options: ['Continue'] } },
      ...Array.from({ length: 24 }, (_, i) => extra(surfers.id, 'x-done' + i, 'Resolved job ' + (i + 1), 'done', t0 - 100 - i)),
      extra(harbour.id, 'm-work', 'Map zoom', 'working', t0 - 50),
      extra(harbour.id, 'm-ready', 'Login reconnect', 'ready', t0 - 60),
      extra(lantern.id, 'k-need', 'Label printer', 'needs', t0 - 70),
    ];
    // Two replies in one job since you last looked at it, and a progress note, which never counts.
    const say = (n, role, more = {}) => ({ id: 'xw' + n, projectId: surfers.id, taskId: 'x-work1', role, text: 'Words ' + n, at: t0 - 18 + n, ...more });
    s.messages.push(say(1, 'assistant'), say(2, 'user'), say(3, 'assistant', { progress: true }), say(4, 'assistant'));
    for (const t of s.tasks) if (nowAt[t.id]) t.status = nowAt[t.id];
    for (let i = 0; i < later; i++) s.messages.push(say(5 + i * 2, 'user'), say(6 + i * 2, 'assistant'));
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
  const away = async () => { await page.mouse.move(700, 500); await wait(450); };
  const crew = (name) => page.locator('.side .prow', { has: page.locator('.prow-name', { hasText: new RegExp('^' + name + '$') }) }).first();
  const sect = (x) => page.locator(`.side-scroll > section[data-section="${x}"]`);
  const box = (sel) => page.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; });
  const boxes = (sel) => page.locator(sel).evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; }));
  // The fold shows while the pointer is on its heading.
  const foldOf = async (name) => { await page.locator(`.pgroup.proj[data-project="${name}"] .proj-head`).hover(); await page.locator(`.pgroup.proj[data-project="${name}"] .proj-fold`).click(); };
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
  assert.equal(await page.locator('.side .srow').count(), 0, 'no tasks before there are any');

  // The top left: beside the traffic lights (x 20-80, drawn by the Mac) one button and nothing else, 26px down on the
  // line of the chat's own pill.
  const toggle = await box('.side-toggle');
  near(toggle.l, 88, 'the sidebar\'s button starts 8px after the lights'); near(toggle.w, 36, 'its size'); near(toggle.cy, 26, 'on the top line');
  near((await box('.head-pill')).cy, 26, 'the chat\'s pill is on the top line');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.side button, .side-toggle')].filter((b) => b.getBoundingClientRect().top < 52).length), 1, 'one button in the top row');
  // The foot: you on the faces' line, Search and New at the right, 8px from the edges and from each other.
  const me0 = await box('.side .me-btn .avatar'), search = await box('.side-foot [aria-label="Search"]'), plus = await box('.side-foot [aria-label="New"]');
  near(me0.cx, 28, 'your face is on the faces\' line'); near(plus.cx, 276, 'New is on the marks\' line'); near(plus.l - search.r, 8, 'Search is 8px before New');
  near(plus.w, 36, 'New is 36px'); near(search.w, 36, 'Search is 36px'); near(820 - plus.b, 8, 'New sits as far from the bottom as from the side');
  near(me0.cy, plus.cy, 'your face and New are level'); near(search.cy, plus.cy, 'Search and New are level');
  assert.equal(await page.locator('.side-foot [data-usage-dock], .side-foot .ring').count(), 0, 'no plan usage at the bottom left');
  // The rows.
  const row0 = await box('[data-section="crews"] .prow'), face = await box('[data-section="crews"] .prow-av'), head0 = await box('[data-section="crews"] .side-h');
  near(row0.l, 8, 'rows start 8px in'); near(row0.r, 294, 'rows end 8px before the edge'); near(row0.h, 40, 'a row is 40px'); near(head0.t, 56, 'the first heading starts 4px under the top band');
  near(face.w, 28, 'a face is 28px');
  for (const f of await boxes('.side-scroll .prow-av')) near(f.cx, 28, 'every face centres 28px in');
  for (const n of await page.locator('.side-scroll .prow-name').all()) near(await textLeft(n), 52, 'every name starts at 52px');
  near(await textLeft(page.locator('.side .me-t b')), 52, 'and so does yours');
  for (const h of await page.locator('.side-h-fold > span').all()) near(await textLeft(h), 14, 'headings start where the faces do');
  // Pointing at a row: when it last said something and the pin, at its end, and its last words beside it.
  assert.equal(await crew('Movie').locator('.prow-when').isVisible(), false, 'no time at rest');
  await crew('Movie').hover();
  assert.ok(await crew('Movie').locator('.prow-when').isVisible() && await crew('Movie').locator('.prow-pinbtn').isVisible(), 'the time and the pin show');
  near((await crew('Movie').boundingBox()).height, 40, 'the row keeps its height');
  await page.locator('.tip-bubble.on').waitFor();
  assert.ok((await page.locator('.tip-bubble').boundingBox()).x >= 294, 'the tip is beside the row, not over the next one');
  // + on a heading adds to that section, on the marks' line.
  await page.locator('[data-section="crews"] .side-h').hover();
  near((await box('[data-section="crews"] .side-h-add')).cx, 276, 'the heading\'s + is on the marks\' line');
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

  // Under Surfers: what needs you, ready, working, the latest reply on top, then one line for what rests.
  const surfersBlock = page.locator('.pgroup.proj[data-project="Surfers"]');
  const order = await surfersBlock.locator('.srow.job[data-job]').evaluateAll((els) => els.map((e) => e.dataset.job));
  assert.deepEqual(order, ['x-need', 'x-stop', real.id, 'x-ready', 'x-work1', 'x-work2']);
  const rest = surfersBlock.locator('.srow.rest');
  assert.equal((await rest.locator('.srow-name').innerText()).trim(), '26 idle and resolved');
  assert.equal(await rest.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('.pgroup.proj[data-project="Harbour"] .srow').count(), 0, 'another project lists only what needs you');
  assert.deepEqual(await page.locator('.pgroup.proj[data-project="Lantern"] .srow').evaluateAll((els) => els.map((e) => e.dataset.job)), ['k-need']);
  assert.equal(await page.locator('.pgroup.proj[data-project="Lantern"] .proj-head .need-mark').count(), 0, 'the task says it, so its project does not');
  // A mark per state, never two alike.
  const markOf = (id) => job(id).locator('.sicon').getAttribute('class');
  assert.match(await markOf('x-need'), /mk-needs/); assert.match(await markOf('x-stop'), /mk-failed/); assert.match(await markOf('x-ready'), /mk-ready/); assert.match(await markOf('x-work1'), /mk-working/);
  // One line each. When it last replied and what it says show when you point at it.
  const rows = await boxes('.pgroup.proj[data-project="Surfers"] .srow.job[data-job]');
  for (const r of rows) near(r.h, 32, 'row height');
  assert.equal(await job('x-stop').locator('.srow-at').isVisible(), false);
  await job('x-stop').hover();
  assert.equal(await job('x-stop').locator('.srow-at').innerText(), '3h');
  await page.locator('.tip-bubble.on').waitFor();
  assert.equal(await page.locator('.tip-bubble').innerText(), 'The signing profile has expired.');
  await page.mouse.move(900, 600);
  // The mark sits under the project's face, the title under its name, and both on one line with the time.
  const headFace = await box('.pgroup.proj[data-project="Surfers"] .proj-head .prow-av');
  const headName = await page.locator('.pgroup.proj[data-project="Surfers"] .proj-head .prow-name').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; });
  const marks = await boxes('.pgroup.proj[data-project="Surfers"] .srow.job[data-job] > .sicon');
  const titles = await boxes('.pgroup.proj[data-project="Surfers"] .srow.job[data-job] .srow-name');
  near(headFace.w, 28, 'a project\'s face is 28px');
  for (const m of marks) (near(m.cx, headFace.cx, 'status mark under the project\'s face'), near(m.w, 28, 'status box'));
  marks.forEach((m, i) => near(m.cy, titles[i].cy, 'mark and title on one line'));
  for (const t of titles) near(t.l, headName, 'task title under the project\'s name');
  near(await textLeft(rest.locator('.srow-name')), headName, 'and so does the line for what rests');
  // A long title is cut before the row's end.
  const long = await job('x-work2').evaluate((el) => { const n = el.querySelector('.srow-name'); return { cut: n.scrollWidth > n.clientWidth, r: n.getBoundingClientRect().right }; });
  assert.ok(long.cut && long.r <= 285.5, 'a long title is cut before the edge');
  near(marks[0].cx, 28, 'faces and status marks centre 28px from the edge'); near(headName, 52, 'names and titles start at 52px');
  // The project's row; the fold shows at its end while you point at it, a 28px round target, with the pin before it.
  await page.locator('.pgroup.proj[data-project="Surfers"] .proj-head').hover();
  const head = await box('.pgroup.proj[data-project="Surfers"] .proj-head');
  const fold = await box('.pgroup.proj[data-project="Surfers"] .proj-fold');
  near(head.h, 40, 'a project\'s row is 40px');
  near(fold.w, 28, 'fold width'); near(fold.h, 28, 'fold height'); near(fold.cx, 276, 'the fold is on the badges\' line');
  near(fold.cy, head.cy, 'fold on the heading\'s middle'); near(headFace.cy, head.cy, 'face on the heading\'s middle');
  const pin = await box('.pgroup.proj[data-project="Surfers"] .prow-pinbtn');
  near(pin.w, 28, 'pin width'); near(fold.l - pin.r, 4, 'the pin sits 4px before the fold'); near(pin.cy, head.cy, 'pin on the row\'s middle');
  near((await box('.pgroup.proj[data-project="Surfers"] .srow')).t, head.b, 'the first task sits right under its project');
  await page.mouse.move(900, 600);
  // How much is new in a job, at the end of its row: two replies since you last looked. Its title turns bold.
  assert.equal((await job('x-work1').locator('.nb').innerText()).trim(), '2');
  near((await box('.srow.job[data-job="x-work1"] .nb')).cx, 276, 'counts are on the marks\' line');
  assert.equal(await job('x-work1').locator('.srow-name').evaluate((el) => getComputedStyle(el).fontWeight), '600');
  assert.equal(await job('x-work2').locator('.nb').count(), 0, 'nothing new, no count');
  // Another reply: only the digit rolls. The badge stays where it is at the size it had, and at rest it is plain text.
  const count = job('x-work1').locator('.nb');
  const oneMore = async () => {
    await page.evaluate(() => {
      const nb = document.querySelector('.srow.job[data-job="x-work1"] .nb');
      const seen = (window.rolled = []);
      const t0 = performance.now();
      const look = () => {
        const r = nb.getBoundingClientRect();
        const digit = nb.querySelector('.num em > em');
        seen.push({ text: nb.innerText.trim(), l: r.left, w: r.width, y: digit ? new DOMMatrix(getComputedStyle(digit).transform).f : null, same: nb.isConnected });
        if (performance.now() - t0 < 4000 && !(window.enough && performance.now() - window.enough > 500)) requestAnimationFrame(look);
      };
      window.enough = 0;
      look();
    });
    later++;
    // Anything that makes the server say its state changed.
    await api('PATCH', '/api/projects/' + planner.id, { job: 'Plans trips ' + later });
    await count.filter({ hasText: String(2 + later) }).waitFor();
    await page.evaluate(() => (window.enough = performance.now()));
    await wait(700);
    return page.evaluate(() => window.rolled);
  };
  const seen = await oneMore();
  const moved = seen.filter((f) => f.y !== null);
  assert.ok(moved.length > 2 && Math.max(...moved.map((f) => f.y)) > 1, 'the new digit comes up from below: ' + JSON.stringify(moved.slice(0, 4)));
  for (const f of seen) (near(f.w, seen[0].w, 'the badge keeps its size'), near(f.l, seen[0].l, 'and its place'), assert.ok(f.same && ['2', '3'].includes(f.text), 'one badge, read as one number: ' + f.text));
  assert.equal(await count.locator('em').count(), 0, 'plain text once it is over');
  assert.equal(await count.getAttribute('aria-label'), '3 new');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal((await oneMore()).filter((f) => f.y !== null).length, 0, 'with Reduce motion it just changes');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  later = 0;
  await api('PATCH', '/api/projects/' + planner.id, { job: 'Plans trips' });
  await count.filter({ hasText: '2' }).waitFor();
  // A job moves on: its row is in another section now, and its mark turns from the one it had, in a box that never
  // changes. When it is over the drawing is the plain one every other mark has.
  const turns = async (id, status, mark) => {
    await page.evaluate(({ id }) => {
      const seen = (window.turned = []);
      const t0 = performance.now();
      window.enough = 0;
      const look = () => {
        const el = document.querySelector(`.srow.job[data-job="${id}"] > .sicon`);
        const b = el?.getBoundingClientRect();
        const line = el?.querySelector('.run');
        if (el) seen.push({ mark: /mk-(\w+)/.exec(el.className)[1], from: el.querySelector('.was') ? true : false, line: line ? parseFloat(getComputedStyle(line).strokeDasharray) : null, w: b.width, h: b.height, x: b.left });
        if (performance.now() - t0 < 4000 && !(window.enough && performance.now() - window.enough > 700)) requestAnimationFrame(look);
      };
      look();
    }, { id });
    nowAt[id] = status;
    await api('PATCH', '/api/projects/' + planner.id, { job: `Plans trips, ${id} ${status}` });
    await job(id).locator(`.mk-${mark}`).waitFor();
    await page.evaluate(() => (window.enough = performance.now()));
    await wait(900);
    return page.evaluate(() => window.turned);
  };
  const plain = (id) => job(id).locator('.sicon svg').evaluate((el) => el.innerHTML);
  const ready = await turns('x-work2', 'ready', 'ready');
  const way = ready.filter((f) => f.from);
  assert.ok(way.length > 2 && way.every((f) => f.mark === 'ready'), 'the mark turns: ' + JSON.stringify(ready.slice(0, 3)));
  assert.ok(way.some((f) => f.line > 11.5 && f.line <= 44), 'its line closes into a ring: ' + way.map((f) => f.line));
  for (const f of ready) (near(f.w, ready[0].w, 'the mark keeps its size'), near(f.h, ready[0].h, 'its height'), near(f.x, ready[0].x, 'and its place'));
  assert.equal(await plain('x-work2'), await plain('x-ready'), 'at rest it is the plain drawing');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal((await turns('x-work2', 'needs', 'needs')).filter((f) => f.from).length, 0, 'with Reduce motion it just changes');
  assert.equal(await plain('x-work2'), await plain('x-need'));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await turns('x-work2', 'working', 'working');
  assert.equal(await plain('x-work2'), await plain('x-work1'));
  // No tabs anywhere.
  assert.equal(await page.locator('.job-strip, .job-tab, .job-more').count(), 0, 'no job tabs in the project\'s chat');
  await noSideways('Projects');
  await shoot('projects');

  // What rests: over, or nobody touched it in two weeks. The line says how many of those still wait for you.
  assert.equal(await rest.locator('.ssec-note').innerText(), '1 still waiting');
  await rest.click();
  await away();
  assert.match(await markOf('x-merged'), /mk-idle/); assert.match(await markOf('x-old'), /mk-waiting/);
  assert.equal(await surfersBlock.locator('.srow.job[data-job^="x-done"]').count(), 20, 'the latest 20 resolved');
  const all = surfersBlock.locator('.more', { hasText: 'Show all 24 resolved' });
  near(await textLeft(all.locator('.srow-name')), headName, '"Show all" starts under the titles');
  await shoot('rest-open');
  await all.click();
  assert.equal(await surfersBlock.locator('.srow.job[data-job^="x-done"]').count(), 24);
  // Resolving the finished ones asks first, and leaves the one that waits alone.
  const resolved = [];
  await page.route('**/api/tasks/*/done', (r) => { resolved.push(r.request().url().split('/').at(-2)); return r.fulfill({ json: {} }); });
  await surfersBlock.locator('.more', { hasText: 'Resolve 1 finished' }).click();
  assert.deepEqual(resolved, [], 'it asks first');
  await page.locator('.dialog').getByRole('button', { name: 'Resolve', exact: true }).click();
  for (let i = 0; i < 50 && !resolved.length; i++) await wait(50);
  assert.deepEqual(resolved, ['x-merged']);
  await page.unroute('**/api/tasks/*/done');
  await page.locator('.dialog').waitFor({ state: 'detached' });
  await rest.click();
  assert.equal(await surfersBlock.locator('.srow.job[data-job]').count(), 6, 'folded again');

  // ---- An open job: it takes the chat's place, its row is the current one, and there are no tabs over it. ----
  await job(real.id).click();
  await page.locator('.task-panel').waitFor();
  assert.equal(await job(real.id).getAttribute('aria-current'), 'page');
  assert.equal(await surfersBlock.locator('.proj-head').getAttribute('aria-current'), null, 'the heading lets go while a job is open');
  assert.equal(await page.locator('.job-strip, .job-tab, .job-more').count(), 0, 'no job tabs over an open job');
  await shoot('job-open');

  // ---- Another project shows only what needs you; its fold opens the rest beside yours. ----
  const tasksIn = (name) => page.locator(`.pgroup.proj[data-project="${name}"] .srow.job[data-job]`);
  await foldOf('Harbour');
  assert.equal(await tasksIn('Harbour').count(), 2);
  assert.equal(await page.locator('.task-panel').count(), 1, 'opening its list does not open the project');
  await page.reload();
  await tasksIn('Harbour').first().waitFor();
  await foldOf('Harbour');
  assert.equal(await tasksIn('Harbour').count(), 0, 'nothing there needs you');
  // The one you are in folds too, and then its row speaks for its tasks: what needs you comes before the count.
  await foldOf('Surfers');
  await away();
  assert.equal(await tasksIn('Surfers').count(), 0);
  const surfersMark = await page.locator('.pgroup.proj[data-project="Surfers"] .row-mark').evaluateAll((els) => els.map((e) => e.firstElementChild.className));
  assert.deepEqual(surfersMark, ['need-mark'], 'one mark, the yellow one');
  near((await box('.pgroup.proj[data-project="Surfers"] .need-mark')).cx, 276, 'on the marks\' line');
  await foldOf('Surfers');

  // ---- A folded section: the chat you are in stays, and the heading says what waits inside. ----
  const fold1 = (x) => sect(x).locator('.side-h-fold').click();
  await fold1('projects'); await away();
  assert.deepEqual(await names('[data-section="projects"] .prow-name'), ['Surfers'], 'the chat you are in stays');
  assert.equal(await sect('projects').locator('.side-h .need-mark').count(), 1, 'something folded away needs you');
  near((await box('[data-section="projects"] .side-h .need-mark')).cx, 276, 'the heading\'s mark is on the marks\' line');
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
  await page.setViewportSize({ width: 1360, height: 520 });
  await away();
  await page.locator('.needs-below').waitFor();
  const pill = await box('.needs-below'), listBox = await box('.side-scroll');
  assert.ok(pill.t >= listBox.b, 'the pill is under the list, not over it');
  near(pill.cx, 151, 'and in the middle of the sidebar'); near(pill.h, 28, 'the pill is 28px');
  await shoot('needs-below');
  for (let i = 0; i < 4 && (await page.locator('.needs-below').count()); i++) { await page.locator('.needs-below').click(); await wait(600); }
  assert.equal(await page.locator('.needs-below').count(), 0, 'it goes once nothing below needs you');
  const lantern0 = await box('.srow.job[data-job="k-need"]'), list1 = await box('.side-scroll');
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
  await page.locator('.pgroup.proj[data-project="Lantern"] .proj-head').click();
  await page.getByRole('textbox', { name: 'Message Lantern' }).waitFor();
  await page.locator('.pgroup.proj[data-project="Lantern"] .proj-head').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide from sidebar' }).click();
  await page.locator('.pgroup.proj[data-project="Lantern"]').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.side .proj-head[aria-current="page"], .side .srow.job[aria-current="page"]').count(), 1, 'another project is open');

  // ---- Every icon in the sidebar is centred in its button, from its pixels. ----
  await page.locator('.pgroup.proj[data-project="Surfers"] .proj-head').click();
  await job(real.id).click();
  await page.locator('.task-panel').waitFor();
  await page.mouse.move(700, 500);
  await wait(400);
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await wait(250);
    const all = await measure(page);
    const side = all.filter((m) => m.box.x + m.box.w <= 302);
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
  near((await box('.side')).w, 302, 'open again, the list is back at its width');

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
