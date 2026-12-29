// The artifact viewer on the fake engine in Chromium: slides into the resizable right split panel without stealing
// focus from the chat composer, switches to draggable/resizable Picture in Picture, takes pinned notes and sends them
// as one message, goes full screen (over the chat area, the sidebar kept), swaps in v2, and closes on Esc. Pressing a card opens
// it full screen first: Dock to right moves it to the split panel, and Esc or Close closes it from either.
// (What closing brings back, and docking without a reload, for every kind: artifact-close-e2e.mjs.)
// Run: npm run build && node test/artifact-window-e2e.mjs   (or make artifact-window-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-artwin-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init','-q','-b','main'); fs.writeFileSync(path.join(dir,'README.md'),'# x\n'); g('add','.'); g('-c','user.name=t','-c','user.email=t@t','commit','-q','-m','init');
const port = testPort(7800, 400);
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env: { ...process.env, SURFERS_ENGINE:'fake', SURFERS_DATA_DIR: path.join(root,'data'), SURFERS_PORT:String(port), SURFERS_TOKEN:'e2e', SURFERS_FILE_SECRETS:'1' }, stdio:['ignore','pipe','inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  assert.ok(r.ok, await r.text());
  await page.reload();
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  await page.getByRole('heading', { name: 'KL', level: 1 }).waitFor();

  // Check sidebar dimensions: one 272px column, every row with a 24px face.
  const sideBox = await page.locator('.side').boundingBox();
  assert.ok(Math.abs(sideBox.width - 272) < 2, `sidebar width: ${sideBox.width}`);
  const listBox = await page.locator('.side-col').boundingBox();
  assert.ok(Math.abs(listBox.width - 272) < 2, `sidebar list width: ${listBox.width}`);
  const avBox = await page.locator('.prow .avatar').first().boundingBox();
  assert.ok(Math.abs(avBox.width - 24) < 0.5, `a row's face: ${avBox.width}`);

  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.fill('make an artifact'); await box.press('Enter');
  // Keep typing in the composer while the artifact arrives: it must not lose focus.
  await box.click();
  await page.keyboard.type('still typing');

  // A fresh artifact never opens by itself (owner, 2026-12-19): its card lands in the chat and typing goes on.
  const card0 = page.locator('.artifact-card', { hasText: 'Server routing mock' }).first();
  await card0.waitFor({ timeout: 20000 });
  await page.waitForTimeout(800);
  assert.equal(await page.locator('.aw').count(), 0, 'nothing popped open');
  await page.keyboard.type(' smoothly');
  assert.equal(await box.innerText(), 'still typing smoothly', 'composer kept focus while the artifact arrived');
  await box.fill('');

  // A click opens it filling the chat area, with the sidebar kept; Dock to right puts it in the split panel.
  await card0.click();
  const full0 = page.locator('.aw.aw-full[aria-label="Server routing mock"]');
  await full0.waitFor();
  await page.waitForTimeout(300);
  const fullBox0 = await full0.boundingBox();
  const sideRect = await page.locator('.side').boundingBox();
  assert.ok(Math.abs(fullBox0.x - (sideRect.x + sideRect.width)) <= 1, `full screen starts where the sidebar ends: ${fullBox0.x} vs ${sideRect.x + sideRect.width}`);
  await full0.getByRole('button', { name: 'Dock to right' }).click();
  const split = page.locator('.aw.aw-split[aria-label="Server routing mock"]');
  await split.waitFor();
  assert.equal(await page.locator('.fv-dim').count(), 0, 'no dimmed viewer');
  assert.equal(await split.locator('text=Source').count(), 0, 'no Source switch');
  await page.locator('.artifact-card.showing').waitFor();

  // Split panel sits to the right of the chat sheet and is resizable via its gutter.
  const mainBox = await page.locator('.main').boundingBox();
  const splitBefore = await split.boundingBox();
  assert.ok(splitBefore.x >= mainBox.x + mainBox.width, 'split panel sits right of chat sheet');
  const gutter = await page.locator('.aw-gutter').boundingBox();
  await page.mouse.move(gutter.x + gutter.width / 2, gutter.y + gutter.height / 2);
  await page.mouse.down();
  await page.mouse.move(gutter.x - 80, gutter.y + gutter.height / 2, { steps: 6 });
  await page.mouse.up();
  const splitAfter = await split.boundingBox();
  assert.ok(splitAfter.width > splitBefore.width + 50, `split resized wider: ${splitBefore.width} → ${splitAfter.width}`);

  // Switch to Picture in Picture: floats over chat, drags and resizes from corners/edges.
  await split.getByRole('button', { name: 'Picture in picture' }).click();
  const pip = page.locator('.aw.aw-pip[aria-label="Server routing mock"]');
  await pip.waitFor();
  await page.waitForTimeout(300);
  await calm(page); // it slides out of the split first
  const before = await pip.boundingBox();
  const head = pip.locator('.aw-head');
  const hb = await head.boundingBox();
  await page.mouse.move(hb.x + 40, hb.y + 20); await page.mouse.down();
  await page.mouse.move(hb.x - 160, hb.y + 60, { steps: 8 }); await page.mouse.up();
  const after = await pip.boundingBox();
  assert.ok(after.x < before.x - 100 && after.y > before.y + 30, `moved: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
  const corner = async (sel, dx, dy) => {
    const b = await pip.locator(sel).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy, { steps: 6 }); await page.mouse.up();
    return pip.boundingBox();
  };
  assert.ok(await pip.locator('.aw-grip').isVisible(), 'grip mark shows');
  const sized = await corner('.aw-edge.se', 60, -80);
  assert.ok(sized.width > after.width + 40 && sized.height < after.height - 50, 'resized from the corner');
  const left = await corner('.aw-edge.w', -50, 0);
  assert.ok(Math.abs(left.x - (sized.x - 50)) < 3 && Math.abs(left.x + left.width - (sized.x + sized.width)) < 3, `left side moves, right stays: ${JSON.stringify(sized)} → ${JSON.stringify(left)}`);
  const up = await corner('.aw-edge.n', 0, 30);
  assert.ok(Math.abs(up.y - (left.y + 30)) < 3 && Math.abs(up.y + up.height - (left.y + left.height)) < 3, 'top moves, bottom stays');

  // Dock back to split panel, test Comment pins and sending notes.
  await pip.getByRole('button', { name: 'Dock to right' }).click();
  await split.waitFor();
  const frame = page.frameLocator('.aw iframe');
  await frame.locator('button', { hasText: 'Save' }).first().waitFor();
  const save = await frame.locator('button', { hasText: 'Save' }).first().boundingBox();
  // Pressing Comment leaves the keyboard in the message box, and Esc still ends commenting before it closes anything.
  const comment = split.getByRole('button', { name: 'Comment' });
  await box.focus();
  await comment.click();
  assert.ok(await box.evaluate((el) => el.contains(document.activeElement)), 'the message box keeps the keyboard');
  await split.locator('.aw-comment.on').waitFor();
  await page.keyboard.press('Escape');
  await split.locator('.aw-comment:not(.on)').waitFor();
  assert.equal(await split.count(), 1, 'and leaves the artifact open');
  await comment.click();
  await page.mouse.click(save.x + save.width / 2, save.y + save.height / 2);
  const note = split.locator('.aw-note input');
  await note.waitFor();
  await page.waitForFunction(() => document.querySelector('.aw-note input')?.getAttribute('placeholder')?.includes('Save'), null, { timeout: 2000 });
  await note.fill('Call it Apply'); await note.press('Enter');
  const bb = await split.locator('.aw-body').boundingBox();
  await page.mouse.click(bb.x + bb.width * 0.8, bb.y + bb.height - 30);
  await note.waitFor();
  await note.fill('More room here'); await note.press('Enter');
  assert.equal(await split.locator('.aw-pin').count(), 2);
  assert.equal(await split.locator('.aw-chipnote').count(), 2);
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `artifact-split-notes-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });

  // Send: one message in the chat, with what you typed and the numbered notes.
  const reply = split.getByRole('textbox', { name: /Reply about/ });
  await reply.fill('Looks close'); await reply.press('Enter');
  const sent = page.locator('.chatcol .bubble').filter({ hasText: 'Notes on "Server routing mock"' }).last();
  await sent.waitFor();
  const said = await sent.innerText();
  assert.match(said, /Looks close/);
  const st = await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-surfers-token': 'e2e' } })).json();
  const raw = JSON.stringify(st);
  assert.match(raw, /1\. On the \\"Save\\" button: Call it Apply/);
  assert.match(raw, /2\. At \d+% across, \d+px down: More room here/);
  assert.match(said, /On the "Save" button: Call it Apply/);
  assert.equal(await split.locator('.aw-pin').count(), 0, 'pins clear after sending');

  // True Full Screen covers the entire app window; Esc closes it, also when it came from the split.
  await split.getByRole('button', { name: 'Full screen' }).click();
  const full = page.locator('.aw.aw-full[aria-label="Server routing mock"]');
  await full.waitFor();
  await page.waitForTimeout(250);
  const fullBox = await full.boundingBox();
  // It fills the chat area right of the sidebar, so you're still in the app (owner, 2026-12-19).
  const sideNow = await page.locator('.side').boundingBox();
  assert.ok(Math.abs(fullBox.x - (sideNow.x + sideNow.width)) <= 1 && fullBox.y === 0 && Math.abs(fullBox.x + fullBox.width - 1280) <= 0.5 && fullBox.height === 820, `full screen fills the chat area: ${JSON.stringify(fullBox)}`);
  await page.keyboard.press('Escape');
  await page.locator('.aw').waitFor({ state: 'detached' });
  await page.locator('.artifact-card.art-card').last().click();
  await full.getByRole('button', { name: 'Dock to right' }).click();
  await split.waitFor();

  // A new version of the same title swaps in, in place.
  await box.fill('make an artifact'); await box.press('Enter');
  await page.waitForFunction(() => document.querySelector('.aw .aw-name span')?.textContent?.includes('v2'), null, { timeout: 8000 });
  assert.equal(await page.locator('.aw').count(), 1, 'still one viewer');

  // Esc closes it while it has focus.
  await split.locator('.aw-head b').click();
  await page.keyboard.press('Escape');
  await split.waitFor({ state: 'detached' });

  // Pressing a card always opens full screen, with a spelled-out Dock to right instead of the expand icon.
  const card = page.locator('.artifact-card.art-card').last();
  await card.click();
  await full.waitFor();
  await page.waitForTimeout(300);
  const fb = await full.boundingBox();
  assert.ok(Math.abs(fb.x - (sideNow.x + sideNow.width)) <= 1 && fb.y === 0 && fb.height === 820, `press opens it over the chat area: ${JSON.stringify(fb)}`);
  const min = full.getByRole('button', { name: 'Dock to right' });
  assert.equal(await min.innerText(), 'Dock to right');
  assert.equal(await min.getAttribute('data-tip'), 'Dock to right');
  assert.equal(await full.getByRole('button', { name: 'Full screen' }).count(), 0, 'no expand icon in full screen');
  // Every header icon is centred in its button, and every button is centred on the header's line.
  const centring = await full.locator('.aw-head').evaluate((head) => {
    const hb = head.getBoundingClientRect();
    return [...head.querySelectorAll('button')].map((b) => {
      const r = b.getBoundingClientRect();
      const svg = b.querySelector('svg').getBoundingClientRect();
      const label = b.getAttribute('aria-label') || b.textContent;
      return { label, dy: (r.top + r.height / 2) - (hb.top + hb.height / 2), iy: (svg.top + svg.height / 2) - (r.top + r.height / 2), ix: b.classList.contains('iconbtn') ? (svg.left + svg.width / 2) - (r.left + r.width / 2) : 0 };
    });
  });
  for (const c of centring) assert.ok(Math.abs(c.dy) < 0.5 && Math.abs(c.iy) < 0.5 && Math.abs(c.ix) < 0.5, `centred: ${JSON.stringify(c)}`);
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `artifact-full-press-${scheme}.png`) });
    await page.screenshot({ path: path.join(shots, `artifact-full-head-${scheme}.png`), clip: { x: 760, y: 0, width: 520, height: 46 } });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  // Dock to right drops it into the split panel beside the chat, with focus there, so one Esc then closes it.
  await min.click();
  await split.waitFor();
  assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.aw-split')), true, 'focus moved into the split panel');
  await page.keyboard.press('Escape');
  await split.waitFor({ state: 'detached' });
  // Esc from full screen closes it, with nothing left on the right.
  await card.click();
  await full.waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.aw').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('artifact window e2e passed; screenshots in', shots);
} finally {
  await browser.close();
  server.kill();
}
