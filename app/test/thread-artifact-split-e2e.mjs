// Opening a split artifact from a group thread or a crew task thread promotes the thread into the left sheet
// (with a back button to the main chat) and opens the artifact on the right beside it. Pressing a card opens it full
// screen first; Minimize (or Esc) drops it into that split. Closing the artifact or
// popping to PiP restores [Main chat | Thread]; clicking the back button returns to the main chat.
// Run: npm run build && PW_CHANNEL=chrome node test/thread-artifact-split-e2e.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testPort } from './test-port.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'surfers-thread-art-'));
const shots = process.env.SHOTS || path.join(root, 'shots');
fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'repo');
fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main');
fs.writeFileSync(path.join(dir, 'README.md'), '# x\n');
g('add', '.');
g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');

const port = testPort(7400, 350);
const env = {
  ...process.env,
  SURFERS_ENGINE: 'fake',
  SURFERS_DATA_DIR: path.join(root, 'data'),
  SURFERS_PORT: String(port),
  SURFERS_TOKEN: 'e2e',
  SURFERS_FILE_SECRETS: '1',
};
delete env.SURFERS_PARENT_PIPE;
delete env.AO_PARENT_PIPE;

const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : { channel: 'chrome' });

const api = async (p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const txt = await r.text();
  assert.ok(r.ok, `${p}: ${txt}`);
  return JSON.parse(txt);
};

