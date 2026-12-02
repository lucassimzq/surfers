// A group's feed stays at the newest post when a thread's panel opens and makes it narrower (posts wrap taller),
// and when the window narrows. Runs the built app on the fake engine in WebKit, or BROWSER=chrome.
// Run: npm run build && node test/group-squeeze-e2e.mjs   (or make group-squeeze-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-squeeze-'));
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = testPort(5800, 400);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const call = async (method, url, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body && JSON.stringify(body) });
  const text = await r.text();
  assert.ok(r.ok, text);
  return JSON.parse(text);
};
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const res = {};
try {
  const bot = await call('POST', '/api/projects', { name: 'KL', folders: [dir] });
  const group = await call('POST', '/api/groups', { name: 'Crew', members: [bot.id] });
  const long = 'please look at the scrolling when a panel opens on the right, the posts on the left wrap onto more lines and get taller, ';
  for (let i = 0; i < 8; i++) await call('POST', `/api/groups/${group.id}/messages`, { text: `@KL ${i} ${long.repeat(2)}` });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 700 } });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^Crew\b/ }).first().click();
  const sc = page.locator('[aria-label="Group"] .scroll').first();
  await sc.waitFor();
  await page.waitForTimeout(1500);
  const gap = () => sc.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
  res.start = await gap();
  // Open the newest post's thread: the panel takes room on the right.
  const w0 = await sc.evaluate((el) => el.clientWidth);
  await page.locator('.g-replies').last().click();
  await page.locator('.g-thread-body').waitFor();
  await page.waitForTimeout(800);
  res.narrower = (await sc.evaluate((el) => el.clientWidth)) < w0 - 100;
  res.afterOpen = await gap();
  // Close it again: the feed widens and still ends at the newest post.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  res.afterClose = await gap();
  // The window narrowing does the same.
  await page.setViewportSize({ width: 900, height: 700 });
  await page.waitForTimeout(600);
  res.afterWindow = await gap();
  // Read further up: opening the panel keeps you there, it doesn't pull you to the end.
  const b = await sc.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + 200);
  await page.mouse.wheel(0, -500); await page.waitForTimeout(500);
  res.awayBefore = await gap();
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.waitForTimeout(600);
  res.awayAfter = await gap();
} finally { await browser.close(); server.kill(); }
console.log(JSON.stringify(res));
assert.equal(res.start, 0, 'the group opens at the newest post');
assert.ok(res.narrower, 'the thread panel made the feed narrower');
assert.ok(res.afterOpen <= 1, `still at the newest post after the panel opened (${res.afterOpen}px off)`);
assert.ok(res.afterClose <= 1, `still at the newest post after the panel closed (${res.afterClose}px off)`);
assert.ok(res.afterWindow <= 1, `still at the newest post after the window narrowed (${res.afterWindow}px off)`);
assert.ok(res.awayBefore > 100 && res.awayAfter > 100, 'reading further up stays further up');
console.log(`Group feed holds the newest post (${engine}).`);
