// The update card (owner's pick 2026-12-24), on the fake engine with made-up newer versions (SURFERS_FAKE_UPDATES):
//   - above your name: what's new, Later and Update; one click updates, it says so and goes away by itself;
//   - several at once with Surfers last, whose restart stays a click of its own; a failure and Try again; Later and Undo;
//   - an update a job waits on is the only yellow one: the job's chat says so too, and it carries on by itself after;
//   - with the sidebar closed a small button sits after the sidebar's own, 8px from it and on the top line, and the
//     header beside it moves over;
//   - by itself: the card only says so once; Settings, AI has the switch and each tool's version;
//   - Surfers: Restart now on the card and in Settings, with what you typed kept; the question first where a restart
//     stops work (SURFERS_FAKE_RESTART=stops, as on Windows); and an install that fails;
//   - Codex: tested before it's used, Go back in its menu, Try again after that, and the reason when it doesn't pass.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-updates-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const near = (a, b, what, by = 0.5) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} vs ${b}`);
const base = testPort(8900, 80);

/** One server with its own made-up updates, and a window on it. */
async function scene(n, name, env, { auto = false } = {}, run) {
  const port = base + n;
  const dir = path.join(root, name); fs.mkdirSync(dir);
  const e = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(dir, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', SURFERS_FAKE_UPDATE_MS: '700', ...env };
  // Set when an agent of the app runs this; the server would quit at once.
  delete e.SURFERS_PARENT_PIPE; delete e.AO_PARENT_PIPE;
  // Asking first has to be set before the first check, or it updates by itself.
  fs.mkdirSync(e.SURFERS_DATA_DIR);
  fs.writeFileSync(path.join(e.SURFERS_DATA_DIR, 'state.json'), JSON.stringify({ projects: [], tasks: [], messages: [], prs: [], notes: [], settings: { toolUpdates: auto } }));
  const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env: e, stdio: ['pipe', 'pipe', 'inherit'] });
  const context = await browser.newContext({ viewport: { width: 1180, height: 740 }, deviceScaleFactor: 2, colorScheme: 'light' });
  try {
    await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
    const api = async (method, p, body) => {
      const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
      assert.ok(r.ok, `${method} ${p}: ${await r.clone().text()}`);
      return r.json().catch(() => ({}));
    };
    const repo = path.join(dir, 'shop'); fs.mkdirSync(repo);
    const g = (...a) => execFileSync('git', a, { cwd: repo });
    g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
    const trip = await api('POST', '/api/projects', { name: 'Trip planner' });
    const shop = await api('POST', '/api/projects', { name: 'Web shop', folders: [repo] });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (x) => !/ResizeObserver loop/.test(x.message) && errors.push(x.message));
    await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
    const shoot = async (what) => {
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await calm(page);
        await page.screenshot({ path: path.join(shots, `${what}-${scheme}.png`) });
      }
      await page.emulateMedia({ colorScheme: 'light' });
    };
    const box = (sel) => page.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cy: r.top + r.height / 2 }; });
    await run({ page, api, trip, shop, shoot, box, card: page.locator('.up-card') });
    assert.deepEqual(errors, [], 'no errors in the page');
  } finally {
    await context.close();
    server.kill();
  }
  console.log(`ok  ${name}`);
}
const click = (page, name) => page.locator('.up-card').getByRole('button', { name, exact: true }).click();

const openGeneral = async (page) => {
  await page.locator('.side-foot [data-open-settings]').click();
  await page.getByRole('button', { name: 'General', exact: true }).click();
};
const openAi = async (page) => {
  await page.locator('.side-foot [data-open-settings]').click();
  await page.getByRole('button', { name: 'AI', exact: true }).click();
};

