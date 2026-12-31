// The Mac window acts like a Mac app, not like a web page (DESIGN.md, "Native feel"; owner, 2026-12-29: "it kinda shows
// all the dates and pins, which is something that a website does", "there's like 'focus' on certain buttons").
// On the fake engine, on every main screen: a press on any button leaves the keyboard in the message box and does
// nothing if you slide off it; the pointer is an arrow; one Tab leaves a list; what you type for an open menu picks in it.
// Then the rest once: rows and menus act on the press, press-slide-release, page keys, the menu bar's items, ⌘W, tips,
// the window in the back, dragging a file out.
// What the shell does (no pressure reports, the first press on a window behind) can't show here: feel.rs has its tests.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome (what Windows runs). SHOTS=dir keeps pictures.
// Run: npm run build && node test/native-feel-e2e.mjs   (or make native-feel-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { routeScene } from './scene-route.mjs';
import { testPort } from './test-port.mjs';
import { calm } from './calm.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-native-'));
const dir = path.join(root, 'repo'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = testPort(9600, 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', SURFERS_GH: 'off' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', [path.join(process.env.DIST || 'dist', 'server/main.js')], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  assert.ok(r.ok, `${method} ${p}: ${await r.clone().text()}`);
  return r.json().catch(() => ({}));
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(50); }
  assert.fail('timed out: ' + what);
};
const ok = (what) => console.log('✓ ' + what);
try {
  const names = ['Movie', 'Gus', 'Penny', 'Scout', 'Nora', 'Otto', 'Pia', 'Quin'];
  const crew = {};
  for (const name of names) crew[name] = await api('POST', '/api/projects', { name });
  const dev = await api('POST', '/api/projects', { name: 'Surfers', folders: [dir] });
  const group = await api('POST', '/api/groups', { name: 'Launch', members: [crew.Gus.id, crew.Penny.id] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  // The app's shell is there, so files can be dragged out; and one crew member waits for you, with news in another.
  // Compact, so all nine rows are in the list (side-classic-e2e has the presses and keys in Classic).
  await page.addInitScript(() => {
    if (window === top) localStorage.setItem('surfers-side-look', 'compact');
    window.__TAURI_INTERNALS__ = { invoke: (cmd) => ((window.__asked ||= []).push(cmd), Promise.resolve()) };
    window.__clicks = [];
    window.addEventListener('click', (e) => window.__clicks.push(e.target.closest('button, a, [role="button"]')?.getAttribute('data-probe') || ''), true);
  });
  await routeScene(page, (s) => {
    for (const p of s.projects) p.lastActivity = Date.now() - 3 * 864e5;
    const movie = s.projects.find((p) => p.name === 'Movie');
    if (movie) movie.unread = true;
    const t = s.tasks.find((x) => x.projectId === dev.id);
    if (t && !s.messages.some((m) => m.id === 'x-1')) {
      for (let i = 0; i < 30; i++) s.messages.push({ id: 'x-' + i, projectId: dev.id, role: i % 2 ? 'assistant' : 'user', text: `Line ${i}. ` + 'Words to read. '.repeat(20) + (i === 29 ? '[the site](https://example.com/a)' : ''), at: Date.now() - (40 - i) * 60_000 });
    }
  });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const active = () => page.evaluate(() => { const a = document.activeElement; return a?.closest('.composer .rich') ? 'box' : a === document.body ? 'nothing' : (a?.className || a?.tagName) + ''; });
  const shown = (sel) => page.locator(sel).filter({ visible: true }).first();
  const middle = async (l) => { const b = await l.boundingBox(); assert.ok(b, 'on screen'); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const boxText = () => page.evaluate(() => [...document.querySelectorAll('.composer .rich')].filter((x) => x.offsetWidth).pop()?.textContent);
  /** Clicks land on text; the panel's box is the one in front when there is one. */
  const box = () => page.locator('.g-panel:visible .composer .rich, .main:not(.g-main-away) .composer .rich').last();
  const toBox = async () => { await box().click(); await until(async () => (await active()) === 'box', 'the message box has the keyboard'); };
  const row = (name) => page.locator('.side-scroll .prow', { hasText: name }).first();

  // ---- On every screen ----
  const wrong = [];
  const visit = async (screen, scope) => {
    await calm(page);
    // The arrow is over everything but links in messages.
    const hands = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.offsetWidth && getComputedStyle(e).cursor === 'pointer' && !e.closest('.lnk-btn, .reply a[href], .bubble a[href]')).map((e) => e.className || e.tagName).slice(0, 5));
    if (hands.length) wrong.push(`${screen}: a hand over ${hands.join(', ')}`);
    // Every button you can see: pressed, the keyboard stays in the box; slid off and let go, it does nothing.
    const n = await page.evaluate((scope) => {
      document.querySelectorAll('[data-probe]').forEach((e) => e.removeAttribute('data-probe'));
      let n = 0;
      for (const e of document.querySelectorAll(scope + ' :is(button, [role="button"])')) {
        const r = e.getBoundingClientRect();
        if (!r.width || e.disabled || e.matches('[data-press], [aria-haspopup], [role="separator"], [draggable="true"]')) continue;
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (at && e.contains(at)) e.setAttribute('data-probe', String(n++));
      }
      return n;
    }, scope);
    await toBox();
    await page.keyboard.type('x');
    let pressed = 0;
    for (let i = 0; i < n; i++) {
      const p = await page.evaluate((i) => { const e = document.querySelector(`[data-probe="${i}"]`); if (!e) return null; const r = e.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; return e.contains(document.elementFromPoint(x, y)) ? { x, y, name: (e.getAttribute('aria-label') || e.textContent || e.className).slice(0, 40) } : null; }, i);
      if (!p) continue;
      await page.mouse.move(p.x, p.y); await page.evaluate(() => void (window.__clicks = []));
      await page.mouse.down();
      const during = await active();
      await page.mouse.move(p.x, 893, { steps: 2 }); await page.mouse.move(700, 893); await page.mouse.up();
      const clicks = await page.evaluate(() => window.__clicks.filter(Boolean));
      if (during !== 'box') wrong.push(`${screen}: pressing "${p.name}" took the keyboard (${during})`);
      if (clicks.length) wrong.push(`${screen}: "${p.name}" acted though the press slid off it`);
      if ((await active()) !== 'box') await toBox();
      pressed++;
    }
    await page.keyboard.press('Backspace');
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${screen.replace(/\W+/g, '-')}.png`) });
    assert.ok(pressed >= 3, `${screen}: found only ${pressed} buttons`);
    console.log(`${screen}: ${pressed} buttons`);
  };
  await row('Surfers').click();
  await page.getByRole('textbox', { name: 'Message Surfers' }).fill('build an artifact in a task'); await page.keyboard.press('Enter');
  await until(async () => (await api('GET', '/api/state')).tasks.some((t) => t.projectId === dev.id && t.status === 'ready'), 'the task finished');
  await page.locator('.wrow-t').first().waitFor();
  await visit('project chat', '.app');
  await page.locator('.wrow-t').first().click(); await page.locator('.task-panel').waitFor();
  await visit('task', '.task-panel');
  await page.locator('[data-group="Launch"]').first().click(); await page.getByRole('textbox', { name: /Message Launch/ }).waitFor();
  await visit('group', '.app');
  await row('Nora').click(); await page.getByRole('textbox', { name: 'Message Nora' }).waitFor();
  await visit('crew chat', '.app');
  assert.deepEqual(wrong, [], 'on every screen');
  ok('on every screen: the keyboard stays, a press you slide off does nothing, the pointer is an arrow');

  // ---- Rows ----
  // Pointing at a row with a mark: its name keeps its width, and it shows no pin or date (the right-click menu has them).
  const movie = row('Movie');
  const width = () => movie.locator('.prow-name').evaluate((e) => e.getBoundingClientRect().width);
  await page.mouse.move(700, 893); const before = await width();
  await movie.hover({ position: { x: 60, y: 18 } });
  assert.equal(await width(), before, 'a row with a mark keeps its name');
  assert.equal(await movie.locator('.prow-when:visible, .prow-pinbtn:visible').count(), 0);
  assert.ok(await row('Scout').evaluate((e) => !!e.querySelector('.prow-pinbtn')), 'a quiet row still has its pin');
  await movie.click({ button: 'right' }); await page.locator('.ctx-menu').waitFor();
  assert.match(await page.locator('.ctx-head').first().textContent(), /^Last message /);
  await page.getByRole('menuitem', { name: 'Pin to top' }).waitFor();
  await page.keyboard.press('Escape');
  ok('a row that needs you keeps its name; its time and Pin are in its menu');

  // A row opens as you press. Dragging on over other rows opens nothing else, marks one row at most and selects nothing.
  await toBox();
  const open = () => page.locator('.prow[aria-current] .prow-name').textContent();
  const a = await middle(row('Scout')), z = await middle(row('Quin'));
  await page.mouse.move(a.x - 30, a.y); await page.mouse.down();
  await until(async () => (await open()) === 'Scout', 'a row opens on the press');
  await page.mouse.move(z.x - 30, z.y, { steps: 12 });
  const marks = await page.evaluate(() => ({ hover: document.querySelectorAll('.prow:hover').length, pins: [...document.querySelectorAll('.prow-pinbtn, .prow-when')].filter((e) => e.offsetWidth).length, text: String(getSelection()) }));
  assert.ok(marks.hover <= 1 && marks.pins <= 2 && !marks.text, 'one row at most is marked while dragging: ' + JSON.stringify(marks));
  await page.mouse.up(); await wait(100);
  assert.equal(await open(), 'Scout', 'letting go over another row opens nothing');
  await until(async () => (await active()) === 'box', 'the keyboard is in the chat you opened');
  ok('rows open on the press');

  // ---- Lists and Tab ----
  await page.evaluate(() => document.querySelector('.side-scroll [data-list-item]').focus());
  const at = () => page.evaluate(() => (document.activeElement.querySelector('.prow-name') || document.activeElement.querySelector('span'))?.textContent);
  await page.keyboard.press('Home'); await page.keyboard.press('ArrowDown'); const second = await at();
  await page.keyboard.press('ArrowDown'); assert.notEqual(await at(), second);
  await page.keyboard.press('ArrowUp'); assert.equal(await at(), second, '↑ and ↓ move in the list');
  await page.keyboard.type('quin'); assert.equal(await at(), 'Quin', 'letters go to the row that starts with them');
  const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return [s.outlineStyle, parseFloat(s.outlineWidth)]; });
  assert.deepEqual(ring, ['solid', 2], 'the row the keyboard is on has a clear ring');
  await page.keyboard.press('ArrowLeft'); assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-expanded')), 'true', '← goes to the heading');
  await page.keyboard.press('ArrowLeft'); await until(() => page.evaluate(() => document.activeElement.getAttribute('aria-expanded') === 'false'), '← folds it');
  await page.keyboard.press('ArrowRight'); await until(() => page.evaluate(() => document.activeElement.getAttribute('aria-expanded') === 'true'), '→ opens it');
  await page.keyboard.type('quin'); await page.keyboard.press(engine === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('.side-scroll')), false, 'one Tab leaves the list');
  await row('Quin').focus(); await page.keyboard.press('Enter'); await until(async () => (await open()) === 'Quin', 'Return opens the row');
  // With "Keyboard navigation" off on this Mac, Tab in the message box stays there.
  if (process.platform === 'darwin') {
    await page.evaluate(() => window.surfersMac({ allKeys: false }));
    await toBox(); await page.keyboard.press('Tab'); assert.equal(await active(), 'box', 'Tab leaves the keyboard in the box');
    await page.evaluate(() => window.surfersMac({ allKeys: true }));
  }
  ok('a list is one stop for Tab, and the arrows and letters move in it');

  // ---- Menus ----
  await toBox(); await page.keyboard.type('note');
  const add = await middle(page.locator('.side-foot [aria-label="New"]'));
  const items = page.locator('.ctx-menu button');
  const on = () => page.evaluate(() => { const m = document.querySelector('.ctx-menu'), h = m?.querySelector('.glide-hl')?.getBoundingClientRect(); const f = document.activeElement; return { row: f?.closest('.ctx-menu') ? f.textContent : '', filled: [...(m?.querySelectorAll('button') || [])].find((b) => h && Math.abs(b.getBoundingClientRect().top - h.top) < 1)?.textContent }; });
  const same = async (want, what) => { await calm(page); const v = await on(); assert.ok(v.row.startsWith(want) && v.filled?.startsWith(want), `${what}: ${JSON.stringify(v)}`); };
  await page.mouse.move(add.x, add.y); await page.mouse.down(); await items.first().waitFor(); await page.mouse.up(); await wait(60);
  assert.ok(await items.count(), 'the menu is up from the press and stays when you let go');
  await page.keyboard.type('new p'); await same('New project', 'letters find a row');
  await page.keyboard.press('Home'); await same('New crew member', 'Home');
  await items.filter({ hasText: 'New project' }).hover(); await same('New project', 'the pointer takes over');
  await page.keyboard.press('ArrowUp'); await same('New group', 'and the arrows go on from there');
  await page.keyboard.press('Escape'); await items.first().waitFor({ state: 'detached' });
  assert.equal(await active(), 'box', 'closing it gives the keyboard back'); assert.equal(await boxText(), 'note', 'nothing you typed for it is in your message');
  // Press, slide to a row, let go.
  await page.mouse.move(add.x, add.y); await page.mouse.down(); await items.first().waitFor(); await wait(260);
  const to = await middle(items.filter({ hasText: 'New group' })); await page.mouse.move(to.x, to.y, { steps: 5 }); await page.mouse.up();
  await page.getByRole('heading', { name: 'New group' }).waitFor(); await page.keyboard.press('Escape'); await page.locator('.dialog').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.surfersMenu('close')), false, 'nothing left open');
  // The popovers in the message box: the same rules.
  await toBox(); await page.locator('.composer .plus-btn:visible').last().click(); await page.keyboard.press('ArrowDown');
  assert.ok(await page.evaluate(() => !!document.activeElement.closest('.plus-row')), '↓ goes into the + menu');
  await page.keyboard.press('Escape'); assert.equal(await active(), 'box');
  await page.locator('[data-composer-model]:visible').last().click(); await page.locator('.model-pop').waitFor();
  await page.locator('.model-pop [role="radio"]').last().click(); await wait(150); assert.equal(await page.locator('.model-pop').count(), 1, 'an effort keeps the menu open');
  await page.locator('.model-pop [data-model-id]').last().click(); await page.locator('.model-pop').waitFor({ state: 'detached' });
  assert.equal(await active(), 'box', 'a model closes it, and the keyboard is back'); assert.equal(await boxText(), 'note');
  await page.keyboard.press('Enter'); await until(async () => (await boxText()) === '', 'Return sends right after');
  ok('an open menu has the keyboard; letters, arrows and the pointer mark one row; press, slide, let go picks');

  // ---- Page keys ----
  await row('Surfers').click(); await page.locator('[data-msg="x-29"]').waitFor(); await calm(page); await toBox();
  const top = () => page.evaluate(() => { const s = [...document.querySelectorAll('.chatbody > .scroll')].filter((x) => x.offsetWidth).pop(); return { at: Math.round(s.scrollTop), end: s.scrollHeight - s.clientHeight }; });
  const still = async () => { let was = -1; await until(async () => { const v = (await top()).at; const same = v === was; was = v; return same; }, 'the chat stopped'); return top(); };
  await page.keyboard.press('End'); const end = await still(); assert.ok(end.end > 1000 && end.end - end.at <= 2, 'End: ' + JSON.stringify(end));
  await page.keyboard.press('PageUp'); const up = await still(); assert.ok(up.at < end.at - 200, 'Page Up reads back');
  await page.keyboard.press('Home'); assert.ok((await still()).at <= 2, 'Home goes to the start');
  await page.keyboard.press('PageDown'); assert.ok((await still()).at > 200, 'Page Down');
  await page.keyboard.press('End'); const again = await still(); assert.ok(again.end - again.at <= 2, 'and End is the end again');
  await page.keyboard.type('hi'); await page.keyboard.press('Home'); assert.equal((await still()).at, again.at, 'in a message with words Home stays in it');
  await page.keyboard.press('Backspace'); await page.keyboard.press('End'); await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace');
  assert.equal(await active(), 'box');
  ok('Page Up, Page Down, Home and End read the chat from the message box');

  // ---- The menu bar ----
  const pick = (id) => page.evaluate((x) => window.surfersMenu(x), id);
  for (const [id, sel] of [['settings', '.setwin'], ['new', '.dialog'], ['new-group', '.dialog'], ['new-project', '.dialog'], ['search', '.pal-list']]) {
    await pick(id); await page.locator(sel).first().waitFor();
    assert.equal(await pick('close'), true, `⌘W closes ${id}`); await page.locator(sel).first().waitFor({ state: 'detached' });
  }
  assert.equal(await pick('close'), false, 'with nothing over it, ⌘W is the window’s');
  await pick('find'); await page.locator('.findbar').waitFor(); await page.keyboard.press('Escape');
  await pick('side'); await until(() => page.evaluate(() => document.documentElement.classList.contains('side-closed')), 'the sidebar closes'); await pick('side'); await calm(page);
  const was = await open(); await pick('next'); await until(async () => (await open()) !== was, 'the next chat'); await pick('previous'); await until(async () => (await open()) === was, 'and back');
  ok('every item of the menu bar does what its shortcut does');

  // ---- What the Mac says ----
  if (process.platform === 'darwin') {
    await page.evaluate(() => window.surfersMac({ accent: true, bars: true, doubleClick: 'Minimize' }));
    assert.deepEqual(await page.evaluate(() => [...document.documentElement.classList].filter((c) => /^(mac-accent|bars-always)$/.test(c)).sort()), ['bars-always', 'mac-accent']);
    const drag = await page.evaluate(() => { for (let x = 300; x < 1400; x += 7) { const e = document.elementFromPoint(x, 10); if (e?.closest('[data-tauri-drag-region="deep"]') && !e.closest('button, a, [role="button"]')) return x; } });
    assert.ok(drag, 'there is a place to move the window by');
    await page.mouse.dblclick(drag, 10); assert.deepEqual(await page.evaluate(() => (window.__asked || []).filter((c) => /minimize/.test(c))), ['plugin:window|minimize'], 'a double-click up there minimizes, when that is your choice');
    await page.evaluate(() => window.surfersMac({ accent: false, bars: false, doubleClick: 'Maximize' }));
    // Another app comes to the front.
    const dim = () => page.evaluate(() => document.documentElement.classList.contains('in-back'));
    await page.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); }); await until(dim, 'the sidebar steps back');
    await page.evaluate(() => { delete document.hasFocus; window.dispatchEvent(new Event('focus')); }); await until(async () => !(await dim()), 'and comes forward again');
    ok('it follows the accent colour, the scroll bars, the double-click and the window in the back');
  }

  // ---- Tips ----
  const tip = (text) => page.evaluate(async (text) => { const t = performance.now(); while (performance.now() - t < 3000) { const b = document.querySelector('.tip-bubble.on'); if (b?.textContent.startsWith(text)) return performance.now() - t; await new Promise((r) => setTimeout(r, 10)); } return 9999; }, text);
  await page.mouse.move(700, 893); await wait(500);
  await page.locator('.side-foot [aria-label="Search"]').hover(); const slow = await tip('Search');
  await page.locator('.side-foot [aria-label="New"]').hover(); const quick = await tip('New');
  assert.ok(slow > 700 && slow < 2500, 'the first tip takes about a second: ' + slow); assert.ok(quick < 500, 'the next one comes at once: ' + quick);
  ok('tips take a second, and the next one none');

  // ---- A file you can drag out ----
  await row('Pia').click(); await page.getByRole('textbox', { name: 'Message Pia' }).waitFor();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC', 'base64');
  await page.locator('.composer input[type="file"]').last().setInputFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }, { name: 'dot.png', mimeType: 'image/png', buffer: png }]);
  await page.locator('.send:not([disabled])').last().click(); await page.locator('.sent-file').waitFor(); await page.locator('.sent-img').waitFor();
  if (process.platform === 'darwin') {
    const asked = []; page.on('request', (r) => /\/files\/[\w-]+\/drag$/.test(r.url()) && asked.push(r.postDataJSON().name));
    await toBox();
    for (const sel of ['.sent-file', '.sent-img']) {
      await until(() => page.locator(sel).evaluate((e) => e.draggable), sel + ' can be dragged');
      const p = await middle(page.locator(sel)); await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 12, p.y + 12, { steps: 4 }); await page.mouse.move(p.x + 60, p.y + 60, { steps: 4 }); await page.mouse.up(); await wait(150);
    }
    assert.deepEqual(asked, ['notes.txt', 'dot.png'], 'the window is asked to carry the file itself');
    assert.equal(await page.locator('.lightbox').count(), 0, 'dragging a picture doesn’t open it');
    await page.locator('.sent-img').click(); await page.locator('.lightbox').waitFor(); await page.keyboard.press('Escape');
    ok('a sent file and picture can be dragged out');
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log('native-feel-e2e: ok');
} finally {
  await browser.close();
  server.kill();
}
