// A new computer gets in without your other device: the real relay (its own, on port 8791, with approval on), an old
// Mac that's on the account and a new one that isn't, each with a window. Walks: waiting, "I don't have my other
// device", the 24 hours, what the old Mac is told, the new one in once they're over, and "It's mine".
// Run: make join-wait-e2e (needs Playwright; BROWSER=chrome for Chrome). Screenshots go to $SHOTS when set.
import './stand-in-apps.mjs';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const APP = path.resolve('.');
const RELAY_DIR = path.join(APP, '..', 'relay');
const pw = createRequire(APP + '/package.json')('playwright');
const { SHOTS } = process.env;
const RELAY = 'http://127.0.0.1:8791';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-wait-'));
const state = path.join(home, 'relay');
const env = { ...process.env };
for (const k of ['SURFERS_PARENT_PIPE', 'AO_PARENT_PIPE']) delete env[k];
const wrangler = (...a) => execFileSync('npx', ['wrangler', ...a, '--persist-to', state], { cwd: RELAY_DIR, env, stdio: 'pipe' });
const sql = (q) => wrangler('d1', 'execute', 'DB', '--local', '--command', q);
const children = [];
const until = async (what, f, ms = 30_000) => {
  for (const end = Date.now() + ms; ; ) {
    const v = await Promise.resolve().then(f).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out: ' + what);
    await new Promise((r) => setTimeout(r, 200));
  }
};
const ok = (cond, what) => {
  if (!cond) throw new Error('failed: ' + what);
  console.log('ok  ' + what);
};

