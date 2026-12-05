// A chat of 100,000 messages feels like one of 1,000: loading, opening it, scrolling up, sending, a reply coming
// in, and the server answering while that happens. Seeds both chats (made up by test/scale-seed.mjs, never your own),
// measures each on the built app with the fake engine, prints the numbers and fails when the long one is clearly
// slower. WebKit by default (what the Mac app runs in); BROWSER=chrome for Chromium (what the Windows app runs in).
// SIZES=1000,10000,100000 picks the sizes; SCALE_STRICT=0 only prints.
// Run: npm run build && node test/scale-e2e.mjs (or make scale-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const HERE = path.dirname(new URL(import.meta.url).pathname);
const APP = path.resolve(HERE, '..');
const engine = process.env.BROWSER || 'webkit';
const sizes = (process.env.SIZES || '1000,100000').split(',').map(Number);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-scale-'));
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

async function measure(N) {
  const dataDir = path.join(root, 'd' + N);
  execFileSync('node', [path.join(HERE, 'scale-seed.mjs'), dataDir, String(N)], { stdio: ['ignore', 'ignore', 'inherit'] });
  const { other } = JSON.parse(fs.readFileSync(path.join(dataDir, 'seed.json'), 'utf8'));
  const port = testPort(5800, 400);
  const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: dataDir, SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
  delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
  const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
  // Listened for from the start: the server can be up before the browser is.
  const up = new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
  const res = { N };
  try {
    await up;
    const H = { 'content-type': 'application/json', 'x-surfers-token': 'e2e' };
    const base = `http://127.0.0.1:${port}`;
    const page = await (await browser.newContext({ viewport: { width: 1300, height: 800 }, deviceScaleFactor: 1 })).newPage();
    const errors = [];
    page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
    await page.addInitScript(() => {
      window.__gaps = [];
      let last = performance.now();
      const tick = (t) => { window.__gaps.push(t - last); last = t; requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    const sc = '[aria-label="Chat"] .scroll';
    // Load: the address to the long chat's newest reply on screen.
    const t0 = Date.now();
    await page.goto(`${base}/?t=e2e`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^KL\b/ }).first().click();
    await page.locator(`${sc} .feed .reply`).first().waitFor();
    res.loadMs = Date.now() - t0;
    await page.waitForTimeout(2500); // the whole state has arrived
    // Open: from another chat to the long one, until it has drawn.
    const open = (name) => page.evaluate((name) => {
      const b = [...document.querySelectorAll('.side button')].find((x) => x.textContent?.trim().startsWith(name));
      const t = performance.now(); b.click();
      return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - t))));
    }, name);
    const opens = [];
    for (let i = 0; i < 3; i++) { await open('Other'); await page.waitForTimeout(400); opens.push(await open('KL')); await page.waitForTimeout(600); }
    res.openMs = Math.round(med(opens));
    res.rows = await page.locator(`${sc} .feed > *`).count();
    // Scroll up for 5 s with the wheel: the worst frame while earlier parts are drawn.
    const box = await page.locator(sc).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -40); await page.waitForTimeout(300);
    await page.evaluate(() => (window.__gaps = []));
    const tS = Date.now();
    while (Date.now() - tS < 5000) { await page.mouse.wheel(0, -260); await page.waitForTimeout(12); }
    await page.waitForTimeout(200);
    let gaps = (await page.evaluate(() => window.__gaps)).slice(1);
    res.scrollFps = Math.round(1000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length));
    res.scrollWorstMs = Math.round(Math.max(...gaps));
    // Send: Enter to your message on screen, then the worst frame while the reply comes in.
    await page.locator(sc).evaluate((el) => (el.scrollTop = el.scrollHeight)); await page.waitForTimeout(500);
    await page.locator('[aria-label="Chat"] [role="textbox"]').click();
    await page.keyboard.type('the quick brown fox jumps over the lazy dog');
    await page.evaluate(() => (window.__gaps = []));
    const shown = page.evaluate(() => new Promise((r) => {
      const feed = document.querySelector('[aria-label="Chat"] .feed'); const t = performance.now();
      const mo = new MutationObserver(() => { if (feed.textContent.includes('lazy dog')) { mo.disconnect(); requestAnimationFrame(() => r(performance.now() - t)); } });
      mo.observe(feed, { childList: true, subtree: true, characterData: true });
    }));
    await page.keyboard.press('Enter');
    res.sendMs = Math.round(await shown);
    await page.waitForTimeout(5000);
    gaps = (await page.evaluate(() => window.__gaps)).slice(1);
    res.turnWorstMs = Math.round(Math.max(...gaps));
    // The server: a message sent to another chat, and one small change, as a window that follows would ask for it.
    const timed = async (method, p, body) => { const t = performance.now(); const r = await fetch(base + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined }); const text = await r.text(); return { ms: performance.now() - t, text }; };
    let cursor = JSON.parse((await timed('GET', '/api/state/window')).text).cursor;
    const sends = [];
    for (let i = 0; i < 3; i++) { sends.push((await timed('POST', `/api/projects/${other}/messages`, { text: 'Can you plan the weekend? ' + i })).ms); await new Promise((r) => setTimeout(r, 1500)); }
    res.serverSendMs = Math.round(med(sends));
    await new Promise((r) => setTimeout(r, 4000));
    cursor = JSON.parse((await timed('GET', '/api/state/window?since=' + encodeURIComponent(cursor))).text).cursor;
    await timed('POST', `/api/projects/${other}/seen`);
    const d = await timed('GET', '/api/state/window?since=' + encodeURIComponent(cursor));
    res.serverChangeMs = +d.ms.toFixed(1);
    res.changeBytes = d.text.length;
    res.errors = errors;
  } finally {
    await browser.close().catch(() => {});
    // The server saves as it quits: its folder goes only after that.
    const gone = new Promise((r) => server.on('exit', r));
    server.kill('SIGTERM');
    await gone;
  }
  console.log(JSON.stringify(res));
  return res;
}

const all = [];
try {
  for (const n of sizes) all.push(await measure(n));
} finally { fs.rmSync(root, { recursive: true, force: true }); }
const small = all[0];
const big = all[all.length - 1];
for (const r of all) assert.deepEqual(r.errors, [], `no page errors at ${r.N}`);
assert.ok(big.rows <= 200, `the long chat draws its newest part only (${big.rows} rows)`);
assert.ok(big.changeBytes < 20_000, `a small change stays small (${big.changeBytes} bytes)`);
if (process.env.SCALE_STRICT !== '0' && all.length > 1) {
  // The long chat may take three times the short one's time plus a little, never more: before the audit it took
  // 4x to load, 2x to open, 7x on its worst scrolling frame, 23x to show a sent message and 77x on a small change.
  const within = (key, slack) => assert.ok(big[key] <= small[key] * 3 + slack, `${key}: ${big[key]} ms at ${big.N} messages, ${small[key]} ms at ${small.N}`);
  within('loadMs', 300);
  within('openMs', 60);
  within('scrollWorstMs', 80);
  within('sendMs', 80);
  within('turnWorstMs', 120);
  within('serverSendMs', 25);
  within('serverChangeMs', 15);
}
console.log(`A chat of ${big.N} messages feels like one of ${small.N}.`);
