// A bot's chat works like a group (shared/bot-threads.ts), on the fake engine: a quick question gets its answer in the
// chat, work hangs under your message as a thread (status pill, replies line) instead of a task card, and Reply in
// thread on another message starts a thread there and opens it in the panel. Light and dark screenshots go to $SHOTS.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome.
// Run: npm run build && node test/bot-threads-e2e.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'surfers-bthreads-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init','-q','-b','main'); fs.writeFileSync(path.join(dir,'README.md'),'# x\n'); g('add','.'); g('-c','user.name=t','-c','user.email=t@t','commit','-q','-m','init');
const port = 7000 + Math.floor(Math.random()*300);
const env = { ...process.env, SURFERS_ENGINE:'fake', SURFERS_DATA_DIR: path.join(root,'data'), SURFERS_PORT:String(port), SURFERS_TOKEN:'e2e', SURFERS_FILE_SECRETS:'1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio:['ignore','pipe','inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'dark' })).newPage();
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  assert.ok(r.ok, await r.text());
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.waitFor();
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
  };
  const feed = page.locator('.chatbody .feed').first();
  const send = async (text) => { await box.fill(text); await box.press('Enter'); };

  // Quick question: answered in the chat, no thread.
  await send('Which port does the relay use?');
  await feed.locator('.reply', { hasText: 'placeholder answer' }).first().waitFor({ timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('.activity'), null, { timeout: 20000 }).catch(() => {});
  assert.equal(await feed.locator('.wrow').count(), 0, 'a quick answer starts no work');

  // Work: a row inside the crew's reply to your message (crew-chat.tsx), with no task card and nothing under your bubble.
  await send('Fix the chat scroll jump on iPhone');
  const under = feed.locator('.reply .wrow').first();
  await under.waitFor({ timeout: 20000 });
  assert.equal(await feed.locator('.task-card').count(), 0, 'no task card in a bot chat once the work sits in the reply');
  assert.equal(await feed.locator('.user-msg .wrow, .user-msg .bthread').count(), 0, 'nothing hangs under your bubble');
  await under.locator('.wrow-n').waitFor();

  // Quick chat that grows: Move to a thread on the reply starts one under the message it answered, and opens it.
  await send('What does the Ready status mean?');
  await feed.locator('.reply').nth(2).waitFor({ timeout: 20000 });
  await page.waitForTimeout(600);
  const asked = feed.locator('.user-msg', { hasText: 'What does the Ready status mean?' });
  assert.equal(await feed.locator('.wrow').count(), 1);
  await shoot('bot-chat');
  const reply = feed.locator('.reply').last();
  await reply.hover();
  await reply.locator('[data-thread-action]').click();
  await page.waitForFunction(() => document.querySelectorAll('.feed .wrow').length === 2, null, { timeout: 20000 });
  await page.waitForTimeout(800);
  await shoot('bot-chat-thread-open');
  // Its message has a thread now, so it no longer offers one.
  await asked.hover();
  assert.equal(await asked.locator('[data-thread-action]').count(), 0, 'a message with a thread offers no second one');
  console.log('bot threads e2e: ok · shots in', shots);
} finally {
  await browser.close();
  server.kill();
}
