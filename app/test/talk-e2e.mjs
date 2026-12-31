// Talk instead of type, with a stand-in for the Mac shell (no microphone is ever opened): the words go in at the caret as
// they come and only what changes is written again; the second look changes only the words it corrects; Pause, Done,
// Cancel with Undo, Return, typing, ⌘D tapped and held; another chat, a dialog and a program that ends all stop it;
// what stands in the way says so; every control sits level with the ones beside it; without the shell there is no button.
// Run: npm run build && node test/talk-e2e.mjs   (or make talk-e2e; SHOTS=<folder> saves pictures)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-talk-e2e-'));
const port = testPort(9100, 400);
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env: { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body && JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw new Error(`${p}: ${j.error}`); return j;
};
const SHOTS = process.env.SHOTS;
const browser = await pw.webkit.launch();
let n = 0;
const ok = (s) => console.log(`${++n}. ${s}`);
try {
  await api('POST', '/api/projects', { name: 'Surfers' });
  await api('POST', '/api/projects', { name: 'Carddy' });
  const errors = [];
  /** The shell's half: keeps what the page asked for and answers like the real program. `auto` opens the microphone at once. */
  const stand = () => {
    if (window.top !== window) return;
    window.__asked = []; window.__auto = true; window.__have = false;
    const status = () => window.surfersTalk({ is: 'status', ok: true, langs: [{ id: 'en-SG', name: 'English (Singapore)' }, { id: 'ms-MY', name: 'Malay (Malaysia)' }], lang: 'en-SG' });
    window.__TAURI_INTERNALS__ = { ...(window.__TAURI_INTERNALS__ || {}), invoke: async (cmd, a) => {
      if (cmd !== 'talk') throw new Error('not here');
      const m = a.m; window.__asked.push(m);
      if (m.do === 'status') queueMicrotask(() => (status(), window.surfersTalk({ is: 'names', have: window.__have })));
      if (m.do === 'listen') { window.__id = m.id; if (window.__auto) queueMicrotask(() => window.surfersTalk({ is: 'on', id: m.id })); }
    } };
  };
  const open = async (o = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 2, reducedMotion: 'no-preference', ...o });
    if (!o.bare) await ctx.addInitScript(stand);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
    await page.locator('.side .prow', { hasText: 'Surfers' }).first().click();
    return page;
  };
  const page = await open();
  const box = page.locator('.composer');
  const rich = page.locator('.composer .rich');
  const mic = page.locator('[data-talk]');
  const bar = page.locator('[data-talkbar]');
  const tell = (m) => page.evaluate((m) => window.surfersTalk({ id: window.__id, ...m }), m);
  const asked = (what) => page.evaluate((w) => window.__asked.filter((m) => m.do === w), what);
  const text = async () => (await rich.innerText()).replace(/\n+$/, '').replace(/\u00a0/g, ' ');
  const reads = async (want, why) => {
    for (const end = Date.now() + 5000; ;) { const t = await text(); if (t === want) return; if (Date.now() > end) assert.equal(t, want, why); await page.waitForTimeout(20); }
  };
  const phase = (p) => page.locator(`[data-talkbar="${p}"]`).waitFor();
  const quiet = () => bar.waitFor({ state: 'detached' });
  const shot = async (name) => { if (!SHOTS) return; await calm(page); fs.mkdirSync(SHOTS, { recursive: true }); const b = await page.locator('.dock').first().boundingBox(); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), clip: { x: b.x - 20, y: b.y - 20, width: b.width + 40, height: Math.min(820 - b.y + 20, b.height + 40) } }); };
  const clear = async () => { await rich.click(); await page.keyboard.press('Meta+a'); await page.keyboard.press('Backspace'); await reads(''); };

  // ---- Words come in, settle, and get their second look ----
  await mic.waitFor(); await shot('1-rest');
  await mic.click(); await phase('on');
  assert.equal(await page.locator('.composer-model').count(), 0, 'the model steps aside');
  assert.equal(await rich.locator('p').getAttribute('data-placeholder'), 'Listening…');
  assert.ok((await asked('listen'))[0].names.includes('Carddy'), 'it listens for your crew');
  assert.ok((await asked('beat')).length > 0, 'the page says it still shows it');
  await tell({ is: 'words', done: '', live: 'open a full' }); await reads('open a full');
  assert.equal(await rich.locator('.said-live').innerText(), 'open a full', 'words that can still change are quieter');
  await page.evaluate(() => { window.__muts = 0; new MutationObserver((l) => (window.__muts += l.length)).observe(document.querySelector('.composer .rich'), { childList: true, subtree: true, characterData: true }); });
  await tell({ is: 'words', done: 'Open a pull request for surfers,', live: 'then ask Codex' }); await reads('Open a pull request for surfers, then ask Codex');
  assert.equal((await rich.locator('.said-live').innerText()).trim(), 'then ask Codex');
  for (let i = 0; i < 30; i++) await tell({ is: 'level', v: 0.15 + 0.8 * Math.abs(Math.sin(i * 1.3)) });
  assert.ok(await page.evaluate(() => new Set([...document.querySelectorAll('.wave i')].map((b) => b.style.transform)).size > 5), 'the level moves');
  await shot('2-listening');
  await tell({ is: 'words', done: 'Open a pull request for surfers, then ask Codex to check the Torah config.', live: '' });
  await page.getByRole('button', { name: 'Done' }).click(); await quiet();
  assert.equal((await asked('stop')).length, 1);
  await tell({ is: 'said', text: 'Open a pull request for surfers, then ask Codex to check the Torah config.', fix: true, why: 'stopped' });
  assert.equal(await rich.locator('.said-live').count(), 0, 'all of it is settled');
  await tell({ is: 'better', text: 'open a pull request for Surfers then ask Codex to check the Tauri config' });
  await reads('Open a pull request for surfers, then ask Codex to check the Tauri config.', 'only the word that was wrong changes');
  await page.keyboard.type(' Thanks'); await reads('Open a pull request for surfers, then ask Codex to check the Tauri config. Thanks', 'the caret is after the words');
  ok('words come in as you say them, and only the wrong one is put right');

  await page.keyboard.press('Meta+z'); await page.keyboard.press('Meta+z'); await page.keyboard.press('Meta+z'); await reads('', 'undo takes a whole dictation out');
  await page.keyboard.press('Meta+Shift+z'); await reads('Open a pull request for surfers, then ask Codex to check the Torah config.');
  ok('⌘Z takes back the correction, then everything you said, in one step each');

  // ---- In the middle of a sentence ----
  await clear(); await page.keyboard.type('Please before lunch.'); for (let i = 0; i < 'before lunch.'.length; i++) await page.keyboard.press('ArrowLeft');
  await mic.click(); await phase('on');
  await tell({ is: 'words', done: 'Run the tests.', live: '' }); await reads('Please run the tests before lunch.', 'it fits into the sentence');
  await page.keyboard.press('Meta+d'); await quiet(); assert.equal((await asked('stop')).length, 2, '⌘D stops too');
  await tell({ is: 'said', text: 'Run the tests.', fix: false, why: 'stopped' }); await reads('Please run the tests before lunch.');
  ok('said into the middle of a sentence, it reads as one');

  // ---- Typing ----
  await clear(); await mic.click(); await phase('on'); await tell({ is: 'words', done: '', live: 'check the logs' }); await reads('check the logs');
  await page.keyboard.type(' x'); await phase('paused'); assert.equal((await asked('stop')).length, 3, 'typing closes the microphone');
  await tell({ is: 'said', text: 'Check the logs', fix: true, why: 'stopped' }); await tell({ is: 'better', text: 'Check the blogs' }); await reads('Check the blogs x');
  await shot('3-paused');
  await page.getByRole('button', { name: 'Go on' }).click(); await phase('on');
  await tell({ is: 'words', done: '', live: 'And push' }); await reads('Check the blogs x and push');
  await page.keyboard.press('Escape'); await quiet(); await reads(' x', 'Esc takes out what you said and leaves what you typed');
  assert.equal((await asked('drop')).length, 1);
  await page.locator('.toast-undo').last().click(); await reads('Check the blogs x and push'); ok('typing pauses it, Go on carries on, Esc takes only your spoken words out and Undo brings them back');

  // ---- Sending ----
  await clear(); await mic.click(); await phase('on'); await tell({ is: 'words', done: '', live: 'Ask Kadi' }); await reads('Ask Kadi');
  const shown = () => page.locator('.user-msg').allInnerTexts();
  await page.keyboard.press('Enter'); await quiet(); await tell({ is: 'said', text: 'Ask Kadi about it.', fix: true, why: 'stopped' });
  assert.equal((await shown()).length, 0, 'it waits for the names');
  await tell({ is: 'better', text: 'Ask Carddy about it.' }); await page.locator('.user-msg', { hasText: 'Ask Carddy about it.' }).waitFor(); await reads('');
  ok('Return while it listens sends the whole of it, names put right');
  await page.waitForFunction(() => !document.querySelector('.send.is-stop'));
  await mic.click(); await phase('on'); await tell({ is: 'words', done: 'And the other one.', live: '' }); await reads('And the other one.');
  await page.keyboard.press('Enter'); await page.locator('.user-msg', { hasText: 'And the other one.' }).waitFor({ timeout: 6000 }); ok('a program that never answers holds it for three seconds at most');
  await page.waitForFunction(() => !document.querySelector('.send.is-stop'));

  // ---- Hold ----
  const stops = async () => (await asked('stop')).length;
  let was = await stops();
  await rich.click(); await page.keyboard.down('Meta'); await page.keyboard.down('d'); await phase('on'); await page.waitForTimeout(450); await page.keyboard.up('d'); await page.keyboard.up('Meta'); await quiet();
  assert.equal(await stops(), was + 1, 'letting go of ⌘D stops it'); await tell({ is: 'said', text: '', fix: false, why: 'stopped' });
  const m = await mic.boundingBox(); await page.mouse.move(m.x + 14, m.y + 14); await page.mouse.down(); await phase('on'); await page.waitForTimeout(450); await page.mouse.up(); await quiet();
  assert.equal(await stops(), was + 2, 'letting go of the button stops it'); await tell({ is: 'said', text: '', fix: false, why: 'stopped' });
  await page.keyboard.press('Meta+d'); await phase('on'); await page.waitForTimeout(500); assert.equal(await bar.count(), 1, 'a tap goes on'); await page.keyboard.press('Meta+d'); await quiet(); await tell({ is: 'said', text: '', fix: false, why: 'stopped' });
  ok('a tap starts and stops, a hold listens while you hold');

  // ---- Leaving ----
  await mic.click(); await phase('on'); await tell({ is: 'words', done: '', live: 'The work tree needs Riddis' }); await reads('The worktree needs Riddis');
  await page.locator('.side .prow', { hasText: 'Carddy' }).first().click(); await quiet(); await reads('', 'nothing follows you into the other chat');
  await tell({ is: 'said', text: 'The work tree needs Riddis running.', fix: true, why: 'stopped' }); await tell({ is: 'better', text: 'The worktree needs Redis running.' }); await reads('');
  await page.locator('.toast', { hasText: 'Your words are in Surfers.' }).getByRole('button', { name: 'Go back' }).click(); await reads('The worktree needs Redis running.', 'they are where you said them, put right');
  ok('another chat stops it; the words stay, finished, in the chat you left');
  await clear(); await mic.click(); await phase('on'); await page.keyboard.press('Meta+,'); await quiet(); assert.equal(await stops(), was + 5, 'nothing may cover it while it listens');
  await tell({ is: 'said', text: '', fix: false, why: 'stopped' });
  await page.locator('[data-list-item]', { hasText: 'General' }).click(); const talk = page.locator('[data-talk-settings]'); await talk.waitFor(); await calm(page);
  if (SHOTS) await talk.screenshot({ path: path.join(SHOTS, '4-settings.png') });
  await talk.getByRole('button', { name: 'Get it' }).click(); assert.equal((await asked('names-get')).length, 1);
  await tell({ is: 'names', have: false, pct: 40 }); await talk.getByText('Downloading, 40% of 574 MB').waitFor();
  await tell({ is: 'names', have: true }); await talk.getByText('File for names').waitFor();
  await talk.getByRole('checkbox', { name: 'Send when I say “send it”' }).click();
  await talk.getByLabel('Language you speak').selectOption('ms-MY');
  await page.keyboard.press('Escape'); await talk.waitFor({ state: 'detached' });
  ok('Settings has the language, the file for names and “send it”; opening it stops the microphone');

  await mic.click(); await phase('on'); assert.equal((await asked('listen')).at(-1).lang, 'ms-MY');
  await tell({ is: 'words', done: 'Push it to main. Send it to', live: '' }); await page.waitForTimeout(1000); assert.equal(await bar.count(), 1, '“send it to…” is only words');
  await tell({ is: 'words', done: 'Push it to main. Send it.', live: '' }); await quiet(); await tell({ is: 'said', text: 'Push it to main. Send it.', fix: false, why: 'stopped' });
  await page.locator('.user-msg', { hasText: /^\s*Push it to main\.\s*/ }).waitFor(); assert.ok(!(await shown()).some((t) => /send it/i.test(t)), 'the order is not in the message');
  ok('“send it” sends, when it is on and the last thing you said');
  await page.waitForFunction(() => !document.querySelector('.send.is-stop'));

  // ---- What can stand in the way ----
  const note = page.locator('[data-talk-note]');
  await page.evaluate(() => (window.__auto = false));
  await mic.click(); await phase('opening'); await tell({ is: 'off', why: 'not-allowed' }); await note.getByRole('button', { name: 'Open System Settings' }).waitFor(); await quiet(); await shot('5-not-allowed');
  await note.getByRole('button', { name: 'Open System Settings' }).click(); await note.waitFor({ state: 'detached' }); assert.equal((await asked('settings')).length, 1);
  await mic.click(); await tell({ is: 'off', why: 'no-microphone' }); await note.getByText('No microphone found').waitFor(); await note.getByRole('button', { name: 'Not now' }).click();
  await mic.click(); await tell({ is: 'getting', pct: 30 }); await note.getByText('Getting Malay ready.').waitFor(); await quiet(); await shot('6-language'); await tell({ is: 'off', why: 'got-language' }); await note.getByText('Malay is ready.').waitFor(); assert.equal(await bar.count(), 0, 'it never starts by itself');
  await page.evaluate(() => (window.__auto = true));
  await mic.click(); await phase('on'); await tell({ is: 'words', done: '', live: 'half a' }); await page.evaluate(() => window.surfersTalk({ is: 'gone' })); await quiet(); await reads('half a', 'what you said so far stays'); await page.locator('.toast.error').waitFor(); await page.locator('.toast-x').click();
  assert.equal(await rich.locator('.said-live').count(), 0);
  ok('no permission, no microphone, a language on its way and a program that ends each say so, and nothing is lost');

  // The offer comes once, after the first words, and not when you have the file.
  await page.evaluate(() => { localStorage.removeItem('surfers-talk-offered'); }); await tell({ is: 'names', have: false });
  await clear(); await mic.click(); await phase('on'); await page.getByRole('button', { name: 'Done' }).click(); await tell({ is: 'said', text: 'Hello there.', fix: false, why: 'stopped' });
  await note.getByText('574 MB, once').waitFor(); await shot('7-offer'); await note.getByRole('button', { name: 'Not now' }).click(); await note.waitFor({ state: 'detached' });
  await mic.click(); await phase('on'); await page.getByRole('button', { name: 'Done' }).click(); await tell({ is: 'said', text: 'And more.', fix: false, why: 'stopped' }); await reads('Hello there. And more.'); assert.equal(await note.count(), 0);
  ok('the file for names is offered once');

  // ---- Everything level ----
  const level = async (what) => {
    await calm(page);
    const r = await page.evaluate(() => {
      const c = document.querySelector('.composer').getBoundingClientRect();
      const mid = (e) => { const b = e.getBoundingClientRect(); return b.top + b.height / 2; };
      return { mids: [...document.querySelectorAll('.composer-plus button, .composer-send > button, .composer-send .model-chip, .talkbar, .wave')].filter((e) => e.offsetWidth).map(mid), right: c.right - document.querySelector('.composer .send').getBoundingClientRect().right, bottom: c.bottom - document.querySelector('.composer .send').getBoundingClientRect().bottom, sizes: [...document.querySelectorAll('.composer .iconbtn, .composer .send')].filter((e) => e.offsetWidth).map((e) => [e.offsetWidth, e.offsetHeight]) };
    });
    for (const y of r.mids) assert.ok(Math.abs(y - r.mids[0]) < 0.3, `${what}: one middle line, ${r.mids}`);
    assert.ok(Math.abs(r.right - 8) < 0.3 && Math.abs(r.bottom - 8) < 0.3, `${what}: Send stays in its corner, ${r.right} and ${r.bottom}`);
    for (const [w, h] of r.sizes) assert.deepEqual([w, h], [28, 28], what);
  };
  await clear(); await level('at rest'); await mic.click(); await phase('on'); await level('listening'); const send = await page.locator('.composer .send').boundingBox();
  await page.getByRole('button', { name: 'Pause' }).click(); await phase('paused'); await level('paused'); assert.deepEqual(await page.locator('.composer .send').boundingBox(), send, 'nothing moves between listening and paused');
  await tell({ is: 'said', text: '', fix: false, why: 'stopped' }); await page.getByRole('button', { name: 'Done' }).click(); await quiet(); await level('after');
  // A narrow window: the level stays, the words that don't fit go whole.
  await page.setViewportSize({ width: 560, height: 700 }); await calm(page); await mic.waitFor({ state: 'hidden' }); await rich.click(); await page.keyboard.press('Meta+d'); await phase('on'); await calm(page); await shot('8-narrow');
  assert.ok(await page.evaluate(() => { const b = document.querySelector('.talkbar').getBoundingClientRect(); const w = document.querySelector('.wave').getBoundingClientRect(); return w.right <= b.right + 0.5 && document.querySelector('.composer-send').getBoundingClientRect().left >= b.right; }), 'nothing overlaps in a narrow box');
  await page.keyboard.press('Escape'); await quiet();
  ok('every control is level and 28px, and Send never moves');

  // ---- Without the shell, and dark ----
  const plain = await open({ bare: true }); await plain.locator('.composer .rich').waitFor(); await calm(plain); assert.equal(await plain.locator('[data-talk]').count(), 0); await plain.keyboard.press('Meta+d'); assert.equal(await plain.locator('[data-talkbar]').count(), 0); ok('where it can’t listen there is no button');
  if (SHOTS) {
    const dark = await open({ colorScheme: 'dark' }); await dark.locator('[data-talk]').click(); await dark.locator('[data-talkbar=on]').waitFor();
    await dark.evaluate(() => { window.surfersTalk({ is: 'words', id: window.__id, done: 'Open a pull request for Surfers,', live: 'then ask Codex to' }); for (let i = 0; i < 30; i++) window.surfersTalk({ is: 'level', id: window.__id, v: 0.15 + 0.8 * Math.abs(Math.sin(i * 1.3)) }); });
    await calm(dark); const b = await dark.locator('.dock').first().boundingBox(); await dark.screenshot({ path: path.join(SHOTS, '9-dark.png'), clip: { x: b.x - 20, y: b.y - 20, width: b.width + 40, height: b.height + 30 } });
  }
  assert.deepEqual(errors, [], 'no errors in the page');
  console.log('all good');
} catch (e) {
  // What it looked like when it went wrong.
  if (SHOTS) for (const [i, c] of browser.contexts().entries()) await c.pages()[0]?.screenshot({ path: path.join(SHOTS, `failed-${i}.png`) }).catch(() => undefined);
  throw e;
} finally {
  await browser.close();
  server.kill();
}
