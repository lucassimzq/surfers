// The copy button on code blocks in replies, on the fake engine in Chromium, light and dark.
// Saves screenshots to $SHOTS (default a temp folder). Run: npm run build && node test/code-copy-e2e.mjs   (or make code-copy-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'surfers-code-copy-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = testPort(7400, 400);
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env: { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = await chromium.launch(process.env.BROWSER === 'chrome' ? { channel: 'chrome' } : process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
try {
  const origin = `http://127.0.0.1:${port}`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const page = await ctx.newPage();
  await page.goto(`${origin}/?t=e2e`);
  const r = await fetch(`${origin}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  assert.ok(r.ok, await r.text());
  await page.reload();
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  await page.getByRole('heading', { name: 'KL', level: 1 }).waitFor();
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.fill('show a command');
  await box.press('Enter');

  const block = page.locator('.reply .code-box').last();
  await block.waitFor();
  const btn = block.locator('button.code-copy');
  assert.equal(await btn.getAttribute('aria-label'), 'Copy code');
  // Quiet until you hover the block.
  await page.mouse.move(5, 5);
  await page.waitForTimeout(250);
  assert.equal(await btn.evaluate((el) => getComputedStyle(el).opacity), '0', 'hidden until hover');
  await block.hover();
  await page.waitForTimeout(250);
  assert.equal(await btn.evaluate((el) => getComputedStyle(el).opacity), '1', 'shown on hover');
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await block.screenshot({ path: path.join(shots, `code-copy-hover-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });

  // Click: the raw code goes to the clipboard, and the button says Copied with a check.
  await btn.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'cd app\nnpm ci && npm run build');
  assert.equal(await btn.getAttribute('aria-label'), 'Copied');
  assert.equal(await btn.locator('[role=status]').innerText(), 'Copied');
  await page.mouse.move(5, 5);
  await page.waitForTimeout(250);
  assert.equal(await btn.evaluate((el) => getComputedStyle(el).opacity), '1', 'Copied stays visible after the mouse leaves');
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(150);
    await block.screenshot({ path: path.join(shots, `code-copy-copied-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForTimeout(1600);
  assert.equal(await btn.getAttribute('aria-label'), 'Copy code', 'goes back after a moment');

  // Keyboard: focus shows it, Enter copies.
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await btn.focus();
  await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
  assert.equal(await btn.evaluate((el) => el === document.activeElement), true);
  await calm(page);
  assert.equal(await btn.evaluate((el) => getComputedStyle(el).opacity), '1', 'shown on keyboard focus');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'cd app\nnpm ci && npm run build');
  await page.screenshot({ path: path.join(shots, 'code-copy-chat.png') });
  console.log('code-copy-e2e: ok, screenshots in', shots);
} finally {
  await browser.close();
  server.kill();
}
