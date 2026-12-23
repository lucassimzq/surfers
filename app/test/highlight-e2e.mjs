// The sliding highlight (Glide in ui/motion.tsx) sits exactly on its row even when it is measured while its dialog is
// still growing in. Settings opens at 97% size; the selected section's highlight used to be measured then and stayed
// about 6px too narrow and off its row. Checks the highlight against the row on every frame of the open animation's
// end state, and again after picking another section. WebKit by default (what the Mac app runs in), BROWSER=chrome.
// Run: npm run build && node test/highlight-e2e.mjs   (or make highlight-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-highlight-'));
const port = testPort(7300, 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 } })).newPage();
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const off = () => page.evaluate(() => {
    const sel = document.querySelector('.set-nav .glide-sel');
    const row = document.querySelector('.set-nav [aria-current]');
    if (!sel || !row) return null;
    const a = sel.getBoundingClientRect(), b = row.getBoundingClientRect();
    return Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.width - b.width), Math.abs(a.height - b.height));
  });
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.locator('.set-nav [aria-current]').waitFor();
  await page.waitForTimeout(700); // the window has finished growing in, and nothing has moved the pointer since
  const atOpen = await off();
  assert.ok(atOpen !== null && atOpen < 0.75, `the highlight is ${atOpen}px off its row after Settings opened`);
  await page.locator('.set-nav button').nth(2).click();
  await page.waitForTimeout(500);
  const afterPick = await off();
  assert.ok(afterPick !== null && afterPick < 0.75, `the highlight is ${afterPick}px off its row after picking a section`);
  console.log(`highlight-e2e: ok (${engine}); off by ${atOpen}px at open, ${afterPick}px after a pick`);
} finally {
  await browser.close();
  server.kill();
}
