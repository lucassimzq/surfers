// My browser (experimental) in the real app: turn it on, give it to a crew member, open it, and watch it in the pane.
// Needs Google Chrome. Runs Chrome headless with a throwaway profile, so nothing opens on your screen.
// Run: npm run build && node test/my-browser-e2e.mjs   (screenshots go to $SHOTS or ./my-browser-shots)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { testPort } from './test-port.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'surfers-mybrowser-'));
const shots = process.env.SHOTS || path.resolve('my-browser-shots');
fs.mkdirSync(shots, { recursive: true });
const PORT = testPort(5800, 400);
const TOKEN = 'mb';

const env = { ...process.env, HOME: path.join(root, 'home'), SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(PORT), SURFERS_TOKEN: TOKEN, SURFERS_FILE_SECRETS: '1', SURFERS_MY_BROWSER_BIN: CHROME, SURFERS_MY_BROWSER_HEADLESS: '1' };
delete env.AO_PARENT_PIPE;
fs.mkdirSync(env.HOME, { recursive: true });
const child = spawn('node', ['dist/server/main.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => child.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const call = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { method, headers: { 'x-surfers-token': TOKEN, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${p}: ${j.error}`);
  return j;
};

// A job page for crew to work on.
const site = http.createServer((_q, res) => {
  res.setHeader('content-type', 'text/html');
  res.end(`<!doctype html><title>Easy Apply · Example Ltd</title><body style="font:15px -apple-system,system-ui,sans-serif;margin:0;background:#f3f2ef">
  <div style="background:#fff;padding:14px 24px;border-bottom:1px solid #ddd;font-weight:700;color:#0a66c2;font-size:20px">jobs.example</div>
  <div style="max-width:560px;margin:28px auto;background:#fff;border-radius:10px;padding:24px;box-shadow:0 1px 3px rgba(0,0,0,.15)">
  <h2 style="margin:0 0 4px">Senior Product Manager</h2><div style="color:#666;margin-bottom:18px">Example Ltd · Wellington</div>
  <label>First name<br><input value="Sam" style="width:100%;padding:8px;margin:4px 0 12px;font-size:15px"></label>
  <label>Mobile phone<br><input placeholder="021 …" style="width:100%;padding:8px;margin:4px 0 12px;font-size:15px"></label>
  <label>Resume<br><input type="file" style="margin:4px 0 16px"></label>
  <div style="text-align:right"><button style="background:#0a66c2;color:#fff;border:0;border-radius:99px;padding:9px 22px;font-size:15px">Next</button></div></div></body>`);
}).listen(0);
await new Promise((r) => site.once('listening', r));
const jobUrl = `http://127.0.0.1:${site.address().port}/jobs/apply`;

const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const scheme of ['light', 'dark']) {
    const sfx = scheme === 'dark' ? '-dark' : '';
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    page.setDefaultTimeout(20_000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${PORT}/?t=${TOKEN}`);
    if (scheme === 'light') {
      await page.getByRole('button', { name: /Add your first crew member|New crew member/ }).first().click();
      await page.getByLabel('Name').fill('Job Applier');
      await page.getByRole('button', { name: 'Add to crew' }).click();
    }
    await page.getByRole('heading', { name: 'Job Applier', level: 1 }).waitFor();
    const bot = (await call('GET', '/api/state')).projects.find((p) => p.name === 'Job Applier');

    // 1. Settings → Computers: the experimental switch.
    await page.keyboard.press('Meta+,');
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Computers' }).click();
    await page.locator('[data-my-browser]').waitFor();
    if (scheme === 'light') {
      assert.equal(await page.locator('[data-my-browser] [data-computer="My browser"]').count(), 0, 'no My browser row while off');
      await page.locator('[data-my-browser]').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(shots, '1-switch-off.png') });
      await page.getByRole('checkbox', { name: 'Let crew use a browser' }).click();
    }
    await page.locator('[data-my-browser] [data-computer="My browser"]').waitFor();
    // 2. On: the row, then the crew member's allowed sites.
    await call('PATCH', `/api/projects/${bot.id}`, { computer: 'mac:browser', browserSites: ['linkedin.com', 'seek.co.nz'] });
    await page.locator('[data-browser-sites="Job Applier"]').waitFor();
    await page.locator('[data-my-browser]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, '2-settings-on' + sfx + '.png') });

    // 3. Open it and put the job page in front, as crew would.
    await call('POST', '/api/computers/mac/open');
    const r = await call('POST', '/api/computers/mac/act', { action: 'open_url', url: jobUrl });
    assert.match(r.text, /^Opened /);
    const read = await call('POST', '/api/computers/mac/act', { action: 'read_page' });
    assert.match(read.text, /Senior Product Manager/);
    assert.match(read.text, /button "Next"/);
    await page.getByText(/Open · /).first().waitFor();
    await page.screenshot({ path: path.join(shots, '3-settings-open' + sfx + '.png') });
    await page.keyboard.press('Escape');

    // 4. The Computer page of Details shows its live page, with the picker set to My browser.
    if (!(await page.locator('.panel.open').count())) await page.locator('.head-pill').click();
    await page.locator('[data-ps-more="computer"]').click();
    await page.locator('[data-sandbox="My browser"]').waitFor();
    await page.locator('[data-sandbox="My browser"] .cm-remote-img').waitFor();
    await page.locator('[data-show-chrome]').waitFor();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(shots, '4-pane' + sfx + '.png') });
    // The picker lists it.
    await page.locator('[data-sandbox="My browser"] [data-computer-picker]').click();
    await page.getByRole('menuitemradio', { name: /My browser/ }).waitFor();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shots, '5-picker' + sfx + '.png') });
    await page.keyboard.press('Escape');

    assert.deepEqual(errors, []);
    await ctx.close();
  }
  // Close and forget: the profile goes.
  await call('POST', '/api/computers/mac/stop');
  assert.equal((await call('GET', '/api/computers')).mac.state, 'stopped');
  await call('DELETE', '/api/computers/mac/profile');
  assert.equal(fs.existsSync(path.join(root, 'data', 'my-browser')), false);
  console.log('My browser e2e passed. Shots in', shots);
} finally {
  await browser.close();
  await call('POST', '/api/computers/mac/stop').catch(() => {});
  child.kill();
  site.close();
}