try {
  const dev = await api('/api/projects', { name: 'Dev', folders: [dir] });
  const builder = await api('/api/projects', { name: 'Builder', folders: [dir] });
  await api('/api/groups', { name: 'Team', members: [dev.id] });

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);

  // ---------- 1. Group thread + split artifact ----------
  // The group lives in Crews; its one crew member has a repo, so the window opens in Projects.
  await page.locator('.rail-btn[data-space="crews"]').click();
  await page.locator('[data-group="Team"]').click();
  const groupBox = page.getByRole('textbox', { name: /Message Team/ });
  await groupBox.waitFor();
  await groupBox.fill('@Dev make an artifact');
  await groupBox.press('Enter');

  // Open the thread panel on the right beside the main group feed.
  const repliesBtn = page.locator('.g-post .g-replies').first();
  await repliesBtn.waitFor({ timeout: 20000 });
  await repliesBtn.click();
  const panel = page.locator('.g-panel');
  await panel.waitFor();
  const card = panel.locator('.artifact-card', { hasText: 'Server routing mock' }).first();
  await card.waitFor({ timeout: 20000 });

  // A fresh artifact never opens by itself. Opened from its card and minimized, it sits beside the thread, promoting
  // the thread to the left without hiding it.
  await card.click();
  await page.getByRole('button', { name: /Minimize/ }).click();
  const split = page.locator('.aw.aw-split[aria-label="Server routing mock"]');
  await split.waitFor();
  await page.waitForTimeout(320);
  assert.equal(await page.locator('.main.g-main-away').count(), 1, 'main chat hidden while thread is promoted');
  assert.equal(await page.locator('.g-panel.g-promoted').count(), 1, 'thread panel promoted');

  const sideBox = await page.locator('.side').boundingBox();
  const promBox = await panel.boundingBox();
  const splitBox = await split.boundingBox();
  assert.ok(Math.abs(promBox.x - (sideBox.x + sideBox.width)) < 4, `promoted thread sits flush to sidebar: ${promBox.x} vs ${sideBox.x + sideBox.width}`);
  assert.ok(splitBox.x >= promBox.x + promBox.width, `artifact sits to the right of promoted thread: ${splitBox.x} vs ${promBox.x + promBox.width}`);

  // Back button to main chat is shown on the promoted thread header; no duplicate Close button on thread.
  const backBtn = panel.getByRole('button', { name: 'Back to Team' });
  await backBtn.waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Close thread' }).count(), 0, 'no duplicate close button while promoted');

  // Resizable gutter works between promoted thread and artifact.
  const gutter = await page.locator('.aw-gutter').boundingBox();
  await page.mouse.move(gutter.x + gutter.width / 2, gutter.y + gutter.height / 2);
  await page.mouse.down();
  await page.mouse.move(gutter.x - 60, gutter.y + gutter.height / 2, { steps: 5 });
  await page.mouse.up();
  const splitResized = await split.boundingBox();
  assert.ok(splitResized.width > splitBox.width + 30, `split resized wider: ${splitBox.width} -> ${splitResized.width}`);

  // Typing in the left composer posts into the thread (not the main group feed).
  const threadBox = panel.getByRole('textbox', { name: /Reply in this thread/ });
  const postsBefore = await page.locator('.g-post').count();
  await threadBox.fill('Looks great next to the thread');
  await threadBox.press('Enter');
  await panel.getByText('Looks great next to the thread').first().waitFor({ timeout: 10000 });
  assert.equal(await page.locator('.g-post').count(), postsBefore, 'reply went to thread, not a new main group post');

  // Screenshots in dark and light for visual verification.
  await page.screenshot({ path: path.join(shots, 'group-thread-artifact-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(shots, 'group-thread-artifact-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });

  // PiP restores [Main chat | Thread] underneath; Dock restores [Thread | Artifact].
  await split.getByRole('button', { name: 'Picture in picture' }).click();
  const pip = page.locator('.aw.aw-pip[aria-label="Server routing mock"]');
  await pip.waitFor();
  assert.equal(await page.locator('.main.g-main-away').count(), 0, 'main chat restored in PiP');
  assert.equal(await page.locator('.g-panel.g-promoted').count(), 0, 'thread returns to right in PiP');
  const mainInPip = await page.locator('.main').boundingBox();
  const panelInPip = await panel.boundingBox();
  assert.ok(panelInPip.x >= mainInPip.x + mainInPip.width - 2, 'thread sits on right of main chat again in PiP');
  await pip.getByRole('button', { name: 'Dock to side panel' }).click();
  await split.waitFor();
  assert.equal(await page.locator('.g-panel.g-promoted').count(), 1, 'thread promoted again after Dock');

  // Esc while focus is in the thread (not typing) closes the artifact and restores [Main chat | Thread].
  await panel.locator('.g-ptitle b').click();
  await page.keyboard.press('Escape');
  await split.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.main.g-main-away').count(), 0, 'main chat restored on Esc');
  assert.equal(await page.locator('.g-panel.g-promoted').count(), 0, 'thread returned to right on Esc');
  assert.equal(await panel.count(), 1, 'thread stays open after closing artifact');

  // Pressing its card opens it full screen over everything (thread not promoted yet); Esc minimizes to the split,
  // which promotes the thread. Then Back to Team closes both artifact and thread.
  const full = page.locator('.aw.aw-full[aria-label="Server routing mock"]');
  await card.click();
  await full.waitFor();
  assert.equal(await page.locator('.g-panel.g-promoted').count(), 0, 'thread not promoted while full screen');
  await page.keyboard.press('Escape');
  await split.waitFor();
  assert.equal(await page.locator('.g-panel.g-promoted').count(), 1, 'thread promoted after Esc minimizes');
  await backBtn.click();
  await split.waitFor({ state: 'detached' });
  await panel.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.main.g-main-away').count(), 0, 'main chat visible after Back');

  // ---------- 2. Crew task thread + split artifact ----------
  // Builder has a repo, so it is in Projects.
  await page.locator('.rail-btn[data-space="projects"]').click();
  await page.getByRole('button', { name: /^Builder\b/ }).first().click();
  const builderBox = page.getByRole('textbox', { name: 'Message Builder' });
  await builderBox.waitFor();
  await builderBox.fill('build an artifact in a task');
  await builderBox.press('Enter');

  const taskReplies = page.locator('.wrow').first();
  await taskReplies.waitFor({ timeout: 20000 });
  await taskReplies.click();
  const taskPanel = page.locator('.g-panel.task-panel');
  await taskPanel.waitFor();
  const taskCard = taskPanel.locator('.artifact-card', { hasText: 'Server routing mock' }).first();
  await taskCard.waitFor({ timeout: 20000 });

  // Open if not already auto-opened: a press opens full screen, Minimize drops it beside the promoted task.
  if ((await split.count()) === 0) {
    await taskCard.click();
    await full.getByRole('button', { name: 'Minimize' }).click();
  }
  await split.waitFor();
  await page.waitForTimeout(320);
  assert.equal(await page.locator('.main.g-main-away').count(), 1, 'crew main chat hidden while a task is open');
  assert.equal(await page.locator('.g-panel.task-panel.g-promoted').count(), 1, 'task in the chat\'s place');
  const taskBack = taskPanel.getByRole('button', { name: 'Back to Builder' });
  await taskBack.waitFor();

  const taskPromBox = await taskPanel.boundingBox();
  // Squeezed by the artifact, the task's name pill still sits on the centre of its column, and Back stays inside it.
  const pillBox = await taskPanel.locator('.task-pill').boundingBox();
  const offCentre = pillBox.x + pillBox.width / 2 - (taskPromBox.x + taskPromBox.width / 2);
  assert.ok(Math.abs(offCentre) <= 0.5, `task pill is centred beside an artifact (off by ${offCentre}px)`);
  const backBox = await taskBack.boundingBox();
  assert.ok(backBox.x >= taskPromBox.x && backBox.x + backBox.width <= pillBox.x, 'Back sits left of the pill, inside the task');
  const taskSplitBox = await split.boundingBox();
  assert.ok(taskSplitBox.x >= taskPromBox.x + taskPromBox.width, 'artifact sits right of promoted task panel');

  await page.screenshot({ path: path.join(shots, 'task-thread-artifact-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(shots, 'task-thread-artifact-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });

  // Clicking Close on the artifact leaves the task where it was, now alone in the chat's place.
  await split.getByRole('button', { name: 'Close' }).click();
  await split.waitFor({ state: 'detached' });
  await page.waitForTimeout(320);
  assert.equal(await page.locator('.main.g-main-away').count(), 1, 'the task keeps the chat\'s place when the artifact closes');
  assert.equal(await page.locator('.g-panel.task-panel.g-promoted').count(), 1, 'task stays in the chat\'s place');
  const alone = await taskPanel.boundingBox();
  const vw = page.viewportSize().width;
  assert.ok(Math.abs(alone.x + alone.width - vw) <= 1, `the task fills the chat area again (right edge ${alone.x + alone.width} of ${vw})`);

  // Re-open by clicking card (full screen), Minimize, then Back to Builder -> returns to crew main chat.
  await taskCard.click();
  await full.waitFor();
  await full.getByRole('button', { name: 'Minimize' }).click();
  await split.waitFor();
  assert.equal(await page.locator('.g-panel.task-panel.g-promoted').count(), 1, 'task still in the chat\'s place after Minimize');
  await taskBack.click();
  await split.waitFor({ state: 'detached' });
  await taskPanel.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.main.g-main-away').count(), 0, 'Back shows the crew chat again');
  void builder;

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  console.log('thread artifact split e2e: ok · shots in', shots);
} finally {
  await browser.close();
  server.kill();
}
