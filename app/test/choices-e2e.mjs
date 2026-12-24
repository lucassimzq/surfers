// Decision buttons and the Artifacts pill, on the fake engine in Chromium, light and dark.
// Saves screenshots to $SHOTS (default a temp folder). Run: npm run build && node test/choices-e2e.mjs   (or make choices-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-choose-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init','-q','-b','main'); fs.writeFileSync(path.join(dir,'README.md'),'# x\n'); g('add','.'); g('-c','user.name=t','-c','user.email=t@t','commit','-q','-m','init');
const cleanEnv = { ...process.env }; delete cleanEnv.SURFERS_PARENT_PIPE; delete cleanEnv.AO_PARENT_PIPE;
const port = testPort(7400, 400);
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env: { ...cleanEnv, SURFERS_ENGINE:'fake', SURFERS_DATA_DIR: path.join(root,'data'), SURFERS_PORT:String(port), SURFERS_TOKEN:'e2e', SURFERS_FILE_SECRETS:'1' }, stdio:['pipe','pipe','inherit'] });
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
  const pill = page.locator('.pills .pill[aria-label*="artifact"]');
  assert.equal(await pill.count(), 0, 'no Artifacts pill before an artifact');

  // Two artifacts, then the first again: the pill counts each title once.
  for (const ask of ['make an artifact called "Plan"', 'make an artifact', 'make an artifact called "Plan"']) {
    const before = await page.locator('.artifact-card').count();
    await send(ask);
    await page.locator('.artifact-card').nth(before).waitFor();
    await page.waitForTimeout(400);
    if (await page.locator('.aw').count()) { await page.locator('.aw button[aria-label="Close"]').click(); await page.locator('.aw').waitFor({ state: 'detached' }); }
  }
  await assert.doesNotReject(pill.waitFor());
  assert.match(await pill.innerText(), /2\s*artifacts/);
  assert.match(await pill.getAttribute('aria-label'), /newest Plan/);

  // A reply with choices.
  await send('which way should the sheet close?');
  const card = page.locator('nav.choose').last();
  await card.waitFor();
  // The reply streams in, so wait for its last option before counting.
  await card.locator('.choice').nth(2).waitFor();
  assert.equal(await card.locator('.choice').count(), 3);
  // The dot shows once the reply has finished arriving.
  await card.locator('.choose-q .need-mark').waitFor({ timeout: 8000 }).catch(() => {});
  assert.equal(await card.locator('.choose-q .need-mark').count(), 1, 'yellow dot while unanswered');
  assert.equal(await card.locator('.choice-rec').count(), 1);
  await page.waitForTimeout(500);
  for (const scheme of ['light', 'dark']) {
    await page.mouse.move(1270, 400);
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
    await page.mouse.move(1270, 400);
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `artifact-pill-${scheme}.png`) });
  }
  await rows.first().click();
  await page.locator('.aw[aria-label="Server routing mock"]').waitFor();
  await page.locator('.aw button[aria-label="Close"]').click();
  await page.locator('.aw').waitFor({ state: 'detached' });

  // Clicking empty space on the composer card (its outer padding) focuses the editor immediately.
  const focused = () => box.evaluate((el) => el === document.activeElement || el.contains(document.activeElement));
  await box.evaluate((el) => el.blur());
  assert.equal(await focused(), false);
  const compBox = await page.locator('.composer').boundingBox();
  await page.mouse.click(compBox.x + 6, compBox.y + 6);
  assert.equal(await focused(), true, 'clicking composer padding focuses editor');

  // Tap B: it is sent as typed, and the card turns answered.
  await card.locator('.choice').nth(1).click();
  await page.locator('.bubble', { hasText: 'B · Close at the top' }).waitFor();
  await page.waitForTimeout(1500);
  assert.equal(await card.locator('.choice.picked').count(), 1);
  assert.match(await card.locator('.choice.picked').innerText(), /Close at the top/);
  assert.equal(await card.locator('.choose-q .need-mark').count(), 0);
  assert.equal(await card.locator('.choice:disabled').count(), 3, 'an answered card takes no taps');
  await card.scrollIntoViewIfNeeded();
  for (const scheme of ['light', 'dark']) {
    await page.mouse.move(1270, 400);
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `choices-answered-${scheme}.png`) });
  }
  // One card sends on tap: no Send button.
  assert.equal(await page.locator('.choose-send').count(), 0, 'a single card has no Send button');

  // Two cards in one reply: picking on one never locks the other; Send sends both picks in one message.
  await send('ask me two questions');
  await page.locator('nav.choose[aria-label="2 · Crew reply bubbles?"]').waitFor();
  const c1 = page.locator('nav.choose[aria-label="1 · Open task?"]').last();
  const c2 = page.locator('nav.choose[aria-label="2 · Crew reply bubbles?"]').last();
  await c2.locator('.choice').nth(2).waitFor();
  // The reply can re-render once as it settles, so the card may be swapped for a fresh node mid-scroll.
  for (let i = 0; ; i++) {
    try { await c2.scrollIntoViewIfNeeded({ timeout: 3000 }); break; } catch (e) { if (i >= 3) throw e; await page.waitForTimeout(200); }
  }
  assert.equal(await page.locator('.choose-send').count(), 0, 'no Send button before a pick');
  const bubblesBefore = await page.locator('.bubble').count();
  await c1.locator('.choice').nth(0).click();
  assert.equal(await page.locator('.bubble').count(), bubblesBefore, 'a pick on one of two cards sends nothing yet');
  assert.equal(await c2.locator('.choice:disabled').count(), 0, 'the other card still takes taps');
  assert.equal(await c1.locator('.choice.picked').count(), 1);
  assert.equal(await c2.locator('.choose-q .need-mark').count(), 1, 'the unpicked card still needs you');
  await page.locator('.choose-send').waitFor();
  assert.match(await page.locator('.choose-count').innerText(), /1 of 2 picked/);
  assert.match(await page.locator('.choose-go').innerText(), /Send answer$/);
  for (const scheme of ['light', 'dark']) {
    await page.mouse.move(1270, 400);
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `choices-two-one-picked-${scheme}.png`) });
  }
  // Change a pick: the newest one counts.
  await c2.locator('.choice').nth(1).click();
  await c2.locator('.choice').nth(0).click();
  assert.equal(await c2.locator('.choice.picked').count(), 1);
  assert.match(await c2.locator('.choice.picked').innerText(), /Cool tint/);
  // Tap a held pick again to clear it, then pick it back.
  await c2.locator('.choice').nth(0).click();
  assert.equal(await c2.locator('.choice.picked').count(), 0);
  await c2.locator('.choice').nth(0).click();
  assert.match(await page.locator('.choose-count').innerText(), /All 2 picked/);
  for (const scheme of ['light', 'dark']) {
    await page.mouse.move(1270, 400);
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `choices-two-all-picked-${scheme}.png`) });
  }
  // Centring: the Send label sits exactly in its pill.
  const centre = await page.locator('.choose-go').evaluate((b) => {
    const r = b.getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(b); const t = range.getBoundingClientRect();
    return { dx: (t.left + t.right) / 2 - (r.left + r.right) / 2, dy: (t.top + t.bottom) / 2 - (r.top + r.bottom) / 2 };
  });
  console.log('Send label offset from pill centre', centre);
  assert.ok(Math.abs(centre.dx) <= 0.5 && Math.abs(centre.dy) <= 1, 'Send label centred: ' + JSON.stringify(centre));
  await page.locator('.choose-go').click();
  await page.locator('.bubble', { hasText: 'Crew reply bubbles? → D · Cool tint' }).waitFor();
  assert.match(await page.locator('.bubble').last().innerText(), /1 · Open task\? → C1 · Sidebar rail \+ avatar on Back\s+2 · Crew reply bubbles\? → D · Cool tint/);
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('.choose-send').count(), 0, 'Send goes once sent');
  assert.match(await c1.locator('.choice.picked').innerText(), /Sidebar rail/, 'each card shows its own sent pick');
  assert.match(await c2.locator('.choice.picked').innerText(), /Cool tint/);
  assert.equal(await c1.locator('.choice:disabled').count(), 2);
  assert.equal(await c2.locator('.choice:disabled').count(), 3);
  await c2.scrollIntoViewIfNeeded();
  for (const scheme of ['light', 'dark']) {
    await page.mouse.move(1270, 400);
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `choices-two-sent-${scheme}.png`) });
  }

  // No Tasks pill (owner, 2026-12-19): the work is a card in the chat, and the pills keep their icons.
  await send('build a login page');
  await page.locator('.crew-chat .wrow').first().waitFor();
  assert.equal(await page.locator('.pills .pill[aria-label*="open task"]').count(), 0, 'no Tasks pill');
  assert.equal(await pill.locator('svg').count(), 1);
  await page.waitForTimeout(800);
  await page.locator('.pills').first().screenshot({ path: path.join(shots, 'pills-dark.png') });
  console.log('choices-e2e ok. Screenshots in ' + shots);
} finally {
  await browser.close();
  server.kill();
}
