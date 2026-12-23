// Replies word by word (M06) in the built app on the fake engine, in WebKit (what the Mac app runs in) or BROWSER=chrome.
// "long answer" makes the fake engine think, then write a long Markdown reply slowly. Checks: the first words show
// long before the reply ends; the saved message takes the live bubble's place with the same text, once, without the
// chat moving; Stop mid-reply leaves a sane chat; two chats write at once; a window opened mid-reply shows the words
// so far; a task chat writes live too; typing in another chat stays quick meanwhile; a long text before a tool call
// folds into the working line without moving the chat (at the end or scrolled up). Prints the numbers.
// Run: npm run build && node test/live-reply-e2e.mjs   (or make live-reply-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-live-'));
const port = testPort(5800, 400);
// A repo for Ana: only a crew with a repo has tasks that open (step 5).
const dir = path.join(root, 'ana'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const call = async (method, p, body) => (await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined })).json();
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const LAST_LINE = 'That is all for now.';
const res = {};
const errors = [];

/** Watches the open chat: when the first live words show, when the saved reply shows, and the bubble's last text and place. */
const watch = (page, sc) => page.evaluate((sc) => {
  const w = (window.__w = { t0: performance.now(), firstLive: 0, saved: 0, lastLive: '', liveTop: 0, savedTop: 0, gaps: [], bubbles: 0 });
  const box = document.querySelector(sc);
  const look = () => {
    const live = box.querySelector('.live-reply');
    // The first words show in the working line while they could still be a note, then as a bubble.
    if (!w.firstLive && (box.querySelector('.activity-label')?.textContent || '').includes('This is the fake engine')) w.firstLive = performance.now() - w.t0;
    if (live && live.textContent.trim()) {
      if (!w.firstLive) w.firstLive = performance.now() - w.t0;
      if (!w.firstBubble) w.firstBubble = performance.now() - w.t0;
      w.lastLive = live.innerText.trim();
      w.liveTop = Math.round(live.getBoundingClientRect().top);
      w.bubbles = Math.max(w.bubbles, box.querySelectorAll('.live-reply').length);
    }
    const saved = [...box.querySelectorAll('.reply[data-msg]')].find((x) => x.textContent.includes('That is all for now.'));
    if (saved && !w.saved) {
      w.saved = performance.now() - w.t0;
      w.savedTop = Math.round(saved.getBoundingClientRect().top);
      w.liveAtSwap = !!box.querySelector('.live-reply');
    }
  };
  new MutationObserver(look).observe(box, { subtree: true, childList: true, characterData: true });
  // Where the chat stands just after a frame painted (a frame's own changes are followed before its paint, by the
  // chat's ResizeObserver, so a sample taken inside rAF would see them half done).
  const f = () => { look(); setTimeout(sample, 0); if (!w.saved || performance.now() - w.t0 < w.saved + 500) requestAnimationFrame(f); };
  const sample = () => { if (box.querySelector('.live-reply')) { const g = Math.round(box.scrollHeight - box.clientHeight - box.scrollTop); w.gaps.push(g); if (g > 2) (w.bad ||= []).push([Math.round(performance.now() - w.t0), g, box.querySelector('.live-reply').textContent.length]); } };
  requestAnimationFrame(f);
}, sc);

