// A sandbox whose screen dies: the pane stops reconnecting after a few quick drops, says "The sandbox screen
// stopped." with Restart screen, then Restart sandbox when that doesn't help, and comes back after the restart.
// Also what it reaches: an app on this Mac only while "Reach apps on this Mac" is on (sandbox-network.ts).
// Needs Docker and a sandbox image (any surfers-sandbox-chromium tag; IMAGE= to pick one). It makes its own container,
// never touches yours, and removes it at the end. Run: npm run build && node test/sandbox-screen-e2e.mjs
// (BROWSER=chrome for the installed Chrome). Screenshots go to $SHOTS or ./sandbox-screen-shots.
import { createRequire } from 'node:module';
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { testPort } from './test-port.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-screen-e2e-'));
const shots = process.env.SHOTS || path.resolve('sandbox-screen-shots');
fs.mkdirSync(shots, { recursive: true });

const realDocker = sh('sh', ['-c', 'command -v docker']);
const image = process.env.IMAGE || sh(realDocker, ['images', 'surfers-sandbox-chromium', '--format', '{{.Repository}}:{{.Tag}}']).split('\n')[0];
if (!image) throw new Error('No surfers-sandbox-chromium image here. Add a sandbox in the app once, or pass IMAGE=');
const id = 'e2e' + Math.random().toString(16).slice(2, 7);
const name = 'surfers-sbx-' + id;
// No surfers.sandbox label, so the app you're running doesn't list it. The stand-in CLI below adds the labels for the test's server.
sh(realDocker, ['run', '-d', '--name', name, '--shm-size', '1g', '-e', 'VNC_PASSWORD=e2epass', '-p', '127.0.0.1::6080', '-p', '127.0.0.1::9223', image]);
const bin = path.join(root, 'docker');
fs.writeFileSync(
  bin,
  `#!/bin/sh
# The test's server runs with its own HOME; Docker's settings (which engine to talk to) live in yours.
export DOCKER_CONFIG="\${DOCKER_CONFIG:-${path.join(os.homedir(), '.docker')}}"
D="${realDocker}"
case "$1" in
  ps) echo "{\\"Names\\":\\"${name}\\",\\"State\\":\\"$("$D" inspect -f '{{.State.Status}}' ${name})\\",\\"Labels\\":\\"surfers.sandbox=1,surfers.sandbox.id=${id},surfers.sandbox.name=Linux e2e,surfers.sandbox.image=chromium\\"}"; exit 0 ;;
  inspect) case "$*" in *surfers.sandbox.vnc*) echo "$("$D" inspect ${name} --format '{{json .NetworkSettings.Ports}}')|e2epass"; exit 0 ;; esac ;;
esac
exec "$D" "$@"
`,
  { mode: 0o755 },
);
const inBox = (cmd) => sh(realDocker, ['exec', name, 'sh', '-c', cmd]);

const port = testPort(5800, 400);
const token = 'screen';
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
let page;
const browser = await chromium.launch(process.env.BROWSER === 'chrome' ? { channel: 'chrome' } : {});
try {
  const project = await call('POST', '/api/projects', { name: 'Shop site' });
  await call('PATCH', `/api/projects/${project.id}`, { computer: 'local:' + id });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  await page.goto(`http://127.0.0.1:${port}/?t=${token}`);
  await page.getByText('Shop site').first().click();
  await page.locator('.head-pill').click();
  await page.locator('[data-ps-more="computer"]').click();
  const connected = () => page.frameLocator('.cm-frame').locator('html.noVNC_connected').waitFor({ timeout: 30_000 });
  await connected();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(shots, '1-live.png') });

  // An app on this Mac's localhost: closed to the sandbox, open with the switch, closed again. The screen stays live.
  const app = http.createServer((q, r) => r.end('hello from the mac'));
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const reach = () => new Promise((r) => execFile(realDocker, ['exec', '-u', 'agent', name, 'python3', '-c', `import urllib.request as u; print(u.urlopen("http://host.docker.internal:${app.address().port}", timeout=4).read().decode())`], (e, out) => r(e ? 'closed' : out.trim())));
  assert.equal(await reach(), 'closed');
  await call('PATCH', `/api/computers/${id}`, { localhostBridge: true });
  assert.equal(await reach(), 'hello from the mac');
  assert.equal((await call('PATCH', `/api/computers/${id}`, { localhostBridge: false })).networkError, undefined);
  assert.equal(await reach(), 'closed');
  app.close();
  assert.equal(await page.locator('[data-screen-state]').count(), 0);

  // The display dies and can't come back: Xvfb won't run (in this test container only).
  inBox('chmod -x /usr/bin/Xvfb; pkill -x Xvfb');
  const t0 = Date.now();
  const stopped = page.locator('[data-screen-state="stopped"]');
  await stopped.waitFor({ timeout: 30_000 });
  console.log(`stopped retrying after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  assert.match(await stopped.innerText(), /The sandbox screen stopped\./);
  // No frame left to flash.
  assert.equal(await page.locator('.cm-frame').count(), 0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shots, '2-stopped.png') });

  // Restart screen can't help while Xvfb won't run.
  await page.getByRole('button', { name: 'Restart screen' }).click();
  await page.locator('[data-screen-state="healing"]').waitFor({ timeout: 2000 }).then(
    () => page.screenshot({ path: path.join(shots, '3-starting.png') }),
    () => undefined,
  );
  const failedState = page.locator('[data-screen-state="failed"]');
  await failedState.waitFor({ timeout: 30_000 });
  assert.match(await failedState.innerText(), /Restarting it didn't help\./);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shots, '4-failed.png') });

  // Fixed, then Restart sandbox, which asks first.
  inBox('chmod +x /usr/bin/Xvfb');
  await page.getByRole('button', { name: 'Restart sandbox' }).click();
  await page.getByText('The pages open in its Chromium will close.').waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shots, '5-confirm-restart.png') });
  await page.getByRole('button', { name: 'Restart', exact: true }).click();
  await connected();
  assert.match(inBox("ps -eo comm | grep -x Xvfb || true"), /Xvfb/);
  // Docker forgot what it may reach when it stopped: set again.
  assert.equal(inBox('python3 -c "import socket; s = socket.socket(); s.settimeout(3); print(s.connect_ex((\'host.docker.internal\', 9)))"'), '101');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(shots, '6-back.png') });

  // A display that dies but can come back heals on reconnect, without the stopped state.
  inBox('pkill -x Xvfb');
  await page.waitForTimeout(1000);
  await connected();
  assert.equal(await page.locator('[data-screen-state]').count(), 0);
  console.log('sandbox screen e2e: ok');
} catch (e) {
  failed = true;
  console.error(e);
  await page?.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => undefined);
  console.error(sh(bin, ['ps']), sh(realDocker, ['logs', '--tail', '5', name]));
} finally {
  await browser.close();
  child.kill();
  await new Promise((r) => child.once('exit', r));
  // Only the container this test made.
  try { sh(realDocker, ['rm', '-f', name]); } catch { /* already gone */ }
  fs.rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
