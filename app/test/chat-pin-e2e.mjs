// The chat stays at the newest line while it changes, unless you scroll away (wheel or scroll bar).
// Runs the built app on the fake engine in WebKit (what the Mac app runs in), or BROWSER=chrome. Run: npm run build && node test/chat-pin-e2e.mjs   (or make chat-pin-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-pin-'));
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init','-q','-b','main'); fs.writeFileSync(path.join(dir,'README.md'),'# x\n'); g('add','.'); g('-c','user.name=t','-c','user.email=t@t','commit','-q','-m','init');
const port = testPort(5800, 400);
const env = { ...process.env, SURFERS_ENGINE:'fake', SURFERS_DATA_DIR: path.join(root,'data'), SURFERS_PORT:String(port), SURFERS_TOKEN:'e2e', SURFERS_FILE_SECRETS:'1' };
delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio:['ignore','pipe','inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
// BROWSER=chrome uses the Chrome installed on this Mac; Chromium needs its scroll bars shown for the drag below.
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome', ignoreDefaultArgs: ['--hide-scrollbars'] }) : await pw[engine].launch();
const res = {};
try {
  const page = await (await browser.newContext({ viewport:{width:1280,height:700} })).newPage();
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  assert.ok(r.ok, await r.text());
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  await page.getByRole('heading', { name: 'KL', level: 1 }).waitFor();
  const box = page.getByRole('textbox', { name: 'Message KL' });
  for (let i = 0; i < 4; i++) { await box.fill('what is this project about? ' + i); await box.press('Enter'); await page.waitForTimeout(1800); }
  const sc = page.locator('[aria-label="Chat"] .scroll').first();
  const gap = () => sc.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
  await page.waitForTimeout(800);
  res.start = await gap();
  // 1. The chat shrinks for a moment and grows back in the same frame (layout read in between clamps the position).
  await sc.evaluate((el) => {
    const col = el.firstElementChild; const kids = [...col.children].slice(2, -2);
    const holder = document.createDocumentFragment(); kids.forEach((k) => holder.appendChild(k));
    void el.scrollHeight; void el.scrollTop;
    col.insertBefore(holder, col.children[2]);
  });
  await page.waitForTimeout(300);
  res.afterShrinkGrow = await gap();
  // 2. Streaming: look on every frame while a reply comes in. When it takes its place the chat glides to its end (one
  // spring, ui/motion.tsx): it may be away from the end only right after it got longer, and only ever on its way there.
  await sc.evaluate((el) => {
    let tall = el.scrollHeight; let grew = -1e9; let was = 0;
    const f = () => {
      const now = performance.now(); const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (el.scrollHeight > tall + 0.5) grew = now;
      if (gap > 1 && (now - grew > 700 || (now !== grew && gap > was + 1))) window.__max = Math.max(window.__max, gap);
      tall = el.scrollHeight; was = gap;
      window.__raf = requestAnimationFrame(f);
    };
    window.__max = 0; f();
  });
  await page.waitForTimeout(100);
  await sc.evaluate(() => { window.__max = 0; });
  await box.fill('what would you improve?'); await box.press('Enter');
  await page.waitForTimeout(700);
  await sc.evaluate(() => { window.__max = 0; });
  await page.waitForTimeout(2500);
  res.maxGapWhileStreaming = Math.round(await page.evaluate(() => window.__max));
  // 3. Scroll up with the wheel: it should stay where you put it while more comes in.
  const b = await sc.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + 200);
  await page.mouse.wheel(0, -400); await page.waitForTimeout(500);
  const before = await sc.evaluate((el) => el.scrollTop);
  await sc.evaluate((el) => el.firstElementChild.appendChild(Object.assign(document.createElement('div'), { style: 'height:300px' })));
  await page.waitForTimeout(1500);
  res.wheelUpStays = (await sc.evaluate((el) => el.scrollTop)) === before;
  res.gapAfterWheel = await gap();
  // 4. Drag the scroll bar: press at the bottom, wait over a second, then drag up. It should follow you.
  await sc.evaluate((el) => (el.scrollTop = el.scrollHeight)); await page.waitForTimeout(300);
  const bb = await sc.boundingBox();
  await page.mouse.move(bb.x + bb.width - 5, bb.y + bb.height - 30); await page.mouse.down(); await page.waitForTimeout(1200);
  await page.mouse.move(bb.x + bb.width - 5, bb.y + bb.height - 250, { steps: 8 }); await page.waitForTimeout(300);
  res.gapWhileDragging = await gap();
  await page.mouse.up(); await page.waitForTimeout(300);
  res.gapAfterDrag = await gap();
} finally { await browser.close(); server.kill(); }
console.log(JSON.stringify(res));
assert.equal(res.start, 0, 'opens at the end');
assert.ok(res.afterShrinkGrow <= 1, `back at the end after the chat shrank and grew in one frame (${res.afterShrinkGrow}px off)`);
assert.ok(res.maxGapWhileStreaming <= 1, `at the end, or gliding there, while a reply came in (${res.maxGapWhileStreaming}px off at worst)`);
assert.ok(res.wheelUpStays, 'stays where the wheel put it while more comes in');
assert.ok(res.gapWhileDragging > 100 && res.gapAfterDrag > 100, 'the scroll bar can drag it away from the end');
console.log(`Chat stays at the end (${engine}).`);
