// The background server stops under an open window (force quit of "Surfers Helper", a crash): what the window
// says. It used to show the browser's own "Load failed" when you sent a message, and Settings → AI showed
// its loading foam forever. Now:
// - sending says the server can't be reached and to try again in a few seconds, never "Load failed";
// - AI says the same with a Try again button instead of loading forever;
// - when the server is back (the Mac app starts it again by itself), Try again fills the page and sending works.
// On the fake engine, in WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome.
// Run: npm run build && node test/server-down-e2e.mjs   (or make server-down-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-down-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = testPort(7600, 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
delete env.AO_PARENT_PIPE;
const start = async () => {
  const s = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => s.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  return s;
};
let server = await start();
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' })).newPage();
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  assert.ok(r.ok, await r.text());
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.waitFor();
  // Settings' code loads the first time it opens (that part says "Couldn't open this" with the server gone): open
  // it once first, as anyone who had used it would have.
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const openUsage = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI', exact: true }).click();
  };
  await openUsage();
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });

  // The new crew member is on disk (that takes up to 5 seconds), or the server would come back without it.
  const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(root, 'data', 'state.json'), 'utf8')).projects.some((p) => p.name === 'KL'); } catch { return false; } };
  for (let i = 0; !saved(); i++) { assert.ok(i < 200, 'the crew member is saved'); await new Promise((r) => setTimeout(r, 100)); }

  // The server is killed outright, the way Force Quit does it: no goodbye, the port just stops answering.
  server.kill('SIGKILL');
  await new Promise((r) => server.once('exit', r));

  // 1. Sending says what happened.
  await box.fill('hello while the server is gone');
  await box.press('Enter');
  const toast = page.locator('[data-toast]').filter({ hasText: "Can't reach Surfers' background server" });
  await toast.first().waitFor({ timeout: 10_000 });
  const toasts = (await page.locator('[data-toast]').allInnerTexts()).join('\n');
  assert.doesNotMatch(toasts, /load failed|failed to fetch/i, 'no browser error words: ' + toasts);
  await page.screenshot({ path: path.join(shots, 'send-unreachable.png') });
  for (const t of await page.locator('[data-toast]').all()) await t.click().catch(() => {});

  // 2. AI says so too, with Try again, instead of loading forever.
  await openUsage();
  const err = settings.locator('[data-makers-error]');
  // Reads try again for about 4 seconds before they give up.
  await err.waitFor({ timeout: 15_000 });
  assert.match(await err.innerText(), /Can't reach Surfers' background server.*tries again/s);
  assert.doesNotMatch(await err.innerText(), /load failed|failed to fetch/i);
  await page.screenshot({ path: path.join(shots, 'usage-unreachable.png') });

  // 3. Back up (the Mac app does this by itself): Try again fills the page, and sending works.
  server = await start();
  await err.getByRole('button', { name: 'Try again' }).click();
  await err.waitFor({ state: 'detached', timeout: 15_000 });
  assert.equal(await settings.locator('[data-makers-error]').count(), 0, 'the error went away');
  await page.screenshot({ path: path.join(shots, 'usage-back.png') });
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });
  await box.fill('hello again');
  await box.press('Enter');
  await page.getByText('hello again').first().waitFor({ timeout: 15_000 });
  // It reached the server that came back, not only the window.
  const got = async () => (await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-surfers-token': 'e2e' } })).json()).messages.some((m) => m.text === 'hello again');
  for (let i = 0; !(await got()); i++) { assert.ok(i < 100, 'the message reached the server'); await new Promise((r) => setTimeout(r, 100)); }
  console.log(`ok: server down says so clearly and recovers (${engine}); screenshots in ${shots}`);
} catch (e) {
  await browser.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {});
  throw e;
} finally {
  await browser.close();
  server.kill();
}
