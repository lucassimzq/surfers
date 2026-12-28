// The chat stays still while you read further up and several tasks keep reporting back, or the side panel opens and
// closes, and still follows the end when you are there. Runs the built app on the fake engine in WebKit (what the Mac app runs in), or BROWSER=chrome.
// The test serves its own lead chat (many messages, several task cards) on top of the real state, and pushes updates
// through the app's own path: "changed" from the server, then the window's small-change route (scene-route.mjs).
// Run: npm run build && node test/chat-scroll-e2e.mjs   (or make chat-scroll-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { routeScene } from './scene-route.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-scroll-'));
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
// BROWSER=chrome uses the Chrome installed on this Mac.
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const port = testPort(5800, 400);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));

// ---------- the chat the test serves ----------
const T0 = Date.now() - 3 * 3600e3;
const LONG = 'Ran python3 - <<\'EOF\' to rebuild the fixtures, then read server.test.ts, orchestrator.ts and the whole of views.tsx to see where the chat keeps its place while several tasks report back at once.';
const SHORT = ['Read server.test.ts.', 'Ran npm test.', 'Edited views.tsx.', 'Thinking'];
const scene = { pid: '', messages: [], tasks: [], seenAt: Date.now() + 864e5 };
let n = 0;
const msg = (role, extra = {}) => ({ id: 'sm' + ++n, projectId: scene.pid, role, text: '', at: T0 + n * 60e3, ...extra });
const para = (i, k) => Array.from({ length: k }, (_, j) => `Paragraph ${j + 1} of reply ${i}. The fake engine wrote this so the chat is long enough to scroll; it says what changed and why, in a few plain sentences.`).join('\n\n');
const run = (live) => ({ live, startedAt: T0, endedAt: live ? undefined : T0 + 95e3, phases: [
  { title: 'Reading the brief', state: 'done', steps: ['Read views.tsx', 'Read styles.css'], startedAt: T0, endedAt: T0 + 30e3 },
  { title: 'Making the change', state: live ? 'live' : 'done', steps: ['Edited views.tsx'], startedAt: T0 + 30e3, endedAt: live ? undefined : T0 + 80e3 },
  { title: 'Checking the result', state: live ? 'todo' : 'done', steps: [], startedAt: T0 + 80e3, endedAt: live ? undefined : T0 + 95e3 },
] });
const task = (i) => ({ id: 'st' + i, projectId: scene.pid, title: `Task ${i}: tidy part ${i} of the app`, brief: 'x', agent: 'claude', model: '', effort: 'medium', status: 'working', busy: true, line: SHORT[i % SHORT.length], steps: [], branch: 'fix/t' + i, dir: '', folders: [], worktrees: [], allowShell: false, createdAt: T0, updatedAt: T0 });
function build(pid) {
  scene.pid = pid;
  for (let i = 0; i < 8; i++) scene.tasks.push(task(i));
  for (let i = 0; i < 28; i++) {
    scene.messages.push(msg('user', { text: `Question ${i}: what about part ${i}?` }));
    scene.messages.push(msg('run', { run: run(false) }));
    scene.messages.push(msg('assistant', { text: para(i, 1 + (i % 3)) }));
    if (i % 3 === 1) scene.messages.push(msg('card', { cardTaskId: 'st' + ((i - 1) / 3) }));
    if (i === 14) scene.messages.push(msg('image', { text: 'A slow picture', attachments: [{ id: 'slowpic', name: 'slow.png', size: 9000, mime: 'image/png' }] }));
  }
}
const PNG = execFileSync('node', ['-e', `
  const z=require('zlib');const w=600,h=360;const raw=Buffer.alloc((w*3+1)*h);for(let y=0;y<h;y++)for(let x=0;x<w;x++){const o=y*(w*3+1)+1+x*3;raw[o]=40+x%200;raw[o+1]=90;raw[o+2]=160}
  const crc=(b)=>{let c,t=[];for(let n=0;n<256;n++){c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0}c=~0;for(const x of b)c=t[(c^x)&255]^(c>>>8);return(~c)>>>0};
  const ch=(ty,d)=>{const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const td=Buffer.concat([Buffer.from(ty),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc(td));return Buffer.concat([l,td,c])};
  const ih=Buffer.alloc(13);ih.writeUInt32BE(w,0);ih.writeUInt32BE(h,4);ih[8]=8;ih[9]=2;
  process.stdout.write(Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),ch('IHDR',ih),ch('IDAT',z.deflateSync(raw)),ch('IEND',Buffer.alloc(0))]))`]);

