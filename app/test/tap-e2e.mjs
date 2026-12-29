// Tapping what the app offers (src/ui/tap.tsx): the button answers at once, waits two seconds with Undo, and goes once
// however often it is pressed. In a crew chat and a task chat: five presses, Undo, switching, a slow server, no server
// and Try again, a busy crew member and its queue, a choice card, and reduced motion.
// Runs the built app on the fake engine in WebKit (what the Mac app runs in), or BROWSER=chrome.
// Run: npm run build && node test/tap-e2e.mjs   (or make tap-e2e). SHOTS=<dir> keeps pictures, light and dark.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { routeScene } from './scene-route.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-tap-'));
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const browser = process.env.BROWSER === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw.webkit.launch();
const port = testPort(6300, 360);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', SURFERS_FAKE_NOTE_MS: '900' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const call = async (method, p, body) => (await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined })).json();
const state = () => call('GET', '/api/state');
const until = async (what, f, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; ) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 60)); } throw new Error('never: ' + what); };
const IDEA = 'what is this project about?'; const SLOW = 'progress notes on this project';
const scene = { ideas: null, twice: false };
let pid = '';
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' });
  const page = await context.newPage(); page.setDefaultTimeout(8000);
  const errors = []; page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  let lag = 0; let down = false; const posts = [];
  await routeScene(page, (s) => {
    s.settings = { ...s.settings, tipsSeen: ['first-task', 'first-ask'] };
    // As versions up to 0.5.0 could send them: the same step twice.
    if (scene.twice) for (const t of s.tasks) if (t.nextSteps) t.nextSteps = [t.nextSteps[0], { ...t.nextSteps[0], recommended: undefined }, ...t.nextSteps.slice(1)];
    const l = [...s.messages].reverse().find((m) => m.projectId === pid && !m.taskId && (m.role === 'assistant' || m.role === 'user'));
    if (scene.ideas && l?.role === 'assistant') l.next = scene.ideas.map((label) => ({ label }));
  });
  await page.route(/\/api\/(tasks|projects)\/[^/]+\/messages$/, async (r) => { posts.push(r.request().postDataJSON()); if (lag) await new Promise((x) => setTimeout(x, lag)); return down ? r.abort() : r.continue(); });
  pid = (await call('POST', '/api/projects', { name: 'KL', folders: [dir] })).id ?? (await state()).projects[0].id;
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const idle = () => until('idle', async () => { const s = await state(); return !s.tasks.some((t) => t.busy) && !s.projects.some((p) => p.leadBusy) && !(s.queued || []).length && s; });
  const poke = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const mine = async (text) => (await state()).messages.filter((m) => m.role === 'user' && m.text === text).length;
  const shot = async (n) => { if (!process.env.SHOTS) return; for (const c of ['light', 'dark']) { await page.emulateMedia({ colorScheme: c }); await page.waitForTimeout(250); await page.screenshot({ path: path.join(process.env.SHOTS, `${n}-${c}.png`) }); } await page.emulateMedia({ colorScheme: 'light' }); };
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.fill('what is this for?'); await box.press('Enter'); await page.locator('.reply').first().waitFor(); await idle();

  // ---------- a crew chat ----------
  scene.ideas = [IDEA, SLOW]; await poke();
  const chat = page.locator('[aria-label="Chat"]');
  const btn = (t) => chat.locator('.next button.idea', { hasText: t }).first();
  await btn(IDEA).waitFor();
  const plain = await btn(IDEA).evaluate((e) => getComputedStyle(e).backgroundColor);
  // Undo: grey at once, and nothing goes.
  posts.length = 0;
  const wide = (await btn(IDEA).boundingBox()).width;
  await btn(IDEA).click();
  assert.equal((await btn(IDEA).boundingBox()).width, wide, 'it keeps its width');
  assert.notEqual(await btn(IDEA).evaluate((e) => getComputedStyle(e).backgroundColor), plain, 'the pressed button changes colour at once');
  await page.waitForTimeout(700); await shot('crew-held');
  const lined = await chat.locator('.next > *').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { mid: r.top + r.height / 2, h: r.height }; }));
  for (const r of lined) assert.ok(Math.abs(r.mid - lined[0].mid) < 0.01 && r.h === lined[0].h, 'the button, Undo and the other suggestion sit on one line: ' + JSON.stringify(lined));
  await chat.locator('.tap-undo').click(); await page.waitForTimeout(2200);
  assert.equal(posts.length, 0, 'Undo sends nothing');
  // Pressing the other one switches; one goes.
  await btn(IDEA).click(); await page.waitForTimeout(300); await btn(SLOW).click();
  assert.equal(await chat.locator('.tap-held').count(), 1, 'one waits at a time');
  await until('the message', () => mine(SLOW)); await idle();
  assert.equal(await mine(IDEA), 0, 'the one switched away from was not sent');
  // Five presses on a slow server: one message, one post, and it says so meanwhile.
  await poke(); await btn(IDEA).waitFor(); posts.length = 0; lag = 1500;
  const at = await btn(IDEA).boundingBox();
  for (let i = 0; i < 5; i++) { await page.mouse.click(at.x + 20, at.y + at.height / 2); await page.waitForTimeout(180); }
  await chat.locator('.tap-st.wait').waitFor(); await page.waitForTimeout(700);
  assert.equal(await chat.locator('.next').count(), 0, 'the suggestions leave with the tap');
  await shot('crew-sending');
  await chat.locator('.tap-st.sent').waitFor();
  lag = 0; await idle();
  assert.equal(posts.length, 1, 'five presses, one post'); assert.equal(await mine(IDEA), 1);
  assert.ok(posts[0].idempotencyKey?.startsWith('next:'), 'it goes with its key');
  await call('POST', `/api/projects/${pid}/messages`, posts[0]); await idle();
  assert.equal(await mine(IDEA), 1, 'the server refuses the same suggestion from another device');
  // No server: not sent, Cancel brings the suggestions back, Try again sends once.
  scene.ideas = [IDEA]; await poke(); await btn(IDEA).waitFor(); down = true;
  await btn(IDEA).click(); await chat.locator('.tap-st.fail').waitFor(); await page.waitForTimeout(400); await shot('crew-failed');
  await chat.getByRole('button', { name: 'Cancel' }).click(); await btn(IDEA).waitFor();
  await btn(IDEA).click(); await chat.locator('.tap-st.fail').waitFor(); down = false;
  await chat.getByRole('button', { name: 'Try again' }).click();
  await until('the retry', async () => (await mine(IDEA)) === 2); await idle();
  scene.ideas = null; await poke();

  // ---------- a choice card ----------
  await box.fill('which way should we go?'); await box.press('Enter');
  const choice = chat.locator('.choose.open .choice'); await choice.first().waitFor({ timeout: 15000 }); await idle();
  posts.length = 0; const words = await choice.nth(1).locator('.choice-name').innerText();
  await choice.nth(1).click(); await page.waitForTimeout(600);
  const u = await chat.locator('.choose .tap-undo').boundingBox(); const row = await chat.locator('.choose .tap-held').boundingBox();
  assert.ok(Math.abs(u.y + u.height / 2 - (row.y + row.height / 2)) <= 0.5 && u.x + u.width <= row.x + row.width, `Undo sits inside its row, centred: ${JSON.stringify({ u, row })}`);
  await shot('choice-held');
  await until('the pick', () => posts.length); await page.locator('.choice.picked').first().waitFor(); await idle();
  assert.equal(posts.length, 1); assert.ok(posts[0].text.includes(words) && posts[0].idempotencyKey.startsWith('pick:'));

  // ---------- a task chat ----------
  await box.fill('Fix the login button on Safari'); await box.press('Enter');
  await page.locator('.wrow .sicon[aria-label="Ready"]').first().waitFor({ timeout: 20000 }); await idle();
  await page.locator('.wrow-t').last().click();
  const task = page.locator('[aria-label="Task"]'); const step = task.locator('.next-card button:not([data-changes])');
  await step.first().waitFor(); await page.waitForTimeout(500);
  await step.first().click(); await page.waitForTimeout(900); await shot('task-held');
  const line = await task.locator('.next-card > *').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.top, r.height]; }));
  assert.ok(line.every((r) => r[0] === line[0][0] && r[1] === line[0][1]), 'one line, one height: ' + JSON.stringify(line));
  // The crew starts on something else during the wait: the step joins the queue, once.
  const tid = (await state()).tasks[0].id;
  await call('POST', `/api/tasks/${tid}/messages`, { text: 'progress notes please' });
  await until('queued', async () => (await state()).queued?.length === 1);
  await page.locator('.qtray .qitem').waitFor(); await page.waitForTimeout(500); await shot('task-queued');
  assert.equal(await page.locator('.qtray .qitem').count(), 1);
  await page.locator('.qtray').getByRole('button', { name: 'Remove queued message' }).click();
  await until('out of the queue', async () => !(await state()).queued?.length); await idle();

  // Reduced motion: no fill, Undo counts.
  await page.emulateMedia({ reducedMotion: 'reduce' }); await step.first().waitFor(); await step.first().click();
  assert.match(await task.locator('.tap-undo').innerText(), /Undo · 2/);
  assert.equal(await task.locator('.tap-fill').evaluate((e) => getComputedStyle(e).animationName), 'none');
  await task.locator('.tap-undo').click();
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // The same step sent twice by the server is one button, and one press is one fill, one Undo and one message.
  const label = (await state()).tasks[0].nextSteps[0].label;
  scene.twice = true; await poke(); await page.waitForTimeout(500);
  const same = task.locator('.next-card').getByRole('button', { name: label, exact: true });
  assert.equal(await same.count(), 1, 'a step sent twice shows once');
  const before = await mine(label); posts.length = 0;
  await same.click();
  assert.deepEqual([await task.locator('.tap-held').count(), await task.locator('.tap-undo').count()], [1, 1], 'one fill and one Undo');
  await task.locator('.tap-undo').click(); await page.waitForTimeout(2200);
  assert.equal(posts.length, 0, 'Undo sends nothing');
  await same.click();
  // Away and back while it waits: the button drawn anew carries on, and it still goes once.
  await page.getByRole('button', { name: /^KL\b/ }).first().click(); await box.waitFor();
  await page.locator('.wrow-t').last().click(); await task.locator('.next-card, .tap-st').first().waitFor();
  if (!posts.length) assert.equal(await task.locator('.tap-held').count() || posts.length, 1, 'it still fills after coming back');
  await until('the step', async () => (await mine(label)) > before); await idle(); await page.waitForTimeout(500);
  assert.equal(posts.length, 1, 'one press, one post'); assert.equal(await mine(label), before + 1);
  assert.deepEqual(errors, []);
  console.log('Tapping what the app offers answers at once and goes once.');
} catch (e) {
  if (process.env.SHOTS) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(process.env.SHOTS, 'tap-failed.png') });
  throw e;
} finally { await browser.close(); server.kill(); }
