// The control scale and the calmer project chat (owner's picks 2026-12-21, after a UI judgment pass), on the fake engine:
//   - every button, icon button, chip and tab is one of two heights, S 28 (inside cards, rows and the message box) or
//     M 36 (bars, headers and a card's main action), and round; buttons side by side sit 8px apart; each icon is
//     centred in its button from its drawn pixels;
//   - a project's chat says its jobs' news in one updates card per message of yours, one line per job at its latest
//     state, instead of a bubble for every question and summary;
//   - the side panel is one page: a one-line header, the computer, then Setup as one folded row; no tabs, no board.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/control-scale-e2e.mjs   (or make control-scale-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { measure, off } from './icon-ink.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-scale-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const repo = (name) => {
  const dir = path.join(root, name); fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  return dir;
};
const port = testPort(8500, 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
// Set when an agent of the app runs this; the server would quit at once.
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  assert.ok(r.ok, `${method} ${p}: ${await r.clone().text()}`);
  return r.json().catch(() => ({}));
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, what, by = 0.5) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} vs ${b}`);
const until = async (fn, what, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await wait(100); }
  assert.fail('timed out: ' + what);
};

// What counts as a control, and so must be S or M and round. Rows, cards, links and avatars aren't controls here.
const CONTROLS = ['.btn', '.iconbtn', '.pill', '.send', '.attach', '.model-chip', '.ps-chip', '.ps-delete', '.cm-pick', '.head-pill', '.task-pill', '.jump-down', '.x', '.mact button', '.reply .next button', '.set-nav button', '.wcard-reply'].join(', ');
const census = (page) => page.evaluate((sel) => [...document.querySelectorAll(sel)].map((el) => {
  const r = el.getBoundingClientRect();
  const c = getComputedStyle(el);
  if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth || c.visibility === 'hidden' || +c.opacity === 0) return null;
  // A choice answer can wrap onto more lines; it starts at M.
  const grows = !!el.closest('.answers');
  const rad = c.borderTopLeftRadius;
  return { what: (el.getAttribute('aria-label') || el.textContent || el.className).trim().slice(0, 40), cls: String(el.className).slice(0, 40), h: r.height, rad: rad.endsWith('%') ? (parseFloat(rad) / 100) * r.height : parseFloat(rad), grows };
}).filter(Boolean), CONTROLS);

try {
  // A crew you chat with, and a project with a repo.
  await api('POST', '/api/projects', { name: 'Movie' });
  const surfers = await api('POST', '/api/projects', { name: 'Surfers', folders: [repo('surfers')] });
  const page = await (await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await wait(250);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await wait(150);
  };
  const box = (sel) => page.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; });
  const seen = new Map();
  const onScale = async (where) => {
    const list = await census(page);
    assert.ok(list.length > 0, `found controls on ${where}`);
    for (const c of list) {
      seen.set(`${c.h.toFixed(1)}`, (seen.get(`${c.h.toFixed(1)}`) || 0) + 1);
      if (c.grows) assert.ok(c.h >= 35.5, `${where}: "${c.what}" (${c.cls}) starts at M: ${c.h}`);
      else assert.ok(Math.abs(c.h - 28) <= 0.5 || Math.abs(c.h - 36) <= 0.5, `${where}: "${c.what}" (${c.cls}) is ${c.h}px, not S 28 or M 36`);
      assert.ok(c.grows || c.rad >= c.h / 2 - 0.5, `${where}: "${c.what}" (${c.cls}) is round (radius ${c.rad} at ${c.h}px)`);
    }
  };
  const centred = async (where) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await wait(250);
      const bad = (await measure(page)).filter((m) => off(m)).map((m) => `${m.what} dx ${m.dx?.toFixed(2)} dy ${m.dy?.toFixed(2)}`);
      assert.deepEqual(bad, [], `${where}: every icon centred in its button (${scheme})`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };

  // ---- The top row and the sidebar's foot: every button is M, and Search and New sit 8px apart on your face's line. ----
  await page.locator('.side-foot').waitFor();
  const search = await box('.side-foot .iconbtn[aria-label="Search"]');
  const plus = await box('.side-foot .iconbtn[aria-label="New"]');
  near(search.h, 36, 'Search is M'); near(plus.h, 36, 'New is M');
  near(plus.l - search.r, 8, 'Search and New sit 8px apart');
  near(search.cy, plus.cy, 'on one line'); near((await box('.side-foot .me-btn')).cy, plus.cy, 'with you on it too');
  const toggle = await box('.side-toggle');
  near(toggle.h, 36, 'the sidebar\'s button is M'); near(toggle.cy, 26, 'on the traffic lights\' line'); near((await box('.head-pill')).cy, 26, 'and so is the chat\'s pill');

  // ---- A project's chat: a job runs to Ready on the fake engine. ----
  await page.mouse.move(700, 500);
  await page.locator('.proj-head', { hasText: 'Surfers' }).click();
  const msg = page.getByRole('textbox', { name: 'Message Surfers' });
  await msg.waitFor();
  await msg.fill('Fix the pin order');
  await msg.press('Enter');
  await until(async () => {
    const st = await api('GET', '/api/state');
    return st.tasks.some((t) => t.projectId === surfers.id && t.status === 'ready') && !st.projects.find((p) => p.id === surfers.id).leadBusy;
  }, 'the job finished');
  // The job is one line on one card under the request; its news doesn't say it again.
  const line = page.locator('.crew-chat .work .wrow');
  await line.waitFor({ timeout: 10000 });
  await wait(300);
  assert.equal(await line.count(), 1, 'one line for the one job');
  assert.equal(await page.locator('.crew-chat .news-eye, .crew-chat .reply.updates').count(), 0, 'no news bubble or second card for a job shown right above');
  assert.equal((await line.locator('.nb').innerText()).trim(), '1', 'its reply is counted at the line\'s end');
  // The status mark, the pull request, the time and the count are on the line's middle.
  const row = await box('.wrow');
  for (const part of ['.wrow .sicon', '.wrow > .btn', '.wrow-at', '.wrow > .nb']) near((await box(part)).cy, row.cy, `${part} on the line's middle`);
  // The card is as wide as the message box, past the face's gutter.
  const card = await box('.crew-chat .ab.work');
  const compBox = await box('.main .composer');
  near(card.r, compBox.r, 'the card ends where the message box ends');
  // The message box: 42px, + and Send S with 7px clear (concentric with the ends).
  const comp = await box('.main .composer');
  const send = await box('.main .composer .send');
  near(comp.h, 42, 'the message box is 42px');
  near(send.h, 28, 'Send is S');
  near(comp.r - send.r, 7, 'Send sits 7px in from the end');
  // Its outline is a hairline, at rest and while you type: no ring, just a slightly stronger line.
  const outline = () => page.locator('.main .composer').first().evaluate((el) => { el.getAnimations().forEach((a) => a.finish()); return getComputedStyle(el).boxShadow.split(' inset')[0]; });
  await page.evaluate(() => document.activeElement?.blur());
  const rest = await outline();
  await msg.focus();
  const typing = await outline();
  for (const line of [rest, typing]) assert.match(line, /0px 0px 0px 0\.5px$/, `the message box has a hairline outline: ${line}`);
  assert.notEqual(rest, typing, 'it is a little stronger while you type');
  await page.mouse.move(900, 300);
  await wait(400);
  await onScale('project chat');
  await centred('project chat');
  await shoot('project-chat');

  // ---- The side panel: one page, computer on top, Setup folded under it. ----
  await page.locator('.head-pill').click();
  await page.locator('#side-panel.open .pn-setup-btn').waitFor();
  await wait(500);
  assert.equal(await page.locator('#side-panel [role=tab]').count(), 0, 'no tabs');
  assert.equal(await page.locator('#side-panel .pn-setup-btn').getAttribute('aria-expanded'), 'false', 'Setup starts folded');
  const sec = await box('#side-panel .pn-sec');
  const setup = await box('#side-panel .pn-setup-btn');
  assert.ok(sec.b <= setup.t, 'the computer comes before Setup');
  const face = await box('#side-panel .panel-id .avatar');
  const close = await box('#side-panel .panel-top .iconbtn');
  near(face.h, 40, 'the header face is 40px');
  near(face.cy, close.cy, 'the header is one line with Close', 1);
  near(close.h, 36, 'Close is M');
  await onScale('side panel');
  await shoot('side-panel');
  await page.locator('#side-panel .pn-setup-btn').click();
  await page.locator('#side-panel [data-ps-more="memory"]').waitFor();
  await onScale('side panel, Setup');
  await centred('side panel, Setup');
  await shoot('side-panel-setup');
  // A Setup page takes the panel, and Back brings the computer back.
  await page.locator('#side-panel [data-ps-more="memory"]').click();
  await page.locator('#side-panel .ps-back').waitFor();
  assert.equal(await page.locator('#side-panel .pn-sec').count(), 0, 'a page takes the whole panel');
  await page.locator('#side-panel .ps-back').click();
  await page.locator('#side-panel .pn-sec').waitFor();
  // Close takes a click though the header sits up beside it.
  await page.getByRole('button', { name: 'Close panel' }).click({ timeout: 3000 });
  await until(async () => !(await page.locator('#side-panel.open').count()), 'Close closes the panel', 3000);

  // ---- The open job. ----
  await page.locator('.crew-chat .wrow').first().click();
  await page.locator('.task-panel').waitFor();
  await wait(600);
  await onScale('open job');
  const heads = await page.locator('.task-panel .g-phead .head-end .iconbtn').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right }; }));
  for (let i = 1; i < heads.length; i++) near(heads[i].l - heads[i - 1].r, 8, 'header buttons sit 8px apart');
  await shoot('open-job');

  // ---- Search and Settings. ----
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  await page.locator('.pal').waitFor();
  assert.match(await page.locator('.pal').innerText(), /Surfers\s*Project/, 'search calls a crew with a repo a Project');
  await page.keyboard.press('Escape');
  await page.locator('.side-foot [data-open-settings]').click();
  await page.locator('.set-nav').waitFor();
  await wait(400);
  await onScale('Settings');
  await shoot('settings');

  console.log('heights seen:', Object.fromEntries([...seen].sort()));
  assert.deepEqual(errors, [], 'no page errors');
  console.log('control-scale-e2e: ok');
} finally {
  await browser.close();
  server.kill();
}
