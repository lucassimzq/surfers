// First-run setup (ui/setup.tsx) on the fake engine with SURFERS_SETUP=1 and a made-up home folder of git repos:
// - An empty Mac opens on the one setup screen: the AI found, the newest repo picked, a crew member named from it
//   and a first job filled in. Change on the project row offers the other repos.
// - Start makes the crew member on that repo, sends the first job and opens its chat, which starts working.
// - The sidebar's ring shows what's left; its iPhone row shows the QR code (the relay answer is stubbed, since the
//   fake engine has no account) and closes it with "Your iPhone is in" once a phone joins; with nothing left, the ring goes.
// - Claude Code signed in on this Mac is found and Start moves Claude onto the plan.
// - With no AI connected the screen says "One thing left" and Start waits; ChatGPT's sign-in from the row unlocks it.
// - Skip leaves the old empty window, and the screen never comes back.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/setup-e2e.mjs   (or make setup-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-setup-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });

// A home folder with three repos, newest first: surfers, notes-site, old-tool.
const home = path.join(root, 'home');
const repo = (rel, at) => {
  const git = path.join(home, rel, '.git');
  fs.mkdirSync(git, { recursive: true });
  fs.writeFileSync(path.join(git, 'HEAD'), 'ref: refs/heads/main\n');
  fs.utimesSync(path.join(git, 'HEAD'), new Date(at), new Date(at));
};
repo('code/old-tool', Date.now() - 40 * 86400_000);
repo('code/notes-site', Date.now() - 86400_000);
repo('projects/surfers', Date.now() - 10 * 60_000);

const servers = [];
async function start(name, extra = {}) {
  const port = testPort(7300, 300);
  const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, name), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', SURFERS_SETUP: '1', SURFERS_SETUP_HOME: home, SURFERS_FAKE_SIGNIN_MS: '1500', ...extra };
  delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
  delete env.AO_PARENT_PIPE;
  const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
  servers.push(server);
  await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  return port;
}