async function mac(name, port) {
  const dir = path.join(home, name);
  fs.mkdirSync(dir);
  // On the fake engine the welcome is off, but a computer that waits to be allowed still shows its screen.
  const child = spawn('node', ['dist/server/main.js'], {
    cwd: APP,
    env: { ...env, HOME: dir, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: dir + '/data', SURFERS_PORT: String(port), SURFERS_TOKEN: 'tok', SURFERS_FILE_SECRETS: '1', SURFERS_RELAY_URL: RELAY },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  children.push(child);
  await new Promise((r) => child.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  const api = async (m, p, b) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { 'x-surfers-token': 'tok', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    return j;
  };
  const signIn = async () => {
    const { email } = await api('POST', '/api/relay/email', { email: 'lucas@example.com' });
    return api('POST', '/api/relay/email/verify', { code: email.testCode });
  };
  return { api, signIn, url: `http://127.0.0.1:${port}/?t=tok` };
}

let browser;
try {
  wrangler('d1', 'migrations', 'apply', 'DB', '--local');
  const relay = spawn('npx', ['wrangler', 'dev', '--ip', '127.0.0.1', '--port', '8791', '--local-upstream', '127.0.0.1:8791', '--persist-to', state, '--var', 'DEVICE_APPROVAL:1', '--var', 'ALLOW_TEST_SIGN_IN:1'], { cwd: RELAY_DIR, env, stdio: 'ignore', detached: true });
  children.push(relay);
  await until('the relay', async () => (await fetch(RELAY)).ok, 60_000);
  const old = await mac('old', 4631);
  const fresh = await mac('fresh', 4632);
  browser = process.env.BROWSER === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw.webkit.launch();
  const open = async (m, colorScheme, width = 1280) => {
    const page = await (await browser.newContext({ viewport: { width, height: 800 }, colorScheme, deviceScaleFactor: 2 })).newPage();
    await page.goto(m.url);
    return page;
  };
  const shot = async (name, page) => SHOTS && page.screenshot({ path: path.join(SHOTS, name + '.png') });

  ok((await old.signIn()).signedIn, 'the first computer is in at once');
  const oldPage = await open(old, 'light');
  ok((await fresh.signIn()).waiting, 'the next one waits');
  const page = await open(fresh, 'light');
  const dark = await open(fresh, 'dark');
  await page.locator('[data-sign-in="waiting"]').waitFor();
  const number = await page.locator('.au-match').innerText();
  const dialog = oldPage.getByRole('alertdialog');
  await dialog.getByRole('heading', { name: /^Allow a new computer/ }).waitFor();
  ok((await dialog.locator('.au-match').innerText()) === number, 'both show the same number');
  await shot('1-waiting', page);
  await shot('1-waiting-dark', dark);
  // Looked at, not answered.
  await oldPage.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  for (const p of [page, dark]) await p.getByRole('button', { name: "I don't have my other device" }).click();
  await page.locator('[data-sign-in="without"]').waitFor();
  await shot('2-without', page);
  await shot('2-without-dark', dark);
  await page.getByRole('button', { name: 'Back' }).click();
  await page.locator('[data-sign-in="waiting"]').waitFor();
  await page.getByRole('button', { name: "I don't have my other device" }).click();
  await page.getByRole('button', { name: 'Start the 24 hours' }).click();
  await page.getByRole('heading', { name: /^You'll be in tomorrow at / }).waitFor();
  await dark.locator('[data-sign-in="wait"]').waitFor();
  ok((await page.locator('.au-wait').innerText()).trim() === '24 hours left', 'the new one says when it is in');
  await shot('3-wait', page);
  await shot('3-wait-dark', dark);

  await dialog.getByRole('heading', { name: 'A new computer wants in' }).waitFor();
  ok(/If you do nothing, it gets in tomorrow at /.test(await dialog.innerText()), 'the old one is asked again, with the time');
  await shot('4-wants-in', oldPage);
  await oldPage.keyboard.press('Escape');

  // A day later.
  sql("UPDATE devices SET created_at = created_at - 86400000, wait_until = wait_until - 86400000 WHERE wait_until IS NOT NULL");
  await until('the new one in', async () => (await fresh.api('GET', '/api/relay')).signedIn);
  await page.locator('[data-sign-in]').waitFor({ state: 'detached' });
  ok(true, 'after the 24 hours it is in by itself');
  await dialog.getByRole('heading', { name: 'A new computer got in' }).waitFor();
  await shot('5-got-in', oldPage);
  await dialog.getByRole('button', { name: "It's mine" }).click();
  await dialog.waitFor({ state: 'detached' });
  await oldPage.reload();
  await oldPage.locator('.side').first().waitFor();
  await new Promise((r) => setTimeout(r, 1500));
  ok(!(await dialog.count()), "\"It's mine\" is remembered");

  // A third one asks the same way, and the owner says no.
  const third = await mac('third', 4633);
  await third.signIn();
  await third.api('POST', '/api/relay/wait');
  await dialog.getByRole('button', { name: "Don't allow" }).click();
  await until('the third one refused', async () => (await third.api('GET', '/api/relay')).refused === 'denied');
  ok(true, 'one no keeps it out');

  // Viewing that account from a computer of its own: the same steps, in the main pane.
  const work = await mac('work', 4634);
  const { testCode } = await work.api('POST', '/api/remote-accounts/email/start', { email: 'lucas@example.com' });
  const acct = await work.api('POST', '/api/remote-accounts/email/verify', { email: 'lucas@example.com', code: testCode, label: 'Personal' });
  ok(acct.waiting, 'a second account waits too');
  const workPage = await open(work, 'light');
  await workPage.locator('[data-account-switcher]').first().click();
  await workPage.locator(`[data-switch-account="${acct.id}"]`).click();
  await workPage.locator('[data-sign-in="waiting"]').waitFor();
  await shot('6-second-account', workPage);
  await workPage.getByRole('button', { name: "I don't have my other device" }).click();
  await workPage.getByRole('button', { name: 'Start the 24 hours' }).click();
  await workPage.getByRole('heading', { name: /^You'll be in tomorrow at / }).waitFor();
  await shot('7-second-account-wait', workPage);
  ok(true, 'and can get in the same way');
  console.log('all good');
} finally {
  await browser?.close();
  for (const c of children) {
    try {
      c.spawnfile === 'npx' ? process.kill(-c.pid) : c.kill();
    } catch {}
  }
}
