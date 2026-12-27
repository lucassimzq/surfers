// Settings (owner's pick 2026-12-26, "A · Plain pages"), on the fake engine:
//   - nine pages; on each, light and dark, every row's words start 14px in and its last control ends 12px from the
//     card's right edge, centred in the row, and no page's words are cut off;
//   - links from elsewhere open the right page, the older names too (⌘K finds a single setting);
//   - AI: Check for updates finds a version that came out since the last check, for one AI and for all; Update puts it
//     in; a check nobody answers says so with Try again. Saved choices are only read, never changed, by looking around.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Screenshots go to $SHOTS.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-settings-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const base = testPort(9100, 80);
const SAVED = { toolUpdates: false, appUpdates: 'download', prAutofix: false, keepAwake: true, notify: { ready: false }, autoStartDocker: false };

async function scene(n, name, env, run) {
  const port = base + n;
  const data = path.join(root, name);
  const e = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: data, SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', SURFERS_FAKE_UPDATE_MS: '700', SURFERS_IMAGES: '1', SURFERS_FAKE_APP_UPDATE: '1', SURFERS_APP_VERSION: '0.3.1', ...env };
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify({ projects: [], tasks: [], messages: [], prs: [], notes: [], settings: SAVED }));
  const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env: e, stdio: ['pipe', 'pipe', 'inherit'] });
  const context = await browser.newContext({ viewport: { width: 1180, height: 800 }, deviceScaleFactor: 2, colorScheme: 'light' });
  try {
    await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
    const api = async (method, p, body) => {
      const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
      assert.ok(r.ok, `${method} ${p}: ${await r.clone().text()}`);
      return r.json().catch(() => ({}));
    };
    const p = await api('POST', '/api/projects', { name: 'Trip planner' });
    await api('POST', '/api/accounts/claude/via', { via: 'claude-code' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (x) => !/ResizeObserver loop/.test(x.message) && errors.push(x.message));
    await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
    await page.locator('.side').waitFor();
    const nav = page.getByRole('navigation', { name: 'Settings sections' });
    const go = async (label) => {
      if (!(await page.locator('.setwin').count())) await page.keyboard.press('Meta+,');
      await nav.getByRole('button', { name: label, exact: true }).click();
      await calm(page);
    };
    await run({ page, api, go, nav, crew: p });
    assert.deepEqual(errors, [], 'no errors in the page');
  } finally {
    await context.close();
    server.kill();
  }
  console.log(`ok  ${name}`);
}

/** Every row on the page: where its words start, where its last control ends, and how far that is from the middle. */
const measure = (page) => page.evaluate(() => {
  const out = [];
  for (const g of document.querySelectorAll('.set-body .group')) {
    const G = g.getBoundingClientRect();
    for (const r of g.querySelectorAll('.grow')) {
      const R = r.getBoundingClientRect();
      const kids = [...r.children].filter((c) => c.getBoundingClientRect().width);
      if (!kids.length) continue;
      const first = kids[0].getBoundingClientRect(), end = kids[kids.length - 1], last = end.getBoundingClientRect();
      // Words alone (Add a sandbox) have no control to measure.
      const bodyOnly = kids.length === 1 || end.classList.contains('frow-name') || (r.tagName === 'BUTTON' && end.tagName === 'SPAN' && !end.className);
      out.push({ what: r.innerText.replace(/\s+/g, ' ').slice(0, 40), left: first.left - G.left, right: bodyOnly ? 12 : G.right - last.right, off: (last.top + last.bottom) / 2 - (R.top + R.bottom) / 2, cut: r.scrollWidth - r.clientWidth });
    }
  }
  const d = document.querySelector('.set-detail');
  return { rows: out, wide: d.scrollWidth - d.clientWidth, words: d.innerText.trim().split(/\s+/).length };
});

