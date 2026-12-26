// The app with a real Docker sandbox: install it, watch and control its screen, and let agents use it.
// Needs Docker.
// Run: npm run build && node test/computers-e2e.mjs   (screenshots go to $SHOTS or ./sandbox-shots)
// On networks that need a mirror or proxy, point SURFERS_SANDBOX_CONTEXT at a folder with your own Dockerfile.
import './stand-in-apps.mjs';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import './test-port.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-sandbox-'));
const shots = process.env.SHOTS || path.resolve('sandbox-shots');
fs.mkdirSync(shots, { recursive: true });

function app(name, port, extra = {}) {
  const home = path.join(root, name);
  fs.mkdirSync(home, { recursive: true });
  const child = spawn('node', ['dist/server/main.js'], {
    env: { ...process.env, HOME: home, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(home, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: name, SURFERS_FILE_SECRETS: '1', ...extra },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const ready = new Promise((r) => child.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  const call = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'x-surfers-token': name, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw new Error(`${p}: ${j.error}`);
    return j;
  };
  return { child, ready, call, port, home };
}

const until = async (fn, ms = 600_000, every = 1000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error('Timed out');
    await new Promise((r) => setTimeout(r, every));
  }
};

/** A real one-page PDF, so the sandbox's viewer has something to open. */
function pdf(lines) {
  const text = lines.map((l, i) => `BT /F1 ${i ? 14 : 24} Tf 72 ${720 - i * 34} Td (${l.replace(/[()\\]/g, '')}) Tj ET`).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offs = objs.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// A small website the sandbox can reach on Docker's bridge (the host is the gateway).
const gateway = execFileSync('docker', ['network', 'inspect', 'bridge', '--format', '{{(index .IPAM.Config 0).Gateway}}']).toString().trim();
const invoice = pdf(['Invoice', 'October 2026', 'Example Hosting Ltd', 'Total: $1,240.00']);
const site = http.createServer((req, res) => {
  if (req.url === '/lead.html') return res.end('<title>Opened by the lead</title><h1>The chat opened this in the sandbox</h1>');
  if (req.url === '/typed.html') return res.end('<title>Typed by hand</title><h1>You typed this address in the app</h1>');
  if (req.url === '/invoice-2026-10.pdf') {
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="invoice-2026-10.pdf"', 'Content-Length': invoice.length });
    return res.end(invoice);
  }
  res.writeHead(404).end();
});
await new Promise((r) => site.listen(0, '0.0.0.0', r));
const siteUrl = `http://${gateway}:${site.address().port}`;
const windowName = (id) => execFileSync('docker', ['exec', '-u', 'agent', '-e', 'DISPLAY=:1', 'surfers-sbx-' + id, 'sh', '-c', 'xdotool getactivewindow getwindowname 2>/dev/null || true']).toString().trim();
const allWindows = (id) => execFileSync('docker', ['exec', '-u', 'agent', '-e', 'DISPLAY=:1', 'surfers-sbx-' + id, 'sh', '-c', 'xdotool search --onlyvisible --name . getwindowname %@ 2>/dev/null || true']).toString();

const home = app('home-pc', 4610);
await home.ready;
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
let sandboxId = '';
try {
  // Home PC: install a sandbox and wait until it runs. The first build can take minutes.
  const { id } = await home.call('POST', '/api/computers', { name: 'Linux 1', image: 'chromium' });
  sandboxId = id;
  const sb = await until(async () => {
    const v = await home.call('GET', '/api/computers');
    const s = v.local.find((x) => x.id === id);
    if (s?.state === 'failed') throw Object.assign(new Error('Install failed: ' + s.step), { fatal: true });
    return s?.state === 'running' && s;
  }, 900_000, 2000).catch((e) => {
    throw e;
  });
  console.log('Sandbox running:', sb.name);

  for (const scheme of ['light', 'dark']) {
    const sfx = scheme === 'dark' ? '-dark' : '';
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    page.setDefaultTimeout(20_000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // The pane shows the sandbox through the local proxy, with the download.
    const hp = await ctx.newPage();
    await hp.goto('http://127.0.0.1:4610/?t=home-pc');
    if (scheme === 'light') {
      await hp.getByRole('button', { name: /Add your first crew member|New crew member/ }).first().click();
      await hp.getByLabel('Name').fill('Home');
      await hp.getByRole('button', { name: 'Add to crew' }).click();
    }
    await hp.getByRole('heading', { name: 'Home', level: 1 }).waitFor();
    await hp.evaluate(() => localStorage.removeItem('ao-computer-for'));
    await hp.keyboard.press('Meta+,'); // Settings ("This Mac" in the sidebar is a label now, and the gear may offer a Claude Code update first)
    await hp.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Computers' }).click();
    await hp.locator('[data-computers]').waitFor();
    await hp.screenshot({ path: path.join(shots, 'real-settings-home' + sfx + '.png') });
    await hp.keyboard.press('Escape');
    // The sandbox is the side panel's Computer tab; the name pill opens the panel.
    if (!(await hp.locator('.panel.open').count())) await hp.locator('.head-pill').click();
    await hp.locator('[data-computer-button]').click();
    if (scheme === 'light') {
      await hp.getByText('Pick the sandbox this crew member uses').waitFor();
      await hp.screenshot({ path: path.join(shots, 'no-sandbox-picked.png') });
    }
    await hp.locator('[data-computer-picker]').first().click();
    await hp.getByRole('menuitemradio', { name: /Linux 1/ }).waitFor();
    await hp.screenshot({ path: path.join(shots, 'real-picker' + sfx + '.png') });
    await hp.getByRole('menuitemradio', { name: /Linux 1/ }).click();
    const canvas = hp.frameLocator('iframe.cm-frame').locator('canvas').first();
    await canvas.waitFor({ timeout: 30_000 });
    await hp.waitForTimeout(2000);
    // The screen loads from the frames' own address (server/frame-server.ts), and only with a real ticket.
    const src = await hp.locator('iframe.cm-frame').getAttribute('src');
    assert.match(src, /^http:\/\/127\.0\.0\.1:\d+\/sbx\//);
    assert.notEqual(new URL(src).port, '4610');
    assert.equal((await fetch(new URL('/sbx/not-a-real-ticket/vnc.html', src))).status, 403);
    const homeProject = (await home.call('GET', '/api/state')).projects.find((p) => p.name === 'Home');
    assert.equal(homeProject.computer, 'local:' + id, 'the pick is saved on the project, for its agents');

    if (scheme === 'light') {
      // 1. You control the sandbox from the app: click into the screen, then type an address into its Chromium.
      const box = await canvas.boundingBox();
      await hp.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
      await hp.keyboard.press('Control+l');
      await hp.waitForTimeout(300);
      await hp.keyboard.type(siteUrl + '/typed.html', { delay: 20 });
      await hp.keyboard.press('Enter');
      await until(async () => windowName(id).includes('Typed by hand'), 20_000, 500);
      await hp.waitForTimeout(800);
      await hp.screenshot({ path: path.join(shots, 'test1-you-control.png') });
      console.log('1. Typed in the app, Chromium in the sandbox shows:', windowName(id));

      // 1b. Asking the chat to go somewhere "in Linux 1" opens it on the sandbox, not in the shared browser.
      await home.call('POST', `/api/projects/${homeProject.id}/messages`, { text: `Hey can you go to ${siteUrl}/lead.html in Linux 1` });
      await until(async () => windowName(id).includes('Opened by the lead'), 30_000, 500);
      // The reply lands after the open_url screenshot, a moment after the page shows.
      const reply = await until(async () => (await home.call('GET', '/api/state')).messages.filter((m) => m.projectId === homeProject.id && m.role === 'assistant').at(-1), 15_000, 300);
      assert.match(reply.text, /on the sandbox/);
      console.log('1b. The chat opened a page on the sandbox:', windowName(id));

      // Install shows progress straight away: the row and a moving bar appear as you press Install.
      await hp.keyboard.press('Meta+,'); // Settings ("This Mac" in the sidebar is a label now, and the gear may offer a Claude Code update first)
      await hp.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Computers' }).click();
      await hp.locator('[data-add-computer]').click();
      await hp.getByRole('button', { name: 'Install' }).click();
      const row2 = hp.locator('[data-computer="Linux 2"]');
      await row2.waitFor({ timeout: 300 });
      if ((await row2.getAttribute('data-state')) === 'installing') await row2.locator('.cm-bar').waitFor({ timeout: 300 });
      await hp.screenshot({ path: path.join(shots, 'install-started.png') });
      await until(async () => (await row2.getAttribute('data-state')) === 'running', 120_000, 500);
      await row2.getByRole('button', { name: 'Remove Linux 2' }).click();
      await hp.getByRole('alertdialog', { name: 'Remove Linux 2?' }).getByRole('button', { name: 'Remove' }).click();
      await row2.waitFor({ state: 'detached', timeout: 30_000 });
      await hp.keyboard.press('Escape');

      // 2 + 3. An agent task uses the computer_ tools: opens a link that downloads a PDF, opens it in the
      // sandbox's PDF viewer, takes a screenshot and copies the file into its working folder.
      await home.call('POST', `/api/projects/${homeProject.id}/messages`, { text: `Make a task: sandbox, download ${siteUrl}/invoice-2026-10.pdf and open it` });
      const task = await until(async () => {
        const st = await home.call('GET', '/api/state');
        const t = st.tasks.find((x) => x.projectId === homeProject.id);
        return t && t.status === 'ready' && t;
      }, 60_000, 500);
      console.log('2. Agent steps:', task.steps.filter((x) => /sandbox/.test(x)));
      assert.ok(task.steps.some((x) => /Opened .* on the sandbox/.test(x)), 'the task used the sandbox tools');
      const copied = path.join(task.dir, 'downloads', 'invoice-2026-10.pdf');
      assert.ok(fs.readFileSync(copied).equals(invoice), 'the agent copied the exact PDF into its working folder');
      await until(async () => /invoice-2026-10\.pdf/.test(allWindows(id)), 15_000, 500);
      console.log('3. Windows on the sandbox:', allWindows(id).trim().split('\n'));

      // The page no longer lists Downloads; the agent's own file tools are how files come back.
      await hp.waitForTimeout(1500);
      await hp.screenshot({ path: path.join(shots, 'test2-agent-opened-pdf.png') });

    }
    await hp.screenshot({ path: path.join(shots, 'real-local-screen' + sfx + '.png') });

    assert.deepEqual(errors, []);
    await ctx.close();
  }

  console.log('Sandbox e2e: all good. Screenshots in', shots);
} finally {
  await browser.close();
  if (sandboxId && !process.env.KEEP) execFileSync('docker', ['rm', '-f', 'surfers-sbx-' + sandboxId], { stdio: 'ignore' });
  home.child.kill();
  site.close();
}
