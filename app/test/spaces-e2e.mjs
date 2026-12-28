// Crews and Projects (owner's pick 2026-12-20), on the fake engine:
//   - a mini capsule on the sidebar's left edge picks Crews (who you talk to: crew with no repo, and groups) or
//     Projects (crew with a repo): two dots that grow into two round buttons when pointed at (owner's pick
//     2026-12-21), and it marks what waits in the other space;
//   - Projects lists each project as a heading you can fold, with its jobs under it: one line each, status and title,
//     in sections (Needs you, Ready, Working, Idle, Resolved), with when each task last replied;
//   - there is no row of job tabs any more, in the project's chat or in an open job;
//   - each space remembers what you had open, and the rail follows whatever opens (⌘K, a card in a chat);
//   - ⌘\ closes the sidebar and opens it again at its width (the rest of that is in corners-e2e);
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
import { testPort } from './test-port.mjs';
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
  const rail = (s) => page.locator(`.rail-btn[data-space="${s}"]`);
  const away = async () => { await page.mouse.move(700, 500); await wait(450); };
  const go = async (s) => { await rail(s).click(); await away(); };
  const bg = (sel) => page.locator(sel).first().evaluate((el) => getComputedStyle(el).backgroundColor);
  const token = (name) => page.evaluate((n) => { const p = document.createElement('i'); p.style.background = `var(${n})`; document.querySelector('.side').append(p); const c = getComputedStyle(p).backgroundColor; p.remove(); return c; }, name);
  const box = (sel) => page.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; });
  const boxes = (sel) => page.locator(sel).evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; }));
  // The fold shows while the pointer is on its heading.
  const foldOf = async (name) => { await page.locator(`.pgroup.proj[data-project="${name}"] .proj-head`).hover(); await page.locator(`.pgroup.proj[data-project="${name}"] .proj-fold`).click(); };
  const names = (sel) => page.locator(sel).allInnerTexts().then((l) => l.map((x) => x.trim()));
  const title = () => page.locator('nav.side').getAttribute('aria-label');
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

  // One top line, 26px down across the whole window: the traffic lights (x 20-80, drawn by the Mac), the button that
  // closes the sidebar (88-124), the switch, Search and New, and the chat's own pill.
  const track = await box('.rail-tabs');
  near(track.l, 132, 'the switch starts 8px after the sidebar\'s button'); near(track.h, 36, 'the switch is 36px tall'); near(track.cy, 26, 'the switch is on the top line');
  assert.equal(await page.locator('.rail-tabs').evaluate((el) => getComputedStyle(el).borderTopLeftRadius), '999px', 'a capsule');
  const btns = await boxes('.rail-btn');
  assert.equal(btns.length, 2);
  for (const b of btns) (near(b.w, 32, 'switch button width'), near(b.h, 28, 'switch button height'), near(b.cy, 26, 'switch button on the top line'));
  near(btns[0].l - track.l, 4, 'first button 4px in'); near(track.r - btns[1].r, 4, 'last button 4px in'); near(btns[1].l - btns[0].r, 2, 'buttons 2px apart');
  assert.equal(await bg('.rail-drop'), await token('--sel'), 'the list you are in is filled');
  const plus = await box('.side-bar .iconbtn[aria-label="New"]');
  const search = await box('.side-bar .iconbtn[aria-label="Search"]');
  near(plus.cy, 26, 'New is on the top line'); near(search.cy, 26, 'Search is on the top line');
  near(plus.cx, 276, 'New is centred on the badges\' line'); near(search.cx, 232, 'Search is 8px before New');
  near((await box('.head-pill')).cy, 26, 'the chat\'s pill is on the top line');
  // The rows: 8px in on both sides, and New ends 4px inside them.
  const face = await box('.side-scroll .prow .prow-av');
  const row0 = await box('.side-scroll .prow');
  near(row0.l, 8, 'rows start 8px in'); near(row0.r, 294, 'rows end 8px before the edge'); near(face.l, 16, 'faces start 8px into the row');
  near(row0.t, 56, 'the first row starts 4px under the top band');
  // You, at the bottom left, on the same lines: your face under the faces, Settings under New. No plan usage there.
  const me0 = await box('.side .me .avatar, .side .me-btn .ra-tile');
  const gear0 = await box('.side .side-gear');
  near(me0.cx, 28, 'your face is on the marks\' line'); near(gear0.cx, 276, 'Settings is under New'); near(me0.cy, gear0.cy, 'your face and Settings are level');
  assert.equal(await page.locator('.side-foot [data-usage-dock], .side-foot .ring').count(), 0, 'no plan usage at the bottom left');
  await shoot('crews');
  await noSideways('Crews');

  // ---- Projects: a job starts in a project's chat; the fake engine runs it to Ready. ----
  await go('projects');
  assert.equal(await title(), 'Projects');
  assert.equal(await rail('projects').getAttribute('aria-pressed'), 'true');
  assert.deepEqual((await names('.side-scroll .proj-head .prow-name')).sort(), ['Harbour', 'Lantern', 'Surfers']);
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

  // Under Surfers, in sections: needs you, ready, working, idle and resolved, the latest reply on top. The last two start folded.
  const surfersBlock = page.locator('.pgroup.proj[data-project="Surfers"]');
  const heads = () => surfersBlock.locator('.ssec-h').evaluateAll((els) => els.map((e) => `${e.children[0].textContent} ${e.children[1].textContent} ${e.getAttribute('aria-expanded')}`));
  assert.deepEqual(await heads(), ['Needs you 2 true', 'Ready 2 true', 'Working 2 true', 'Idle 2 false', 'Resolved 24 false']);
  const order = await surfersBlock.locator('.srow.job[data-job]').evaluateAll((els) => els.map((e) => e.dataset.job));
  assert.deepEqual(order, ['x-need', 'x-stop', real.id, 'x-ready', 'x-work1', 'x-work2']);
  assert.equal(await page.locator('.pgroup.proj:not([data-project="Surfers"]) .srow').count(), 0, 'only the project you are in lists its tasks');
  // A mark per state, never two alike.
  const markOf = (id) => job(id).locator('.sicon').getAttribute('class');
  assert.match(await markOf('x-need'), /mk-needs/); assert.match(await markOf('x-stop'), /mk-failed/); assert.match(await markOf('x-ready'), /mk-ready/); assert.match(await markOf('x-work1'), /mk-working/);
  // One line, 32px, or two when it is yours to act on; every row says when it last replied.
  const rows = await boxes('.pgroup.proj[data-project="Surfers"] .srow.job[data-job]');
  const two = await surfersBlock.locator('.srow.job[data-job]').evaluateAll((els) => els.map((e) => e.classList.contains('two')));
  rows.forEach((r, i) => near(r.h, two[i] ? 50 : 32, 'row height'));
  assert.equal(await job('x-stop').locator('.srow-says').innerText(), 'The signing profile has expired.');
  assert.equal(await surfersBlock.locator('[data-section="working"] .srow-says').count(), 0, 'no second line on a working task');
  assert.equal(await surfersBlock.locator('.srow.job[data-job] .srow-at').count(), rows.length);
  assert.equal(await job('x-stop').locator('.srow-at').innerText(), '3h');
  for (const t of await boxes('.pgroup.proj[data-project="Surfers"] .srow-at')) near(t.r, 285, 'times end on one line');
  // The mark sits under the project's face, the title under its name, and both on one line with the time.
  const headFace = await box('.pgroup.proj[data-project="Surfers"] .proj-head .avatar');
  const headName = await page.locator('.pgroup.proj[data-project="Surfers"] .proj-head .prow-name').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; });
  const marks = await boxes('.pgroup.proj[data-project="Surfers"] .srow.job[data-job] > .sicon');
  const tops = await boxes('.pgroup.proj[data-project="Surfers"] .srow.job[data-job] .srow-top');
  const titles = await boxes('.pgroup.proj[data-project="Surfers"] .srow.job[data-job] .srow-name');
  near(headFace.w, 24, 'a project\'s face is 24px');
  for (const m of marks) (near(m.cx, headFace.cx, 'status mark under the project\'s face'), near(m.w, 24, 'status box'));
  marks.forEach((m, i) => near(m.cy, tops[i].cy, 'mark, title and time on one line'));
  for (const t of titles) near(t.l, headName, 'task title under the project\'s name');
  // A section's words start where the marks' circles do.
  const firstWord = await box('.pgroup.proj[data-project="Surfers"] .ssec-h > span');
  near(firstWord.l, 20, 'section names start 20px in');
  // A long title is cut before the time.
  const long = await job('x-work2').evaluate((el) => { const n = el.querySelector('.srow-name'); return { cut: n.scrollWidth > n.clientWidth, r: n.getBoundingClientRect().right, at: el.querySelector('.srow-at').getBoundingClientRect().left }; });
  assert.ok(long.cut && long.r <= long.at - 5.5, 'a long title is cut before the time');
  near(marks[0].cx, 28, 'faces and status marks centre 28px from the edge'); near(headName, 48, 'names and titles start at 48px');
  // The heading: face and name on one line, 36px tall; the fold shows at its end while you point at it, a 28px round target.
  await page.locator('.pgroup.proj[data-project="Surfers"] .proj-head').hover();
  const head = await box('.pgroup.proj[data-project="Surfers"] .proj-head');
  const fold = await box('.pgroup.proj[data-project="Surfers"] .proj-fold');
  near(head.h, 36, 'a project heading is 36px');
  near(fold.w, 28, 'fold width'); near(fold.h, 28, 'fold height'); near(fold.cx, 276, 'the fold is on the badges\' line');
  near(fold.cy, head.cy, 'fold on the heading\'s middle'); near(headFace.cy, head.cy, 'face on the heading\'s middle');
  near((await box('.pgroup.proj[data-project="Surfers"] .ssec-h')).t, head.b + 4, 'the first section sits 4px under its project');
  await page.mouse.move(900, 600);
  // How much is new in a job, at the end of its row: two replies since you last looked. Its title turns bold.
  assert.equal((await job('x-work1').locator('.nb').innerText()).trim(), '2');
  near((await box('.srow.job[data-job="x-work1"] .nb')).r, 241, 'counts sit just before the time');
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

  // Idle holds what is over and what nobody touched in two weeks, and says how many of those still wait for you.
  const section = (s) => surfersBlock.locator(`[data-section="${s}"]`);
  assert.equal(await section('idle').locator('.ssec-note').innerText(), '1 still waiting');
  await section('idle').locator('.ssec-h').click();
  assert.match(await markOf('x-merged'), /mk-idle/); assert.match(await markOf('x-old'), /mk-waiting/);
  await shoot('projects-idle');
  // Resolving the finished ones asks first, and leaves the one that waits alone.
  const resolved = [];
  await page.route('**/api/tasks/*/done', (r) => { resolved.push(r.request().url().split('/').at(-2)); return r.fulfill({ json: {} }); });
  await section('idle').locator('.more', { hasText: 'Resolve 1 finished' }).click();
  assert.deepEqual(resolved, [], 'it asks first');
  await page.locator('.dialog').getByRole('button', { name: 'Resolve', exact: true }).click();
  for (let i = 0; i < 50 && !resolved.length; i++) await wait(50);
  assert.deepEqual(resolved, ['x-merged']);
  await page.unroute('**/api/tasks/*/done');
  await page.locator('.dialog').waitFor({ state: 'detached' });
  await section('idle').locator('.ssec-h').click();
  assert.equal(await section('idle').locator('.srow.job').count(), 0, 'folded again');
  // Resolved shows the latest 20 and offers the rest.
  await section('resolved').locator('.ssec-h').click();
  assert.equal(await surfersBlock.locator('.srow.job[data-job^="x-done"]').count(), 20);
  const all = section('resolved').locator('.more', { hasText: 'Show all 24' });
  const allText = await all.locator('.srow-name').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; });
  near(allText, headName, '"Show all" starts under the titles');
  await all.click();
  assert.equal(await surfersBlock.locator('.srow.job[data-job^="x-done"]').count(), 24);
  await shoot('projects-resolved');
  await section('resolved').locator('.ssec-h').click();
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
  // Something is new in Projects (two replies in a job) and two jobs there need you: the switch counts what is new, and
  // its name says both.
  assert.equal((await rail('projects').locator('.rail-nb').innerText()).trim(), '2', 'the switch counts what is new in Projects');
  assert.match(await rail('projects').getAttribute('aria-label'), /2 new · 2 need you/);
  const nb = await box('.rail-btn[data-space="projects"] .rail-nb');
  const pb = await box('.rail-btn[data-space="projects"]');
  near(nb.r - pb.r, 12, 'the count hangs off the button\'s corner'); near(pb.t - nb.t, 10, 'and above it');
  const branch = await box('.rail-btn[data-space="projects"] > svg');
  assert.ok(nb.l >= branch.r + 2, 'clear of the icon');
  await shoot('crews-with-mark');
  await go('projects');
  await page.locator('.task-panel').waitFor();
  assert.equal(await job(real.id).getAttribute('aria-current'), 'page', 'back in the job you left');
  assert.equal(await rail('projects').locator('.rail-need, .rail-nb').count(), 0, 'no mark on the space you are in');

  // ---- Another project shows only its heading, which speaks for its tasks; its fold opens them beside yours. ----
  const tasksIn = (name) => page.locator(`.pgroup.proj[data-project="${name}"] .srow.job[data-job]`);
  assert.equal(await tasksIn('Harbour').count(), 0);
  assert.equal(await page.locator('.pgroup.proj[data-project="Lantern"] .proj-head .need-mark').count(), 1, 'a folded project shows that a task of its needs you');
  assert.equal(await page.locator('.pgroup.proj[data-project="Harbour"] .proj-head .need-mark').count(), 0);
  await shoot('projects-folded');
  await foldOf('Harbour');
  assert.equal(await tasksIn('Harbour').count(), 2);
  assert.equal(await page.locator('.task-panel').count(), 1, 'opening its list does not open the project');
  await page.reload();
  await tasksIn('Harbour').first().waitFor();
  assert.equal(await title(), 'Projects', 'kept across a restart, and the list is the open task\'s');
  await foldOf('Harbour');
  assert.equal(await tasksIn('Harbour').count(), 0);
  // The one you are in folds too.
  await foldOf('Surfers');
  assert.equal(await tasksIn('Surfers').count(), 0);
  await foldOf('Surfers');

  // ---- The rail follows whatever opens: ⌘K to a crew lands in Crews. ----
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.type('Spending');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Message Spending Tracker' }).waitFor();
  assert.equal(await title(), 'Crews');
  assert.equal(await rail('crews').getAttribute('aria-pressed'), 'true');

  // ---- Hiding the open project keeps you in Projects, on the next project (not thrown into Crews). ----
  await go('projects');
  await page.locator('.pgroup.proj[data-project="Lantern"] .proj-head').click();
  await page.getByRole('textbox', { name: 'Message Lantern' }).waitFor();
  await page.locator('.pgroup.proj[data-project="Lantern"] .proj-head').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide from sidebar' }).click();
  await page.locator('.pgroup.proj[data-project="Lantern"]').waitFor({ state: 'detached' });
  assert.equal(await title(), 'Projects', 'still in Projects after hiding the open project');
  assert.equal(await rail('projects').getAttribute('aria-pressed'), 'true');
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

  // ---- The drop of glass behind the picked half: it slides over on any change, turns back midway, and rests exactly
  //      behind the icon. The list changes at once. ----
  await page.addInitScript(() => {
    window.__slides = 0;
    const play = Element.prototype.animate;
    Element.prototype.animate = function (...a) { if (this.classList.contains('rail-drop')) window.__slides++; return play.apply(this, a); };
  });
  const slides = () => page.evaluate(() => window.__slides);
  const moving = () => page.locator('.rail-drop').evaluate((el) => el.getAnimations().length);
  const rests = async (s) => {
    await page.waitForFunction(() => !document.querySelector('.rail-drop').getAnimations().length);
    const d = await box('.rail-drop'); const b = await box(`.rail-btn[data-space="${s}"]`); const i = await box(`.rail-btn[data-space="${s}"] > svg`);
    for (const k of ['l', 'r', 't', 'b']) near(d[k], b[k], `the drop fills the ${s} half (${k})`, 0.01);
    near(d.cx, i.cx, `the drop is centred behind the ${s} icon`, 0.01); near(d.cy, i.cy, `the drop is centred behind the ${s} icon`, 0.01);
  };
  for (const s of ['crews', 'projects']) {
    await go(s);
    await rests(s);
    await page.reload();
    await page.locator('.side .prow').first().waitFor();
    await wait(400);
    assert.equal(await title(), s === 'crews' ? 'Crews' : 'Projects');
    assert.equal(await slides(), 0, `nothing slides on launch (${s})`);
    await rests(s);
  }
  // Clicked: the list is the other one in the same frame, with the drop still on its way. Clicked again halfway, it
  // carries on from where it is.
  const turn = await page.evaluate(async () => {
    const btn = (s) => document.querySelector(`.rail-btn[data-space="${s}"]`);
    const drop = document.querySelector('.rail-drop');
    const now = () => { const m = new DOMMatrix(getComputedStyle(drop).transform); return { x: m.e, w: m.a, h: m.d }; };
    btn('crews').click();
    await new Promise((r) => requestAnimationFrame(r));
    const title = document.querySelector('nav.side').getAttribute('aria-label');
    const a = drop.getAnimations()[0];
    a.pause(); a.currentTime = 110;
    const before = now();
    btn('projects').click();
    await new Promise((r) => queueMicrotask(r));
    const b = drop.getAnimations()[0];
    b.pause(); b.currentTime = 0;
    const after = now();
    b.play();
    return { title, before, after, fresh: a !== b };
  });
  assert.equal(turn.title, 'Crews', 'the list changes at once');
  assert.ok(turn.fresh, 'the second click plays a new slide');
  assert.ok(turn.before.x > 4 && turn.before.x < 30 && turn.before.w > 1.1 && turn.before.h < 1, `halfway it is stretched: ${JSON.stringify(turn.before)}`);
  for (const k of ['x', 'w', 'h']) near(turn.after[k], turn.before[k], `it turns back from where it is (${k})`, 0.05);
  await rests('projects');
  // From elsewhere: a crew opened with ⌘K.
  const n = await slides();
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.type('Spending');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Message Spending Tracker' }).waitFor();
  assert.equal(await slides(), n + 1, 'it slides when something else changes the list');
  await rests('crews');
  // Pressing gives the icon a push, never the mark on the corner.
  const mark0 = await box('.rail-btn[data-space="projects"] .rail-nb, .rail-btn[data-space="projects"] .rail-need');
  await rail('projects').hover(); await page.mouse.down(); await wait(200);
  const mark1 = await box('.rail-btn[data-space="projects"] .rail-nb, .rail-btn[data-space="projects"] .rail-need');
  near(mark1.cx, mark0.cx, 'the mark stays still while pressed', 0.01); near(mark1.w, mark0.w, 'the mark keeps its size while pressed', 0.01);
  await page.mouse.up(); await away();
  await rests('projects');
  // Reduce motion: straight there. Reduce transparency: a flat fill.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const m = await slides();
  await rail('crews').click();
  assert.equal(await moving(), 0, 'no slide with Reduce motion');
  assert.equal(await slides(), m);
  await rests('crews');
  // As the page started. null would take over this computer's own setting, and GitHub's Macs have Reduce motion on.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => document.documentElement.classList.add('less-glass'));
  assert.deepEqual(await page.locator('.rail-drop').evaluate((el) => { const c = getComputedStyle(el); return [c.backgroundImage, c.boxShadow, getComputedStyle(el.firstElementChild).display]; }), ['none', 'none', 'none'], 'flat with Reduce transparency');
  await page.evaluate(() => document.documentElement.classList.remove('less-glass'));
  await go('projects');

  // ---- ⌘\ closes the sidebar and opens it again as it was. ----
  await page.keyboard.press(`${MOD}+\\`);
  await wait(300);
  assert.equal(await page.locator('.side').evaluate((el) => getComputedStyle(el).display), 'none', 'closed, the sidebar is gone');
  await shoot('closed');
  await page.keyboard.press(`${MOD}+\\`);
  await wait(300);
  assert.equal(await title(), 'Projects');
  near((await box('.side')).w, 302, 'open again, the list is back at its width');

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
