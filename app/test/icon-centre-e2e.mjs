// Every icon on the Mac sits exactly in the middle of its box, measured from pixels (test/icon-ink.mjs).
//
// Walks the main screens on the fake engine (a crew chat with a reply, the model menu with All plans and its refresh
// button, the + menu, the plan usage dock, the side panel's tabs, an open task, the artifact viewer, every Settings
// section, ⌘K) in light and dark. On each it finds every small icon SVG, icon-only button, badge or status mark with
// its own box, and icon in a short icon+text button, hides them, and takes the pixels that changed as their ink.
// The ink's middle must be within 0.5px of its box's middle both ways (icon+text rows: down only).
//
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome, at 2x like a Retina screen.
// REPORT=<file.json> writes every measurement; SHOTS=<dir> saves a 6x crop of every icon that is off (and with
// ALL=1 of every icon). STRICT=0 only prints.
// Run: npm run build && node test/icon-centre-e2e.mjs   (or make icon-centre-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { measure, off } from './icon-ink.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const STRICT = process.env.STRICT !== '0';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-icons-'));
const shots = process.env.SHOTS || '';
if (shots) fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');

const port = 7300 + Math.floor(Math.random() * 600);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const api = (method, p, body) => fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body && JSON.stringify(body) });
const get = (p) => api('GET', p).then((r) => r.json());
async function until(ok, ms) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 400));
  }
}

