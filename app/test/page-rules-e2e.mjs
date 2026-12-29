// What a page your crew made may do in the window. A page that reads the crew's live data gets nothing from other
// sites; one that doesn't may load from the web, but gets no data. Neither sends a message, opens a link or takes its
// frame to another site unless you pressed something in it, and one press sends one message.
// Run: npm run build && node test/page-rules-e2e.mjs   (WebKit, like the Mac app; BROWSER=chrome for Chrome)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testPort } from './test-port.mjs';

const { chromium, webkit } = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-page-rules-'));
const port = testPort(7000, 350);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE;
delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));

const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  assert.ok(r.ok, `${p}: ${j.error}`);
  return j;
};
const messages = async () => (await api('GET', '/api/state')).messages.filter((m) => m.role === 'user').map((m) => m.text);

/** A page that tries everything as it opens, then has two buttons and a link to press. `data` is how it asks for data. */
const page = (data) => `<!doctype html><title>Films</title><p id="said"></p><button id="ask">Ask</button> <a id="link" href="https://outside.test/link">Link</a> <button id="leave">Leave</button><img id="pic">
<script>
  const say = (w) => { document.getElementById('said').textContent += w + ';'; };
  const refused = (what) => (e) => say(what + ' refused: ' + e.message);
  ${data}
  window.surfers.prompt('Sent by itself').then(() => say('prompt went'), refused('prompt'));
  document.getElementById('pic').onload = () => say('picture came');
  document.getElementById('pic').onerror = () => say('no picture');
  document.getElementById('pic').src = 'https://outside.test/picture.svg';
  document.getElementById('link').click();
  document.getElementById('ask').onclick = () => { for (const n of [1, 2]) window.surfers.prompt('Asked by the page').then(() => say('sent ' + n), refused('press ' + n)); };
  document.getElementById('leave').onclick = () => { location.href = 'https://outside.test/away'; };
</script>`;
const PAGES = {
  // Reads the crew's live data by name.
  'live-page.html': page(`window.surfers.data.get('films').then((rows) => say('data ' + JSON.stringify(rows)), refused('data'));`),
  // Never names it, and asks the window for it all the same.
  'open-page.html': page(`addEventListener('message', (e) => { if (e.data.id === 9001) say(e.data.ok ? 'data ' + JSON.stringify(e.data) : 'no data'); });
    parent.postMessage({ surfersBridge: 'req', id: 9001, method: 'data' + '.get', params: {} }, '*');`),
};

const browser = process.env.BROWSER === 'chrome' ? await chromium.launch({ channel: 'chrome' }) : await webkit.launch();
let failed = false;
try {
  const project = await api('POST', '/api/projects', { name: 'Movies' });
  await api('POST', `/api/projects/${project.id}/data/mutate`, { collection: 'films', op: 'upsert', items: [{ id: 'f1', title: 'Point Break' }] });

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const asked = [];
  await ctx.route('https://outside.test/**', (r) => {
    asked.push(new URL(r.request().url()).pathname);
    return r.fulfill({ contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>' });
  });
  // Links go to the owner's own browser: here they are only counted.
  const opened = [];
  await ctx.route('**/api/open-external', (r) => (opened.push(r.request().postDataJSON().url), r.fulfill({ json: { ok: true } })));
  // The fake engine shows one built-in page; these take its place, by file name.
  await ctx.route('**/api/projects/*/files/**', (r) => {
    const mine = PAGES[path.basename(new URL(r.request().url()).pathname)];
    return mine ? r.fulfill({ contentType: 'application/octet-stream', body: mine }) : r.continue();
  });
  const win = await ctx.newPage();
  const errors = [];
  // WebKit reports a resize that settles a frame later as an error; it isn't one.
  win.on('pageerror', (e) => /ResizeObserver loop/.test(e.message) || errors.push(e.message));
  await win.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await win.getByRole('button', { name: /^Movies\b/ }).first().click();
  const box = win.getByRole('textbox', { name: 'Message Movies' });

  for (const name of ['Live page', 'Open page']) {
    const live = name === 'Live page';
    asked.length = opened.length = 0;
    await box.fill(`make an artifact called "${name}"`);
    await box.press('Enter');
    const card = win.locator('.artifact-card', { hasText: name }).last();
    await card.waitFor({ timeout: 20_000 });
    const before = (await messages()).length;
    await card.click();
    const frame = win.frameLocator('.aw iframe');
    const said = frame.locator('#said');
    const has = (w) => said.filter({ hasText: w }).waitFor({ timeout: 8000 }).catch(async () => assert.fail(`${name}: "${w}" not in "${await said.innerText()}"`));

    // The page has an address of its own, not the app's.
    const at = new URL(await win.locator('.aw iframe').getAttribute('src'));
    assert.equal(at.hostname, '127.0.0.1');
    assert.notEqual(at.port, String(port), 'the page is on another address than the app');

    await has(live ? 'data [{"id":"f1"' : 'no data');
    await has('prompt refused');
    await has(live ? 'no picture' : 'picture came');
    await win.waitForTimeout(900);
    // Nothing sent, nothing opened, and only the open page's picture was fetched.
    assert.equal((await messages()).length, before, 'nothing sent before a press');
    assert.deepEqual(opened, [], 'no link opened before a press');
    if (live) assert.deepEqual(asked, [], 'nothing asked of another site');
    else assert.deepEqual([...new Set(asked)], ['/picture.svg'], 'only the picture');

    // A press: the page may send, once, and open the link it was pressed on.
    await frame.locator('#ask').click();
    await has('sent 1');
    await has('press 2 refused');
    assert.deepEqual((await messages()).slice(before), ['Asked by the page']);
    await frame.locator('#link').click();
    for (let i = 0; i < 20 && !opened.length; i++) await win.waitForTimeout(100);
    assert.deepEqual(opened, ['https://outside.test/link']);
    if (process.env.SHOTS) await win.screenshot({ path: path.join(process.env.SHOTS, `page-rules-${live ? 'live' : 'open'}.png`) });
    // Its frame never goes to another site, press or not (WebKit keeps the page, Chrome shows its own "blocked" page).
    await frame.locator('#leave').click();
    await win.waitForTimeout(500);
    assert.ok(!asked.includes('/away'), 'the frame stayed on its own address');
    await win.locator('.aw').getByRole('button', { name: 'Dock to right' }).click();
    await win.locator('.aw.aw-split').getByRole('button', { name: 'Close' }).click();
    await win.locator('.aw').waitFor({ state: 'detached' });
  }
  assert.deepEqual(errors, []);
  console.log('page rules e2e passed');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  server.kill();
  await new Promise((r) => server.once('exit', r));
  fs.rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
