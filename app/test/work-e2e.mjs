// The Work column beside a project's chat (owner's pick 2026-12-28, "B"), on the fake engine:
//   - what needs you, what is ready, what is working, then one line for what rests; answers, Merge and Changes sit
//     right in the rows, and only one button on the screen is the black one;
//   - a press opens a task in the chat's place, the list stays beside it with that task marked, and Back, Esc or the
//     project's name go back;
//   - its changes open where the list was, "‹ Work" brings the list back, and Merge is only there meanwhile;
//   - Details is the other word, from the project's name too; Esc goes back to Work; you can put the column away, and a
//     narrow window keeps it behind the word Work;
//   - a crew member with no repo has no Work;
//   - every measure is taken from the page, and each icon is centred from its drawn pixels.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/work-e2e.mjs   (or make work-e2e)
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
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-work-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const repo = path.join(root, 'surfers'); fs.mkdirSync(repo);
{
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t.t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\n'); g('add', '-A'); g('commit', '-qm', 'one');
}
const port = testPort(8850, 100);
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
  const movie = await api('POST', '/api/projects', { name: 'Movie' });
  const surfers = await api('POST', '/api/projects', { name: 'Surfers', folders: [repo] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  // The scene: more tasks than the fake engine makes, in every status, put on top of the real state. `real` is the one
  // the fake engine really ran (it has changes to look at); the rest only fill the list.
  let real = null;
  // Replies that come in one task while you look at the list, and where a task of the scene is once it moved on.
  let later = 0;
  const nowAt = {};
  const extra = (id, title, status, at, more = {}) => ({ ...real, id, projectId: surfers.id, title, status, createdAt: at, updatedAt: at, readyAt: status === 'ready' ? at : undefined, seenAt: at + 1, repliedAt: at, settled: undefined, question: undefined, summary: undefined, line: undefined, ...more });
  const pr = (id, taskId, number, checks) => ({ id, projectId: surfers.id, taskId, folderName: 'surfers', host: 'github', number, url: 'https://github.com/me/surfers/pull/' + number, title: 'PR ' + number, state: 'open', checks, headSha: 'abc', branch: taskId === real.id ? real.branch : 'feature/' + id, base: 'main', mergeable: 'clean', updatedAt: Date.now() });
  await routeScene(page, (s) => {
    if (!real) return;
    const t0 = real.createdAt;
    for (const t of s.tasks) if (t.id === real.id) Object.assign(t, { title: 'Open saved routes', summary: 'Saved routes open with no signal.' });
    s.tasks = [
      ...s.tasks,
      extra('x-need', 'Sidebar search', 'needs', t0 - 10, { question: { id: 'q1', kind: 'question', text: 'Search the messages too?', options: ['Yes', 'Only names'] } }),
      extra('x-work1', 'Pinned row air', 'working', t0 - 20),
      extra('x-work2', 'A task with a very long title that has to go on to a second line before the end of the column', 'working', t0 - 30),
      extra('x-ready', 'Bump deps', 'ready', t0 - 40, { summary: 'Six packages, all tests pass.' }),
      extra('x-wait', 'New icons', 'ready', t0 - 45, { summary: 'Five icons.' }),
      extra('x-old', 'Windows installer icon', 'needs', t0 - 61 * 864e5),
      extra('x-merged', 'Smart links', 'ready', t0 - 864e5, { settled: { kind: 'merged', at: t0 } }),
      ...Array.from({ length: 24 }, (_, i) => extra('x-done' + i, 'Resolved task ' + (i + 1), 'done', t0 - 100 - i)),
    ];
    s.prs = [pr('pr1', real.id, 231, 'pass'), pr('pr2', 'x-ready', 232, 'pass'), pr('pr3', 'x-wait', 233, 'pending')];
    // Two replies in one task since you last looked at it, and a progress note, which never counts.
    const say = (n, role, more = {}) => ({ id: 'xw' + n, projectId: surfers.id, taskId: 'x-work1', role, text: 'Words ' + n, at: t0 - 18 + n, ...more });
    s.messages.push(say(1, 'assistant'), say(2, 'user'), say(3, 'assistant', { progress: true }), say(4, 'assistant'));
    for (const t of s.tasks) if (nowAt[t.id]) t.status = nowAt[t.id];
    for (let i = 0; i < later; i++) s.messages.push(say(5 + i * 2, 'user'), say(6 + i * 2, 'assistant'));
  });
  // The host's answers about the pull request the scene makes up.
  const file = (name, i) => ({ path: 'src/' + name, added: 2, removed: 1, status: 'M', patch: `@@ -1,2 +1,3 @@\n const a = ${i};\n-const b = 2;\n+const b = 3;\n+const c = 4;` });
  await page.route('**/api/prs/pr1/details*', (x) => x.fulfill({ json: { prId: 'pr1', checks: [], reviews: [], comments: [], at: Date.now() } }));
  await page.route('**/api/prs/pr1/changes', (x) => x.fulfill({ json: { source: 'host', taskId: real.id, folderName: 'surfers', baseBranch: 'main', files: ['planner.ts', 'store.ts', 'offline.ts'].map(file) } }));
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await wait(200);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await wait(100);
  };
  const still = async () => { await page.mouse.move(700, 5); await wait(120); await calm(page); };
  const boxOf = (l) => l.evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; });
  const box = (sel) => boxOf(page.locator(sel).first());
  const textLeft = (l) => l.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; });
  const panel = page.locator('#side-panel');
  const task = (id) => panel.locator(`.wrow[data-task="${id}"]`);
  const word = (name) => panel.getByRole('tab', { name });
  const on = async (name) => assert.equal(await word(name).getAttribute('aria-selected'), 'true', `${name} is the open word`);
  const black = () => page.locator('.btn:not(.quiet):not(:disabled)').evaluateAll((els) => els.filter((e) => e.getClientRects().length && !e.closest('[inert]')).map((e) => e.getAttribute('aria-label') || e.textContent.trim()));
  const noSideways = async (what) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll('.panel-body, .main .scroll, .prw')].some((e) => e.scrollWidth > e.clientWidth + 1)), false, `nothing runs off sideways (${what})`);
  const crew = (name) => page.locator('.side .prow', { hasText: name }).first();
  const centred = async (where) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await wait(150);
      const all = (await measure(page)).filter((m) => m.box.x > 272);
      assert.deepEqual(all.filter((m) => off(m)).map((m) => `${m.what} dx ${m.dx?.toFixed(2)} dy ${m.dy?.toFixed(2)}`), [], `${where}: every icon is centred (${scheme})`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };

  // ---- A project's Work is there by itself. With no task yet it says so in one line. ----
  await crew('Surfers').click();
  await panel.locator('.work-none').waitFor();
  const msg = page.getByRole('textbox', { name: 'Message Surfers' });
  await msg.fill('Fix the pin order');
  await msg.press('Enter');
  for (let i = 0; i < 300 && !real; i++) {
    const st = await api('GET', '/api/state');
    const t = st.tasks.find((x) => x.projectId === surfers.id && x.status === 'ready');
    if (t && !st.projects.find((p) => p.id === surfers.id).leadBusy) real = t;
    else await wait(100);
  }
  assert.ok(real, 'the task finished');
  await api('POST', `/api/projects/${surfers.id}/seen`).catch(() => {});
  await task('x-need').waitFor();
  await still();

  // ---- The column: full height at the right edge, its words on the top line. ----
  const col = await box('#side-panel .panel-in');
  near(col.w, 352, 'the column is 352px'); near(col.r, 1440, 'at the window\'s edge'); near(col.t, 0, 'from the top'); near(col.b, 900, 'to the bottom');
  const main = await box('.main');
  near(main.r, col.l, 'the chat ends where the column starts');
  const x0 = col.l + 25; // the line, then 24px
  near(await textLeft(word('Work')), x0, 'the words start 24px in'); near((await boxOf(word('Work'))).cy, 26, 'on the top line'); near((await box('.head-pill')).cy, 26, 'with the chat\'s name');
  await on('Work');
  // ---- The rows. ----
  assert.deepEqual(await panel.locator('.work h3').allInnerTexts(), ['Needs you', 'Ready', 'Working']);
  const order = await panel.locator('.wrow').evaluateAll((els) => els.map((e) => e.dataset.task));
  assert.deepEqual(order, ['x-need', real.id, 'x-ready', 'x-wait', 'x-work1', 'x-work2']);
  const rest = panel.locator('.work-more.rest');
  assert.equal((await rest.innerText()).replace(/\s+/g, ' ').trim(), '26 idle and resolved 1 still waiting');
  const markOf = (id) => task(id).locator('.sicon').getAttribute('class');
  assert.match(await markOf('x-need'), /mk-needs/); assert.match(await markOf('x-ready'), /mk-ready/); assert.match(await markOf('x-work1'), /mk-working/);
  // Marks on one line down the list, each on its title's first line; headings start with the marks, words with the titles.
  const title = 24 + 18 + 12;
  for (const id of order) {
    const m = await boxOf(task(id).locator('.sicon')), t = task(id).locator('.wrow-t');
    near(m.l, x0, `${id}: its mark`); near(m.w, 18, 'a mark is 18px');
    near(await textLeft(t), col.l + 1 + title, `${id}: its title starts 12px after`);
    near(m.cy, (await boxOf(t)).t + 10, `${id}: the mark is on the title's first line`);
  }
  for (const h of await panel.locator('.work h3').all()) near(await textLeft(h), x0, 'headings start with the marks');
  near(await textLeft(rest.locator('span').first()), col.l + 1 + title, 'what rests starts with the titles');
  const lines = await boxOf(task('x-work2').locator('.wrow-t'));
  near(lines.h, 40, 'a long title takes a second line'); assert.ok(lines.r <= col.r - 23.5, 'and stops 24px before the edge');
  // What each says: what it made, or what it waits for.
  assert.equal(await task('x-ready').locator('.wrow-ln').innerText(), 'Six packages, all tests pass.');
  assert.match(await task('x-wait').locator('.wrow-ln').innerText(), /check/i);
  // Its buttons: only what can go in has Merge, and only the first of them is the black one.
  assert.deepEqual(await task('x-need').locator('.answers button').allInnerTexts(), ['Yes', 'Only names']);
  assert.deepEqual(await task(real.id).locator('.wrow-acts button').allInnerTexts(), ['Merge', 'Changes']);
  assert.equal(await task('x-wait').locator('.wrow-acts').count(), 0, 'checks still run: no Merge yet');
  assert.deepEqual((await black()).map((x) => x.replace(/\s+/g, ' ')), ['Merge'], 'one black button on the screen');
  for (const b of await panel.locator('.wrow button.btn').all()) near((await boxOf(b)).h, 28, 'its buttons are 28px');
  // Pointing at a row moves nothing on it; its mark says when it last replied.
  const calmRow = await boxOf(task('x-ready'));
  await task('x-ready').locator('.wrow-ln').hover(); await wait(200);
  assert.deepEqual(await boxOf(task('x-ready')), calmRow, 'nothing on the row moves');
  await task('x-ready').locator('.sicon').hover();
  await page.locator('.tip-bubble.on', { hasText: /^Ready · last reply / }).waitFor();
  await still();
  await noSideways('Work');
  await shoot('work');
  await centred('Work');

  // ---- How much is new in a task: a plain number that rolls when another reply comes, on a badge that never moves. ----
  const count = task('x-work1').locator('.nb');
  assert.equal((await count.innerText()).trim(), '2');
  assert.equal(await task('x-work2').locator('.nb').count(), 0, 'nothing new, no count');
  // Records frames until `done`, and half a second more.
  const film = async (id, sel, act, done) => {
    await calm(page);
    await page.evaluate(({ id, sel }) => {
      const seen = (window.film = []);
      const t0 = performance.now();
      window.enough = 0;
      const look = () => {
        const el = document.querySelector(`#side-panel .wrow[data-task="${id}"] ${sel}`);
        if (el) {
          const r = el.getBoundingClientRect(), digit = el.querySelector('.num em > em'), line = el.querySelector('.run');
          seen.push({ text: el.innerText.trim(), l: r.left, w: r.width, h: r.height, y: digit ? new DOMMatrix(getComputedStyle(digit).transform).f : null, mark: /mk-(\w+)/.exec(el.className)?.[1], from: !!el.querySelector('.was'), line: line ? parseFloat(getComputedStyle(line).strokeDasharray) : null });
        }
        if (performance.now() - t0 < 4000 && !(window.enough && performance.now() - window.enough > 600)) requestAnimationFrame(look);
      };
      look();
    }, { id, sel });
    await act();
    await done();
    await page.evaluate(() => (window.enough = performance.now()));
    await wait(750);
    return page.evaluate(() => window.film);
  };
  // Anything that makes the server say its state changed.
  let n = 0;
  const poke = () => api('PATCH', '/api/projects/' + movie.id, { job: 'Finds films ' + n++ });
  const oneMore = () => film('x-work1', '.nb', () => (later++, poke()), () => count.filter({ hasText: String(2 + later) }).waitFor());
  const seen = await oneMore();
  const moved = seen.filter((f) => f.y !== null);
  assert.ok(moved.length > 2 && Math.max(...moved.map((f) => f.y)) > 1, 'the new digit comes up from below: ' + JSON.stringify(moved.slice(0, 4)));
  for (const f of seen) (near(f.w, seen[0].w, 'the badge keeps its size'), near(f.l, seen[0].l, 'and its place'), assert.ok(['2', '3'].includes(f.text), 'read as one number: ' + f.text));
  assert.equal(await count.locator('em').count(), 0, 'plain text once it is over');
  assert.equal(await count.getAttribute('aria-label'), '3 new');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal((await oneMore()).filter((f) => f.y !== null).length, 0, 'with Reduce motion it just changes');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // A task moves on: its mark turns from the one it had, in a box that never changes, and ends as the plain drawing.
  const turns = (id, status, mark) => film(id, '.sicon', () => ((nowAt[id] = status), poke()), () => task(id).locator(`.mk-${mark}`).waitFor());
  const plain = (id) => task(id).locator('.sicon svg').evaluate((el) => el.innerHTML);
  const ready = await turns('x-work2', 'ready', 'ready');
  const way = ready.filter((f) => f.from);
  assert.ok(way.length > 2 && way.every((f) => f.mark === 'ready'), 'the mark turns: ' + JSON.stringify(ready.slice(0, 3)));
  assert.ok(way.some((f) => f.line > 11.5 && f.line <= 44), 'its line closes into a ring: ' + way.map((f) => f.line));
  for (const f of ready) (near(f.w, ready[0].w, 'the mark keeps its size'), near(f.h, ready[0].h, 'its height'), near(f.l, ready[0].l, 'and its place'));
  assert.equal(await plain('x-work2'), await plain('x-ready'), 'at rest it is the plain drawing');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal((await turns('x-work2', 'needs', 'needs')).filter((f) => f.from).length, 0, 'with Reduce motion it just changes');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await turns('x-work2', 'working', 'working');
  assert.equal(await plain('x-work2'), await plain('x-work1'));

  // ---- What rests waits behind its line, and stays open for next time. ----
  await rest.click(); await still();
  assert.match(await markOf('x-merged'), /mk-idle/); assert.match(await markOf('x-old'), /mk-waiting/);
  assert.equal(await panel.locator('.wrow[data-task^="x-done"]').count(), 20, 'the latest 20 resolved');
  await panel.locator('.work-more', { hasText: 'Show all 24 resolved' }).click();
  assert.equal(await panel.locator('.wrow[data-task^="x-done"]').count(), 24);
  // Resolving the finished ones asks first, and leaves the one that waits alone.
  const resolved = [];
  await page.route('**/api/tasks/*/done', (r) => { resolved.push(r.request().url().split('/').at(-2)); return r.fulfill({ json: {} }); });
  await panel.locator('.work-more', { hasText: 'Resolve 1 finished' }).click();
  assert.deepEqual(resolved, [], 'it asks first');
  await page.locator('.dialog').getByRole('button', { name: 'Resolve', exact: true }).click();
  for (let i = 0; i < 50 && !resolved.length; i++) await wait(50);
  assert.deepEqual(resolved, ['x-merged']);
  await page.unroute('**/api/tasks/*/done');
  await page.locator('.dialog').waitFor({ state: 'detached' });
  await rest.click();
  assert.equal(await panel.locator('.wrow').count(), 6, 'folded again');

  // ---- An answer goes from the row, without opening the task. ----
  const answered = [];
  await page.route('**/api/tasks/x-need/answer', (r) => { answered.push(r.request().postDataJSON()); return r.fulfill({ json: {} }); });
  await task('x-need').getByRole('button', { name: 'Only names' }).click();
  for (let i = 0; i < 80 && !answered.length; i++) await wait(50);
  assert.equal(answered.length, 1, 'the answer was sent once');
  assert.equal(await page.locator('.task-panel').count(), 0, 'and the task did not open');

  // ---- Open a task: a press anywhere on its row, its question's words too. The list stays beside it. ----
  await task('x-need').locator('.wrow-m').click({ position: { x: 60, y: 32 } });
  const pill = page.locator('.task-panel .task-pill');
  await pill.filter({ hasText: 'Sidebar search' }).waitFor();
  await task(real.id).locator('.wrow-t').click();
  await pill.filter({ hasText: 'Open saved routes' }).waitFor();
  await still();
  assert.equal(await panel.locator('.wrow.on').count(), 1, 'one task is marked in the list');
  assert.equal(await task(real.id).getAttribute('class'), 'wrow ready on');
  assert.equal(await task(real.id).locator('.wrow-acts').count(), 0, 'its buttons are in its talk now');
  const pane = await box('.task-panel');
  near(pane.l, 272, 'its talk starts at the sidebar'); near(pane.r, col.l, 'and ends at the list');
  near((await boxOf(pill)).cx, (pane.l + pane.r) / 2, 'its title is in the middle of it', 1); near((await boxOf(pill)).cy, 26, 'on the top line'); near((await box('.task-panel .g-back')).cy, 26, 'with Back');
  assert.equal(await pill.locator('.sicon').count(), 1, 'its mark says where it is, with no word beside it');
  await noSideways('an open task');
  await shoot('task');
  await centred('an open task');
  // Three ways back: Back, Esc, and the project's name.
  const chat = page.getByRole('textbox', { name: 'Message Surfers' });
  await page.locator('.task-panel .g-back').click(); await chat.waitFor(); await page.locator('.task-panel').waitFor({ state: 'detached' });
  await task(real.id).click({ position: { x: 100, y: 12 } }); await pill.waitFor();
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Escape'); await page.locator('.task-panel').waitFor({ state: 'detached' });
  await task(real.id).click({ position: { x: 100, y: 12 } }); await pill.waitFor();
  await crew('Surfers').click(); await page.locator('.task-panel').waitFor({ state: 'detached' });

  // ---- Its changes stand where the list was: the top row has the way back and the one Merge, then the files by name. ----
  await task(real.id).getByRole('button', { name: 'Changes' }).click();
  const prw = page.locator('.aw.prw');
  await prw.waitFor(); await prw.locator('.prw-acts button').first().waitFor(); await still();
  await pill.filter({ hasText: 'Open saved routes' }).waitFor();
  assert.equal(await panel.evaluate((el) => el.getAttribute('aria-hidden')), 'true', 'the list makes way');
  const v = await boxOf(prw), out = prw.getByRole('button', { name: 'Back to Work' });
  near(v.r, 1440, 'the changes reach the window\'s edge'); assert.ok(v.w >= 584, `code has room (${v.w}px)`);
  near((await boxOf(out)).cy, 26, 'the way back is on the top line'); assert.equal((await out.innerText()).trim(), 'Work');
  near((await box('.prw-acts')).cy, 26, 'and so are its buttons');
  assert.deepEqual((await black()).filter((x) => /Merge/.test(x)).length, 1, 'Merge is on the screen once');
  assert.equal(await page.locator('.task-panel [data-changes]').count(), 0, 'and Changes is not offered while they are open');
  await prw.locator('.df-line.add').first().waitFor();
  assert.equal(await prw.getByRole('tab', { name: /^PR 231/ }).count(), 0, 'one pull request needs no tab');
  assert.ok(await prw.locator('.prw-files.few').count(), 'a few files are named in a row');
  assert.equal(new Set(await prw.locator('.prw-file').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top))).size, 1, 'on one line');
  near(await textLeft(prw.locator('.prw-file').first().locator('.prw-fname > span').first()), v.l + 25, 'which starts on the words\' line', 1);
  await noSideways('its changes');
  await shoot('changes');
  await centred('its changes');
  await out.click(); await prw.waitFor({ state: 'detached' });
  await task(real.id).waitFor();
  assert.equal(await pill.count(), 1, 'the task is still open');
  await page.locator('.task-panel .g-back').click(); await chat.waitFor();

  // ---- Details: the other word, or the project's name. Esc goes back to Work. ----
  await word('Details').click(); await on('Details');
  const rows = panel.locator('.ps-row');
  await rows.first().waitFor(); await still();
  for (const r of await rows.all()) { const b = await boxOf(r); near(b.h, 44, 'a Details row is 44px'); near(b.r, col.r - 12, 'and reaches the column\'s right side'); }
  for (const l of await panel.locator('.ps-row .lbl').all()) near(await textLeft(l), x0, 'its name starts with the words');
  await noSideways('Details');
  await shoot('details');
  await centred('Details');
  await panel.locator('[data-ps-more="more"]').click(); await panel.locator('.ps-back', { hasText: 'More settings' }).waitFor(); await still();
  await shoot('more');
  await panel.locator('.ps-back').click(); await rows.first().waitFor();
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Escape'); await on('Work');
  await page.locator('.head-pill').click(); await on('Details');
  await page.locator('.head-pill').click(); await on('Work');

  // ---- Put away, it stays away, also after a restart. The word Work brings it back. ----
  await page.keyboard.press(`Alt+${MOD}+Digit1`);
  const back = page.locator('.head [data-work-open]');
  await back.waitFor(); await calm(page);
  near((await box('.main')).r, 1440, 'the chat takes the room'); near((await boxOf(back)).cy, 26, 'Work is on the top line');
  assert.match(await back.getAttribute('aria-label'), /^Work, needs you/); assert.equal(await back.locator('.need-mark').count(), 1, 'with the yellow mark');
  await shoot('away');
  await page.reload(); await back.waitFor();
  assert.equal(await panel.evaluate((el) => el.classList.contains('open')), false, 'kept across a restart');
  await back.click(); await task('x-need').waitFor(); await on('Work');
  await panel.hover({ position: { x: 100, y: 500 } });
  await page.getByRole('button', { name: 'Close panel' }).click(); await back.waitFor();
  await back.click(); await task('x-need').waitFor();

  // ---- A narrow window has no room for both: the word stays, and the list opens over the chat. ----
  await page.setViewportSize({ width: 1000, height: 760 });
  await back.waitFor(); await calm(page);
  near((await box('.main')).r, 1000, 'the chat has the whole window');
  await back.click(); await task('x-need').waitFor(); await still();
  near((await box('.main')).r, 1000, 'the list lies over the chat'); near((await box('#side-panel .panel-in')).r, 1000, 'at the window\'s edge');
  await shoot('narrow');
  await page.mouse.click(420, 400); await back.waitFor();
  await back.click(); await task('x-need').waitFor(); await page.keyboard.press('Escape'); await back.waitFor();
  // Picking a task gets the list out of the way.
  await back.click(); await task(real.id).locator('.wrow-t').click(); await pill.waitFor();
  await noSideways('a narrow window');
  await page.setViewportSize({ width: 1440, height: 900 });
  await task('x-need').waitFor();

  // ---- A crew member with no repo has no tasks to list: only Details, from its name. ----
  await crew('Movie').click(); await page.getByRole('textbox', { name: 'Message Movie' }).waitFor(); await calm(page);
  assert.equal(await page.locator('[data-work-open]').count(), 0, 'no Work');
  near((await box('.main')).r, 1440, 'its chat has the whole width');
  await page.locator('.head-pill').click(); await panel.locator('.ps-row').first().waitFor();
  assert.deepEqual(await panel.getByRole('tab').allInnerTexts(), ['Details']);
  await page.locator('.head-pill').click(); await page.waitForFunction(() => !document.querySelector('#side-panel').classList.contains('open'));

  assert.deepEqual(errors, [], 'no page errors');
  console.log('work e2e ok. Screenshots in ' + shots);
} catch (e) {
  // What the window showed when it went wrong.
  for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {});
  console.error('Screenshots in ' + shots);
  throw e;
} finally {
  await browser.close();
  server.kill();
}
