// Settings > AI shows who each AI is signed in with, and signs in again (another organization) or out, on the fake
// engine: the questions, waiting, Cancel, the toast that says who it is now, and the Connect sheet's other account.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots in $SHOTS.
// Run: npm run build && node test/ai-account-e2e.mjs   (or make ai-account-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-account-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const port = testPort(7900, 90);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', SURFERS_FAKE_SIGNIN_MS: '1500' };
delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const api = (method, p, body) => fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body && JSON.stringify(body) }).then((r) => r.json());
await api('POST', '/api/accounts/claude/via', { via: 'claude-code' });
await api('POST', '/api/agents/codex/sign-in');
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light', deviceScaleFactor: 2 })).newPage();
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI', exact: true }).click();
  const row = (id) => page.locator(`[data-agent-row="${id}"]`);
  const says = (id, text) => page.waitForFunction(([i, t]) => document.querySelector(`[data-agent-row="${i}"]`)?.textContent.includes(t), [id, text], { timeout: 8000 });
  const menu = async (id, name, item) => {
    await row(id).getByRole('button', { name: `More for ${name}` }).click();
    await page.getByRole('menuitem', { name: item }).click();
  };
  await says('claude', 'sam@example.com · Example Studio · Team plan');
  await says('codex', 'sam@example.com · Example Studio · Plus plan');
  await row('claude').getByRole('button', { name: 'More for Claude' }).click();
  await shoot('1-menu');
  await page.keyboard.press('Escape');

  // Sign in again, cancelled: as before.
  const ask = page.getByRole('alertdialog');
  await menu('claude', 'Claude', /^Sign in again/);
  assert.match(await ask.innerText(), /check the account and organization on the page/);
  assert.match(await ask.innerText(), /also changes the account Claude Code uses in the terminal/);
  await shoot('2-sign-in-again');
  await ask.getByRole('button', { name: 'Sign in again' }).click();
  await says('claude', 'Finish signing in');
  await shoot('3-waiting');
  await row('claude').getByRole('button', { name: 'Cancel' }).click();
  await says('claude', 'Example Studio');
  await page.waitForTimeout(1700);
  assert.match(await row('claude').innerText(), /Example Studio/);

  // And finished: the other organization, said out loud.
  await menu('claude', 'Claude', /^Sign in again/);
  await ask.getByRole('button', { name: 'Sign in again' }).click();
  await says('claude', 'sam@example.com · Northwind · Enterprise plan');
  await page.getByText('Claude is now signed in as sam@example.com · Northwind · Enterprise plan').waitFor({ timeout: 4000 });
  await shoot('4-now');

  // Sign out of both.
  await menu('claude', 'Claude', /^Sign out/);
  assert.match(await ask.innerText(), /also signs you out of Claude Code in the terminal/);
  await shoot('5-sign-out');
  await ask.getByRole('button', { name: 'Sign out' }).click();
  await ask.waitFor({ state: 'detached' });
  assert.equal((await api('GET', '/api/agents')).agents.find((a) => a.id === 'claude').plan, false);
  await menu('codex', 'ChatGPT', /^Sign out/);
  assert.match(await ask.innerText(), /Your own Codex in the terminal isn’t affected/);
  await ask.getByRole('button', { name: 'Cancel' }).click();

  // The Connect sheet with Claude Code signed in already: who it is, and another account from there.
  await api('POST', '/api/agents/claude/sign-in-again');
  await api('POST', '/api/accounts/claude/via', { via: 'api-key' });
  await page.waitForTimeout(1800);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('surfers-connect', { detail: { id: 'claude', how: 'plan' } })));
  const sheet = page.locator('[data-connect-sheet="claude"]');
  await sheet.getByText(/is signed in as sam@example.com/).waitFor();
  await shoot('6-connect');
  await sheet.locator('[data-sign-in-other]').click();
  await sheet.locator('[data-sign-in-wait]').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-connect-sheet]')?.dataset.stage === 'connected', null, { timeout: 6000 });
  console.log('ok: accounts shown, changed, cancelled and signed out. Screenshots in ' + shots);
} finally {
  await browser.close();
  server.kill();
}
