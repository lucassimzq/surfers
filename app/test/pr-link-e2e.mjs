// Pull request links and the PRs pill on the fake engine, in WebKit (the Mac app's): the icon's colour, the card on
// hover (one question per pull request, none within 5 minutes, purple for good), a click that opens the browser,
// Open in browser and Copy link on right-click, other links' click, the pill in a task, and one Merge on screen.
// GitHub's answers are stand-ins. SHOTS=dir keeps light and dark screenshots.
// Run: npm run build && node test/pr-link-e2e.mjs   (or make pr-link-e2e; BROWSER=chrome for Chrome)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-prl-'));
const shots = process.env.SHOTS || path.join(root, 'shots');
fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'surfers');
fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main');
fs.writeFileSync(path.join(dir, 'README.md'), '# x\n');
g('add', '.');
g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
g('remote', 'add', 'origin', 'git@github.com:me/surfers.git');
const data = path.join(root, 'data');
const port = testPort(8300, 400);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: data, SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', SURFERS_GH: 'off' };
delete env.SURFERS_PARENT_PIPE;
delete env.AO_PARENT_PIPE;
const start = async () => {
  const s = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
  await new Promise((r) => s.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  return s;
};
const call = async (method, p, body) => (await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined })).json();

let server = await start();
const p = await call('POST', '/api/projects', { name: 'Surfers Dev', folders: [dir] });
await call('POST', `/api/projects/${p.id}/messages`, { text: 'Fix the icons' });
let task;
for (let i = 0; i < 100 && !task; i++) {
  await new Promise((r) => setTimeout(r, 200));
  task = (await call('GET', '/api/state')).tasks.find((t) => t.status === 'ready' && !t.busy);
}
assert.ok(task, 'a finished task');
server.kill();
await new Promise((r) => server.on('exit', r));

const now = Date.now();
const file = path.join(data, 'state.json');
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const gh = (n) => `https://github.com/me/surfers/pull/${n}`;
state.prs = [{ id: 'pr_open', projectId: p.id, taskId: task.id, folderName: 'surfers', host: 'github', number: 147, url: gh(147), title: 'Centre every icon', state: 'open', checks: 'pass', mergeable: 'clean', headSha: 'abc', branch: task.branch, base: 'main', updatedAt: now }];
state.settings = { ...state.settings, mergedPrs: ['github:me/surfers#146'] };
const t = state.tasks.find((x) => x.id === task.id);
t.nextSteps = [{ label: 'Merge PR #147', recommended: true }, { label: 'Match the cats on the Mac' }];
state.messages.push(
  { id: 'm_you', projectId: p.id, taskId: task.id, role: 'user', text: `Is ${gh(146)} in? And [#147](${gh(147)})?`, at: now + 1 },
  { id: 'm_bot', projectId: p.id, taskId: task.id, role: 'assistant', text: `The pull request is open: [#147](${gh(147)}). It follows [#146](${gh(146)}).\n\n- [#225](${gh(225)}) letters of any script\n- [#230](${gh(230)}) test helper\n- [#88](${gh(88)}) somewhere private\n- [the guide](https://docs.example.com/guide)`, at: now + 2 },
);
fs.writeFileSync(file, JSON.stringify(state));
server = await start();

