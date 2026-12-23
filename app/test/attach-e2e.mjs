// Attaching a picture gives feedback from the first frame (ui/attach.tsx), on the fake engine: a pasted image has a
// chip with a ring before its upload has gone anywhere, the ring shows how much has gone, Send waits for it, and the
// sent bubble draws the picture from its local copy at once instead of an empty box until the server's copy loads.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome.
// Run: npm run build && node test/attach-e2e.mjs   (or make attach-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-attach-'));
const port = testPort(7600, 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 } })).newPage();
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL' }) });
  assert.ok(r.ok, await r.text());
  // The upload is held until the test lets it through: a slow network, or a big picture.
  let release; const held = new Promise((res) => (release = res));
  await page.route('**/api/projects/*/uploads', async (route) => { await held; await route.continue(); });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.waitFor();
  await box.click();

  // 1. Paste a 1600x1200 screenshot. Its chip, with its picture and a ring, is there within a frame or two.
  const shown = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 1600; c.height = 1200;
    const g = c.getContext('2d'); g.fillStyle = '#6d4aff'; g.fillRect(0, 0, 1600, 1200); g.fillStyle = '#fff'; g.fillRect(200, 200, 600, 300);
    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'image.png', { type: 'image/png' }));
    const el = document.activeElement;
    const t0 = performance.now();
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
    for (let i = 0; i < 20; i++) {
      await new Promise((res) => requestAnimationFrame(res));
      const chip = document.querySelector('.composer .pend-item.is-img.loading');
      if (chip) return { ms: performance.now() - t0, ring: !!chip.querySelector('.pend-ring[role=progressbar]'), img: (chip.querySelector('img')?.src || '').slice(0, 5), frames: i + 1 };
    }
    return null;
  });
  assert.ok(shown, 'a chip shows for the pasted picture while its upload has not even started');
  assert.ok(shown.frames <= 3, 'within a few frames of the paste: ' + JSON.stringify(shown));
  assert.equal(shown.ring, true, 'with a ring that says it is attaching');
  assert.equal(shown.img, 'blob:', 'and its own picture, from the local copy');
  const send = page.getByRole('button', { name: /^Send/ }).first();
  assert.equal(await send.isDisabled(), true, 'Send waits for the upload');
  if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await page.locator('.composer').screenshot({ path: path.join(process.env.SHOTS, 'attach-uploading.png') }); }

  // 2. The upload goes through: the ring goes, the chip stays, Send works.
  release();
  await page.locator('.composer .pend-item.is-img:not(.loading)').waitFor();
  assert.equal(await page.locator('.composer .pend-ring').count(), 0, 'no ring once it is attached');

  // 3. Send. The bubble's picture is the local copy from its first frame: drawn, with a size, never an empty box.
  await box.fill('What is in this screenshot?');
  const first = page.evaluate(() => new Promise((res) => {
    const seen = new MutationObserver(() => {
      const img = document.querySelector('.user-msg .sent-img img');
      if (!img) return;
      seen.disconnect();
      requestAnimationFrame(() => res({ src: img.src.slice(0, 5), drawn: img.complete && img.naturalWidth > 0, h: Math.round(img.getBoundingClientRect().height) }));
    });
    seen.observe(document.body, { childList: true, subtree: true });
  }));
  await box.press('Enter');
  const bubble = await first;
  assert.equal(bubble.src, 'blob:', 'the sent picture draws from the local copy: ' + JSON.stringify(bubble));
  assert.ok(bubble.drawn && bubble.h > 50, 'already drawn at its size in the bubble\'s first frame: ' + JSON.stringify(bubble));
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'attach-sent.png') });
  console.log('attach-e2e: ok', JSON.stringify({ shown, bubble }));
} finally {
  await browser.close();
  server.kill();
}
