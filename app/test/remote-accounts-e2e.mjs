// Multiple accounts (Work & Personal) end to end: real local Cloudflare Worker relay (port 8792, DEVICE_APPROVAL=1),
// two separate real Surfers app servers (Personal + Work), and a real browser window on Work.
// Covers: email + 6-digit OTP sign-in, waiting for Allow, approving from Personal, live load, switching back and forth,
// Personal going offline, Personal on a pre-0.2.0 version, and an unresponsive host that silently drops viewer requests
// (verifying Work always opens immediately mid-load and Personal times out cleanly instead of spinning forever).
// Run: make remote-accounts-e2e (needs Playwright; BROWSER=chrome for Chrome). Screenshots go to $SHOTS when set.
import './test-port.mjs'; // stand-ins for real apps, and none of the running Surfers' own settings
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import WebSocket from 'ws';
import { measure, off } from './icon-ink.mjs';

const APP = path.resolve('.');
const RELAY_DIR = path.join(APP, '..', 'relay');
const pw = createRequire(APP + '/package.json')('playwright');
const { SHOTS } = process.env;
const RELAY = 'http://127.0.0.1:8792';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-remote-e2e-'));
const state = path.join(home, 'relay');
const env = { ...process.env };
for (const k of ['SURFERS_PARENT_PIPE', 'AO_PARENT_PIPE']) delete env[k];
env.SURFERS_APP_VERSION = '0.2.1';
const wrangler = (...a) => execFileSync('npx', ['wrangler', ...a, '--persist-to', state], { cwd: RELAY_DIR, env, stdio: 'pipe' });
const sql = (q) => wrangler('d1', 'execute', 'DB', '--local', '--command', q);
const children = [];

const until = async (what, f, ms = 30_000) => {
  for (const end = Date.now() + ms; ; ) {
    const v = await Promise.resolve().then(f).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out: ' + what);
    await new Promise((r) => setTimeout(r, 150));
  }
};
const ok = (cond, what) => {
  if (!cond) throw new Error('failed: ' + what);
  console.log('ok  ' + what);
};

