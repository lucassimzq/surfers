// The Connect sheet (ui/agents.tsx) on the fake engine:
// - Settings > AI, ChatGPT, Use my plan: the sheet opens above Settings, which stays open under it.
// - Sign in with ChatGPT: busy the moment it's clicked (spinner, "Opening your browser…", aria-busy), a second
//   click starts nothing; then the waiting block; then "ChatGPT is connected", which closes by itself, leaving
//   Settings on AI with ChatGPT connected.
// - A sign-in that can't start shows the reason in the sheet with Try again.
// - New bot's Connect… opens it above the New bot dialog too.
// - Gemini CLI missing: the sheet says what Install does, shows progress, then "Gemini CLI is installed" and the key field.
// - Antigravity: installs agy from the sheet, then Sign in with Google opens the browser (no risk note) and connects.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/connect-e2e.mjs   (or make connect-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-connect-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const port = testPort(7600, 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', SURFERS_FAKE_SIGNIN_MS: '2500', SURFERS_FAKE_GEMINI: 'missing', SURFERS_FAKE_INSTALL_MS: '2500' };
delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' })).newPage();
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  // The sheet is what you'd click at its middle: nothing covers it.
  const onTop = (sel) => page.evaluate((s) => {
    const el = document.querySelector(s);
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 20));
  }, sel);
  // Every sign-in request, so double starts show.
  let posts = 0;
  // The server takes a moment to answer, as when Codex is slow to start: until the busy checks are done, however slow
  // this computer is.
  let answer = () => {};
  let hold = new Promise((r) => (answer = r));
  let fail = '';
  await page.route('**/api/agents/*/sign-in', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    await hold;
    if (fail) return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: fail }) });
    return route.continue();
  });

  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI', exact: true }).click();
  const row = page.locator('[data-agent-row="codex"]');
  // AIs that aren't connected yet sit under "Add another AI".
  if (!(await row.isVisible())) await settings.locator('[data-add-ai]').click();
  await row.getByRole('button', { name: 'Use my plan' }).click();

  // 1. On top of Settings, with Settings still open under it.
  const sheet = page.locator('[data-connect-sheet="codex"]');
  await sheet.waitFor();
  assert.ok(await onTop('[data-connect-sheet="codex"]'), 'the sheet is above Settings');
  assert.ok(await settings.isVisible(), 'Settings stays open');
  // Its dim covers Settings: a click on Settings' own nav lands on the dim, not on Settings.
  const nav = await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Account' }).boundingBox();
  assert.ok(await page.evaluate(([x, y]) => document.elementFromPoint(x, y).classList.contains('ag-layer'), [nav.x + 10, nav.y + 10]), 'the dim covers Settings');

  // 2. Busy at once: before the server answers.
  const btn = sheet.locator('[data-sign-in]');
  await btn.click();
  assert.equal(await btn.getAttribute('aria-busy'), 'true', 'busy right after the click');
  assert.equal((await btn.innerText()).trim(), 'Opening your browser…');
  assert.equal(await btn.locator('.btn-spin').count(), 1, 'with a spinner');
  assert.equal(await sheet.getAttribute('data-stage'), 'starting');
  await shoot('connect-busy');
  await btn.click({ force: true });
  await btn.click({ force: true });
  answer();

  // Then the waiting block, with Cancel and Open browser again.
  const wait = sheet.locator('[data-sign-in-wait]');
  await wait.waitFor();
  assert.equal(posts, 1, 'one click, one sign-in: further clicks started nothing');
  assert.match(await wait.innerText(), /Finish signing in, in your browser[\s\S]*We’ll pick it up here as soon as you’re done\./);
  assert.equal(await wait.getByRole('progressbar').count(), 1);
  const foot = sheet.locator('.mcp-sheet-foot');
  assert.deepEqual((await foot.locator('button').allInnerTexts()).map((t) => t.trim()), ['Cancel', 'Open browser again']);
  await shoot('connect-waiting');

  // 3. Connected: a green check, then it closes by itself, back on Settings with ChatGPT connected.
  await page.locator('[data-connect-sheet="codex"][data-stage="connected"]').waitFor({ timeout: 8000 });
  const t0 = Date.now();
  assert.match(await sheet.innerText(), /ChatGPT is connected\s*Projects can run on your ChatGPT plan now\.\s*Done/);
  const [mark, add] = await page.evaluate(() => {
    const probe = document.createElement('i'); probe.style.color = 'var(--add)'; document.body.append(probe);
    const want = getComputedStyle(probe).color; probe.remove();
    return [getComputedStyle(document.querySelector('.ag-done-mark')).color, want];
  });
  assert.equal(mark, add, 'the check is in --add');
  await shoot('connect-done');
  await sheet.waitFor({ state: 'detached', timeout: 5000 });
  const took = Date.now() - t0;
  assert.ok(took > 1500, `closed by itself after about 2.5 s (${took} ms)`);
  assert.ok(await settings.isVisible(), 'Settings is still open');
  await page.waitForFunction(() => /^Connected/.test(document.querySelector('[data-agent-row="codex"] .acct-status')?.textContent || ''), null, { timeout: 5000 });

  // Error: sign out, then a sign-in that can't start shows why, with Try again.
  await fetch(`http://127.0.0.1:${port}/api/agents/codex/sign-out`, { method: 'POST', headers: { 'x-surfers-token': 'e2e' } });
  await page.evaluate(() => window.dispatchEvent(new Event('surfers-agents')));
  await row.getByRole('button', { name: 'Use my plan' }).click();
  fail = 'Codex couldn’t start: it quit before opening your browser.';
  hold = new Promise((r) => setTimeout(r, 200));
  await btn.click();
  const err = sheet.locator('[data-sign-in-error]');
  await err.waitFor();
  assert.equal((await err.innerText()).replace(/\s+/g, ' ').trim(), 'Couldn’t connect ChatGPT Codex couldn’t start: it quit before opening your browser.');
  const [title, del] = await page.evaluate(() => {
    const probe = document.createElement('i'); probe.style.color = 'var(--del)'; document.body.append(probe);
    const want = getComputedStyle(probe).color; probe.remove();
    return [getComputedStyle(document.querySelector('[data-sign-in-error] b')).color, want];
  });
  assert.equal(title, del, 'the error title is in --del');
  assert.equal((await btn.innerText()).trim(), 'Try again');
  await shoot('connect-error');
  // Try again works once the problem is gone.
  fail = '';
  await btn.click();
  await wait.waitFor();
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached' });
  assert.ok(await settings.isVisible(), 'Esc closes only the sheet');
  // Gemini CLI isn't on this Mac: the sheet says what Install will do before anything runs, then installs it.
  await page.locator('[data-agent-row="gemini"]').getByRole('button', { name: 'Add API key' }).click();
  const gsheet = page.locator('[data-connect-sheet="gemini"]');
  await gsheet.waitFor();
  const planBox = gsheet.locator('[data-install-plan]');
  assert.match(await planBox.innerText(), /What Install does[\s\S]*@google\/gemini-cli[\s\S]*No password needed\./);
  assert.equal(await gsheet.locator('input').count(), 0, 'no key field before it is installed');
  await gsheet.getByRole('button', { name: 'Install it yourself instead' }).click();
  assert.match(await gsheet.locator('.ag-byhand').innerText(), /npm install -g @google\/gemini-cli/);
  await shoot('install-plan');
  await gsheet.getByRole('button', { name: 'Install Gemini CLI' }).click();
  const prog = gsheet.locator('[data-install-progress]');
  await prog.waitFor();
  assert.equal(await gsheet.locator('[data-install]').getAttribute('aria-busy'), 'true');
  await page.waitForFunction(() => /Downloading Gemini CLI… [1-9]\d?%/.test(document.querySelector('[data-install-progress]')?.textContent || ''), null, { timeout: 5000 });
  await shoot('install-progress');
  await gsheet.locator('[data-installed]').waitFor({ timeout: 8000 });
  assert.match(await gsheet.locator('[data-installed]').innerText(), /Gemini CLI is installed/);
  assert.equal(await gsheet.locator('[data-install-plan]').count(), 0);
  assert.ok((await gsheet.locator('input').count()) > 0, 'then the key field');
  assert.match(await gsheet.innerText(), /Google no longer lets Gemini CLI use a Google AI Pro or Ultra plan, so a key is the only way here\./);
  assert.equal(await gsheet.locator('[data-plan-risk]').count(), 0, 'no plan note for Gemini');
  await shoot('install-done');
  await page.keyboard.press('Escape');
  await gsheet.waitFor({ state: 'detached' });

  // Antigravity: install agy from the sheet, then sign in with Google in the browser.
  await page.locator('[data-agent-row="antigravity"]').getByRole('button', { name: 'Use my plan' }).click();
  const asheet = page.locator('[data-connect-sheet="antigravity"]');
  await asheet.waitFor();
  assert.match(await asheet.locator('[data-install-plan]').innerText(), /What Install does[\s\S]*Antigravity CLI[\s\S]*checksum[\s\S]*as agy/);
  await shoot('agy-install-plan');
  await asheet.getByRole('button', { name: 'Install Antigravity CLI' }).click();
  await asheet.locator('[data-installed]').waitFor({ timeout: 8000 });
  assert.match(await asheet.locator('[data-installed]').innerText(), /Antigravity CLI is installed/);
  assert.match(await asheet.innerText(), /Uses your Google AI Pro or Ultra plan\. Antigravity CLI opens your browser/);
  assert.equal(await asheet.locator('[data-plan-risk]').count(), 0, 'no plan note for Antigravity');
  await shoot('agy-choose');
  const before = posts;
  hold = new Promise((r) => (answer = r));
  await asheet.getByRole('button', { name: 'Sign in with Google' }).click();
  await asheet.getByText('Opening your browser…').waitFor();
  answer();
  await asheet.getByText('Finish signing in, in your browser').first().waitFor();
  await shoot('agy-waiting');
  await asheet.getByText('Antigravity is connected').waitFor({ timeout: 8000 });
  assert.match(await asheet.innerText(), /Projects can run on your Google AI plan now\./);
  assert.equal(posts - before, 1, 'one sign-in request');
  await shoot('agy-connected');
  await asheet.waitFor({ state: 'detached', timeout: 6000 });
  assert.match(await page.locator('[data-agent-row="antigravity"]').innerText(), /Connected · your Google AI plan through Antigravity CLI/);
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });

  // New bot: Connect… on a tile opens the sheet above the dialog.
  await page.getByRole('button', { name: /Add your first crew member|New crew member/ }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New crew member' });
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'More options' }).click();
  await dialog.locator('[data-runs-on] button').click();
  await dialog.locator('[data-agent="grok"]').click();
  await page.locator('[data-connect-sheet="grok"]').waitFor();
  assert.ok(await onTop('[data-connect-sheet="grok"]'), 'the sheet is above New bot');
  assert.ok(await dialog.isVisible(), 'New bot stays open');
  await shoot('connect-new-project');
  console.log(`connect-e2e: ok (${engine}). Screenshots in ${shots}`);
} finally {
  await browser.close();
  server.kill();
}
