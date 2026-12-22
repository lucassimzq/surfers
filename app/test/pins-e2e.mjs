// Pinned chats in the sidebar (owner's pick 2026-12-15), on the fake engine:
//   - the pointer on a row shows a pin in the time's place, without the row changing height; one click pins, and the
//     row under it does not open;
//   - pinned chats sit in their own block under a "Pinned" heading, in the order they were pinned, and stay put while
//     the rest of the list scrolls;
//   - ⌘1 to ⌘9 open the pins in that order, and the side panel's tabs answer to ⌥⌘1 to ⌥⌘3;
//   - ⌘K lists the pins first before anything is typed;
//   - the pin is exactly centred in its button (measured from pixels), and the calmer row colours and spacing are in.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/pins-e2e.mjs   (or make pins-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { measure, off } from './icon-ink.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-pins-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const port = 7900 + Math.floor(Math.random() * 300);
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
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
try {
  const names = ['Alfa', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliett', 'Kilo', 'Lima', 'Mike', 'November'];
  const crew = {};
  for (const n of names) {
    crew[n] = await api('POST', '/api/projects', { name: n });
    await wait(15);
  }
  // Crew who are only in a group and were never messaged stay out of the sidebar, so the group takes the last two.
  await api('POST', '/api/groups', { name: 'Launch', members: [crew.Mike.id, crew.November.id] });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const row = (name) => page.locator('.side .prow', { has: page.locator('.prow-name', { hasText: new RegExp('^' + name + '$') }) }).first();
  await row('Alfa').waitFor();
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await wait(200);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  const pinsNames = () => page.locator('.side-pins .prow-name').allInnerTexts();
  const restNames = () => page.locator('.side-scroll .prow-name').allInnerTexts();
  const openName = async () => (await page.locator('.side .prow[aria-current="page"] .prow-name').first().innerText()).trim();
  const until = async (fn, what) => {
    for (let i = 0; i < 80; i++) {
      if (await fn()) return;
      await wait(50);
    }
    throw new Error('never happened: ' + what);
  };

  // ---- Nothing pinned: no block, no heading. ----
  assert.equal(await page.locator('.side-pins').count(), 0, 'no Pinned block before anything is pinned');
  await row('Charlie').click();
  await until(async () => (await openName()) === 'Charlie', 'Charlie opens');

  // ---- The pointer on a row: the pin takes the time's place, and the row keeps its height. ----
  const bravo = row('Bravo');
  const before = await bravo.boundingBox();
  assert.equal(await bravo.locator('.prow-pinbtn').evaluate((el) => getComputedStyle(el).display), 'none', 'the pin is hidden until the pointer is on the row');
  await bravo.hover();
  await wait(150);
  const hovered = await bravo.evaluate((el) => {
    const pin = el.querySelector('.prow-pinbtn'), when = el.querySelector('.prow-when'), svg = pin.querySelector('svg');
    const p = pin.getBoundingClientRect(), w = when.getBoundingClientRect(), s = svg.getBoundingClientRect(), r = el.getBoundingClientRect();
    const name = el.querySelector('.prow-name').getBoundingClientRect();
    return {
      display: getComputedStyle(pin).display, whenShown: getComputedStyle(when).visibility, height: r.height, size: [p.width, p.height],
      dx: s.left + s.width / 2 - (p.left + p.width / 2), dy: s.top + s.height / 2 - (p.top + p.height / 2),
      // The pin's button is S 28 around the same centre as the old 24, so its edge sits 2px further out.
      overTime: Math.abs(p.right - w.right) <= 6 && Math.abs(p.top + p.height / 2 - (name.top + name.height / 2)) <= 0.5, inside: p.top >= r.top && p.bottom <= r.bottom && p.right <= r.right,
      whole: [p.left, p.top, s.left, s.top].every((v) => Math.abs(v - Math.round(v)) < 0.01), tip: pin.getAttribute('data-tip'),
    };
  });
  assert.equal(hovered.display, 'flex', 'the pin shows while the pointer is on the row');
  assert.equal(hovered.whenShown, 'hidden', 'the time gives way to the pin');
  assert.equal(hovered.height, before.height, 'the row keeps its height');
  assert.deepEqual(hovered.size, [28, 28], 'the pin is an S button');
  assert.ok(Math.abs(hovered.dx) < 0.01 && Math.abs(hovered.dy) < 0.01, `the pin's box is centred in its button (off by ${hovered.dx}, ${hovered.dy})`);
  assert.ok(hovered.whole, 'the pin and its button sit on whole pixels');
  assert.ok(hovered.overTime && hovered.inside, 'the pin sits in the time\'s corner, on the middle of the name\'s line, inside the row');
  assert.equal(hovered.tip, 'Pin to top');
  // From pixels: the ink of the pin is in the middle of its drawing, in both colour schemes.
  const inkOf = async () => {
    // measure() moves the pointer away first, so every row's pin is held open for it: all of them get measured.
    const held = await page.addStyleTag({ content: '.side .prow .prow-pinbtn{display:flex!important}.side .prow-when{visibility:hidden!important}' });
    const rows = (await measure(page)).filter((r) => /prow-pinbtn/.test(r.what));
    await held.evaluate((el) => el.remove());
    assert.ok(rows.length >= 1, 'the pin was measured');
    for (const r of rows) assert.ok(!off(r, 0.3), `the pin's ink is centred: ${r.what} is off by ${r.dx.toFixed(2)}, ${r.dy.toFixed(2)}`);
    return rows;
  };
  await inkOf();
  await bravo.hover();
  await shoot('hover-pin');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.mouse.move(700, 300);
  await bravo.hover();
  await wait(150);
  await inkOf();
  await page.emulateMedia({ colorScheme: 'light' });

  // ---- One click pins. The chat under the pin does not open. ----
  await bravo.hover();
  await bravo.locator('.prow-pinbtn').click();
  await until(async () => (await pinsNames()).join() === 'Bravo', 'Bravo is pinned');
  assert.equal(await openName(), 'Charlie', 'pinning does not open the chat');
  assert.ok(!(await restNames()).includes('Bravo'), 'a pinned chat is not also in the list below');
  assert.equal((await page.locator('.side-pins .side-h').innerText()).trim().split('\n')[0], 'Pinned');
  assert.equal(await page.locator('.side .prow-pin[aria-label="Pinned"]').count(), 0, 'no pin mark on rows: the heading says it');
  // A group pins the same way, and pins keep the order they were pinned in.
  await wait(20);
  await row('Launch').hover();
  await row('Launch').locator('.prow-pinbtn').click();
  await until(async () => (await pinsNames()).join() === 'Bravo,Launch', 'the group is pinned second');
  await wait(20);
  await row('Kilo').hover();
  await row('Kilo').locator('.prow-pinbtn').click();
  await until(async () => (await pinsNames()).join() === 'Bravo,Launch,Kilo', 'Kilo is pinned third');
  // A pinned row's pin is filled and lets it go.
  await row('Bravo').hover();
  await wait(150);
  const on = await row('Bravo').locator('.prow-pinbtn').evaluate((el) => ({ tip: el.getAttribute('data-tip'), fill: getComputedStyle(el.querySelector('svg')).fill, ink: getComputedStyle(el).color }));
  assert.equal(on.tip, 'Unpin');
  assert.equal(on.fill, on.ink, 'the pin is filled on a pinned row');
  await inkOf();
  await shoot('pinned');

  // Pinned rows and the rows under them are the same width, on the same edges, though only the list below scrolls
  // (its scroll bar must not take the room from its rows), and the top bar's + ends on that edge too.
  const edges = async () => page.evaluate(() => {
    const e = (sel) => [...document.querySelectorAll(sel)].map((r) => r.getBoundingClientRect()).map((b) => b.left + ',' + b.right);
    return { pins: [...new Set(e('.side-pins .prow'))], rest: [...new Set(e('.side-scroll .prow'))], scrolls: document.querySelector('.side-scroll').scrollHeight > document.querySelector('.side-scroll').clientHeight };
  });
  const tight = await edges();
  assert.ok(tight.scrolls, 'the list below is long enough to scroll');
  assert.deepEqual(tight.pins, tight.rest, 'pinned rows and the rows below share their left and right edges');
  assert.equal(tight.pins.length, 1);
  await page.setViewportSize({ width: 1280, height: 1400 });
  await wait(200);
  const roomy = await edges();
  assert.ok(!roomy.scrolls, 'in a tall window nothing scrolls');
  assert.deepEqual(roomy.pins, tight.pins, 'rows are the same width whether or not the list scrolls');
  assert.deepEqual(roomy.rest, tight.pins);
  await page.setViewportSize({ width: 1280, height: 640 });
  await wait(200);

  // ---- Pinned stays put while the rest scrolls. ----
  const topBefore = (await row('Bravo').boundingBox()).y;
  await page.locator('.side-scroll').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await wait(200);
  assert.ok(await page.locator('.side-scroll').evaluate((el) => el.scrollTop > 40), 'the list below scrolls (the window is short on purpose)');
  assert.equal((await row('Bravo').boundingBox()).y, topBefore, 'the pinned block did not move');
  await shoot('scrolled');
  await page.locator('.side-scroll').evaluate((el) => (el.scrollTop = 0));

  // ---- ⌘1 to ⌘9 open the pins; the side panel's tabs moved to ⌥⌘1 to ⌥⌘3. ----
  await page.keyboard.press(`${MOD}+2`);
  await until(async () => (await openName()) === 'Launch', '⌘2 opens the second pin');
  await page.keyboard.press(`${MOD}+3`);
  await until(async () => (await openName()) === 'Kilo', '⌘3 opens the third pin');
  await page.keyboard.press(`${MOD}+1`);
  await until(async () => (await openName()) === 'Bravo', '⌘1 opens the first pin');
  await page.keyboard.press(`${MOD}+7`);
  await wait(200);
  assert.equal(await openName(), 'Bravo', 'a number past the last pin does nothing');
  assert.ok(!(await page.locator('#side-panel').evaluate((el) => el.classList.contains('open'))), '⌘1 no longer opens the side panel');
  await page.keyboard.press(`Alt+${MOD}+Digit1`);
  await until(() => page.locator('#side-panel').evaluate((el) => el.classList.contains('open')), '⌥⌘1 opens the side panel');
  // One page (2026-12-21): ⌥⌘1 is the computer with Setup folded, ⌥⌘2 opens Setup.
  assert.equal(await page.locator('#side-panel .pn-setup-btn').getAttribute('aria-expanded'), 'false');
  await page.keyboard.press(`Alt+${MOD}+Digit2`);
  await until(async () => (await page.locator('#side-panel .pn-setup-btn').getAttribute('aria-expanded')) === 'true', '⌥⌘2 opens Setup');
  await page.keyboard.press(`Alt+${MOD}+Digit1`);
  await until(async () => (await page.locator('#side-panel .pn-setup-btn').getAttribute('aria-expanded')) === 'false', '⌥⌘1 folds Setup again');
  await page.keyboard.press(`Alt+${MOD}+Digit1`);
  await until(async () => !(await page.locator('#side-panel').evaluate((el) => el.classList.contains('open'))), '⌥⌘1 again closes it');
  // The keys are named in the heading while the pointer is on the block.
  await row('Launch').hover();
  await wait(250);
  assert.match(await page.locator('.side-h-keys').innerText(), /1.*3/);
  assert.equal(await page.locator('.side-h-keys').evaluate((el) => getComputedStyle(el).opacity), '1');

  // ---- ⌘K: the pins first, before anything is typed. ----
  await page.mouse.move(700, 300);
  await page.keyboard.press(`${MOD}+k`);
  await page.getByPlaceholder(/Search your crew/).waitFor();
  const palette = await page.evaluate(() => {
    const box = document.querySelector('[role=dialog], .pal, .palette') || document.body;
    return box.innerText;
  });
  const at = (s) => palette.indexOf(s);
  assert.ok(at('Pinned') >= 0 && at('Pinned') < at('Crew'), 'the palette opens with a Pinned group above Crew');
  await shoot('palette');
  await page.keyboard.press('Escape');

  // ---- Calmer rows: 4px between rows, the last line and the time one step quieter. ----
  const calm = await page.evaluate(() => {
    const cs = (sel) => getComputedStyle(document.querySelector(sel));
    const root = getComputedStyle(document.querySelector('.side'));
    const probe = (v) => { const d = document.createElement('i'); d.style.color = `var(${v})`; document.querySelector('.side').append(d); const c = getComputedStyle(d).color; d.remove(); return c; };
    return { gap: cs('.side-scroll .plist').rowGap, line: cs('.side-scroll .prow:not(.has-new):not([aria-current]) .prow-line').color, when: cs('.side-scroll .prow:not(.has-new) .prow-when').color, ink3: probe('--ink3'), ok: !!root };
  });
  assert.equal(calm.gap, '4px');
  assert.equal(calm.line, calm.ink3, 'the last line is ink3');
  assert.equal(calm.when, calm.ink3, 'the time is ink3, dark enough to read at 11px');

  // ---- Folded sidebar: the list goes; the rail and the dock stay on one centre line. ----
  await page.keyboard.press(`${MOD}+\\`);
  await wait(500);
  assert.equal(await page.locator('.side-col').evaluate((el) => getComputedStyle(el).display), 'none');
  const railX = await page.locator('.side .rail-btn').evaluateAll((els) => [...new Set(els.map((e) => Math.round((e.getBoundingClientRect().left + e.getBoundingClientRect().right) * 50) / 100))]);
  assert.equal(railX.length, 1, `the rail's buttons share one centre line (${railX})`);
  const gearX = await page.locator('.side .side-gear').evaluate((el) => Math.round((el.getBoundingClientRect().left + el.getBoundingClientRect().right) * 50) / 100);
  assert.equal(railX[0], gearX, 'and it is the centre line of the Settings gear under them');
  await shoot('folded');
  await page.keyboard.press(`${MOD}+\\`);
  await wait(500);

  // ---- Unpin from the row, and from the right-click menu as before. ----
  await row('Launch').hover();
  await row('Launch').locator('.prow-pinbtn').click();
  await until(async () => (await pinsNames()).join() === 'Bravo,Kilo', 'the group is unpinned');
  await row('Kilo').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Unpin' }).click();
  await until(async () => (await pinsNames()).join() === 'Bravo', 'Kilo is unpinned from the menu');
  await row('Bravo').hover();
  await row('Bravo').locator('.prow-pinbtn').click();
  await until(async () => (await page.locator('.side-pins').count()) === 0, 'the block goes with the last pin');
  await page.keyboard.press(`${MOD}+1`);
  await page.getByText(/Nothing pinned yet/).waitFor({ timeout: 3000 });

  assert.deepEqual(errors, [], 'no page errors');
  console.log('pins-e2e ok, shots in ' + shots);
} finally {
  await browser.close();
  server.kill();
}