const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const results = [];
let failed = 0;
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { if (!/ResizeObserver loop/.test(String(e))) console.log('page error:', e.message); });
  assert.ok((await api('POST', '/api/projects', { name: 'KL', folders: [dir] })).ok);
  assert.ok((await api('POST', '/api/projects', { name: 'Art', folders: [dir] })).ok);
  // Crew in a group leave the sidebar, so the group gets a member of its own.
  const gus = await (await api('POST', '/api/projects', { name: 'Gus', folders: [dir] })).json();
  const group = await (await api('POST', '/api/groups', { name: 'Launch', members: [gus.id] })).json();
  assert.ok(group.id, 'made the group');
  assert.ok((await api('POST', '/api/accounts/claude/via', { via: 'claude-code' })).ok);
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.bringToFront();
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.waitFor();
  // A lead reply with a task that ends Ready in KL, and an artifact in Art (the fake engine acts on a chat's first ask).
  await box.fill('Fix the login button'); await box.press('Enter');
  await until(async () => (await get('/api/state')).tasks?.some((t) => t.status === 'ready'), 40000);
  await page.getByRole('button', { name: /^Art\b/ }).first().click();
  const artBox = page.getByRole('textbox', { name: 'Message Art' });
  await artBox.fill('make an artifact called "Icon sheet" then explain it'); await artBox.press('Enter');
  await page.locator('.artifact-card').first().waitFor({ timeout: 40000 });
  await until(async () => !(await get('/api/state')).projects?.find((p) => p.name === 'Art')?.leadBusy, 40000);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  await box.waitFor();
  await page.waitForFunction(() => /(%|Back at)/.test(document.querySelector('[data-usage-dock]')?.textContent || ''), null, { timeout: 30000 });
  await page.waitForTimeout(800);

  const esc = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(250); };
  const closeArtifact = async () => {
    for (let i = 0; i < 3 && (await page.locator('.aw').count()); i++) await esc();
  };
  const screens = [
    ['chat', async () => { await closeArtifact(); }],
    ['model menu', async () => { await page.locator('.main .composer [data-composer-model]').click(); await page.locator('.model-pop').waitFor(); }],
    ['model menu, all AIs', async () => { await page.locator('.model-pop [data-models-all]').click(); await page.locator('.model-pop [data-model-ai="claude"]').waitFor(); }],
    ['+ menu', async () => { await esc(); await page.locator('.main .composer [data-plus]').click(); await page.locator('.plus-pop').waitFor(); }],
    ['usage dock', async () => { await esc(); await page.locator('[data-usage-dock]').click(); await page.locator('.usage-dock-pop').waitFor(); }],
    ['side panel', async () => {
      await esc();
      if (!(await page.locator('#side-panel.open').count())) await page.locator('.head-pill').first().click();
      await page.waitForTimeout(500);
    }],
    ['side panel, Setup', async () => {
      if ((await page.locator('.pn-setup-btn').getAttribute('aria-expanded')) !== 'true') await page.locator('.pn-setup-btn').click();
      await page.waitForTimeout(500);
    }],
    ['side panel, Memory', async () => {
      await page.locator('[data-ps-more="memory"]').click();
      await page.waitForTimeout(600);
    }],
    ['open task', async () => {
      await esc(); await esc();
      await page.locator('.wrow').first().click();
      await page.locator('.task-panel').waitFor();
      await page.waitForTimeout(600);
    }],
    ['task More menu', async () => {
      await page.locator('.task-panel .g-phead').getByRole('button', { name: 'More' }).click();
      await page.locator('.ctx-menu').waitFor();
    }],
    ['chat with an artifact', async () => {
      await esc(); await esc();
      await page.getByRole('button', { name: /^Art\b/ }).first().click();
      await closeArtifact();
      await page.locator('.artifact-card').first().waitFor();
      await page.waitForTimeout(400);
    }],
    ['artifact', async () => {
      await page.locator('.artifact-card').first().click();
      await page.locator('.aw').first().waitFor();
      await page.waitForTimeout(700);
    }],
    ['artifact, picture in picture', async () => {
      await page.locator('.aw').first().getByRole('button', { name: 'Picture in picture' }).click();
      await page.locator('.aw.aw-pip').waitFor();
      await page.waitForTimeout(600);
    }],
    ['group', async () => {
      await closeArtifact();
      // Groups live in Crews; the crews above all have a repo, so the window is in Projects until the rail is pressed.
      await page.locator('.rail-btn[data-space="crews"]').click();
      await page.getByRole('button', { name: /^Launch\b/ }).first().click();
      const gbox = page.getByRole('textbox', { name: /Message Launch/ });
      await gbox.fill('@Gus how is the login fix going?'); await gbox.press('Enter');
      await page.locator('.g-replies').first().waitFor({ timeout: 30000 });
      await page.waitForTimeout(1500);
    }],
    ['group thread', async () => {
      await page.locator('.g-replies').first().click();
      await page.locator('.g-thread-body').waitFor();
      await page.waitForTimeout(800);
    }],
    ['New menu', async () => {
      await esc();
      await closeArtifact();
      await page.locator('.side-bar').getByRole('button', { name: 'New', exact: true }).click();
      await page.waitForTimeout(400);
    }],
    ['New crew member', async () => {
      await page.getByRole('menuitem', { name: /crew member/i }).first().click();
      await page.waitForTimeout(600);
    }],
    ['palette', async () => {
      await esc(); await esc(); await closeArtifact(); await page.keyboard.press('Meta+k'); await page.locator('[role=dialog], .palette').first().waitFor(); await page.waitForTimeout(300); }],
    ...['General', 'AI', 'Usage', 'Apps', 'Routines', 'Account', 'Advanced'].map((s) => [`Settings, ${s}`, async () => {
      if (!(await page.locator('.setwin').count())) {
        await esc();
        await page.getByRole('button', { name: 'Settings', exact: true }).click();
      }
      await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: s, exact: true }).click();
      await page.waitForTimeout(500);
    }]),
  ];

  for (const [name, open] of screens) {
    try { await open(); } catch (e) { console.log(`✗ couldn't open ${name}: ${e.message.split('\n')[0]}`); failed++; continue; }
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(200);
      const shot = {};
      const rows = await measure(page, { shots: shot });
      const bad = rows.filter((r) => off(r));
      console.log(`${bad.length ? '✗' : '✓'} ${name} (${scheme}): ${rows.length} icons, ${bad.length} off`);
      for (const r of bad) console.log(`    ${r.kind} dx ${r.dx} dy ${r.dy}  ${r.what}`);
      failed += bad.length;
      for (const r of rows) results.push({ screen: name, scheme, ...r, off: off(r) });
      if (shots) {
        for (const r of process.env.ALL ? rows : bad) {
          const pad = 4, clip = { x: Math.max(0, r.box.x - pad), y: Math.max(0, r.box.y - pad), width: r.box.w + pad * 2, height: r.box.h + pad * 2 };
          const file = `${name}-${scheme}-${r.id}`.replace(/[^\w.-]+/g, '_') + '.png';
          await page.screenshot({ path: path.join(shots, file), clip, animations: 'disabled', caret: 'hide' }).catch(() => {});
          results[results.length - rows.length + rows.indexOf(r)].shot = file;
        }
      }
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }
} finally {
  await browser.close();
  server.kill();
  if (process.env.REPORT) fs.writeFileSync(process.env.REPORT, JSON.stringify(results, null, 1));
}
const total = results.length;
console.log(`\n${total} icons measured, ${results.filter((r) => r.off).length} more than 0.5px off centre${failed ? '' : ''}`);
if (STRICT && failed) process.exit(1);
