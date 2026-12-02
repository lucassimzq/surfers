// Decision buttons and the Artifacts pill, on the fake engine in Chromium, light and dark.
// Saves screenshots to $SHOTS (default a temp folder). Run: npm run build && node test/choices-e2e.mjs   (or make choices-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-choose-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init','-q','-b','main'); fs.writeFileSync(path.join(dir,'README.md'),'# x\n'); g('add','.'); g('-c','user.name=t','-c','user.email=t@t','commit','-q','-m','init');
const port = 7400 + Math.floor(Math.random()*400);
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env: { ...process.env, SURFERS_ENGINE:'fake', SURFERS_DATA_DIR: path.join(root,'data'), SURFERS_PORT:String(port), SURFERS_TOKEN:'e2e', SURFERS_FILE_SECRETS:'1' }, stdio:['ignore','pipe','inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  assert.ok(r.ok, await r.text());
  await page.reload();
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  await page.getByRole('heading', { name: 'KL', level: 1 }).waitFor();
  const box = page.getByRole('textbox', { name: 'Message KL' });
  const send = async (text) => { await box.fill(text); await box.press('Enter'); };
  const pill = page.locator('.pills .pill', { hasText: /Server routing mock|Plan/ });
  assert.equal(await pill.count(), 0, 'no Artifacts pill before an artifact');

  // Two artifacts, then the first again: the pill shows the newest, +1.
  for (const ask of ['make an artifact called "Plan"', 'make an artifact', 'make an artifact called "Plan"']) {
    const before = await page.locator('.artifact-card').count();
    await send(ask);
    await page.locator('.artifact-card').nth(before).waitFor();
    await page.waitForTimeout(400);
    if (await page.locator('.aw').count()) { await page.locator('.aw button[aria-label="Close"]').click(); await page.locator('.aw').waitFor({ state: 'detached' }); }
  }
  await assert.doesNotReject(pill.waitFor());
  assert.match(await pill.innerText(), /Plan\s*\+1/);

  // A reply with choices.
  await send('which way should the sheet close?');
  const card = page.locator('nav.choose').last();
  await card.waitFor();
  assert.equal(await card.locator('.choice').count(), 3);
  assert.equal(await card.locator('.choose-q .dot').count(), 1, 'yellow dot while unanswered');
  assert.equal(await card.locator('.choice-rec').count(), 1);
  await page.waitForTimeout(500);
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `choices-unanswered-${scheme}.png`) });
  }

  // The pill's list: oldest at the top, latest at the bottom, one row per title with a preview thumbnail.
  await pill.click();
  const rows = page.locator('.pop[aria-label="Artifacts in this chat"] .poprow');
  await rows.first().waitFor();
  assert.deepEqual(await rows.locator('b').allInnerTexts(), ['Server routing mock', 'Plan']);
  assert.match(await rows.last().innerText(), /Page · v2 · /);
  assert.equal(await rows.locator('.art-thumb.compact').count(), 2, 'each artifact pill row shows a compact preview thumbnail');
  await page.waitForTimeout(300);
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `artifact-pill-${scheme}.png`) });
  }
  await rows.first().click();
  await page.locator('.aw[aria-label="Server routing mock"]').waitFor();
  await page.locator('.aw button[aria-label="Close"]').click();
  await page.locator('.aw').waitFor({ state: 'detached' });

  // Clicking empty space on the composer card (bottom toolbar gap or outer padding) focuses the editor immediately.
  const focused = () => box.evaluate((el) => el === document.activeElement || el.contains(document.activeElement));
  await box.evaluate((el) => el.blur());
  assert.equal(await focused(), false);
  const barBox = await page.locator('.composer .composer-bar').boundingBox();
  if (barBox) {
    await page.mouse.click(barBox.x + barBox.width / 2, barBox.y + barBox.height / 2);
    assert.equal(await focused(), true, 'clicking composer bar gap focuses editor');
  }
  await box.evaluate((el) => el.blur());
  assert.equal(await focused(), false);
  const compBox = await page.locator('.composer').boundingBox();
  await page.mouse.click(compBox.x + 6, compBox.y + 6);
  assert.equal(await focused(), true, 'clicking composer padding focuses editor');

  // Something else… focuses the message box.
  await card.locator('.choice-else').click();
  await page.waitForTimeout(200);
  assert.equal(await box.evaluate((el) => el === document.activeElement || el.contains(document.activeElement)), true);

  // Tap B: it is sent as typed, and the card turns answered.
  await card.locator('.choice').nth(1).click();
  await page.locator('.bubble', { hasText: 'B · Close at the top' }).waitFor();
  await page.waitForTimeout(1500);
  assert.equal(await card.locator('.choice.picked').count(), 1);
  assert.match(await card.locator('.choice.picked').innerText(), /Close at the top/);
  assert.equal(await card.locator('.choose-q .dot').count(), 0);
  assert.equal(await card.locator('.choice-else').count(), 0);
  assert.equal(await card.locator('.choice:disabled').count(), 3, 'an answered card takes no taps');
  await card.scrollIntoViewIfNeeded();
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `choices-answered-${scheme}.png`) });
  }
  // The Tasks pill carries its icon, like the others.
  await send('build a login page');
  const tasks = page.locator('.pills .pill', { hasText: 'Tasks' });
  await tasks.waitFor();
  assert.equal(await tasks.locator('svg').count(), 1);
  assert.equal(await pill.locator('svg').count(), 1);
  await page.waitForTimeout(800);
  await page.locator('.pills').first().screenshot({ path: path.join(shots, 'pills-dark.png') });
  console.log('choices-e2e ok. Screenshots in ' + shots);
} finally {
  await browser.close();
  server.kill();
}
