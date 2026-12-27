// One crew, two chat shapes (shared/crew-chat.ts chatShape), on the fake engine: a crew with no repo has a plain chat
// (its work is one quiet line in the reply, what the work says lands in the chat, nothing opens, no task rows in the
// sidebar, no Board tab), and a crew with a repo keeps rows that open the task, which takes the chat's place.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/plain-chat-e2e.mjs   (or make plain-chat-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-plain-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'harbour-api'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init','-q','-b','main'); fs.writeFileSync(path.join(dir,'README.md'),'# x\n'); g('add','.'); g('-c','user.name=t','-c','user.email=t@t','commit','-q','-m','init');
const port = testPort(7300, 300);
const env = { ...process.env, SURFERS_ENGINE:'fake', SURFERS_DATA_DIR: path.join(root,'data'), SURFERS_PORT:String(port), SURFERS_TOKEN:'e2e', SURFERS_FILE_SECRETS:'1' };
// Set when an agent of the app runs this; the server would quit at once.
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio:['pipe','pipe','inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  assert.ok(r.ok, `${method} ${p}: ${await r.clone().text()}`);
  return r.json();
};
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' })).newPage();
  const movie = await api('POST', '/api/projects', { name: 'Movie' });
  const dev = await api('POST', '/api/projects', { name: 'Harbour Dev', folders: [dir] });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  const state = () => api('GET', '/api/state');
  const settled = async (pid) => {
    for (let i = 0; i < 300; i++) {
      const st = await state();
      const mine = st.tasks.filter((t) => t.projectId === pid);
      if (mine.length && mine.every((t) => t.status === 'ready' || t.status === 'done') && !st.projects.find((p) => p.id === pid).leadBusy) return st;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('the work never finished');
  };

  // The rail picks the list: Crews (crew with no repo, and groups) or Projects (crew with a repo).
  const rail = (space) => page.locator(`.rail-btn[data-space="${space}"]`);
  // ---- A crew with no repo: a plain chat. ----
  await rail('crews').click();
  await page.getByRole('button', { name: /^Movie\b/ }).first().click();
  const box = page.getByRole('textbox', { name: 'Message Movie' });
  await box.waitFor();
  await box.fill('Fix the seats list for Saturday');
  await box.press('Enter');
  const line = page.locator('.crew-chat .plines .pline').first();
  await line.waitFor({ timeout: 30000 });
  await shoot('plain-working');
  const st = await settled(movie.id);
  const task = st.tasks.find((t) => t.projectId === movie.id);
  // What the work said is in the chat, as the crew's own reply, in full.
  const said = st.messages.filter((m) => m.projectId === movie.id && !m.taskId && m.news);
  assert.equal(said.length, 1, 'the work speaks once in the chat');
  assert.equal(said[0].news.kind, 'said');
  const reply = page.locator('.crew-chat .reply[data-said]').first();
  await reply.waitFor({ timeout: 10000 });
  const lastOfTask = st.messages.filter((m) => m.taskId === task.id && m.role === 'assistant' && !m.progress && m.text.trim()).pop();
  assert.equal(said[0].text, lastOfTask.text, 'the reply is the task\'s own last words');
  // No rows that open, no "Done · title" label, no thread actions.
  assert.equal(await page.locator('.crew-chat .wrow').count(), 0, 'no work rows in a plain chat');
  assert.equal(await page.locator('.crew-chat .news-eye').count(), 0, 'no "Done" label over what the work said');
  // The line names the work once it is over, and its icon sits on the line's middle, in step with the bubble's text.
  await page.locator('.crew-chat .pline:not(.working)').first().waitFor({ timeout: 10000 });
  assert.equal((await line.locator('.pline-t').innerText()).trim(), task.title);
  const geo = await page.evaluate(() => {
    const row = document.querySelector('.crew-chat .pline');
    const ic = row.querySelector('.pline-ic svg, .pline-ic > *').getBoundingClientRect();
    const box = row.querySelector('.pline-ic').getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const bubble = row.closest('.reply').querySelector('.ab');
    const b = bubble.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(bubble).paddingLeft);
    return { iconDx: ic.left + ic.width / 2 - (box.left + box.width / 2), iconDy: ic.top + ic.height / 2 - (r.top + r.height / 2), textLeft: b.left + pad, lineLeft: box.left };
  });
  assert.ok(Math.abs(geo.iconDx) <= 0.5 && Math.abs(geo.iconDy) <= 0.5, `the line's icon is centred (off by ${geo.iconDx}, ${geo.iconDy})`);
  assert.ok(Math.abs(geo.textLeft - geo.lineLeft) <= 0.5, `the line starts where the bubble's text does (${geo.lineLeft} vs ${geo.textLeft})`);
  // Nothing opens: a click on the line leaves the chat alone.
  await line.click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.g-panel').count(), 0, 'a plain chat opens no task panel');
  // No task rows under the crew in the sidebar, and no board in its side panel (one page: computer, then Setup).
  assert.equal(await page.locator('.side .srow').count(), 0, 'no task rows under a plain crew');
  await page.locator('.head-pill').click();
  await page.locator('#side-panel .pn-setup-btn').waitFor();
  assert.equal(await page.locator('#side-panel [role=tab]').count(), 0, 'no tabs in the side panel');
  await page.locator('.head-pill').click();
  await shoot('plain-done');

  // ---- A crew with a repo: a project, with tasks as before. ----
  await rail('projects').click();
  await page.getByRole('button', { name: /^Harbour Dev\b/ }).first().click();
  const box2 = page.getByRole('textbox', { name: 'Message Harbour Dev' });
  await box2.waitFor();
  await box2.fill('Fix the deposit rounding');
  await box2.press('Enter');
  const row = page.locator('.crew-chat .wrow').first();
  await row.waitFor({ timeout: 30000 });
  // Where the crew chat's header pill, first bubble and message box sit, to compare the task's with.
  const frame = () => page.evaluate(() => {
    const shown = (sel) => [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length > 0);
    const mid = (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
    const box = shown('.composer').getBoundingClientRect();
    return { pill: mid(shown('.head-pill, .task-pill')), box: { left: box.left, right: box.right, bottom: box.bottom } };
  });
  const chatFrame = await frame();
  const st2 = await settled(dev.id);
  const news = st2.messages.filter((m) => m.projectId === dev.id && !m.taskId && m.news);
  assert.ok(news.length >= 1 && news.every((m) => m.news.kind !== 'said'), 'a crew with a repo gets the summary, not the full reply');
  assert.equal(await page.locator('.crew-chat .plines').count(), 0, 'no plain lines for a crew with a repo');
  // An open task takes the chat's place: one chat, one header and one message box, not half the window.
  await row.click();
  const taskPane = page.locator('.g-panel.task-panel.g-promoted');
  await taskPane.waitFor({ timeout: 10000 });
  assert.equal(await page.locator('.main.g-main-away').count(), 1, 'the crew\'s chat makes way for the task');
  const visibleBoxes = () => page.locator('.composer').evaluateAll((els) => els.filter((e) => e.getClientRects().length > 0).length);
  assert.equal(await visibleBoxes(), 1, 'one message box on screen');
  await page.waitForTimeout(500); // its settle-in animation
  const wide = await page.evaluate(() => {
    const side = document.querySelector('.side').getBoundingClientRect();
    const pane = document.querySelector('.g-panel.task-panel').getBoundingClientRect();
    return { gap: Math.round(pane.left - side.right), right: Math.round(innerWidth - pane.right) };
  });
  assert.ok(wide.gap <= 1 && wide.right === 0, `the task fills the chat area (${JSON.stringify(wide)})`);
  // Its header pill and message box sit exactly where the crew chat's did, so nothing jumps between the two.
  const taskFrame = await frame();
  assert.ok(Math.abs(taskFrame.pill.x - chatFrame.pill.x) <= 0.5 && Math.abs(taskFrame.pill.y - chatFrame.pill.y) <= 0.5, `the task's pill is centred where the chat's is (${JSON.stringify([taskFrame.pill, chatFrame.pill])})`);
  for (const k of ['left', 'right', 'bottom']) assert.ok(Math.abs(taskFrame.box[k] - chatFrame.box[k]) <= 0.5, `the message box keeps its ${k} edge (${taskFrame.box[k]} vs ${chatFrame.box[k]})`);
  // Back, the pill and More share one middle line; the status icon is centred on the pill's.
  const headGeo = await page.evaluate(() => {
    const mid = (e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
    const pill = document.querySelector('.task-pill');
    return { back: mid(document.querySelector('.task-panel .g-back')), pill: mid(pill), icon: mid(pill.querySelector('.sicon')), title: mid(pill.querySelector('b')) };
  });
  assert.ok(Math.abs(headGeo.back - headGeo.pill) <= 0.5 && Math.abs(headGeo.icon - headGeo.pill) <= 0.5, `the task header is on one line (${JSON.stringify(headGeo)})`);
  // In Projects the job sits under its project, one line, and it is the row marked as where you are.
  assert.equal(await page.locator('.side .srow.job[data-job]').count(), 1, 'the job is listed under its project');
  assert.equal(await page.locator('.side .srow.job[aria-current="page"]').count(), 1, 'the job\'s row is current');
  assert.equal(await page.locator('.side .prow[aria-current="page"]').count(), 0, 'the project\'s heading lets go while its job is open');
  await shoot('work-task-open');
  // The crew's name in the sidebar goes back to its chat; so do Back and Esc.
  await page.getByRole('button', { name: /^Harbour Dev\b/ }).first().click();
  await taskPane.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await page.locator('.main.g-main-away').count(), 0, 'the crew\'s chat is back');
  assert.equal(await page.locator('.side .prow[aria-current="page"]').count(), 1);
  await shoot('work-chat');
  await page.locator('.crew-chat .wrow').first().click();
  await taskPane.waitFor({ timeout: 5000 });
  await page.locator('.g-back').click();
  await taskPane.waitFor({ state: 'detached', timeout: 5000 });
  await page.locator('.crew-chat .wrow').first().click();
  await taskPane.waitFor({ timeout: 5000 });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Escape');
  await taskPane.waitFor({ state: 'detached', timeout: 5000 });
  // The side panel sits beside an open task, as it does beside the chat.
  await page.locator('.crew-chat .wrow').first().click();
  await taskPane.waitFor({ timeout: 5000 });
  await page.locator('.task-pill').click();
  await page.locator('#side-panel .pn-setup-btn').waitFor({ timeout: 5000 });
  assert.equal(await taskPane.count(), 1, 'the task stays open beside Details');
  await shoot('work-task-details');
  // Going to Crews and back with the rail lands in the job you left; the project's name opens its chat.
  await page.keyboard.press('Escape');
  await rail('crews').click();
  await page.getByRole('textbox', { name: 'Message Movie' }).waitFor({ timeout: 5000 });
  await taskPane.waitFor({ state: 'detached', timeout: 5000 });
  await rail('projects').click();
  await taskPane.waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: /^Harbour Dev\b/ }).first().click();
  await page.getByRole('textbox', { name: 'Message Harbour Dev' }).waitFor({ timeout: 5000 });
  assert.equal(await taskPane.count(), 0, 'a crew\'s name opens its chat');
  assert.equal(await page.locator('.side .prow[aria-current="page"]').count(), 1);
  console.log('plain-chat-e2e: ok, shots in ' + shots);
} finally {
  await browser.close();
  server.kill();
}
