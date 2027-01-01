// Writing to a crew member while its long command runs (shared/live.ts, server/live-chats.ts): your message goes in at
// once and is answered, the command goes on in the strip over the message box (its output, Stop), "After this" waits for
// it, and a message that can't be read yet says why. In a crew's own chat, on the fake engine. Screenshots go to $SHOTS.
// WebKit by default, BROWSER=chrome for Chrome. Run: npm run build && node test/talk-while-e2e.mjs   (or make talk-while-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-talk-while-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const port = testPort(6700, 200);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_FAKE_LIVE: '1', SURFERS_FAKE_CHECK_MS: '24000', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'light', deviceScaleFactor: 2 })).newPage();
  const errors = [];
  // Making the window narrower can cost the browser a second layout pass; it says so, and nothing is wrong.
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  const headers = { 'content-type': 'application/json', 'x-surfers-token': 'e2e' };
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers, body: JSON.stringify({ name: 'KL', folders: [] }) });
  assert.ok(r.ok, await r.clone().text());
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const box = page.locator('.dock .rich').first();
  const strip = page.locator('.jobstrip');
  const mine = (t) => page.locator('.user-msg', { hasText: t });
  const type = async (t) => { await box.click(); await page.keyboard.type(t); };
  const send = async (t) => { await type(t); await page.keyboard.press('Enter'); };
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };

  await type('Run the long check');
  assert.equal(await page.locator('.send-later').count(), 0, 'nothing runs, so there is nothing to wait for');
  await page.keyboard.press('Enter');
  await page.locator('.send.is-stop').waitFor();
  assert.equal(await strip.count(), 0, 'its own command shows as its step, not in the strip');

  // It answers while the command goes on.
  await type('What does it cover?');
  await page.locator('.send-later').waitFor();
  assert.equal(await page.locator('.send:not(.is-stop)').getAttribute('aria-label'), 'Send');
  await shoot('typing');
  await page.keyboard.press('Enter');
  await mine('What does it cover?').waitFor({ timeout: 1000 });
  await page.getByRole('region', { name: 'Chat' }).getByText('It covers the unit tests.').first().waitFor({ timeout: 5000 });
  assert.match((await strip.innerText()).replace(/\s+/g, ' '), /^.+ \d+s Stop$/);
  assert.equal(await page.locator('.qtray').count(), 0);

  // "What's the progress", the message that once got no answer: its answer shows under it while the check goes on.
  await send('What’s the progress');
  await page.getByRole('region', { name: 'Chat' }).getByText('The change is built. The unit tests are running now').first().waitFor({ timeout: 5000 });
  assert.equal(await strip.count(), 1, 'the check still runs');
  await shoot('progress');

  // Everything in the strip and beside Send sits on one middle.
  const off = await strip.locator('.jobstrip-line').evaluate((e) => { const b = e.getBoundingClientRect(), mid = b.top + b.height / 2; return [...e.querySelectorAll('.wdots, .jobstrip-name, .jobstrip-time, svg, .btn')].map((x) => { const q = x.getBoundingClientRect(); return q.top + q.height / 2 - mid; }); });
  for (const o of off) assert.ok(Math.abs(o) <= 0.5, `a part of the strip sits ${o}px off its middle`);

  // "After this" waits over the box; a message it can't read yet says why.
  await type('Then tidy the notes');
  const mids = await page.locator('.composer-send > *').evaluateAll((els) => els.map((e) => { const q = e.getBoundingClientRect(); return q.top + q.height / 2; }));
  assert.ok(Math.max(...mids) - Math.min(...mids) <= 0.5, 'After this lines up with Send: ' + mids);
  await page.locator('.send-later').click();
  await page.locator('.qtray', { hasText: 'Then tidy the notes' }).waitFor();
  assert.equal(await page.locator('.qtray-title').innerText(), 'After this');
  await send('Answer slowly please');
  await mine('Answer slowly').locator('.sched-line').waitFor({ timeout: 5000 });
  assert.equal(await mine('Answer slowly').locator('.sched-line').innerText(), 'Claude reads this after its current step');
  await strip.locator('.jobstrip-sum').click();
  await strip.locator('.jobout-cap').waitFor();
  await shoot('waiting');
  await mine('Answer slowly').locator('.sched-line').waitFor({ state: 'detached', timeout: 8000 });

  // Narrow: nothing spills out.
  await page.setViewportSize({ width: 760, height: 860 });
  await type('And one more thing');
  await page.waitForTimeout(400);
  const spill = await page.locator('.dock').evaluate((d) => { const b = d.getBoundingClientRect(); return [...d.querySelectorAll('.composer-send > *, .jobstrip *, .qtray *')].some((x) => x.getBoundingClientRect().right > b.right + 0.5); });
  assert.equal(spill, false, 'everything stays in the box');
  await shoot('narrow');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A'); await page.keyboard.press('Backspace');
  await page.setViewportSize({ width: 1280, height: 860 });

  // The check ends, the strip goes, and what waited goes in by itself.
  await page.getByRole('region', { name: 'Chat' }).getByText('The check passed.').first().waitFor({ timeout: 30_000 });
  await mine('Then tidy the notes').waitFor({ timeout: 8000 });
  assert.equal(await strip.count(), 0);
  assert.equal(await page.locator('.qtray').count(), 0);

  // Stop in the strip stops the command and nothing else.
  await page.locator('.send.is-stop').waitFor({ state: 'detached', timeout: 15_000 });
  await send('Run the long check again');
  await page.locator('.send.is-stop').waitFor();
  await send('Is it slow?');
  await strip.waitFor();
  await strip.getByRole('button', { name: /^Stop / }).click();
  await page.getByRole('region', { name: 'Chat' }).getByText('Stopped the check.').first().waitFor({ timeout: 8000 });
  assert.equal(await strip.count(), 0);
  await shoot('stopped');
  assert.deepEqual(errors, []);
  console.log(`talk-while-e2e: ok (${engine}). Screenshots in ${shots}`);
} finally {
  await browser.close();
  server.kill();
}
