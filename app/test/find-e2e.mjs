// ⌘F on the fake engine: the find bar searches the chat (count, Enter steps, scrolls to the match, Esc closes),
// then the HTML artifact in its split panel (through the page's frame, ⌘F pressed inside the page too).
// Runs in WebKit (what the Mac app runs in), or BROWSER=chrome. Screenshots in $SHOTS.
// Run: npm run build && node test/find-e2e.mjs   (or make find-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-find-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init','-q','-b','main'); fs.writeFileSync(path.join(dir,'README.md'),'# x\n'); g('add','.'); g('-c','user.name=t','-c','user.email=t@t','commit','-q','-m','init');
const port = testPort(5800, 400);
const env = { ...process.env, SURFERS_ENGINE:'fake', SURFERS_DATA_DIR: path.join(root,'data'), SURFERS_PORT:String(port), SURFERS_TOKEN:'e2e', SURFERS_FILE_SECRETS:'1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio:['ignore','pipe','inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 760 }, colorScheme: 'light' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  assert.ok(r.ok, await r.text());
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  await page.getByRole('heading', { name: 'KL', level: 1 }).waitFor();
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.fill('zebra crossing near the top'); await box.press('Enter');
  for (let i = 0; i < 5; i++) { await page.waitForTimeout(1500); await box.fill('what is this project about? ' + i); await box.press('Enter'); }
  await page.waitForTimeout(2000);
  const sc = page.locator('[aria-label="Chat"] .scroll').first();
  const atEnd = () => sc.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 4);
  assert.ok(await atEnd(), 'chat starts at the end');

  // 1. ⌘F from the message box opens the bar over the chat, focused.
  await box.click();
  await page.keyboard.press('Meta+f');
  const bar = page.locator('.findbar');
  await bar.waitFor();
  const input = bar.getByRole('textbox', { name: 'Find on this page' });
  // The bar focuses its box on the next frame (find.tsx open), so wait a moment for it.
  await input.evaluate((el) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.ok(await input.evaluate((el) => el === document.activeElement), 'find box has focus');
  const count = bar.locator('.findbar-n');

  // 2. A word only in the first message: one match, and the chat scrolls up to it.
  await input.fill('zebra');
  await page.waitForTimeout(300);
  assert.equal(await count.textContent(), '1 of 1');
  assert.equal(await atEnd(), false, 'scrolled up to the match');
  const inView = await page.evaluate(() => {
    const h = CSS.highlights.get('surfers-find-now');
    const r = [...h][0].getBoundingClientRect();
    const s = document.querySelector('[aria-label="Chat"] .scroll').getBoundingClientRect();
    return r.top >= s.top && r.bottom <= s.bottom;
  });
  assert.ok(inView, 'current match is in view');
  await page.screenshot({ path: path.join(shots, 'find-chat.png') });

  // 3. Many matches: Enter and ⇧Enter step and wrap.
  await input.fill('project');
  await page.waitForTimeout(300);
  const total = Number((await count.textContent()).split(' of ')[1]);
  assert.ok(total >= 5, 'several matches: ' + total);
  const first = Number((await count.textContent()).split(' of ')[0]);
  await input.press('Enter');
  assert.equal(await count.textContent(), `${(first % total) + 1} of ${total}`);
  await input.press('Shift+Enter');
  assert.equal(await count.textContent(), `${first} of ${total}`);
  await input.fill('qqxxzz');
  await page.waitForTimeout(200);
  assert.equal(await count.textContent(), 'No results');

  // 4. Esc closes it and clears the highlights; focus goes back to the message box.
  await input.press('Escape');
  await bar.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => CSS.highlights.has('surfers-find')), false, 'highlights cleared');
  assert.ok(await box.evaluate((el) => el.contains(document.activeElement) || el === document.activeElement), 'focus back in the message box');

  // 5. An HTML artifact in the split panel: click it, ⌘F searches the page inside its frame.
  await box.fill('make an artifact'); await box.press('Enter');
  // Artifacts never open by themselves: open its card, then Dock to right, into the split panel.
  await page.locator('.artifact-card').last().click({ timeout: 20000 });
  await page.getByRole('button', { name: 'Dock to right' }).click();
  const split = page.locator('.aw.aw-split');
  await split.waitFor();
  const frame = split.locator('iframe.fv-page');
  await frame.waitFor();
  await page.waitForTimeout(800);
  await split.locator('.aw-head').click({ position: { x: 40, y: 10 } });
  await page.keyboard.press('Meta+f');
  await bar.waitFor();
  const barBox = await bar.boundingBox();
  const splitBox = await split.boundingBox();
  assert.ok(barBox.x > splitBox.x, 'bar sits over the artifact');
  const fr = page.frameLocator('.aw.aw-split iframe.fv-page');
  const pageText = await fr.locator('body').innerText();
  const word = (pageText.match(/[A-Za-z]{5,}/) || [])[0];
  assert.ok(word, 'artifact has words');
  await input.fill(word.toLowerCase());
  await page.waitForTimeout(400);
  assert.match(await count.textContent(), /^1 of \d+/, 'found in the artifact page');
  await page.screenshot({ path: path.join(shots, 'find-artifact.png') });
  await input.press('Escape');
  await bar.waitFor({ state: 'detached' });

  // 6. ⌘F pressed inside the page itself opens the bar on it.
  await fr.locator('body').click({ position: { x: 20, y: 20 } });
  await page.keyboard.press('Meta+f');
  await bar.waitFor();
  assert.ok((await bar.boundingBox()).x > splitBox.x, 'bar over the artifact after ⌘F in the page');
  await input.press('Escape');

  assert.deepEqual(errors, []);
  console.log('find-e2e ok', engine, '· shots in', shots);
} finally {
  await browser.close();
  server.kill();
}