const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };

  // 1. Everything found: one screen, one button.
  let port = await start('found');
  // Signed in to GitHub, with the fake engine's own sign-in: not whoever gh is signed in as on this computer.
  const device = async (method) => (await fetch(`http://127.0.0.1:${port}/api/accounts/github/device`, { method, headers: { 'x-surfers-token': 'e2e', 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined })).json();
  await device('POST');
  for (let i = 0; (await device('GET')).status !== 'done'; i++) { assert.ok(i < 100, 'signed in to GitHub'); await new Promise((r) => setTimeout(r, 100)); }
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const screen = page.locator('[data-setup]');
  await screen.getByRole('heading', { name: "You're all set" }).waitFor();
  await page.locator('[data-setup-row="project"]').getByText('surfers', { exact: true }).waitFor();
  assert.match(await page.locator('[data-setup-row="project"]').innerText(), /your newest project/);
  assert.match(await page.locator('[data-setup-row="crew"]').innerText(), /Surfers Dev/);
  assert.equal(await page.locator('[data-first-job]').inputValue(), 'Give me a tour of this repo and 3 quick wins');
  assert.equal(await page.locator('[data-setup-start]').isEnabled(), true);
  await shoot('setup-found');

  // Change on the project row lists the other repos; picking one renames the crew member.
  await page.locator('[data-setup-row="project"]').getByRole('button', { name: 'Change' }).click();
  await page.getByRole('menuitem', { name: /notes-site/ }).click();
  await page.locator('[data-setup-row="crew"]').getByText('Notes Site Dev').waitFor();
  await page.locator('[data-setup-row="project"]').getByRole('button', { name: 'Change' }).click();
  await page.getByRole('menuitem', { name: /^surfers/ }).click();
  await page.locator('[data-setup-row="crew"]').getByText('Surfers Dev').waitFor();

  // 2. Start: the crew member exists on the repo, the first job is sent, and its chat opens working.
  await page.locator('[data-setup-start]').click();
  await screen.waitFor({ state: 'detached' });
  await page.locator('.head-pill').getByText('Surfers Dev').waitFor();
  await page.getByText('Give me a tour of this repo and 3 quick wins').first().waitFor();
  const state = await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-surfers-token': 'e2e' } })).json();
  const crew = state.projects.find((p) => p.name === 'Surfers Dev');
  assert.ok(crew, 'crew member made');
  assert.equal(crew.folders[0].path, path.join(home, 'projects/surfers'));
  assert.ok(state.settings.setup.doneAt, 'setup done');
  await shoot('setup-started');

  // 3. The ring: what's left, with the iPhone's QR code. The fake engine has no account, so the relay is stubbed.
  const ring = page.locator('[data-setup-ring]');
  await ring.waitFor();
  assert.match(await ring.innerText(), /Setup 3 of 5\s+iPhone, notifications/);
  let relay = await (await fetch(`http://127.0.0.1:${port}/api/relay`, { headers: { 'x-surfers-token': 'e2e' } })).json();
  const mac = { id: 'mac1', name: 'This Mac', kind: 'mac', me: true, online: true, lastSeenAt: Date.now() };
  let phoneIn = false;
  await page.route('**/api/relay', (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...relay, signedIn: true, connected: true, devices: phoneIn ? [mac, { id: 'ip1', name: 'Test iPhone', kind: 'iphone', me: false, online: true, lastSeenAt: Date.now(), push: true }] : [mac] }) }),
  );
  await page.route('**/api/relay/iphone-code', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ url: 'https://relay.example/join#c=abcdefghijklmnopqrstuvwxyz012345', expiresAt: Date.now() + 600_000 }) }));
  await page.evaluate(() => window.dispatchEvent(new Event('surfers-relay')));
  await ring.click();
  await page.locator('[data-setup-item="iphone"]').getByRole('button', { name: 'QR code' }).click();
  await page.locator('[data-phone-qr] svg').waitFor();
  await shoot('setup-ring-qr');
  phoneIn = true;
  await page.evaluate(() => window.dispatchEvent(new Event('surfers-relay')));
  await page.getByText('Your iPhone is in').waitFor();
  // Phone in with notifications on, GitHub signed in on the fake engine: everything's done, so the ring goes.
  await ring.waitFor({ state: 'detached' });
  await page.unroute('**/api/relay');
  await page.unroute('**/api/relay/iphone-code');

  // 4. Claude runs on no key, but Claude Code is signed in on this Mac: found, and Start switches Claude to the plan.
  port = await start('cc', { SURFERS_FAKE_CLAUDE: 'off' });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.locator('[data-setup-row="ai"]').getByText('Found Claude Code · signed in to your plan').waitFor();
  await shoot('setup-claude-code');
  await page.locator('[data-setup-start]').click();
  await screen.waitFor({ state: 'detached' });
  const acc = await (await fetch(`http://127.0.0.1:${port}/api/accounts`, { headers: { 'x-surfers-token': 'e2e' } })).json();
  assert.equal(acc.claude.via, 'claude-code');

  // 5. No AI yet: "One thing left", Start waits until ChatGPT's sign-in from the row is done.
  port = await start('none', { SURFERS_FAKE_CLAUDE: 'off', SURFERS_FAKE_CLAUDE_CODE: 'signed-out' });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await screen.getByRole('heading', { name: 'One thing left' }).waitFor();
  assert.equal(await page.locator('[data-setup-start]').isEnabled(), false);
  await shoot('setup-no-ai');
  await page.locator('[data-connect="codex"]').click();
  const sheet = page.getByRole('dialog').filter({ hasText: 'ChatGPT' });
  await sheet.getByRole('button', { name: /Sign in/ }).first().click();
  await screen.getByRole('heading', { name: "You're all set" }).waitFor({ timeout: 15_000 });
  assert.equal(await page.locator('[data-setup-start]').isEnabled(), true);

  // 6. Skip: the old empty window, and the screen stays gone after a reload.
  await page.locator('[data-setup-skip]').click();
  await screen.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: /Add your first crew member|New crew member/ }).first().waitFor();
  await page.reload();
  await page.getByRole('button', { name: /Add your first crew member|New crew member/ }).first().waitFor();
  assert.equal(await screen.count(), 0);
  console.log(`setup-e2e: passed (${engine}); screenshots in ${shots}`);
} finally {
  await browser.close();
  for (const s of servers) s.kill();
}
