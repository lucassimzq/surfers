// PDFs agents make, shown as artifacts on the fake engine: a lead (a bot with no folders) and a task each make a
// three-page PDF and show it. The Mac draws the pages itself (pdf.js), so this checks the pages really draw, the
// card shows the first page, zoom (buttons, fit, ⌘-scroll) and the page count work, Download and Open in Preview are
// there, and every icon in the PDF pill sits exactly in the middle of its button. Screenshots in $SHOTS.
// Run: npm run build && node test/pdf-artifact-e2e.mjs   (or make pdf-artifact-e2e; BROWSER=chrome for Chrome)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-pdf-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'repo'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = testPort(7800, 400);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); if (!r.ok) throw new Error(j.error); return j;
};
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 150)); } };
const kind = process.env.BROWSER === 'chrome' ? 'chromium' : 'webkit';
const browser = await pw[kind].launch(kind === 'chromium' ? { channel: 'chrome' } : {});
let failed = false;
try {
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: scheme, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const errors = [];
    // WebKit reports a ResizeObserver loop when any artifact's split panel slides in (an HTML one too); it's harmless.
    page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
    const name = 'Docs ' + scheme;
    await api('POST', '/api/projects', { name, kind: 'bot', job: 'Writes reports' });
    await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
    await page.getByRole('button', { name: new RegExp('^' + name) }).first().click();
    const box = page.getByRole('textbox', { name: 'Message ' + name });
    await box.fill('make a PDF called "Q3 report"'); await box.press('Enter');

    // The lead's PDF opens from its card (never by itself), beside the chat after Dock to right, and its first page really
    // draws (not a blank frame or a download).
    await page.locator('.artifact-card', { hasText: 'Q3 report' }).first().click({ timeout: 15000 });
    const win = page.locator('.aw[aria-label="Q3 report"]');
    await win.waitFor({ timeout: 15000 });
    await win.getByRole('button', { name: 'Dock to right' }).click();
    await page.locator('.aw.aw-split[aria-label="Q3 report"]').waitFor();
    const first = win.locator('.pdf-pg[data-page="1"] canvas');
    await first.waitFor({ timeout: 15000 });
    const inked = await first.evaluate((c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, Math.floor(c.height / 3)).data;
      let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 200 || d[i + 1] < 200 || d[i + 2] < 200) n++;
      return n;
    });
    assert.ok(inked > 1000, `page 1 drew ink: ${inked} dark pixels`);
    assert.equal(await win.locator('.pdf-pg').count(), 3, 'three pages');
    assert.equal(await win.locator('.pdf-page').innerText(), '1 / 3');
    await win.locator('.aw-name span', { hasText: 'PDF' }).waitFor();

    // The card in the chat shows the first page.
    await page.locator('.art-thumb.art-pdf img').first().waitFor({ timeout: 15000 });

    // Every icon in the pill sits exactly in the middle of its button.
    // Measured in one go once the panel has finished sliding in, so a moving panel can't skew one box against the other.
    await page.waitForTimeout(600);
    const offs = await win.locator('.pdf-bar .pdf-b').evaluateAll((bs) => bs.map((b) => {
      const bb = b.getBoundingClientRect(); const ib = b.querySelector('svg').getBoundingClientRect();
      return { name: b.getAttribute('aria-label'), dx: (ib.x + ib.width / 2) - (bb.x + bb.width / 2), dy: (ib.y + ib.height / 2) - (bb.y + bb.height / 2) };
    }));
    assert.equal(offs.length, 4);
    for (const o of offs) assert.ok(Math.abs(o.dx) < 0.001 && Math.abs(o.dy) < 0.001, `${o.name} icon off by ${o.dx}, ${o.dy}`);
    // The pill sits centred in the panel.
    const wb = await win.locator('.pdf').boundingBox(); const pb = await win.locator('.pdf-bar').boundingBox();
    assert.ok(Math.abs((pb.x + pb.width / 2) - (wb.x + wb.width / 2)) < 0.51, 'pill centred');
    await page.screenshot({ path: path.join(shots, `pdf-split-${scheme}.png`) });

    // Zoom: + goes up a step from fit, fit to width comes back, ⌘-scroll zooms around the pointer.
    const pct = () => win.locator('.pdf-zoom').innerText();
    const fit = await pct();
    await win.getByRole('button', { name: 'Zoom in' }).click();
    await until(async () => (await pct()) !== fit);
    const w1 = (await win.locator('.pdf-pg[data-page="1"]').boundingBox()).width;
    await win.getByRole('button', { name: 'Zoom in' }).click();
    await until(async () => (await win.locator('.pdf-pg[data-page="1"]').boundingBox()).width > w1 + 10);
    await win.getByRole('button', { name: /Fit to width/ }).click();
    await until(async () => (await pct()) === fit);
    const sb = await win.locator('.pdf-scroll').boundingBox();
    await page.mouse.move(sb.x + sb.width / 2, sb.y + 200);
    await page.keyboard.down(kind === 'webkit' ? 'Meta' : 'Control');
    await page.mouse.wheel(0, -120);
    await page.keyboard.up(kind === 'webkit' ? 'Meta' : 'Control');
    await until(async () => parseInt(await pct()) > parseInt(fit));
    await win.getByRole('button', { name: /Fit to width/ }).click();

    // Scrolling down moves the page count.
    await win.locator('.pdf-scroll').evaluate((el) => (el.scrollTop = el.scrollHeight));
    await until(async () => (await win.locator('.pdf-page').innerText()) === '3 / 3');

    // Download is the file itself; Open in Preview is a button.
    const dl = win.getByRole('link', { name: 'Download' });
    assert.equal(await dl.getAttribute('download'), 'q3-report.pdf');
    const bytes = await page.evaluate(async (u) => new Uint8Array(await (await fetch(u)).arrayBuffer()).slice(0, 5).join(','), await dl.getAttribute('href'));
    assert.equal(bytes, [...Buffer.from('%PDF-')].join(','));
    await win.getByRole('button', { name: /Open in (Preview|another app)/ }).waitFor();

    // Full screen and picture in picture draw it too.
    await win.getByRole('button', { name: 'Full screen' }).click();
    await page.locator('.aw.aw-full .pdf-pg canvas').first().waitFor();
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(shots, `pdf-full-${scheme}.png`) });
    await page.getByRole('button', { name: 'Picture in picture' }).click();
    await page.locator('.aw.aw-pip .pdf-pg canvas').first().waitFor();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shots, `pdf-pip-${scheme}.png`) });
    await page.getByRole('button', { name: 'Close' }).last().click();
    await page.locator('.art-thumb.art-pdf img').first().screenshot({ path: path.join(shots, `pdf-card-${scheme}.png`) });
    assert.deepEqual(errors, [], 'no page errors');
    await ctx.close();
  }

  // A task makes a PDF in its scratch folder and shows it: the card lands in its chat with the PDF kept.
  const p = await api('POST', '/api/projects', { name: 'Repo', folders: [dir] });
  await api('POST', `/api/projects/${p.id}/messages`, { text: 'start a task to make a PDF called "Invoice"' });
  const card = await until(async () => (await api('GET', '/api/state')).messages.find((m) => m.role === 'artifact' && m.taskId && m.text === 'Invoice'), 30000);
  assert.equal(card.attachments[0].name, 'invoice.pdf');
  const r = await fetch(`http://127.0.0.1:${port}/api/projects/${p.id}/files/${card.attachments[0].id}/invoice.pdf?t=e2e`);
  assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  console.log('pdf-artifact-e2e: ok, shots in ' + shots);
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  server.kill();
  process.exit(failed ? 1 : 0);
}