const PAGES = ['General', 'Account', 'AI', 'Usage', 'Git', 'Apps', 'Computers', 'Routines', 'Storage'];
const scenes = [
  scene(0, 'pages', { SURFERS_FAKE_UPDATES: 'many' }, async ({ page, api, go, crew }) => {
    await api('POST', '/api/routines', { projectId: crew.id, name: 'Morning news', prompt: 'Sum up the news', schedule: { kind: 'daily', hour: 9, minute: 0 } });
    await api('POST', '/api/mcp', { name: 'Notes', kind: 'local', commandLine: 'node -e 0' });
    // A signed-in account with everything on it, which needs a relay to have for real.
    const login = (method) => ({ method, email: 'sam@example.com' });
    const relay = { signedIn: true, connected: true, reachable: true, offers: ['email', 'google', 'apple'], account: { id: 'a', email: 'sam@example.com', name: 'Sam Lee', logins: [login('email'), login('google')] }, devices: [{ id: 'm', name: 'Sam’s MacBook', kind: 'mac', me: true, online: true, lastSeenAt: null }, { id: 'p', name: 'Sam’s iPhone', kind: 'iphone', me: false, online: true, lastSeenAt: null, push: true }] };
    await page.route('**/api/relay*', (r) => (new URL(r.request().url()).pathname === '/api/relay' && r.request().method() === 'GET' ? r.fulfill({ json: relay }) : r.fallback()));
    await page.reload();
    await page.locator('.side').waitFor();
    const before = (await api('GET', '/api/state')).settings;
    const wrong = [];
    for (const label of PAGES) {
      await go(label);
      await page.waitForTimeout(150); // lists that load on their own (task copies, sandboxes) are in
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await calm(page);
        const m = await measure(page);
        if (scheme === 'light') console.log(`    ${label}: ${m.rows.length} rows, ${m.words} words`);
        if (m.wide > 0) wrong.push(`${label} scrolls sideways`);
        for (const r of m.rows) if (Math.abs(r.left - 14) > 0.5 || Math.abs(r.right - 12) > 0.5 || Math.abs(r.off) > 0.5 || r.cut > 0) wrong.push(`${label} (${scheme}): ${JSON.stringify(r)}`);
        await page.locator('.setwin').screenshot({ path: path.join(shots, `${label}-${scheme}.png`) });
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }
    assert.deepEqual(wrong, [], 'every row lines up');
    // The small i opens beside its row and closes with Escape, leaving Settings open.
    await go('General');
    await page.getByRole('button', { name: 'About Theme' }).click();
    await page.getByRole('note').getByText('always follow your system').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('note').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.setwin').count(), 1);
    // The picked part of a small switch slides to the one you pick. The words stay where they are, it stays inside its
    // track, and once it is there nothing of the slide is left; with Reduce motion it is simply there.
    const theme = page.getByRole('radiogroup', { name: 'Theme' });
    const pick = async (name) => {
      await theme.evaluate((el) => {
        const seen = (window.slid = []);
        const t0 = performance.now();
        const look = () => {
          const c = getComputedStyle(el, '::before');
          seen.push({ on: el.classList.contains('sliding'), l: parseFloat(c.left), r: parseFloat(c.left) + parseFloat(c.width), wide: el.clientWidth, words: [...el.children].map((b) => b.getBoundingClientRect().left) });
          if (performance.now() - t0 < 700) requestAnimationFrame(look);
        };
        look();
      });
      await theme.getByRole('radio', { name }).click();
      await page.waitForTimeout(800);
      return page.evaluate(() => window.slid);
    };
    const way = (await pick('Dark')).filter((f) => f.on);
    assert.ok(way.length > 2 && new Set(way.map((f) => Math.round(f.l))).size > 2, 'it slides: ' + JSON.stringify(way.slice(0, 3)));
    for (const f of way) {
      assert.ok(f.l >= 1.5 && f.r <= f.wide - 1.5, 'inside its track: ' + JSON.stringify(f));
      assert.deepEqual(f.words, way[0].words, 'the words stay');
    }
    const rest = () => theme.evaluate((el) => ({ sliding: el.classList.contains('sliding'), style: el.getAttribute('style') || '', bare: [...el.children].map((b) => getComputedStyle(b).backgroundColor === 'rgba(0, 0, 0, 0)') }));
    assert.deepEqual(await rest(), { sliding: false, style: '', bare: [true, true, false] }, 'at rest only the picked button is filled');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal((await pick('System')).filter((f) => f.on).length, 0, 'with Reduce motion it just changes');
    assert.deepEqual(await rest(), { sliding: false, style: '', bare: [false, true, true] });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    // Pressing an i inside a switch's row doesn't flip it.
    const awake = page.getByRole('checkbox', { name: /^Keep this/ });
    await page.getByRole('button', { name: /^About Keep this/ }).click();
    assert.equal(await awake.isChecked(), true);
    await page.keyboard.press('Escape');
    assert.deepEqual((await api('GET', '/api/state')).settings, before, 'looking around changes nothing saved');
    assert.equal(await page.getByRole('combobox', { name: 'Install updates' }).inputValue(), 'download');
    await go('Git');
    assert.equal(await page.getByRole('checkbox', { name: 'Fix failing checks automatically' }).isChecked(), false);
    await page.keyboard.press('Escape');
    await page.locator('.setwin').waitFor({ state: 'detached' });
    // ⌘K finds a setting by its own name and opens its page.
    for (const [words, title] of [['task copies', 'Storage'], ['devices', 'Account'], ['surfers version', 'General'], ['fix failing', 'Git'], ['orbstack', 'Computers']]) {
      await page.keyboard.press('Meta+k');
      await page.keyboard.type(words);
      await page.waitForTimeout(150);
      await page.keyboard.press('Enter');
      await page.locator('.setwin').waitFor();
      assert.equal(await page.locator('.setwin .set-h').first().innerText(), title, words);
      await calm(page);
      await page.keyboard.press('Escape');
      await page.locator('.setwin').waitFor({ state: 'detached' });
    }
  }),
  scene(1, 'check', { SURFERS_FAKE_UPDATES: 'later' }, async ({ page, go, nav }) => {
    await page.waitForTimeout(1200); // the check at the start, which finds nothing new
    await go('AI');
    const v = page.locator('[data-tool="claude"]');
    await page.locator('[data-tool="claude"][data-tool-state="ok"]').waitFor();
    assert.match(await v.innerText(), /2\.1\.353\s+Up to date/);
    const x = async () => Math.round((await v.boundingBox()).x + (await v.boundingBox()).width);
    const at = await x();
    await page.getByRole('button', { name: 'Check Claude for updates' }).click();
    await page.locator('[data-tool="claude"][data-tool-state="checking"]').waitFor();
    assert.equal(await x(), at, 'the version keeps its place');
    await page.locator('[data-tool="claude"][data-tool-state="available"]').waitFor();
    assert.match(await v.innerText(), /2\.1\.353\s+2\.1\.354 available/);
    assert.equal(await x(), at, 'the version keeps its place');
    assert.match(await nav.innerText(), /AI\s*1/);
    await page.locator('.setwin').screenshot({ path: path.join(shots, 'AI-available.png') });
    await page.locator('[data-agent-row="claude"]').getByRole('button', { name: 'Update', exact: true }).click();
    await page.locator('[data-tool="claude"][data-tool-state="updating"]').waitFor();
    await page.locator('[data-tool="claude"][data-tool-state="ok"]').waitFor();
    assert.match(await v.innerText(), /2\.1\.354\s+Up to date/);
    await page.locator('[data-check-updates]').click();
    await page.locator('.set-when', { hasText: 'Checking…' }).waitFor();
    await page.locator('.set-when', { hasText: 'Checked just now' }).waitFor();
  }),
  scene(2, 'offline', { SURFERS_FAKE_UPDATES: 'offline' }, async ({ page, go }) => {
    await go('AI');
    const v = page.locator('[data-tool="claude"][data-tool-state="failed"]');
    await v.waitFor();
    assert.match(await v.innerText(), /Couldn’t check/);
    await page.getByRole('button', { name: 'About Claude’s version' }).click();
    await page.getByRole('note').getByText('Couldn’t reach its maker').waitFor();
    await page.locator('.setwin').screenshot({ path: path.join(shots, 'AI-failed.png') });
    await page.keyboard.press('Escape');
    await page.locator('[data-agent-row="claude"]').getByRole('button', { name: 'Try again' }).click();
    await page.locator('[data-tool="claude"][data-tool-state="checking"]').waitFor();
    await v.waitFor();
  }),
];
let bad = 0;
for (const r of await Promise.allSettled(scenes)) if (r.status === 'rejected') (bad++, console.error(r.reason));
await browser.close();
console.log(bad ? `${bad} scene(s) failed` : `All good. Screenshots: ${shots}`);
process.exit(bad ? 1 : 0);