const scenes = [
  scene(0, 'one', { SURFERS_FAKE_UPDATES: 'one' }, {}, async ({ page, box, card, shoot }) => {
    await card.waitFor();
    assert.match(await card.innerText(), /Claude Code 2\.1\.354\s+Added Claude Opus 5\.6/);
    await calm(page);
    const c = await box('.up-card');
    near(c.l, 8, 'the card starts on the rows’ line');
    near((await box('.side')).r - c.r, 9, 'and ends 8px before the sidebar’s edge', 1.1);
    assert.equal(await page.locator('.up-card .need-mark').count(), 0, 'nothing yellow on a routine update');
    await shoot('one');
    // Later, and back with Undo.
    await click(page, 'Later');
    await card.waitFor({ state: 'detached' });
    await page.locator('.toast-undo').click();
    await card.waitFor();
    // The sidebar closed: the small button, the header beside it moved over.
    await page.locator('.side-toggle').click();
    const mini = page.locator('.up-mini');
    await mini.waitFor();
    await calm(page);
    const [b, t] = [await box('.up-mini'), await box('.side-toggle')];
    near(b.l - t.r, 8, 'the button sits 8px after the sidebar’s');
    near(b.cy, 26, 'on the top line');
    near(b.h, 28, 'and is one of the two control sizes');
    near(await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--up-w'))), b.w + 8, 'the header is moved over by its width', 1);
    await page.getByRole('button', { name: 'What’s new' }).click();
    await page.locator('.up-pop').waitFor();
    await shoot('closed');
    await page.keyboard.press('Escape');
    await page.locator('.up-pop').waitFor({ state: 'detached' });
    await mini.getByRole('button', { name: 'Update', exact: true }).click();
    await page.locator('.up-mini[data-update-button="done"]').waitFor();
    await mini.waitFor({ state: 'detached', timeout: 9000 });
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--up-w')), '', 'the header moves back');
  }),
  scene(1, 'many', { SURFERS_FAKE_UPDATES: 'many', SURFERS_FAKE_APP_UPDATE: '1' }, {}, async ({ page, card, shoot }) => {
    await page.locator('.up-card', { hasText: '3 updates' }).waitFor();
    await shoot('many');
    await click(page, 'Update all');
    await page.locator('.up-card', { hasText: 'Updating 1 of 2' }).waitFor();
    // Looked for while the pictures are taken: on a busy computer they outlast the few seconds it shows.
    await Promise.all([page.locator('.up-card', { hasText: 'are updated' }).waitFor(), shoot('many-updating')]);
    await page.locator('.up-card', { hasText: 'Surfers 9.9.0 is ready' }).waitFor({ timeout: 9000 });
    assert.match(await card.innerText(), /Installs when you quit\./);
    assert.equal(await page.locator('.up-card .need-mark').count(), 0, 'nothing yellow on a restart');
    await shoot('surfers');
    // The same offer in Settings.
    await openGeneral(page);
    const about = page.locator('[data-about]');
    await about.getByRole('button', { name: 'Restart now' }).waitFor();
    assert.equal(await about.locator('[data-update-line]').innerText(), '9.9.0 is ready. Installs when you quit.');
    assert.ok(await about.locator('[data-update-line]').evaluate((e) => e.scrollWidth <= e.clientWidth), 'the line isn’t cut');
    await shoot('surfers-settings');
    await page.keyboard.press('Escape');
    await about.waitFor({ state: 'detached' });
    // Typed right before the press: kept for when it's back.
    await page.locator('.side .prow', { hasText: 'Trip planner' }).first().click();
    await page.locator('.composer textarea, .composer [contenteditable]').first().click();
    await page.keyboard.type('Half a thought');
    await click(page, 'Restart now');
    await page.locator('.up-card', { hasText: 'Restarting Surfers' }).waitFor();
    assert.equal(await card.getByRole('button').count(), 0);
    assert.match(await page.evaluate(() => localStorage.getItem('surfers-drafts') || ''), /Half a thought/);
  }),
  // Where a restart stops the work (Windows), Restart now asks first.
  scene(7, 'stops', { SURFERS_FAKE_APP_UPDATE: '1', SURFERS_FAKE_RESTART: 'stops', SURFERS_FAKE_NOTE_MS: '20000' }, {}, async ({ page, api, trip, box, card, shoot }) => {
    await page.locator('.up-card', { hasText: 'Surfers 9.9.0 is ready' }).waitFor();
    await api('POST', `/api/projects/${trip.id}/messages`, { text: 'Tell me with progress notes' });
    await click(page, 'Restart now');
    await page.locator('.up-card[data-update-card="ask"]', { hasText: '1 job is working' }).waitFor();
    assert.equal(await page.locator('.up-card .need-mark').count(), 0, 'a question of the app is not yellow either');
    await calm(page);
    const [c, act] = [await box('.up-card'), await box('.up-act')];
    const btns = await page.locator('.up-act button').evaluateAll((b) => b.map((x) => { const r = x.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top }; }));
    assert.ok(btns[0].l >= c.l + 11 && btns[1].r <= c.r - 11, 'both answers fit in the card');
    near(btns[0].t, btns[1].t, 'on one line');
    near(btns[1].r, act.r, 'and end on its edge');
    await shoot('stops-ask');
    await openGeneral(page);
    await page.locator('[data-about]').getByRole('button', { name: 'Restart anyway' }).waitFor();
    await shoot('stops-settings');
    await page.keyboard.press('Escape');
    await page.locator('[data-about]').waitFor({ state: 'detached' });
    await click(page, 'When done');
    await page.locator('.up-card[data-update-card="waiting"]').waitFor();
    await shoot('stops-wait');
    await click(page, 'Cancel');
    await click(page, 'Restart now');
    await click(page, 'Restart anyway');
    await page.locator('.up-card', { hasText: 'Restarting Surfers' }).waitFor();
    assert.equal(await card.getByRole('button').count(), 0);
  }),
  scene(8, 'install-fails', { SURFERS_FAKE_APP_UPDATE: 'fail-install' }, {}, async ({ page, card, shoot }) => {
    await page.locator('.up-card', { hasText: 'Surfers 9.9.0 is ready' }).waitFor();
    await click(page, 'Restart now');
    await page.locator('.up-card', { hasText: 'Couldn’t update Surfers' }).waitFor();
    assert.match(await card.innerText(), /no room on the disk\. You’re still on 0\.1\.0\./);
    await openGeneral(page);
    await page.locator('[data-about]').getByRole('button', { name: 'Try again' }).waitFor();
    await shoot('install-fails');
    await page.keyboard.press('Escape');
    await page.locator('[data-about]').waitFor({ state: 'detached' });
    await click(page, 'Try again');
    await page.locator('.up-card', { hasText: 'Restarting Surfers' }).waitFor();
  }),
  scene(2, 'fail', { SURFERS_FAKE_UPDATES: 'fail' }, {}, async ({ page, card, shoot }) => {
    await card.waitFor();
    await click(page, 'Update');
    await page.locator('.up-card', { hasText: 'Couldn’t update Claude Code' }).waitFor();
    assert.match(await card.innerText(), /You’re still on 2\.1\.353/);
    await shoot('fail');
    await click(page, 'Try again');
    await page.locator('.up-card[data-update-card="done"]').waitFor();
    await card.waitFor({ state: 'detached', timeout: 9000 });
  }),
  scene(3, 'needed', { SURFERS_FAKE_UPDATES: 'needed' }, {}, async ({ page, api, trip, shop, card, shoot }) => {
    await card.waitFor();
    await api('POST', `/api/projects/${trip.id}/messages`, { text: 'Plan three days in Penang' });
    await page.locator('.up-card', { hasText: 'Claude Code needs an update' }).waitFor();
    assert.equal(await page.locator('.up-card .need-mark').count(), 1, 'yellow, because work waits on it');
    assert.equal(await card.getByRole('button', { name: 'Later' }).count(), 0);
    await page.locator('.side .prow', { hasText: 'Trip planner' }).first().click();
    await page.locator('[data-update-strip="claude"]').waitFor();
    await shoot('needed');
    await page.locator('[data-update-strip]').getByRole('button', { name: 'Update' }).click();
    await page.locator('.up-card', { hasText: 'Waiting work carried on' }).waitFor();
    // Your message went out by itself and got its answer.
    for (let i = 0; ; i++) {
      const s = await api('GET', '/api/state');
      if (s.messages.some((m) => m.projectId === trip.id && m.role === 'assistant') && !s.messages.some((m) => m.waiting)) break;
      assert.ok(i < 60, 'the waiting message is answered after the update');
      await new Promise((r) => setTimeout(r, 200));
    }
    void shop;
  }),
  scene(4, 'auto', { SURFERS_FAKE_UPDATES: 'one' }, { auto: true }, async ({ page, card, shoot }) => {
    await page.locator('.up-card', { hasText: 'Claude Code updated itself' }).waitFor();
    await shoot('auto');
    await click(page, 'OK');
    await card.waitFor({ state: 'detached' });
    await page.locator('.side-foot [data-open-settings]').click();
    await page.getByRole('button', { name: 'AI', exact: true }).click();
    const ver = page.locator('[data-tool="claude"][data-tool-state="ok"]');
    await ver.waitFor();
    assert.match(await ver.innerText(), /2\.1\.354\s+Up to date/);
    assert.equal(await page.getByRole('checkbox', { name: 'Update automatically' }).isChecked(), true, 'on unless you turn it off');
    await shoot('settings');
  }),
  scene(5, 'codex', { SURFERS_FAKE_UPDATES: 'codex' }, {}, async ({ page, api, card, shoot }) => {
    await api('POST', '/api/agents/codex/sign-in');
    await page.locator('.up-card', { hasText: 'Codex 0.180.0' }).waitFor();
    await openAi(page);
    const row = page.locator('[data-agent-row="codex"]');
    await row.locator('[data-tool-state="available"]').waitFor();
    await row.getByRole('button', { name: 'Update', exact: true }).click();
    await row.locator('[data-tool]', { hasText: 'Testing 0.180.0…' }).waitFor();
    await row.locator('[data-tool-state="ok"]', { hasText: '0.180.0' }).waitFor();
    await card.waitFor({ state: 'detached', timeout: 9000 });
    await row.locator('[aria-haspopup="menu"]').click();
    await page.getByRole('menuitem', { name: 'Go back to 0.170.0' }).waitFor();
    await shoot('codex-menu');
    await page.getByRole('menuitem', { name: 'Go back to 0.170.0' }).click();
    await row.locator('[data-tool]', { hasText: 'Staying on 0.170.0' }).waitFor();
    await row.locator('[aria-haspopup="menu"]').click();
    await page.getByRole('menuitem', { name: 'Try 0.180.0 again' }).click();
    await row.locator('[data-tool-state="ok"]', { hasText: 'Up to date' }).waitFor();
  }),
  scene(6, 'codex-held', { SURFERS_FAKE_UPDATES: 'codex-held' }, {}, async ({ page, api, card, shoot }) => {
    await api('POST', '/api/agents/codex/sign-in');
    await page.locator('.up-card', { hasText: 'Codex 0.180.0' }).waitFor();
    await click(page, 'Update');
    await page.locator('.up-card', { hasText: 'Testing Codex 0.180.0…' }).waitFor();
    await page.locator('.up-card', { hasText: 'Codex stays on 0.170.0' }).waitFor();
    assert.match(await card.innerText(), /could write outside a task’s folders/);
    await openAi(page);
    const row = page.locator('[data-agent-row="codex"]');
    await row.locator('[data-tool]', { hasText: 'Staying on 0.170.0' }).waitFor();
    await row.getByRole('button', { name: /version$/ }).click();
    await shoot('codex-held');
    await page.keyboard.press('Escape');
  }),
];
let bad = 0;
for (const r of await Promise.allSettled(scenes)) if (r.status === 'rejected') (bad++, console.error(r.reason));
await browser.close();
console.log(bad ? `${bad} scene(s) failed` : `All good. Screenshots: ${shots}`);
process.exit(bad ? 1 : 0);