async function startMac(name, port, extraEnv = {}) {
  const dir = path.join(home, name);
  fs.mkdirSync(dir, { recursive: true });
  const dataDir = path.join(dir, 'data');
  const child = spawn('node', ['dist/server/main.js'], {
    cwd: APP,
    env: {
      ...env,
      ...extraEnv,
      HOME: dir,
      SURFERS_ENGINE: 'fake',
      SURFERS_DATA_DIR: dataDir,
      SURFERS_PORT: String(port),
      SURFERS_TOKEN: 'tok',
      SURFERS_FILE_SECRETS: '1',
      SURFERS_RELAY_URL: RELAY,
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  children.push(child);
  await new Promise((resolve, reject) => {
    child.on('exit', (code) => reject(new Error(`${name} exited early (${code})`)));
    child.stdout.on('data', (d) => {
      if (String(d).includes('Open:')) resolve();
    });
  });
  const api = async (m, p, b) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, {
      method: m,
      headers: { 'x-surfers-token': 'tok', ...(b !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: b !== undefined ? JSON.stringify(b) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${m} ${p} -> ${r.status}: ${j.error || JSON.stringify(j)}`);
    return j;
  };
  const signIn = async (emailAddr) => {
    const { email } = await api('POST', '/api/relay/email', { email: emailAddr });
    return api('POST', '/api/relay/email/verify', { code: email.testCode });
  };
  const stop = async () => {
    if (child.exitCode !== null) return;
    const exited = new Promise((r) => child.once('exit', r));
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
  };
  return { name, port, dir, dataDir, child, api, signIn, stop, url: `http://127.0.0.1:${port}/?t=tok` };
}

/** Asserts switching back to Work opens Work's local crew immediately with no full-screen loading screen. */
async function assertInstantWork(page, label) {
  const t0 = Date.now();
  await page.locator('.side-scroll').getByText('Work Crew').waitFor({ timeout: 2500 });
  const ms = Date.now() - t0;
  const paddleCount = await page.locator('.paddle').count();
  ok(paddleCount === 0, `${label}: no PaddleOut loading screen on Work`);
  ok(ms < 1500, `${label}: Work opened immediately (${ms}ms)`);
}

let browser;
let silentWs;
try {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  wrangler('d1', 'migrations', 'apply', 'DB', '--local');
  const relay = spawn(
    'npx',
    ['wrangler', 'dev', '--ip', '127.0.0.1', '--port', '8792', '--local-upstream', '127.0.0.1:8792', '--persist-to', state, '--var', 'DEVICE_APPROVAL:1', '--var', 'ALLOW_TEST_SIGN_IN:1'],
    { cwd: RELAY_DIR, env, stdio: 'ignore', detached: true },
  );
  children.push(relay);
  await until('the relay', async () => (await fetch(RELAY)).ok, 60_000);

  const personal = await startMac('personal', 4641);
  const work = await startMac('work', 4642);

  ok((await personal.signIn('personal@example.com')).signedIn, 'Personal Mac signed in to personal@example.com');
  await until('Personal Mac connected to relay', async () => (await personal.api('GET', '/api/relay')).connected);
  await personal.api('POST', '/api/projects', { name: 'Home Crew' });
  await personal.api('PATCH', '/api/settings', { setupSeen: true });

  ok((await work.signIn('work@example.com')).signedIn, 'Work Mac signed in to work@example.com');
  await until('Work Mac connected to relay', async () => (await work.api('GET', '/api/relay')).connected);
  const workProj = await work.api('POST', '/api/projects', { name: 'Work Crew' });
  await work.api('PATCH', '/api/settings', { setupSeen: true });
  // Trigger a Needs you state on Work so we also prove the switcher pill has no contradictory yellow dot next to Personal.
  await work.api('POST', `/api/projects/${workProj.id}/messages`, { text: 'ask me a quick question' });

  browser = process.env.BROWSER === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw.webkit.launch();
  const open = async (m, colorScheme) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.goto(m.url);
    return page;
  };
  const shot = async (name, page) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + '.png') });
  };
  const checkIcons = async (name, page) => {
    const rows = (await measure(page)).filter((r) => !r.what.includes('.avatar'));
    const bad = rows.filter((r) => off(r));
    ok(bad.length === 0, `${name}: icon alignment pixel-exact (${rows.length} checked, ${bad.length} off${bad.length ? ': ' + bad.map((b) => `${b.what} dx=${b.dx} dy=${b.dy}`).join('; ') : ''})`);
  };

  const personalPage = await open(personal, 'light');
  await personalPage.locator('.side-scroll').getByText('Home Crew').waitFor();

  const workPage = await open(work, 'light');
  const workDark = await open(work, 'dark');
  await workPage.locator('.side-scroll').getByText('Work Crew').waitFor();
  await workDark.locator('.side-scroll').getByText('Work Crew').waitFor();

  // 1. Sign Work Mac into Personal via the UI email + 6-digit OTP flow -> enters Waiting for Allow.
  await workPage.locator('.side-foot [data-open-settings]').click();
  await workPage.getByRole('button', { name: 'Account' }).click();
  await workPage.locator('[data-add-remote-btn]').click();
  await workPage.locator('#ra-email').fill('personal@example.com');
  await workPage.getByRole('button', { name: 'Send code' }).click();
  const codeMeta = await workPage.locator('.ra-otp-meta').innerText();
  const codeMatch = /Test code:\s*(\d{6})/.exec(codeMeta);
  ok(!!codeMatch, 'OTP dialog displayed 6-digit test code');
  await workPage.locator('.ra-otp-box').first().fill(codeMatch[1]);

  // Settings closes automatically when switching to the newly connected remote account, showing Waiting for Allow.
  await workPage.locator('[data-remote-state="waiting"]').waitFor({ timeout: 15_000 });
  await workPage.locator('.backdrop').waitFor({ state: 'detached', timeout: 5_000 });
  const waitNum = (await workPage.locator('.au-match').innerText()).trim();
  ok(/^\d\d$/.test(waitNum), `Personal shows Waiting for Allow with 2-digit number (${waitNum})`);
  ok((await workPage.locator('[data-account-line="waiting"]').innerText()).includes('Waiting for Allow'), 'account line says Waiting for Allow (not Live)');
  ok(!(await workPage.locator('.side-scroll').innerText()).includes('Add a crew member'), 'sidebar does not show empty-crew text while waiting');
  await shot('1-waiting', workPage);

  // Also check dark theme in waiting state.
  await workDark.locator('[data-account-switcher]').first().waitFor({ timeout: 10_000 });
  await workDark.locator('[data-account-switcher]').first().click();
  await workDark.locator('[data-switch-account]').nth(1).click();
  await workDark.locator('[data-remote-state="waiting"]').waitFor();
  await shot('1-waiting-dark', workDark);

  // Switch back to Work from Waiting -> Work opens immediately!
  await workPage.getByRole('button', { name: /^Back to / }).click();
  await assertInstantWork(workPage, 'from waiting');

  // 2. Allow Work Mac from Personal Mac's real Approve dialog -> switch to Personal -> loads Home Crew live.
  const approveDlg = personalPage.getByRole('alertdialog');
  await approveDlg.getByRole('heading', { name: /Allow/ }).waitFor({ timeout: 15_000 });
  ok((await approveDlg.locator('.au-match').innerText()).trim() === waitNum, 'Personal Mac Approve dialog shows matching number');
  await approveDlg.getByRole('button', { name: 'Allow', exact: true }).click();
  await approveDlg.waitFor({ state: 'detached' });

  await until('Work sees Personal approved and host online', async () => {
    const r = await work.api('GET', '/api/remote-accounts');
    return r.accounts?.[0]?.host?.online && !r.accounts?.[0]?.waiting ? r.accounts[0] : null;
  });

  await workPage.locator('[data-account-switcher]').first().click();
  await workPage.locator('[data-switch-account]').nth(1).click();
  await workPage.locator('.side-scroll').getByText('Home Crew').waitFor({ timeout: 15_000 });
  await workPage.locator('[data-account-line="live"]').waitFor({ timeout: 15_000 });
  ok((await workPage.locator('[data-account-line="live"]').innerText()).includes(' · Live'), 'Personal loaded Home Crew and account line says  · Live');
  await workPage.waitForTimeout(250);
  await shot('2-live', workPage);
  await checkIcons('live light', workPage);
  await workDark.locator('.side-scroll').getByText('Home Crew').waitFor({ timeout: 15_000 });
  await workDark.waitForTimeout(250);
  await shot('2-live-dark', workDark);
  await checkIcons('live dark', workDark);

  // 3. Switch Personal <-> Work back and forth repeatedly.
  for (let i = 1; i <= 2; i++) {
    await workPage.locator('[data-account-switcher]').first().click();
    await workPage.locator('[data-switch-account="local"]').click();
    await assertInstantWork(workPage, `round-trip ${i}`);

    await workPage.locator('[data-account-switcher]').first().click();
    await workPage.locator('[data-switch-account]').nth(1).click();
    await workPage.locator('.side-scroll').getByText('Home Crew').waitFor({ timeout: 10_000 });
    await workPage.locator('[data-account-line="live"]').waitFor({ timeout: 10_000 });
    ok(true, `round-trip ${i}: Personal reloaded cleanly`);
  }

  // 4. Personal Mac goes offline -> Work shows Offline screen, never "Remote · Live" or empty-crew text, Back to Work is instant.
  await personal.stop();
  await workPage.locator('[data-remote-state="offline"]').waitFor({ timeout: 15_000 });
  ok((await workPage.locator('[data-account-line="offline"]').count()) === 1, 'account line reflects offline state');
  ok(!(await workPage.locator('[data-account-line]').innerText()).includes('Live'), 'account line never says Live while offline');
  ok(!(await workPage.locator('.side-scroll').innerText()).includes('Add a crew member'), 'sidebar hides empty-crew text while offline');
  await shot('3-offline', workPage);
  await workPage.getByRole('button', { name: /^Back to / }).click();
  await assertInstantWork(workPage, 'from offline');

  // 5. Personal Mac reports pre-0.2.0 version (0.1.0) -> Work immediately detects tooOld and explains what to do.
  const personalToken = JSON.parse(fs.readFileSync(path.join(personal.dataDir, 'secrets.json'), 'utf8'))['relay-token'];
  ok(!!personalToken, 'read Personal Mac relay token for old-version & silent-drop checks');
  sql("UPDATE devices SET app_version = '0.1.0' WHERE kind = 'mac' AND account_id = (SELECT account_id FROM devices WHERE kind = 'viewer' LIMIT 1)");
  silentWs = new WebSocket(RELAY.replace(/^http/, 'ws') + '/v1/connect', { headers: { authorization: `Bearer ${personalToken}` } });
  await new Promise((res, rej) => (silentWs.once('open', res), silentWs.once('error', rej)));
  const remoteId = (await work.api('GET', '/api/remote-accounts')).accounts[0].id;
  await work.api('POST', `/api/remote-accounts/${remoteId}/reconnect`);
  await until('Work sees Personal as tooOld', async () => (await work.api('GET', '/api/remote-accounts')).accounts?.[0]?.host?.tooOld === true);

  await workPage.locator('[data-account-switcher]').first().click();
  await workPage.locator('[data-switch-account]').nth(1).click();
  await workPage.locator('[data-remote-state="too_old"]').waitFor({ timeout: 10_000 });
  ok((await workPage.locator('[data-account-line="too_old"]').innerText()).includes('Update needed'), 'account line says Update needed for 0.1.0 host');
  ok((await workPage.locator('[data-remote-state="too_old"]').innerText()).includes('0.1.0'), 'main pane tells user to update 0.1.0 host');
  await workPage.waitForTimeout(250);
  await shot('4-too-old', workPage);
  await checkIcons('too_old', workPage);
  await workPage.getByRole('button', { name: /^Back to / }).click();
  await assertInstantWork(workPage, 'from too_old');

  // 6. Exact reproduction of the owner's bug: host is online with NULL app_version and silently drops all viewer requests.
  sql("UPDATE devices SET app_version = NULL WHERE kind = 'mac' AND account_id = (SELECT account_id FROM devices WHERE kind = 'viewer' LIMIT 1)");
  await work.api('POST', `/api/remote-accounts/${remoteId}/reconnect`);
  await until('Work sees silent-drop Personal online without tooOld', async () => {
    const a = (await work.api('GET', '/api/remote-accounts')).accounts?.[0];
    return a?.host?.online && !a?.host?.tooOld;
  });

  // A window that opened just now has no copy of Personal yet (one that has shows it: profile-switch-e2e).
  // Switch to Personal -> enters loading state with Foam skeleton & "Connecting…" (never empty-crew text or "Remote · Live").
  await workPage.goto(work.url);
  await workPage.locator('.side-scroll').getByText('Work Crew').waitFor();
  await workPage.locator('[data-account-switcher]').first().click();
  await workPage.locator('[data-switch-account]').nth(1).click();
  await workPage.locator('[data-remote-state="loading"]').waitFor({ timeout: 5_000 });
  ok((await workPage.locator('.side-scroll .foam').count()) === 1, 'sidebar shows Foam skeleton while loading (not empty-crew text)');
  ok(!(await workPage.locator('.side-scroll').innerText()).includes('Add a crew member'), 'empty-crew text never shows while loading');
  ok((await workPage.locator('[data-account-line="loading"]').innerText()).includes('Connecting'), 'account line says Connecting… (never Remote · Live before data arrives)');
  await workPage.waitForTimeout(700);
  await shot('5-loading', workPage);

  // CRITICAL: switch back to Work WHILE Personal is actively stuck loading -> Work MUST open immediately!
  await workPage.getByRole('button', { name: /^Back to / }).click();
  await assertInstantWork(workPage, 'mid-load switch-back (Bug #2)');

  // Switch to Personal again and let it time out -> must surface actionable timeout screen (never spin forever, Bug #1).
  await workPage.locator('[data-account-switcher]').first().click();
  await workPage.locator('[data-switch-account]').nth(1).click();
  await workPage.locator('[data-remote-state="loading"]').waitFor({ timeout: 5_000 });
  await workPage.locator('[data-remote-state="error"]').waitFor({ timeout: 22_000 });
  ok((await workPage.locator('[data-account-line="error"]').innerText()).includes('Not answering'), 'account line says Not answering after timeout');
  ok((await workPage.locator('[data-remote-state="error"]').getByRole('button', { name: 'Try again' }).count()) === 1, 'timeout screen offers Try again');
  ok((await workPage.locator('[data-remote-state="error"]').getByRole('button', { name: /^Back to / }).count()) === 1, 'timeout screen offers Back to Work');
  await shot('6-timeout', workPage);
  await workPage.getByRole('button', { name: /^Back to / }).click();
  await assertInstantWork(workPage, 'from timeout');

  console.log('all good');
} finally {
  try {
    silentWs?.close();
  } catch {}
  await browser?.close();
  for (const c of children) {
    try {
      c.spawnfile === 'npx' ? process.kill(-c.pid) : c.kill();
    } catch {}
  }
}
