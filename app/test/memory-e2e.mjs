// Memory looks after itself (owner, 2026-12-31): what goes in or out of it never shows in the chat, and leaves no gap,
// row or count. The Memory screen's Recent changes lists it, with Edit and Undo. Something you asked for that wasn't
// saved is said in the chat. On the fake engine; WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome.
// Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/memory-e2e.mjs   (or make memory-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
import { calm } from './calm.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-memory-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const port = testPort(7650, 200);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const call = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body && JSON.stringify(body) });
  assert.ok(r.ok, `${method} ${p}: ${r.status}`);
  return r.json();
};
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => /ResizeObserver loop/.test(e.message) || errors.push(e.message));
  await call('POST', '/api/projects', { name: 'Otter' });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^Otter\b/ }).first().click();
  const box = page.getByRole('textbox', { name: 'Message Otter' });
  const chat = page.locator('[aria-label="Chat"]');
  const replies = chat.locator('.reply');
  const say = async (text) => {
    const n = await replies.count();
    await box.fill(text);
    await box.press('Enter');
    await replies.nth(n).waitFor({ timeout: 20000 });
    await calm(page);
  };
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await calm(page);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  /** Pixels from each message of yours to its answer. */
  const gaps = () => page.evaluate(() => [...document.querySelectorAll('[aria-label="Chat"] .user-msg')].map((u) => {
    const at = u.getBoundingClientRect().bottom;
    const next = [...document.querySelectorAll('[aria-label="Chat"] .reply')].map((x) => x.getBoundingClientRect().top).filter((y) => y > at);
    return Math.round(Math.min(...next) - at);
  }));

  // Two saves in a row: each is your message and its answer, the same distance apart, with nothing between them.
  await say('remember that the button colour is ink');
  await say('remember that every branch starts with a type');
  assert.equal(await chat.locator('.mem-line').count(), 0, 'no memory line');
  assert.doesNotMatch(await chat.innerText(), /saved to memory|used memory|updating memory/i);
  assert.equal(await chat.locator('.run, .run-head').count(), 0, 'no row for a turn that only saved a note');
  const [a, b] = await gaps();
  assert.equal(a, b, 'the same gap under both');
  assert.ok(a > 0 && a <= 40, `no hole where the line was (${a}px)`);
  assert.equal(await page.locator('.head-pill .mem-new, .head-pill .badge').count(), 0);
  await shoot('chat');

  // Details says how many files, not that something is new. Its Memory page starts with Recent changes.
  await page.locator('.head-pill').click();
  const row = page.locator('[data-ps-more="memory"]');
  await row.waitFor();
  assert.equal(await row.locator('.mem-new').count(), 0, 'no New mark for what memory did by itself');
  await row.click();
  await page.locator('#side-panel .pn-file', { hasText: 'Recent changes' }).click();
  const changes = page.locator('.mem-change');
  await changes.first().waitFor();
  await calm(page);
  assert.deepEqual(await changes.locator('div > span:first-child').allInnerTexts(), ['Every branch starts with a type', 'The button colour is ink'], 'newest first');
  assert.match(await changes.first().locator('small').innerText(), /^Added to git\/rules\.md · From the chat · /);
  await shoot('recent');
  // The weekly clean-up can be turned off here, and on again.
  const tidy = page.locator('[data-tidy]');
  await tidy.getByRole('button', { name: 'Turn off' }).click();
  await page.locator('[data-tidy="off"]').waitFor();
  assert.equal((await call('GET', '/api/state')).settings.memoryTidy, false);
  await tidy.getByRole('button', { name: 'Turn on' }).click();
  await page.locator('[data-tidy="on"]').waitFor();

  // Correct one, then take the other back.
  await changes.first().getByRole('button', { name: 'Edit' }).click();
  await page.locator('.mem-main .note-edit').fill('Every branch starts with a type, like fix/');
  await page.locator('.mem-main .note-edit').press('Enter');
  await page.locator('.mem-main .note-edit').waitFor({ state: 'detached' });
  await changes.nth(1).getByRole('button', { name: 'Undo' }).click();
  await changes.nth(1).locator('small', { hasText: 'Undone' }).waitFor();
  const s = await call('GET', '/api/state');
  assert.deepEqual(s.notes.map((n) => n.text), ['Every branch starts with a type, like fix/']);
  assert.deepEqual(s.memoryFiles.map((f) => f.path), ['git/rules.md'], 'the file made for it went too');

  // A note you delete can come back.
  await call('DELETE', `/api/notes/${s.notes[0].id}`);
  await page.locator('.mem-change[data-change="removed"]').waitFor();
  await calm(page);
  await shoot('removed');
  // A narrow window folds the tree away; Recent changes stays in reach.
  await page.setViewportSize({ width: 760, height: 820 });
  await calm(page);
  assert.ok(await page.locator('.mem-narrow-bar .linkbtn, .mem-tree .mem-item, #side-panel .pn-file').filter({ hasText: 'Recent changes', visible: true }).count(), 'still in reach when narrow');
  await shoot('narrow');
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, 'nothing runs off the side');
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.locator('.mem-change[data-change="removed"]').getByRole('button', { name: 'Undo' }).click();
  await page.locator('.mem-change[data-change="removed"].undone').waitFor();
  assert.equal((await call('GET', '/api/state')).notes.length, 1);

  // What you asked for and didn't get is said, without the secret.
  await page.locator('.task-back').click();
  await say('remember that the wifi password is hunter2!x');
  await chat.locator('.sys', { hasText: 'Not saved to memory: it looks like a password or a key.' }).waitFor();
  await calm(page);
  await shoot('not-saved');
  assert.deepEqual(errors, []);
  console.log('memory e2e: all good. Screenshots in', shots);
} finally {
  await browser.close();
  server.kill();
}