const card = (over) => ({ title: 'fix(filter): a typed value may hold letters of any script', state: 'open', author: 'lucassimzq', createdAt: now - 3 * 864e5, added: 34, removed: 3, files: 3, ...over });
const CARDS = { 147: card({ title: 'Centre every icon' }), 146: card({ state: 'merged' }), 225: card({ state: 'merged' }), 230: card({}) };
const browser = process.env.BROWSER === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw.webkit.launch();
try {
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, colorScheme: scheme, deviceScaleFactor: 2 });
    await ctx.addInitScript(([pid, tid]) => {
      localStorage.setItem('surfers-project', pid);
      localStorage.setItem('surfers-opened', JSON.stringify({ [pid]: tid }));
    }, [p.id, task.id]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const asked = [];
    const opened = [];
    let age = 0;
    await page.route('**/api/pr-card*', async (r) => {
      const n = Number(new URL(r.request().url()).searchParams.get('url').split('/').pop());
      asked.push(n);
      await new Promise((ok) => setTimeout(ok, 350));
      await r.fulfill({ json: CARDS[n] ? { card: CARDS[n], age } : { error: 'access' } });
    });
    await page.route('**/api/open-external', (r) => (opened.push(r.request().postDataJSON().url), r.fulfill({ json: { ok: true } })));
    await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
    const reply = page.locator('.task-panel [data-msg="m_bot"]');
    await reply.waitFor();
    await page.waitForTimeout(600);
    const link = (n) => reply.locator(`[data-pr="github:me/surfers#${n}"]`);
    const tone = async (n) => /pr-(ready|merged|quiet)/.exec(await link(n).getAttribute('class'))[1];
    const box = page.locator('.pr-card');
    const away = async () => { await page.mouse.move(4, 400); await box.waitFor({ state: 'detached' }); };

    // Before any hover: green, and purple for what is known to be merged. Your own bubble has the icon too.
    assert.deepEqual([await tone(147), await tone(146), await tone(225), await tone(88)], ['ready', 'merged', 'ready', 'ready']);
    assert.equal(await page.locator('.bubble .pr-link').count(), 2, 'links in your own message');
    assert.equal(asked.length, 0, 'nothing is asked before a hover');
    await page.screenshot({ path: path.join(shots, `chat-${scheme}.png`) });

    // The icon sits on the middle of the digits' height, within half a pixel.
    const off = await link(147).evaluate((el) => {
      const s = el.querySelector('svg').getBoundingClientRect();
      const u = el.querySelector('u');
      const c = document.createElement('canvas').getContext('2d');
      const st = getComputedStyle(u);
      c.font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`;
      const m = c.measureText('147');
      const mark = document.createElement('span');
      mark.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      u.append(mark);
      const base = mark.getBoundingClientRect().bottom;
      mark.remove();
      return s.top + s.height / 2 - (base - m.actualBoundingBoxAscent / 2);
    });
    assert.ok(Math.abs(off) <= 0.5, `icon is ${off.toFixed(2)}px off the digits' middle`);

    // Hover: bars first, then the details; found merged, it turns purple and stays.
    await link(225).hover();
    await box.waitFor();
    assert.equal(await box.locator('.pr-sk').count(), 3, 'bars while it loads');
    await page.screenshot({ path: path.join(shots, `loading-${scheme}.png`) });
    await box.getByText('Merged', { exact: true }).waitFor();
    assert.match(await box.innerText(), /letters of any script[\s\S]*me\/surfers #225[\s\S]*lucassimzq · 3 days ago · \+34 −3 · 3 files/);
    assert.equal(await tone(225), 'merged');
    const b = await box.boundingBox();
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= 1200 && b.y + b.height <= 800, 'the card is inside the window');
    await page.screenshot({ path: path.join(shots, `merged-${scheme}.png`) });
    // The pointer can go onto the card, and leaving closes it.
    await page.mouse.move(b.x + 40, b.y + 40);
    await page.waitForTimeout(400);
    assert.equal(await box.count(), 1, 'stays while you are on it');
    await away();
    assert.equal(await tone(225), 'merged');
    await link(225).hover(); await box.getByText('Merged', { exact: true }).waitFor(); await away();
    assert.deepEqual(asked, [225], 'merged is never asked again');

    // An open one: from memory within 5 minutes; older, the last details show while it is asked again.
    age = 299_000;
    await link(230).hover(); await box.getByText('Open', { exact: true }).waitFor(); await away();
    await page.waitForTimeout(1100);
    CARDS[230] = card({ title: 'Renamed since' });
    await link(230).hover(); await box.waitFor();
    assert.equal(await box.locator('.pr-sk').count(), 0, 'the last details show at once');
    await box.getByText('Renamed since').waitFor();
    age = 0;
    await away();
    assert.deepEqual(asked, [225, 230, 230]);
    await link(147).hover(); await box.getByText('Centre every icon').waitFor(); await away();
    await link(147).hover(); await box.getByText('Centre every icon').waitFor(); await away();
    assert.deepEqual(asked, [225, 230, 230, 147], 'a second hover asks nothing');
    CARDS[230] = card({});

    // One it can't see: says so, stays green, tries again next time.
    await link(88).hover(); await box.getByText("can't see this repo").waitFor();
    await page.screenshot({ path: path.join(shots, `no-access-${scheme}.png`) });
    await page.keyboard.press('Escape'); await box.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.task-panel').count(), 1, 'Escape closes the card, not the task');
    assert.equal(await tone(88), 'ready');

    // Click: your browser, no menu. Any other web link too.
    await link(147).click();
    await reply.getByRole('button', { name: 'the guide' }).click();
    assert.deepEqual(opened, [gh(147), 'https://docs.example.com/guide']);
    assert.equal(await page.locator('.ctx-menu').count(), 0);
    const menu = async (l) => { await l.click({ button: 'right' }); await page.locator('.ctx-menu').waitFor(); const v = await page.locator('.ctx-menu button').allInnerTexts(); return v; };
    assert.deepEqual(await menu(link(147)), ['Open in browser', 'Copy link']);
    await page.waitForTimeout(400);
    assert.equal(await box.count(), 0, 'no card under the menu');
    await page.screenshot({ path: path.join(shots, `menu-${scheme}.png`) });
    await page.locator('.ctx-menu button', { hasText: 'Open in browser' }).click();
    assert.equal(opened.length, 3);
    assert.deepEqual(await menu(reply.getByRole('button', { name: 'the guide' })), ['Open in browser', 'Open in the sandbox', 'Copy link']);
    await page.keyboard.press('Escape');

    // The pill, first in its row, and one Merge on screen: the row's.
    const pill = page.locator('.task-panel .pills > :first-child');
    assert.equal((await pill.innerText()).replace(/\s+/g, ' '), 'PR #147 Ready to merge');
    assert.equal(await page.locator('.task-panel').getByRole('button', { name: /^Merge/ }).count(), 1, 'one Merge');
    await pill.click(); await page.locator('.aw.prw').waitFor();
    assert.equal(await pill.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(errors.filter((e) => !/ResizeObserver loop/.test(e)), []);
    await ctx.close();
    CARDS[225] = card({ state: 'merged' });
    console.log(scheme + ': ok');
  }
} finally {
  await browser.close();
  server.kill();
}
console.log('pull request links ok');
