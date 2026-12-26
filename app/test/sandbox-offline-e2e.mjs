// Sandboxes stay listed, by name and as Offline, when Docker (OrbStack) is closed.
// Uses a stand-in docker CLI, so it needs no Docker. Run: npm run build && node test/sandbox-offline-e2e.mjs
// Screenshots go to $SHOTS or ./sandbox-offline-shots.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { testPort } from './test-port.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-offline-e2e-'));
const shots = process.env.SHOTS || path.resolve('sandbox-offline-shots');
fs.mkdirSync(shots, { recursive: true });

const bin = path.join(root, 'docker');
fs.writeFileSync(
  bin,
  `#!/bin/sh
[ "$1" = context ] && { echo orbstack; exit 0; }
[ "$(cat "${root}/state")" = down ] && { echo "Cannot connect to the Docker daemon" >&2; exit 1; }
case "$1" in
  version) echo 27.0 ;;
  ps) echo '{"Names":"surfers-sbx-aaaa1111","State":"exited","Labels":"surfers.sandbox=1,surfers.sandbox.id=aaaa1111,surfers.sandbox.name=Linux 1,surfers.sandbox.image=chromium"}' ;;
esac
exit 0
`,
  { mode: 0o755 },
);
const docker = (s) => fs.writeFileSync(path.join(root, 'state'), s);
docker('up');

const port = testPort(5800, 400);
const token = 'offline';
const home = path.join(root, 'home');
const child = spawn('node', ['dist/server/main.js'], {
  env: { ...process.env, HOME: home, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(home, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: token, SURFERS_FILE_SECRETS: '1', SURFERS_DOCKER: bin },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((r) => child.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const call = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'x-surfers-token': token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${p}: ${j.error}`);
  return j;
};

let failed = false;
const browser = await chromium.launch();
try {
  // Docker up: the sandbox is seen once, and remembered.
  assert.equal((await call('GET', '/api/computers')).local[0]?.state, 'stopped');
  const project = await call('POST', '/api/projects', { name: 'Shop site' });
  await call('PATCH', `/api/projects/${project.id}`, { computer: 'local:aaaa1111' });

  // Now OrbStack is closed.
  docker('down');
  const v = await call('GET', '/api/computers');
  assert.deepEqual(v.local.map((s) => [s.name, s.state, s.step]), [['Linux 1', 'offline', "OrbStack isn't running"]]);
  assert.equal(v.docker.app, 'OrbStack');

  for (const scheme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: scheme, deviceScaleFactor: 2 });
    // This machine isn't a Mac, so the server can't open OrbStack. Show the Mac's button anyway, and catch the press.
    await page.route('**/api/computers', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const r = await route.fetch();
      const j = await r.json();
      j.docker.canOpen = true;
      await route.fulfill({ response: r, json: j });
    });
    let opened = null;
    await page.route('**/api/computers/docker/open', (route) => {
      opened = route.request().postDataJSON();
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto(`http://127.0.0.1:${port}/?t=${token}`);
    await page.getByText('Shop site').first().click();
    // The sandbox is the side panel's Computer tab; the name pill opens the panel.
    await page.locator('.head-pill').click();
    await page.locator('[data-computer-button]').click();
    const offline = page.locator('[data-offline]');
    await offline.waitFor();
    assert.match(await offline.innerText(), /Linux 1 is offline\. OrbStack isn't running\./);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shots, `1-pane-offline-${scheme}.png`) });

    await page.locator('[data-computer-picker]').click();
    await page.locator('.cm-menu .poprow', { hasText: 'Linux 1' }).waitFor();
    assert.match(await page.locator('.cm-menu .poprow', { hasText: 'Linux 1' }).innerText(), /Offline · OrbStack isn't running/);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, `2-picker-offline-${scheme}.png`) });
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 790);

    if (scheme === 'light') {
      await page.getByRole('button', { name: 'Open OrbStack' }).click();
      assert.deepEqual(opened, { start: 'aaaa1111' });
      await page.locator('[data-waking]').waitFor();
      assert.equal(await page.locator('[data-waking]').innerText(), 'Opening OrbStack');
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(shots, `3-pane-opening-${scheme}.png`) });
    }

    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true })));
    const settings = page.locator('[data-computers]');
    if (!(await settings.isVisible().catch(() => false))) {
      // ⌘, opens Settings on its last section; only click the gear when it didn't open at all.
      const dialog = page.getByRole('dialog', { name: 'Settings' });
      if (!(await dialog.isVisible().catch(() => false))) await page.locator('[aria-label="Settings"], [data-tip="Settings"]').first().click();
      // Computers is the first tab of Settings, Advanced.
      await dialog.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Computers' }).click();
    }
    const row = page.locator('[data-computer="Linux 1"]');
    await row.waitFor();
    assert.equal(await row.getAttribute('data-state'), 'offline');
    assert.match(await page.locator('[data-docker-missing]').innerText(), /OrbStack isn't running/);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, `4-settings-offline-${scheme}.png`) });
    await page.close();
  }

  // OrbStack is open again: the same sandbox is back, stopped, with nothing lost.
  docker('up');
  assert.deepEqual((await call('GET', '/api/computers')).local.map((s) => [s.name, s.state]), [['Linux 1', 'stopped']]);
  console.log('sandbox offline e2e: ok');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  child.kill();
  await new Promise((r) => child.once('exit', r));
  fs.rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
