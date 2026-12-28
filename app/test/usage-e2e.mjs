// Usage in the side panel's Details (ui/token-usage.tsx), on the fake engine, which reports made-up totals the way
// Claude Code does. No Usage row before the first turn; after a lead turn the row shows the lead's cost and opens its
// page (cost, the three kinds, the session meter); with a task open the same row is about that task; back on the
// lead it is the lead's again. WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome.
// Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/usage-e2e.mjs   (or make usage-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-usage-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init','-q','-b','main'); fs.writeFileSync(path.join(dir,'README.md'),'# x\n'); g('add','.'); g('-c','user.name=t','-c','user.email=t@t','commit','-q','-m','init');
const port = testPort(7300, 300);
const env = { ...process.env, SURFERS_ENGINE:'fake', SURFERS_DATA_DIR: path.join(root,'data'), SURFERS_PORT:String(port), SURFERS_TOKEN:'e2e', SURFERS_FILE_SECRETS:'1' };
delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio:['ignore','pipe','inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' })).newPage();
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
    await page.emulateMedia({ colorScheme: 'light' });
  };
  const row = page.locator('[data-ps-more="usage"]');
  const usage = page.locator('[data-usage]');
  const back = page.locator('.ps-back');

  // Before any turn: Details says there is nothing yet, and there is no page to open.
  await page.locator('.head-pill').click();
  await page.locator('[data-ps-more="memory"]').waitFor();
  assert.equal(await row.count(), 0, 'no Usage page before anything was used');
  assert.match(await page.locator('#side-panel .ps-row', { hasText: 'Usage' }).innerText(), /Nothing yet/);

  // A lead turn: the row shows what the lead used, and opens its page.
  await box.fill('hello there');
  await box.press('Enter');
  await row.waitFor({ timeout: 20000 });
  assert.match(await row.innerText(), /^Usage\s*\$0\.\d\d$/, 'the row is the label and one cost');
  const leadCost = (await row.innerText()).match(/\$[\d.]+/)[0];
  await page.waitForTimeout(400);
  await shoot('details-row');
  await row.click();
  await usage.waitFor();
  assert.equal(await back.innerText(), 'Usage');
  const words = (await usage.innerText()).replace(/\s+/g, ' ');
  assert.ok(words.startsWith(leadCost + ' What this crew member has used so far, at API prices. Your plan counts usage its own way.'), words);
  for (const kind of ['Read again from its session 310k tokens', 'Added to its session 21k tokens', 'Written by the agent 2k tokens']) assert.ok(words.includes(kind), kind + ' in: ' + words);
  assert.ok(words.includes('Holds 24k tokens now. It summarises its older work before it reaches 150k'), words);
  assert.equal(await usage.getByRole('meter').getAttribute('aria-valuetext'), '24k of 150k tokens');
  // The meter is 24k of 150k wide.
  const [fill, track] = await usage.locator('.us-meter').evaluate((el) => [el.firstElementChild.getBoundingClientRect().width, el.getBoundingClientRect().width]);
  assert.ok(Math.abs(fill / track - 24 / 150) < 0.02, `meter ${fill} of ${track}`);
  await page.waitForTimeout(300);
  await shoot('usage-lead');
  await back.click();
  await row.waitFor();

  // A task: with it open in the chat's place, the same row is about the task.
  await box.fill('build the screen fix');
  await box.press('Enter');
  await page.getByRole('tab', { name: 'Work' }).click();
  await page.locator('.wrow[data-thread*="screen fix" i]').first().click({ timeout: 15000 });
  await page.locator('.task-panel .task-pill').click();
  await row.waitFor();
  await page.waitForFunction((lead) => { const t = document.querySelector('[data-ps-more="usage"]')?.textContent || ''; return /\$\d/.test(t) && !t.includes(lead); }, leadCost, { timeout: 60000 });
  const taskCost = (await row.innerText()).match(/\$[\d.]+/)[0];
  assert.ok(parseFloat(taskCost.slice(1)) > 1, 'a task turn costs more than the lead hello: ' + taskCost);
  await row.click();
  await usage.waitFor();
  const tw = (await usage.innerText()).replace(/\s+/g, ' ');
  assert.ok(tw.startsWith(taskCost + ' What this task has used so far'), tw);
  assert.ok(tw.includes('before it reaches 500k'), tw);
  await page.waitForTimeout(300);
  await shoot('usage-task');

  // Back on the lead, the open page is the lead's again (it has had a second turn by now).
  await page.keyboard.press('Meta+[');
  await page.waitForFunction(() => (document.querySelector('[data-usage]')?.textContent || '').includes('What this crew member has used so far'), null, { timeout: 15000 });
  console.log('usage-e2e: ok. Screenshots in ' + shots);
} finally {
  await browser.close();
  server.kill();
}
