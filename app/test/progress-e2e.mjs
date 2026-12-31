// Progress notes fold away (shared/progress.ts), on the fake engine: a lead turn and a task turn that write a note
// before each step. Only a long turn's first note becomes a bubble (checked on every change); the newest is the live
// line; after the turn they fold into a timer row ("Worked for …, 5 updates" in its label), which opens to show them with their times.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/progress-e2e.mjs   (or make progress-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-progress-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init','-q','-b','main'); fs.writeFileSync(path.join(dir,'README.md'),'# x\n'); g('add','.'); g('-c','user.name=t','-c','user.email=t@t','commit','-q','-m','init');
const port = testPort(7000, 300);
const env = { ...process.env, SURFERS_ENGINE:'fake', SURFERS_DATA_DIR: path.join(root,'data'), SURFERS_PORT:String(port), SURFERS_TOKEN:'e2e', SURFERS_FILE_SECRETS:'1', SURFERS_FAKE_NOTE_MS: process.env.SURFERS_FAKE_NOTE_MS || '2400' };
delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio:['ignore','pipe','inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const NOTES = ['Still diagnosing', 'Found the cause', 'Now writing the server side', 'Now the pane UI', 'Unit tests pass'];
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' })).newPage();
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  assert.ok(r.ok, await r.text());
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.waitFor();
  // On every change to the page: a note must never be a reply bubble.
  await page.evaluate((notes) => {
    window.__bubbled = [];
    new MutationObserver(() => {
      for (const el of document.querySelectorAll('.reply')) {
        const t = el.textContent || '';
        for (const n of notes) if (t.includes(n) && !window.__bubbled.includes(n)) window.__bubbled.push(n);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  }, NOTES);
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  const live = page.locator('.activity .shimmer-text, .shimmer-row .shimmer-text').last(); // before the first step the line is under the chat, then the live run draws it

  // Lead: the live line follows the newest note.
  await box.fill('show me progress notes');
  await box.press('Enter');
  await live.filter({ hasText: 'Now writing the server side' }).waitFor({ timeout: 30000 });
  assert.ok(!(await live.innerText()).endsWith('.'), 'the live line drops the full stop for its …');
  await shoot('lead-working');
  // How long it took is under the reply, there when you point at it.
  const sum = page.locator('.under button').last();
  await sum.waitFor({ state: 'attached', timeout: 30000 });
  assert.match(await sum.innerText(), /^Worked for .+/);
  await page.locator('.reply', { hasText: 'Fixed: the screen heals itself now.' }).waitFor();
  assert.equal(await live.count(), 0, 'no live line once the turn ends');
  assert.deepEqual(await page.evaluate(() => window.__bubbled), ['Still diagnosing'], 'only the first words of a long turn show, and stay');
  await page.locator('.reply', { hasText: 'Still diagnosing' }).waitFor();
  await shoot('lead-done');
  await page.locator('.reply', { hasText: 'Fixed: the screen heals itself now.' }).hover();
  await sum.click();
  const notes = page.locator('.run-phases.has-notes .run-note');
  await notes.first().waitFor();
  assert.equal(await notes.count(), 4);
  assert.match(await notes.first().locator('time').innerText(), /\d:\d\d/);
  await page.waitForTimeout(300);
  await shoot('lead-open');

  // Task: the same in its thread.
  await box.fill('build the screen fix and write progress notes');
  await box.press('Enter');
  await page.locator('.task-card').filter({ hasText: /screen fix/i }).or(page.locator('.wrow[data-thread*="screen fix" i]')).first().click({ timeout: 15000 });
  await live.filter({ hasText: 'Now the pane UI' }).waitFor({ timeout: 40000 });
  await shoot('task-working');
  const tsum = page.locator('.task-focus .under button').last();
  await tsum.waitFor({ state: 'attached', timeout: 40000 });
  await page.waitForTimeout(800);
  assert.deepEqual(await page.evaluate(() => window.__bubbled), ['Still diagnosing'], 'only the first words show in the task too');
  await shoot('task-done');
  await page.locator('.task-focus .reply').last().hover();
  await tsum.click();
  await page.locator('.task-focus .run-note').first().waitFor();
  await page.waitForTimeout(300);
  await shoot('task-open');

  // A long job: what it does first and what it found stand in the chat, the line under them is in plain words, and the
  // end of the chat stays in view when they come.
  await page.getByRole('textbox', { name: /^(Message this task|Add to this task)/ }).fill('fix the busy look as one long job');
  await page.keyboard.press('Enter');
  await page.locator('.task-focus .user-msg', { hasText: 'one long job' }).waitFor();
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    const el = document.querySelector('.task-focus .scroll');
    window.__line = []; window.__off = 0;
    const look = () => {
      const t = [...document.querySelectorAll('.task-focus .shimmer-row')].pop()?.getAttribute('aria-label');
      if (t && window.__line[window.__line.length - 1] !== t) window.__line.push(t);
      window.__off = Math.max(window.__off, el.scrollHeight - el.clientHeight - el.scrollTop);
      window.__raf = requestAnimationFrame(look);
    };
    look();
  });
  await page.locator('.reply', { hasText: 'then draw three directions' }).waitFor({ timeout: 20000 });
  await shoot('long-first');
  await page.locator('.reply', { hasText: 'been through both apps' }).waitFor({ timeout: 20000 });
  await shoot('long-found');
  await page.locator('.task-focus .shimmer-row, .task-focus .activity').first().waitFor({ state: 'detached', timeout: 40000 });
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.reply', { hasText: 'then draw three directions' }).count(), 1, 'the opening stays after the answer');
  const line = await page.evaluate(() => (cancelAnimationFrame(window.__raf), window.__line));
  assert.ok(line.length, 'the working line showed');
  assert.ok(!line.some((t) => /cat-svg|read_file|origin/.test(t)), 'the line is in plain words: ' + line.join(' | '));
  const off = await page.evaluate(() => window.__off);
  assert.ok(off < 120, 'the end of the chat stayed in view, never further off than ' + off);
  await shoot('long-done');
  console.log('progress-e2e: ok. Screenshots in ' + shots);
} finally {
  await browser.close();
  server.kill();
}
