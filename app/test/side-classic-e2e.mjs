// The sidebar's Classic look (owner's pick 2027-01-01), on the fake engine with a full list of sixteen chats:
//   - your pins, then the latest chats, as big rows: a 40px face, the name, and the chat's last words on one line;
//   - three to six of the latest, plus any that waits for you; the rest is one quiet line that unfolds in place, and an
//     open chat from there stays where you pressed it until you fold it again;
//   - a yellow mark or a count at a row's end, on one line down the list; pointing at a quiet row shows its time and pin;
//   - faces, names, marks and the foot line up to the pixel, and nothing is cut off in the middle of a letter;
//   - Settings, General switches between Classic and Compact at once, and the choice stays after a restart.
// The one-line look has its own test (side-e2e). WebKit by default, BROWSER=chrome for Chrome. Shots go to $SHOTS.
// Run: npm run build && node test/side-classic-e2e.mjs   (or make side-classic-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { measure, off } from './icon-ink.mjs';
import { routeScene } from './scene-route.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-classic-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const port = testPort(8600, 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  assert.ok(r.ok, `${method} ${p}: ${await r.clone().text()}`);
  return r.json().catch(() => ({}));
};
const near = (a, b, what, by = 0.5) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} vs ${b}`);
const DAY = 86_400_000;
// Just after noon by the page's own clock, so "today" has a morning in it whatever time the test runs.
const NOON = new Date(new Date().setHours(12, 30, 0, 0)).getTime();
/** name, minutes before noon it last worked (or days, when over 1000), its last words, and what is special about it. */
const LIST = [
  ['Tidebook', 6, 'The booking page opens in 0.8 seconds now. It was 3.1, and all 24 checks pass.', { pin: 1, avatar: 'british-shorthair' }],
  ['Trip Planner', 50, 'Three quiet days by the sea are planned.', { pin: 2, avatar: 'orange-tabby' }],
  ['Grocery List', 3 * 1440, 'Both are on the list.', { pin: 3, avatar: 'tuxedo' }],
  ['Movie Night', 25, 'Saved for Friday at eight.', { avatar: 'maine-coon' }],
  ['Recipe Box', 90, 'Swapped the cream for yoghurt.', { avatar: 'calico' }],
  ['Newsletter', 2 * 1440, 'It went out to 212 people.', { avatar: 'silver-tabby' }],
  ['Plant Care', 3 * 1440, 'The fern can wait until Sunday.', { avatar: 'ragdoll' }],
  ['Harbor Map', 4 * 1440, 'The pins no longer overlap.', { avatar: 'snow-white' }],
  ['Invoices', 5 * 1440, 'All four are sent.', { avatar: 'bombay' }],
  ['Running Coach', 8 * 1440, 'Five slow kilometres, then rest.', { avatar: 'abyssinian' }],
  ['Paper Kite', 9 * 1440, 'The menu opens at once now.', { avatar: 'bengal' }],
  ['Gift Ideas', 10 * 1440, 'Three ideas under RM 80.', { avatar: 'tuxedo', needs: 'Salt, a small grater, or a linen towel?' }],
  ['Spanish', 11 * 1440, 'Nothing running', { avatar: 'siamese', job: 'Teaches me a few words a day' }],
];
try {
  const ids = {};
  for (const [name] of LIST) ids[name] = (await api('POST', '/api/projects', { name })).id;
  // Two crew members who are only in a group don't have a row of their own.
  const readers = [await api('POST', '/api/projects', { name: 'Chapter Keeper' }), await api('POST', '/api/projects', { name: 'Page Turner' })];
  await api('POST', '/api/groups', { name: 'Book Club', members: readers.map((p) => p.id) });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await context.newPage();
  await page.clock.setFixedTime(NOON);
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  let busy = 0; // how many more chats moved today
  let quiet = false; // nobody waits
  await routeScene(page, (s) => {
    for (const p of s.projects) {
      const row = LIST.find(([n]) => n === p.name);
      if (!row) continue;
      const [, ago, line, more] = row;
      const at = LIST.indexOf(row);
      Object.assign(p, { lastActivity: NOON - (busy && at >= 5 && at < 5 + busy ? 100 + at : ago) * 60_000, lastLine: line, seenAt: NOON, avatar: more.avatar, avatarAccessory: 'none', job: more.job, pinnedAt: more.pin });
      if (more.needs && !quiet) s.messages.push({ id: 'form_' + p.id, projectId: p.id, role: 'form', text: more.needs, at: NOON - 60_000, form: { status: 'open', title: 'Pick one', questions: [] } });
    }
    for (const g of s.groups) Object.assign(g, { lastActivity: NOON - 6 * DAY, lastLine: 'Chapter nine for Thursday.', seenAt: NOON });
    // Two replies in Trip Planner you haven't seen.
    if (!quiet) for (const n of [1, 2]) s.messages.push({ id: 'trip' + n, projectId: ids['Trip Planner'], role: 'assistant', text: 'Three quiet days by the sea are planned.', at: NOON + n });
  });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const again = async () => { await api('POST', `/api/projects/${ids.Tidebook}/seen`).catch(() => {}); await page.reload(); await page.locator('.side.classic .big').first().waitFor(); await calm(page); };
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await calm(page);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await calm(page);
  };
  const away = async () => { await page.mouse.move(760, 450); await calm(page); };
  const row = (name) => page.locator('.side .prow', { has: page.locator('.prow-name', { hasText: new RegExp('^' + name + '$') }) }).first();
  const names = (sel) => page.locator(sel).allInnerTexts().then((l) => l.map((x) => x.trim()));
  const at = (sel) => page.locator(sel).evaluateAll((els) => els.filter((e) => e.getClientRects().length).map((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; }));
  const textLeft = (l) => l.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; });

  // ---- The short list: pins in pin order, then the latest, then one line for the rest. ----
  await page.locator('.side.classic').waitFor();
  await row('Tidebook').click();
  await away();
  assert.deepEqual(await names('[data-section="pinned"] .prow-name'), ['Tidebook', 'Trip Planner', 'Grocery List']);
  assert.deepEqual(await names('[data-section="latest"] .prow-name'), ['Movie Night', 'Recipe Box', 'Newsletter', 'Gift Ideas'], 'today’s, never fewer than three, and whoever waits for you');
  assert.deepEqual(await names('[data-section="more"] .prow-name'), ['7 more']);
  assert.equal(await page.locator('.side-h').count(), 0, 'no headings');
  // The words under a name, and nothing where nothing was said.
  assert.equal(await row('Movie Night').locator('.prow-says').innerText(), 'Saved for Friday at eight.');
  assert.equal(await row('Tidebook').locator('.prow-says.long').count(), 1, 'long words fade out at the end');
  assert.equal(await row('Recipe Box').locator('.prow-says.long').count(), 0, 'words that fit don’t');

  // ---- The measures: three lines down the whole sidebar. ----
  const side = (await at('.side'))[0];
  near(side.w, 304, 'the sidebar is 304px wide');
  for (const r of await at('.prow.big')) { near(r.h, 64, 'a big row is 64px'); near(r.l, 8, 'and starts 8px in'); near(r.r, 296, 'and ends 8px before the edge'); }
  for (const f of await at('.side .prow-av, .side .me-btn .avatar')) near(f.cx, 40, 'every face, and yours, centres 40px in');
  for (const n of await page.locator('.side .prow-name, .side .me-t b').all()) near(await textLeft(n), 76, 'every name starts at 76px');
  for (const n of await page.locator('.side .prow-says').all()) near(await textLeft(n), 76, 'and so do the words under it');
  for (const m of [...(await at('.side .need-mark, .side .nb')), ...(await at('.side-foot [aria-label="New"]'))]) near(m.cx, 274, 'marks, counts and New share one line');
  const pins = await at('[data-section="pinned"] .big'), rest = await at('[data-section="latest"] .big');
  near(pins[1].t - pins[0].b, 8, 'rows are 8px apart'); near(rest[0].t - pins[2].b, 28, 'and the latest 28px under the pins');
  // The face and the words are in the middle of their row.
  for (const i of [0, 1, 2]) for (const sel of ['.prow-av', '.prow-w']) { const x = (await at(`[data-section="pinned"] ${sel}`))[i]; near(x.cy, pins[i].cy, sel + ' is in the middle of its row'); }
  const plus = (await at('.side-foot [aria-label="New"]'))[0];
  near(304 - plus.r, 12, 'New is 12px from the side'); near(900 - plus.b, 12, 'and 12px from the bottom');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.side, .side-col, .side-scroll')].some((e) => e.scrollWidth > e.clientWidth + 1)), false, 'nothing runs off sideways');
  await shoot('classic');

  // ---- Pointing: the time and the pin on a quiet row, the whole words when they were cut. ----
  assert.equal(await row('Movie Night').locator('.prow-when').isVisible(), false, 'no time at rest');
  await row('Movie Night').hover();
  assert.ok(await row('Movie Night').locator('.prow-when').isVisible() && await row('Movie Night').locator('.prow-pinbtn').isVisible(), 'the time and the pin show');
  near((await at('.prow-pinbtn'))[0].cx, 274, 'the pin is on the marks’ line');
  near((await row('Movie Night').boundingBox()).height, 64, 'the row keeps its height');
  await row('Tidebook').hover();
  await page.locator('.tip-bubble.on', { hasText: 'all 24 checks pass' }).waitFor();
  await away();

  // ---- The rest unfolds in place, on the same lines. An open chat stays where you pressed it. ----
  await page.locator('.more', { hasText: '7 more' }).click();
  await away();
  assert.deepEqual(await names('[data-section="more"] .prow-name'), ['Fewer', 'Plant Care', 'Harbor Map', 'Invoices', 'Book Club', 'Running Coach', 'Paper Kite', 'Spanish']);
  for (const r of await at('[data-section="more"] .side-item .prow')) near(r.h, 36, 'these are one line');
  for (const f of await at('[data-section="more"] .prow-av')) near(f.cx, 40, 'their faces are under the big ones');
  for (const n of await page.locator('[data-section="more"] .prow-name').all()) near(await textLeft(n), 76, 'and their names under the names');
  await shoot('classic-more');
  await row('Harbor Map').click();
  await page.getByRole('textbox', { name: 'Message Harbor Map' }).waitFor();
  assert.equal(await page.locator('[data-section="more"] [aria-current="page"] .prow-name').innerText(), 'Harbor Map', 'it stays where it was pressed');
  await page.locator('.more', { hasText: 'Fewer' }).click();
  await away();
  assert.ok((await names('[data-section="latest"] .prow-name')).includes('Harbor Map'), 'folded, the open chat is still on the list');
  assert.deepEqual(await names('[data-section="more"] .prow-name'), ['6 more']);
  await row('Tidebook').click();
  await page.getByRole('textbox', { name: 'Message Tidebook' }).waitFor();
  assert.equal(await row('Harbor Map').count(), 0, 'and steps back once you leave it');

  // ---- A busy day stays a short list; a quiet one still has three. ----
  busy = 6; await again();
  assert.equal(await page.locator('[data-section="latest"] .big').count(), 7, 'six that moved today, and the one that waits');
  busy = 0; quiet = true; await again();
  assert.equal(await page.locator('[data-section="latest"] .big').count(), 3);
  assert.equal(await page.locator('.side .row-mark').count(), 0, 'nothing waits, no marks');
  await shoot('classic-quiet');
  quiet = false; await again();

  // ---- ⌥⌘↓ goes down the list as it is drawn. ----
  if (process.platform === 'darwin') {
    await row('Grocery List').click();
    await page.keyboard.press('Meta+Alt+ArrowDown');
    await page.getByRole('textbox', { name: 'Message Movie Night' }).waitFor();
  }

  // ---- Settings, General: Compact and back, at once, and kept. ----
  await page.locator('.side-foot [data-open-settings]').click();
  await page.locator('.set-nav button', { hasText: 'General' }).click();
  const pick = page.getByRole('radiogroup', { name: 'Sidebar' });
  await pick.waitFor();
  await calm(page);
  assert.equal(await pick.getByRole('radio', { name: 'Classic' }).getAttribute('aria-checked'), 'true', 'Classic is what you start with');
  await page.screenshot({ path: path.join(shots, 'classic-settings.png') });
  await pick.getByRole('radio', { name: 'Compact' }).click();
  await page.locator('.side:not(.classic) .side-h').first().waitFor({ state: 'attached' });
  await calm(page);
  near((await at('.side'))[0].w, 272, 'Compact keeps its own width');
  assert.equal(await page.locator('.side .big').count(), 0);
  assert.equal(await page.locator('.side .side-item .prow').count(), 14, 'every chat is there');
  await page.screenshot({ path: path.join(shots, 'compact-settings.png') });
  await page.keyboard.press('Escape');
  await page.reload();
  await page.locator('.side .prow').first().waitFor();
  assert.equal(await page.locator('.side.classic').count(), 0, 'kept across a restart');
  await calm(page);
  await page.screenshot({ path: path.join(shots, 'compact.png') });
  await page.evaluate(() => localStorage.removeItem('surfers-side-look'));
  await again();

  // ---- Every icon in it is centred, from its pixels. ----
  await row('Tidebook').click();
  await away();
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await calm(page);
    const mine = (await measure(page)).filter((m) => m.box.x + m.box.w <= 304);
    assert.ok(mine.length >= 8, `measured the sidebar's icons (${mine.length})`);
    assert.deepEqual(mine.filter((m) => off(m)).map((m) => `${m.what} dx ${m.dx?.toFixed(2)} dy ${m.dy?.toFixed(2)}`), [], `every icon is centred (${scheme})`);
  }
  assert.deepEqual(errors, []);
  console.log('side-classic ok, shots in ' + shots);
} catch (e) {
  // What the window showed when it went wrong.
  for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {});
  throw e;
} finally {
  await browser.close();
  server.kill();
}