const res = {};
try {
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctxB.newPage();
  // Lets the test say "changed" as the server does, next to the real event stream.
  await page.addInitScript(() => {
    const Real = window.EventSource; const all = [];
    window.EventSource = function (url) { const es = new Real(url); all.push(es); return es; };
    window.__changed = () => all.forEach((es) => es.onmessage?.({ data: 'changed' }));
  });
  let release; const slow = new Promise((r) => (release = r));
  await page.route('**/files/slowpic/**', async (route) => { await slow; await route.fulfill({ body: PNG, contentType: 'image/png' }); });
  // The scene goes on top of the real state, through the window's own small-change route (scene-route.mjs).
  await routeScene(page, (s) => {
    if (scene.pid) {
      s.tasks = [...scene.tasks, ...s.tasks];
      s.messages = [...scene.messages, ...s.messages];
      s.projects = s.projects.map((p) => (p.id === scene.pid ? { ...p, seenAt: scene.seenAt } : p));
      s.settings = { ...s.settings, tipsSeen: ['first-task', 'first-ask'] };
    }
  });
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  const made = await r.text();
  assert.ok(r.ok, made);
  build(JSON.parse(made).id ?? (await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-surfers-token': 'e2e' } })).json()).projects.find((p) => p.name === 'KL').id);
  // The chat opens with the test's messages already there, the way you open a long chat.
  // Not 'load': the slow picture is held back on purpose and may be asked for before the page is done.
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  // A task shows as a card, or as a thread under the message of yours that asked for it.
  await page.locator('.task-card, .wrow').first().waitFor();
  // Work put away, so opening and closing the column moves the chat's edge.
  await page.keyboard.press(`Alt+${process.platform === 'darwin' ? 'Meta' : 'Control'}+Digit1`);
  await page.locator('[data-work-open]').waitFor();
  await page.waitForTimeout(600);
  const sc = page.locator('[aria-label="Chat"] .scroll').first();
  const settle = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30)))));
  const push = async (ms = 120) => { await page.evaluate(() => window.__changed()); await page.waitForTimeout(ms); await settle(); };
  const gap = () => sc.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
  res.engine = engine;
  res.anchoringInBrowser = await page.evaluate(() => CSS.supports('overflow-anchor', 'auto'));
  res.openGap = await gap();

  // Every frame, after it is painted: the gap to the end, and where the row being read sits.
  await sc.evaluate((el) => {
    window.__ref = null; window.__worst = 0; window.__maxGap = 0;
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      const top = el.getBoundingClientRect().top;
      // A row taken out of the page and drawn again counts as a jump too.
      if (window.__ref) window.__worst = Math.max(window.__worst, window.__ref.isConnected ? Math.abs(window.__ref.getBoundingClientRect().top - top - window.__refY) : 9999);
      window.__maxGap = Math.max(window.__maxGap, el.scrollHeight - el.clientHeight - el.scrollTop);
    };
    const f = () => { ch.port2.postMessage(0); requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });
  // Picks the row at the top of the view to watch: the first one that starts inside it.
  const watch = () => sc.evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const row = [...el.firstElementChild.children].find((r) => r.getBoundingClientRect().height > 0 && r.getBoundingClientRect().top >= top - 0.5);
    window.__ref = row; window.__refY = row.getBoundingClientRect().top - top; window.__worst = 0;
    return (row.textContent || '').slice(0, 40) + ' @' + Math.round(window.__refY);
  });
  const wheelToEnd = async () => { for (let i = 0; i < 60 && (await gap()) > 0; i++) { await page.mouse.wheel(0, 800); await page.waitForTimeout(40); } await page.waitForTimeout(200); };
  const worst = () => page.evaluate(() => Math.round(window.__worst * 10) / 10);
  const where = () => sc.evaluate((el) => (window.__ref.isConnected ? Math.round((window.__ref.getBoundingClientRect().top - el.getBoundingClientRect().top - window.__refY) * 10) / 10 : 9999));

  // 1. At the end: task updates and new messages keep the end in view on every frame.
  await page.evaluate(() => (window.__maxGap = 0));
  for (let r = 0; r < 4; r++) {
    scene.tasks.forEach((t, i) => (t.line = (r + i) % 2 ? LONG : SHORT[(r + i) % SHORT.length]));
    scene.messages.push(msg('assistant', { text: para(100 + r, 2) }));
    await push();
  }
  res.pinnedMaxGap = Math.round(await page.evaluate(() => window.__maxGap));

  // 2. Scroll halfway up with the wheel, then let the tasks report back for a while.
  const b = await sc.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  const half = await sc.evaluate((el) => (el.scrollHeight - el.clientHeight) / 2 - el.scrollTop);
  for (let left = half; left < -1; left += 300) { await page.mouse.wheel(0, Math.max(left, -300)); await page.waitForTimeout(40); }
  await page.waitForTimeout(1000);
  res.watching = await watch();
  const steps = [
    ['task lines change length', () => scene.tasks.forEach((t, i) => (t.line = t.line === LONG ? SHORT[i % SHORT.length] : LONG))],
    ['a task asks a question', () => Object.assign(scene.tasks[1], { status: 'needs', busy: false, question: { id: 'q1', kind: 'question', text: 'One card per line, or one card that lists both? This needs a choice before the task goes on.', options: ['One per line', 'One card, both lines'] } })],
    ['tasks finish and wait for review', () => [0, 2].forEach((i) => Object.assign(scene.tasks[i], { status: 'ready', busy: false, readyAt: Date.now(), line: 'Changed the scroll hook and added a test. All checks pass, ready for you to look at.' }))],
    ['steps unfold, then fold', () => { scene.messages[1].run = run(true); scene.messages[4].run = run(true); }],
    ['steps fold again', () => { scene.messages[1].run = run(false); scene.messages[4].run = run(false); }],
    ['the question is answered', () => Object.assign(scene.tasks[1], { status: 'working', busy: true, question: undefined, line: LONG })],
    ['new messages at the end', () => scene.messages.push(msg('assistant', { text: para(200, 3) }), msg('card', { cardTaskId: 'st7' }), msg('run', { run: run(true) }))],
    ['a reply arrives while you are away from the window', null],
    ['the picture above loads', null],
    ['all of it at once, many times', null],
    // The side panel narrows the sheet while it slides, so every message wraps again on every frame.
    ['the side panel opens', null, () => page.locator('.head-pill').click()],
    ['tasks report back with the panel open', () => scene.tasks.forEach((t, i) => (t.line = t.line === LONG ? SHORT[i % SHORT.length] : LONG))],
    ['the side panel closes', null, () => page.getByRole('button', { name: 'Close panel' }).click()],
  ];
  res.steps = {};
  for (const [name, change, act] of steps) {
    await page.evaluate(() => (window.__worst = 0));
    if (act) { await act(); await page.waitForTimeout(700); await settle(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); }
    else if (change) { change(); await push(250); }
    else if (name.startsWith('a reply arrives')) {
      // Leave the window, a reply comes in, come back: the "N new" line shows up, which used to reopen the chat.
      await page.evaluate(() => { window.__hf = document.hasFocus; document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
      scene.seenAt = Date.now();
      scene.messages.push(msg('assistant', { text: 'Task 3 finished.', at: Date.now() + 1000 }));
      await push(200);
      await page.evaluate(() => { document.hasFocus = window.__hf; window.dispatchEvent(new Event('focus')); });
      await page.waitForTimeout(250); await settle();
      res.newLineShown = await page.locator('[aria-label="Chat"] .newline').count();
    } else if (name.startsWith('the picture')) {
      release(); await page.waitForTimeout(600); await settle();
      res.pictureLoaded = await page.$eval('.made-img img', (i) => i.naturalWidth > 0);
    } else {
      for (let r = 0; r < 12; r++) {
        scene.tasks.forEach((t, i) => (t.line = (r + i) % 3 ? LONG : SHORT[(r + i) % SHORT.length]));
        const q = scene.tasks[4]; Object.assign(q, r % 2 ? { status: 'needs', question: { id: 'q' + r, kind: 'question', text: 'Keep going?', options: ['Yes', 'No'] } } : { status: 'working', question: undefined });
        scene.messages[7].run = run(r % 2 === 0);
        scene.messages.push(msg('assistant', { text: para(300 + r, 1 + (r % 2)) }));
        await page.evaluate(() => window.__changed()); await page.waitForTimeout(60 + (r % 3) * 40);
      }
      await page.waitForTimeout(500); await settle();
    }
    res.steps[name] = { worst: await worst(), now: await where() };
  }
  res.gapWhileReading = await gap();

  // 3. Reading just above the end when the end shrinks for a moment (the browser clamps the position): it must not pin and follow.
  const last = msg('assistant', { text: para(399, 8) });
  scene.messages.push(last);
  await push(250);
  await wheelToEnd();
  for (let i = 0; i < 40 && (await gap()) < 260; i++) { await page.mouse.wheel(0, -60); await page.waitForTimeout(60); }
  await page.waitForTimeout(1000);
  res.clampWatching = await watch();
  last.text = 'Short now.';
  await push(150);
  last.text = para(399, 8);
  scene.messages.push(msg('assistant', { text: para(400, 3) }));
  await push(250);
  res.clamp = { worst: await worst(), now: await where(), gap: await gap() };

  // 4. Back to the end with the wheel: pinned again, and updates keep the end in view.
  await wheelToEnd(); await page.waitForTimeout(900);
  await page.evaluate(() => (window.__maxGap = 0, window.__ref = null));
  for (let r = 0; r < 4; r++) {
    scene.tasks.forEach((t, i) => (t.line = (r + i) % 2 ? SHORT[i % SHORT.length] : LONG));
    scene.messages.push(msg('assistant', { text: para(500 + r, 2) }));
    await push();
  }
  res.repinnedMaxGap = Math.round(await page.evaluate(() => window.__maxGap));
  // At the end, the side panel opening and closing keeps the end in view on every frame.
  await page.evaluate(() => (window.__maxGap = 0));
  const wide = (await sc.boundingBox()).width;
  await page.locator('.head-pill').click(); await page.waitForTimeout(700);
  res.panelNarrows = [Math.round(wide), Math.round((await sc.boundingBox()).width)];
  await page.getByRole('button', { name: 'Close panel' }).click(); await page.waitForTimeout(700);
  res.panelMaxGap = Math.round(await page.evaluate(() => window.__maxGap));
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  // 5. Scrolled up, sending a message goes back to the end.
  await page.mouse.wheel(0, -1500); await page.waitForTimeout(900);
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.fill('what is this project about?'); await box.press('Enter');
  await page.waitForTimeout(2500);
  res.gapAfterSend = await gap();
  // What a working task does now stays one line however long it is, so the list under it never jumps.
  await page.locator('[data-work-open]').click(); await page.locator('.wrow').first().waitFor();
  res.liveLineHeights = await page.$$eval('.wrow .wrow-ln.live', (els) => [...new Set(els.map((e) => Math.round(e.getBoundingClientRect().height)))]);
} catch (e) { if (process.env.SHOTS) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(process.env.SHOTS, 'chat-scroll-failed.png') }); throw e; } finally { await browser.close(); server.kill(); }
console.log(JSON.stringify(res, null, 1));
assert.ok(res.openGap <= 1, `opens at the end (${res.openGap}px off)`);
assert.ok(res.pinnedMaxGap <= 1, `at the end on every frame while tasks report back (${res.pinnedMaxGap}px off at worst)`);
for (const [name, s] of Object.entries(res.steps)) assert.ok(s.worst <= 2 && Math.abs(s.now) <= 2, `the row being read stays put when ${name} (moved ${s.worst}px at worst, ${s.now}px now)`);
assert.ok(res.pictureLoaded, 'the picture above loaded while reading');
assert.equal(res.newLineShown, 1, 'the "N new" line shows after coming back');
assert.ok(res.gapWhileReading > 300, 'still reading further up, not pulled to the end');
assert.ok(res.clamp.worst <= 2 && Math.abs(res.clamp.now) <= 2 && res.clamp.gap > 100, `reading just above the end stays put when the end shrinks for a moment (moved ${res.clamp.worst}px, ${res.clamp.gap}px from the end)`);
assert.ok(res.repinnedMaxGap <= 1, `scrolling back to the end follows the end again (${res.repinnedMaxGap}px off at worst)`);
assert.ok(res.panelNarrows[1] < res.panelNarrows[0] - 200, `the side panel opened and narrowed the chat (${res.panelNarrows.join(' to ')}px)`);
assert.ok(res.panelMaxGap <= 1, `the side panel opening and closing keeps the end in view (${res.panelMaxGap}px off at worst)`);
assert.ok(res.gapAfterSend <= 1, `sending goes to the end (${res.gapAfterSend}px off)`);
assert.ok(res.liveLineHeights.length >= 1 && res.liveLineHeights.every((h) => h <= 24), `live lines are one line (${res.liveLineHeights.join(', ')}px)`);
console.log(`Chat keeps its place (${engine}).`);
