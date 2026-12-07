// Ready with Fixed and left and the Next card, merging (it stays Ready, settled as merged), picking it up again on a
// new branch, and Mark as resolved, on the fake engine in Chromium, light and dark.
// Saves screenshots to $SHOTS (default a temp folder). Run: npm run build && node test/lifecycle-e2e.mjs   (or make lifecycle-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-life-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'slowjar'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init','-q','-b','main'); fs.writeFileSync(path.join(dir,'README.md'),'# x\n'); g('add','.'); g('-c','user.name=t','-c','user.email=t@t','commit','-q','-m','init');
const port = 7400 + Math.floor(Math.random()*400);
const env = { ...process.env, SURFERS_ENGINE:'fake', SURFERS_DATA_DIR: path.join(root,'data'), SURFERS_PORT:String(port), SURFERS_TOKEN:'e2e', SURFERS_FILE_SECRETS:'1' };
delete env.SURFERS_PARENT_PIPE; // inherited from a running app, it would make the server quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio:['ignore','pipe','inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const call = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  assert.ok(r.ok, await r.clone().text());
  return r.json();
};
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
const shoot = async (page, name) => {
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
  }
};
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await call('POST', '/api/projects', { name: 'Slowjar', folders: [dir] });
  await page.reload();
  await page.getByRole('button', { name: /^Slowjar\b/ }).first().click();
  const box = page.getByRole('textbox', { name: 'Message Slowjar' });
  await box.fill('Fix the login button on Safari');
  await box.press('Enter');

  // The task finishes Ready: its card in the lead chat says how far its list got, quietly.
  // The task shows as a thread under the message that asked for it (a card when nothing of yours asked).
  const card = page.locator('.task-card, .bthread').first();
  await card.locator('.chip', { hasText: 'Ready' }).waitFor({ timeout: 20000 });
  // How far its list got: the thread's progress pill (3/3), or the card's count (3 of 3).
  assert.match(await card.locator('[data-cpill="done"], .card-count').first().innerText(), /^3( of |\/)3$/);
  await page.waitForTimeout(400);
  await shoot(page, 'lead-ready');

  // In the task: the Fixed and left card under the brief, and the Next card under the final reply. No Ready box, no Mark done.
  await card.locator('.card-title, .g-replies').first().click();
  const list = page.locator('section.checklist');
  await list.waitFor();
  assert.equal(await list.locator('li.done').count(), 3);
  assert.match(await list.locator('.checklist-head').innerText(), /Fixed and left\s*3 of 3/);
  const next = page.locator('nav.next-card');
  await next.waitFor();
  // The repo has no remote, so the agent's "Open a pull request" was dropped and "Merge it" is the recommendation.
  assert.deepEqual(await next.locator('.choice-name').allInnerTexts(), ['Merge it', 'Take screenshots']);
  assert.equal(await next.locator('.choice.rec').count(), 1);
  assert.equal(await next.locator('.choose-q .dot').count(), 0, 'no yellow dot: a suggestion is not needs you');
  assert.equal(await page.getByRole('button', { name: 'Mark done' }).count(), 0);
  assert.equal(await page.locator('.ready-box').count(), 0);
  await next.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shoot(page, 'task-ready');

  // Merged here (as the agent's merge would): it stays Ready (settled as merged), and the message box stays.
  const { tasks } = await call('GET', '/api/state');
  const t = tasks[0];
  await call('POST', `/api/tasks/${t.id}/merge`);
  assert.equal((await call('GET', '/api/state')).tasks.find((x) => x.id === t.id)?.settled?.kind, 'merged');
  await page.locator('.task-panel .g-pmeta .sicon[aria-label="Ready"]').waitFor();
  const doneBox = page.getByRole('textbox', { name: 'Message this task' });
  await doneBox.waitFor();
  await page.waitForTimeout(400);
  await shoot(page, 'task-merged');

  // Writing to it picks it up again on a new branch, since its work was merged.
  await doneBox.fill('Also fix the logout button');
  await doneBox.press('Enter');
  const reopened = page.locator('.sys-mid', { hasText: 'Picked up again · new branch ' + t.branch + '-2 from main' });
  await reopened.waitFor({ timeout: 20000 });
  await page.locator('.task-panel .g-pmeta .sicon[aria-label="Ready"]').waitFor({ timeout: 20000 });
  // The new finish has its own Next card, open again.
  assert.equal(await page.locator('nav.next-card.open').count(), 1);
  await reopened.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await shoot(page, 'task-reopened');

  // Once you write, the card goes quiet like an answered choice (here the task asks something back and waits).
  await page.getByRole('textbox', { name: 'Message this task' }).fill('Before that, ask me which page comes first');
  await page.getByRole('textbox', { name: 'Message this task' }).press('Enter');
  await page.locator('.task-panel .g-pmeta .sicon[aria-label="Needs you"]').waitFor({ timeout: 20000 });
  assert.equal(await page.locator('nav.next-card.open').count(), 0);
  assert.equal(await page.locator('nav.next-card .choice:disabled').count(), 2);
  assert.equal(await page.locator('nav.next-card .choice.rec').count(), 0, 'nothing filled once quiet');
  await page.waitForTimeout(400);
  await shoot(page, 'task-quiet');

  // Mark as resolved from the ⋯ at the top right: no question for a task that isn't Working, and the ⋯ goes once Resolved.
  const more = page.locator('.task-panel .g-phead').getByRole('button', { name: 'More' });
  const turns = (await call('GET', '/api/state')).messages.filter((m) => m.taskId === t.id && m.role === 'assistant').length;
  // A task asking something back is still in its turn (busy), so it can also be stopped.
  const busy = !!(await call('GET', '/api/state')).tasks.find((x) => x.id === t.id)?.busy;
  await more.click();
  await page.locator('.ctx-menu').waitFor();
  await page.waitForTimeout(250);
  await shoot(page, 'task-more-menu');
  assert.deepEqual(await page.locator('.ctx-menu button').allInnerTexts(), busy ? ['Stop task', 'Mark as resolved'] : ['Mark as resolved']);
  await page.locator('.ctx-menu button', { hasText: 'Mark as resolved' }).click();
  await page.locator('.task-panel .g-pmeta .sicon[aria-label="Resolved"]').waitFor({ timeout: 10000 });
  assert.equal(await page.locator('.dialog.confirm').count(), 0);
  assert.equal(await more.count(), 0);
  const after = await call('GET', '/api/state');
  assert.equal(after.tasks[0].line, 'Marked resolved.');
  assert.equal(after.messages.filter((m) => m.taskId === t.id && m.role === 'assistant').length, turns, 'no agent turn');
  console.log('lifecycle-e2e ok. Screenshots in ' + shots);
} finally {
  await browser.close();
  server.kill();
}