try {
  const a = await call('POST', '/api/projects', { name: 'Ana', kind: 'bot', folders: [dir] });
  const b = await call('POST', '/api/projects', { name: 'Ben', kind: 'bot', folders: [] });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  await page.addInitScript(() => {
    window.__keys = [];
    window.addEventListener('keydown', () => { const t = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => window.__keys.push(performance.now() - t))); }, true);
  });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const sc = '[aria-label="Chat"] .scroll';
  // Ana has a repo, so she's under Projects; Ben is under Crews.
  const open = async (name) => { await page.locator(`.rail-btn[data-space="${name === 'Ana' ? 'projects' : 'crews'}"]`).click(); await page.getByRole('button', { name: new RegExp('^' + name + '\\b') }).first().click(); await page.getByRole('heading', { name, level: 1 }).waitFor(); };
  await open('Ana');
  // A few short replies first, so the chat has something above.
  const boxA = page.getByRole('textbox', { name: 'Message Ana' });
  for (let i = 0; i < 3; i++) { await boxA.fill('hello there ' + i); await boxA.press('Enter'); await page.waitForTimeout(900); }
  await page.waitForTimeout(500);

  // 1. Send → first words, and the swap to the saved message.
  await watch(page, sc);
  await boxA.fill('Please give me a long answer');
  await boxA.press('Enter');
  await page.waitForFunction(() => window.__w.saved > 0, null, { timeout: 20_000 });
  await page.waitForTimeout(600);
  const w = await page.evaluate(() => window.__w);
  res.firstWordsMs = Math.round(w.firstLive);
  res.firstBubbleMs = Math.round(w.firstBubble);
  res.savedMs = Math.round(w.saved);
  res.swapMovedPx = w.savedTop - w.liveTop;
  res.maxGapWhileWriting = Math.max(...w.gaps);
  res.liveBubblesAtOnce = w.bubbles;
  if (w.bad) res.gapFrames = w.bad.slice(0, 10);
  const finalText = await page.locator(`${sc} .reply[data-msg]`).filter({ hasText: LAST_LINE }).evaluate((el) => { const c = el.cloneNode(true); c.querySelectorAll('.mact').forEach((x) => x.remove()); document.body.appendChild(c); const t = c.innerText.trim(); c.remove(); return t; });
  res.sameText = w.lastLive === finalText;
  if (!res.sameText) res.textDiff = { live: w.lastLive.slice(-120), saved: finalText.slice(-120) };
  res.copies = await page.locator(`${sc} .feed`).evaluate((f, line) => f.innerText.split(line).length - 1, LAST_LINE);
  res.liveLeft = await page.locator(`${sc} .live-reply`).count();
  // Thinking never shows as the reply.
  res.thinkingShown = await page.locator(`${sc} .feed`).evaluate((f) => f.innerText.includes('thinks for a moment'));
  // A code fence being written looked like a code block: the saved one is a pre, and so was the bubble near the end.

  // 1b. A long text and then a tool call: the text is a bubble while written, then folds into the working line as a
  // progress note. The fold must not move the chat: at the end it stays at the end, scrolled up it stays put.
  const NOTE_END = 'that is the end of the note';
  const foldWatch = () => page.evaluate(({ sc, end }) => {
    const box = document.querySelector(sc);
    const f = (window.__fold = { frames: [] });
    const anchor = () => [...box.querySelectorAll('.reply[data-msg]')].find((x) => x.textContent.includes('That is all for now.'));
    const ends = () => [...box.querySelectorAll('.reply[data-msg]')].filter((x) => x.textContent.includes(end)).length;
    const had = ends();
    const tick = () => {
      const done = ends() > had;
      f.frames.push({ live: !!box.querySelector('.live-reply'), top: box.scrollTop, gap: Math.round(box.scrollHeight - box.clientHeight - box.scrollTop), at: Math.round(anchor().getBoundingClientRect().top), room: box.firstElementChild.style.paddingBottom, done });
      if (done) f.done = true; else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { sc, end: NOTE_END });
  /** What the fold did: from the last frame with the bubble to the frames after it, until the reply after the step. */
  const foldResult = async () => {
    await page.waitForFunction(() => window.__fold.done, null, { timeout: 20_000 });
    const { frames } = await page.evaluate(() => window.__fold);
    const last = frames.map((x) => x.live).lastIndexOf(true);
    // Up to the reply after the tool call, which adds to the end as any new message does.
    const after = frames.slice(last + 1, -1);
    if (process.env.FOLD_TRACE) console.log(JSON.stringify(frames.slice(Math.max(0, last - 3)).map((x) => [x.live ? 1 : 0, x.top, x.at, x.gap, x.room])));
    return { sawBubble: last >= 0, before: frames[last], movedPx: Math.max(0, ...after.map((x) => Math.abs(x.at - frames[last].at))), maxGapAfter: Math.max(0, ...after.map((x) => x.gap)), scrollMoved: Math.max(0, ...after.map((x) => Math.abs(x.top - frames[last].top))) };
  };
  await page.locator(sc).evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.waitForTimeout(300);
  await foldWatch();
  await boxA.fill('Write a long note first');
  await boxA.press('Enter');
  res.foldAtEnd = await foldResult();
  // Scrolled up while the note is written: the fold below the screen moves nothing you see.
  await page.waitForTimeout(500);
  await boxA.fill('Another long note please');
  await boxA.press('Enter');
  // The bubble shows for a moment only (from 160 characters to the tool call): watched every frame.
  await page.waitForFunction((sc) => document.querySelector(sc + ' .live-reply'), sc, { timeout: 10_000, polling: 'raf' });
  {
    const r = await page.locator(sc).boundingBox();
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(400);
  }
  await foldWatch();
  res.foldScrolledUp = await foldResult();

  // 2. Scrolled up while it writes: the chat stays put.
  await boxA.fill('Another long answer please');
  await boxA.press('Enter');
  await page.locator(`${sc} .live-reply`).waitFor({ timeout: 10_000 });
  // With the wheel, as you would: only your own scrolling unpins the chat.
  const r = await page.locator(sc).boundingBox();
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  const from = await page.locator(sc).evaluate((el) => el.scrollTop);
  await page.mouse.wheel(0, -300);
  // Your own scroll is over: it moved, and then stood still for a while.
  for (let last = from, still = 0, i = 0; still < 3 && i < 100; i++) { await page.waitForTimeout(100); const t = await page.locator(sc).evaluate((el) => el.scrollTop); still = t < from && t === last ? still + 1 : 0; last = t; }
  const topBefore = await page.locator(sc).evaluate((el) => el.scrollTop);
  const tops = [];
  while (await page.locator(`${sc} .live-reply`).count()) { tops.push(await page.locator(sc).evaluate((el) => el.scrollTop)); await page.waitForTimeout(100); }
  await page.waitForTimeout(500);
  tops.push(await page.locator(sc).evaluate((el) => el.scrollTop));
  res.scrolledUpMoved = Math.max(...tops.map((t) => Math.abs(t - topBefore)));
  if (res.scrolledUpMoved > 2) res.scrolledUpTrace = { topBefore, tops };

  // 3. Stop mid-reply: the bubble goes, nothing half-written is kept, the chat says Stopped and takes a new message.
  await page.locator(sc).evaluate((el) => (el.scrollTop = el.scrollHeight));
  const repliesBefore = (await call('GET', '/api/state')).messages.filter((m) => m.projectId === a.id && m.role === 'assistant').length;
  await boxA.fill('One more long answer');
  await boxA.press('Enter');
  await page.waitForFunction((sc) => (document.querySelector(sc + ' .live-reply')?.textContent || '').length > 60, sc, { timeout: 10_000 });
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByText('Stopped.', { exact: true }).last().waitFor({ timeout: 10_000 });
  await page.waitForTimeout(400);
  res.stop = {
    liveLeft: await page.locator(`${sc} .live-reply`).count(),
    newReplies: (await call('GET', '/api/state')).messages.filter((m) => m.projectId === a.id && m.role === 'assistant').length - repliesBefore,
  };
  await boxA.fill('hello after stop');
  await boxA.press('Enter');
  await page.waitForFunction((sc) => [...document.querySelectorAll(sc + ' .reply[data-msg]')].some((x) => x.textContent.includes('placeholder answer')), sc, { timeout: 10_000 }).catch(() => {});
  res.stop.answersAfter = await page.locator(`${sc} .reply[data-msg]`).filter({ hasText: 'placeholder answer' }).count();

  // 4. Two chats at once, a second window opened mid-reply, and typing in the other chat while Ana writes.
  const second = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
  await boxA.fill('Ana, a long answer too');
  await boxA.press('Enter');
  await page.locator(`${sc} .live-reply`).waitFor({ timeout: 10_000 });
  await call('POST', `/api/projects/${b.id}/messages`, { text: 'long answer for Ben' });
  await second.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await second.getByRole('button', { name: /^Ben\b/ }).first().click();
  res.secondWindowSaw = await second.locator(`${sc} .live-reply`).waitFor({ timeout: 5000 }).then(() => true, () => false);
  await second.close();
  await open('Ben');
  res.benLive = await page.locator(`${sc} .live-reply`).count();
  const boxB = page.getByRole('textbox', { name: 'Message Ben' });
  await boxB.click();
  await page.evaluate(() => (window.__keys = []));
  await page.keyboard.type('typing here while the others write', { delay: 60 });
  res.typingWhileWritingMs = Math.round(median(await page.evaluate(() => window.__keys)));
  await page.waitForTimeout(3000);
  await boxB.fill('');
  await page.evaluate(() => (window.__keys = []));
  await page.keyboard.type('typing here while nobody writes', { delay: 60 });
  res.typingIdleMs = Math.round(median(await page.evaluate(() => window.__keys)));
  await boxB.fill('');

  // 5. A task chat writes live too.
  await open('Ana');
  await page.waitForTimeout(500);
  const t = await call('GET', '/api/state');
  const tasks = t.tasks.filter((x) => x.projectId === a.id);
  if (!tasks.length) {
    await boxA.fill('fix the login page');
    await boxA.press('Enter');
    for (let i = 0; i < 60 && !(await call('GET', '/api/state')).tasks.some((x) => x.projectId === a.id && !x.busy); i++) await page.waitForTimeout(250);
  }
  const task = (await call('GET', '/api/state')).tasks.find((x) => x.projectId === a.id);
  await page.evaluate((x) => window.dispatchEvent(new CustomEvent('surfers-open', { detail: { projectId: x.pid, taskId: x.id } })), { id: task.id, pid: a.id });
  await page.locator('[aria-label="Task"]').waitFor({ timeout: 5000 }).catch(() => {});
  if (!(await page.locator('[aria-label="Task"]').count())) await page.locator('.task-card, [data-task]').first().click().catch(() => {});
  await page.locator('[aria-label="Task"]').waitFor({ timeout: 5000 });
  await call('POST', `/api/tasks/${task.id}/messages`, { text: 'long answer about the task' });
  res.taskLive = await page.locator('[aria-label="Task"] .live-reply').waitFor({ timeout: 10_000 }).then(() => true, () => false);
  await page.locator('[aria-label="Task"] .reply[data-msg]').filter({ hasText: LAST_LINE }).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(500);
  res.taskLiveLeft = await page.locator('[aria-label="Task"] .live-reply').count();
  res.taskCopies = await page.locator('[aria-label="Task"] .feed').evaluate((f, line) => f.innerText.split(line).length - 1, LAST_LINE);
} finally {
  await browser.close();
  server.kill();
}
console.log(JSON.stringify({ engine, ...res, errors }, null, 1));
assert.deepEqual(errors, [], 'no page errors');
assert.ok(res.firstWordsMs > 0 && res.firstWordsMs < res.savedMs - 1000, `the first words showed before the reply ended (${res.firstWordsMs} ms vs ${res.savedMs} ms)`);
assert.ok(res.sameText, 'the saved message has the live bubble\'s text');
assert.equal(res.copies, 1, 'the reply shows once');
assert.equal(res.liveLeft, 0, 'no live bubble left');
assert.equal(res.liveBubblesAtOnce, 1, 'one live bubble at a time');
assert.ok(Math.abs(res.swapMovedPx) <= 2, `the saved message took the bubble's place (${res.swapMovedPx} px)`);
assert.ok(res.maxGapWhileWriting <= 2, `the chat followed the words at the end (${res.maxGapWhileWriting} px)`);
assert.ok(res.foldAtEnd.sawBubble && res.foldScrolledUp.sawBubble, 'a long text before a tool call shows as a bubble while written');
assert.ok(res.foldAtEnd.maxGapAfter <= 2 && res.foldAtEnd.movedPx === 0, `at the end, the fold moved the chat 0 px and kept it at the end (${res.foldAtEnd.movedPx} px moved, ${res.foldAtEnd.maxGapAfter} px from the end)`);
assert.ok(res.foldScrolledUp.movedPx === 0 && res.foldScrolledUp.scrollMoved === 0, `scrolled up, the fold moved the chat 0 px (${res.foldScrolledUp.movedPx} px)`);
assert.ok(res.scrolledUpMoved <= 2, `scrolled up, the chat stayed put (${res.scrolledUpMoved} px)`);
assert.equal(res.thinkingShown, false, 'thinking never shows as the reply');
assert.deepEqual({ liveLeft: res.stop.liveLeft, newReplies: res.stop.newReplies }, { liveLeft: 0, newReplies: 0 }, 'Stop leaves no bubble and no half reply');
assert.ok(res.stop.answersAfter >= 1, 'the chat answers after Stop');
assert.ok(res.secondWindowSaw, 'a window opened mid-reply shows the words so far');
assert.equal(res.benLive, 1, 'two chats write at once');
assert.ok(res.taskLive, 'a task chat writes live');
assert.equal(res.taskLiveLeft, 0, 'no live bubble left in the task');
assert.equal(res.taskCopies, 1, 'the task reply shows once');
console.log('Replies show word by word.');
