// The PR viewer on the fake engine: a task's Changes button opens every pull request beside its talk, where the Work
// column was (no sheet over the window), a tab each once there are several. Files come straight from the task's copy and are all read on opening, so going
// from one to the next asks nothing, keeps your place, and never shows an old diff once the copy changed. Checks (a
// failed one's log), reviews, a comment on its line, "Not in a PR yet" work, notes on lines, Untrack and Esc too, and
// that everything sits where it should. The host's answers (checks, reviews) are stand-ins; the changes are the real
// copy's. SHOTS=dir keeps screenshots. WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome.
// Run: npm run build && node test/pr-workspace-e2e.mjs   (or make pr-workspace-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { measure, off } from './icon-ink.mjs';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-prw-'));
const shots = process.env.SHOTS || path.join(root, 'shots');
fs.mkdirSync(shots, { recursive: true });
const repo = (name) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'diff.ts'), 'export function load() {\n  return fetchAll();\n}\n');
  fs.writeFileSync(path.join(dir, 'src', 'long.ts'), Array.from({ length: 900 }, (_, i) => `export const n${i} = ${i};`).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# ' + name + '\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  g('remote', 'add', 'origin', `git@github.com:me/${name}.git`);
  return dir;
};
const app = repo('surfers');
const relay = repo('relay');
const data = path.join(root, 'data');
const port = testPort(7800, 400);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: data, SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', SURFERS_GH: 'off' };
delete env.SURFERS_PARENT_PIPE;
delete env.AO_PARENT_PIPE;
const start = async () => {
  const s = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => s.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  return s;
};
const call = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  assert.ok(r.ok, JSON.stringify(j));
  return j;
};

let server = await start();
const p = await call('POST', '/api/projects', { name: 'Surfers Dev', folders: [app, relay] });
await call('POST', `/api/projects/${p.id}/messages`, { text: 'Fix the diff viewer speed' });
let task;
for (let i = 0; i < 100 && !task; i++) {
  await new Promise((r) => setTimeout(r, 200));
  task = (await call('GET', '/api/state')).tasks.find((t) => t.status !== 'working' && t.worktrees.length === 2);
}
assert.ok(task, 'a task with two copies');
// The task's work: a real change in the surfers copy (in its pull request) and one in relay (in none yet).
const copy = task.worktrees.find((w) => w.folderName === 'surfers').path;
fs.writeFileSync(path.join(copy, 'src', 'diff.ts'), 'export function load() {\n  // Local only: no fetch.\n  return readCopy();\n}\n');
// A long one, whose place is kept, and a few small ones, so every file is read in one go.
fs.writeFileSync(path.join(copy, 'src', 'long.ts'), Array.from({ length: 900 }, (_, i) => `export const n${i} = ${i * 2};`).join('\n') + '\n');
for (const f of ['a', 'b', 'c']) fs.writeFileSync(path.join(copy, 'src', f + '.ts'), `export const ${f} = '${f}';\n`);
fs.writeFileSync(path.join(copy, 'src', 'logo.bin'), Buffer.from([0x89, 0, 1, 2]));
server.kill();
await new Promise((r) => server.on('exit', r));

// Pull requests the fake engine never makes, added to the saved state (docs: the fake engine fills no PRs).
const state = JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8'));
const now = Date.now();
state.prs = [
  { id: 'pr_open', projectId: p.id, taskId: task.id, folderName: 'surfers', host: 'github', number: 231, url: 'https://github.com/me/surfers/pull/231', title: 'Load changes from the local copy', state: 'open', checks: 'fail', headSha: 'abc', branch: task.branch, base: 'main', mergeable: 'clean', updatedAt: now },
  // Another task's: not a tab here, until + adds it.
  { id: 'pr_other', projectId: p.id, taskId: 't_other', folderName: 'surfers', host: 'github', number: 240, url: 'https://github.com/me/surfers/pull/240', title: 'Remember the last tab', state: 'open', checks: 'pending', branch: 'feature/other', base: 'main', mergeable: 'clean', updatedAt: now },
  { id: 'pr_done', projectId: p.id, taskId: task.id, folderName: 'surfers', host: 'github', number: 229, url: 'https://github.com/me/surfers/pull/229', title: 'Cache PR status per commit', state: 'merged', checks: 'pass', branch: 'fix/old', base: 'main', updatedAt: now - 864e5 },
];
fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify(state));
server = await start();

const details = {
  prId: 'pr_open',
  body: 'Reads the file list straight from the task copy, and each file when you open it.\n\n- No fetch on open\n- No commit on open',
  author: 'lucas',
  createdAt: now - 3600e3,
  additions: 3,
  deletions: 1,
  changedFiles: 2,
  commits: 3,
  behindBy: 4,
  checks: [
    { id: '55', name: 'app tests', app: 'GitHub Actions', state: 'fail', startedAt: now - 300e3, finishedAt: now - 166e3, job: 55, url: 'https://github.com/me/surfers/actions/runs/1/job/55' },
    { id: '56', name: 'relay check', app: 'GitHub Actions', state: 'running', startedAt: now - 65e3, job: 56 },
    { id: '57', name: 'typecheck', app: 'GitHub Actions', state: 'pass', startedAt: now - 300e3, finishedAt: now - 259e3, job: 57 },
    { id: '58', name: 'ios build', app: 'GitHub Actions', state: 'pass', startedAt: now - 400e3, finishedAt: now - 218e3, job: 58 },
  ],
  reviews: [{ id: '1', user: 'mia', state: 'changes', at: now - 1200e3, body: "Don't fetch origin on every open, use the poller's result." }],
  comments: [{ id: '9', user: 'mia', body: 'Is readCopy cached?', at: now - 1100e3, path: 'src/diff.ts', line: 3, side: 'new' }],
  at: now,
};
const engine = process.env.BROWSER || 'webkit';
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const near = (a, b, what, by = 0.5) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} vs ${b}`);
try {
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: scheme });
    await ctx.addInitScript(([pid, tid]) => {
      if (window !== window.top) return; // an artifact's own page has no storage
      localStorage.setItem('surfers-project', pid);
      localStorage.setItem('surfers-opened', JSON.stringify({ [pid]: tid }));
    }, [p.id, task.id]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
    const untracked = [];
    const asked = [];
    page.on('request', (r) => /\/api\/prs\/pr_open\/(file|diffs|changes)/.test(r.url()) && asked.push(r.url().replace(/^.*pr_open\//, '').replace(/\?.*/, '')));
    await page.route('**/api/prs/pr_open/details*', (r) => r.fulfill({ json: details }));
    await page.route('**/api/prs/pr_open/checks', (r) => r.fulfill({ json: { checks: details.checks } }));
    await page.route('**/api/prs/pr_other/details*', (r) => r.fulfill({ json: { prId: 'pr_other', checks: [], reviews: [], comments: [], at: now } }));
    await page.route('**/api/prs/pr_other/changes', (r) => r.fulfill({ json: { source: 'host', taskId: 't_other', folderName: 'surfers', baseBranch: 'main', files: [{ path: 'src/tabs.ts', added: 1, removed: 0, status: 'A', patch: '@@ -0,0 +1 @@\n+export const last = 1;' }, { path: 'src/huge.ts', added: 90000, removed: 0, status: 'A' }] } }));
    await page.route('**/api/prs/pr_done/details*', (r) => r.fulfill({ json: { prId: 'pr_done', checks: [], reviews: [], comments: [], at: now } }));
    await page.route('**/api/prs/pr_done/changes', (r) => r.fulfill({ json: { source: 'host', taskId: task.id, folderName: 'surfers', baseBranch: 'main', merged: true, files: [{ path: 'src/cache.ts', added: 12, removed: 2, status: 'M', patch: '@@ -1,2 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;' }] } }));
    await page.route('**/api/prs/*/checks/55/log', (r) => r.fulfill({ json: { text: ' FAIL  test/diff.test.ts > lists files fast\n  AssertionError: expected 412 to be below 200\n   ❯ test/diff.test.ts:48:22\nerror: Process completed with exit code 1.' } }));
    await page.route('**/api/prs/*/untrack', (r) => (untracked.push(r.request().url()), r.fulfill({ json: { ok: true } })));
    await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
    await page.locator('.task-panel').waitFor();
    const box = (loc) => (typeof loc === 'string' ? page.locator(loc) : loc).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; });
    const shoot = (name) => page.screenshot({ path: path.join(shots, `prw-${name}-${scheme}.png`) });

    // A task's pull requests and changes open from the Changes button at the end of its talk, not from its header.
    assert.equal(await page.locator('.task-panel .g-phead').getByRole('button', { name: 'Changes' }).count(), 0, 'no Changes button in the header');
    const opener = page.locator('.task-panel [data-changes]');
    await opener.click();
    const ws = page.locator('.aw.prw.aw-split');
    await ws.waitFor();
    assert.equal(await page.locator('.fv-dim').count(), 0, 'no sheet over the window');
    assert.equal(await opener.count(), 0, 'Changes is not offered while they are open');
    assert.equal(await page.locator('#side-panel').getAttribute('aria-hidden'), 'true', 'the Work column makes way');
    // Beside the talk: the task panel moves left, the viewer on its right (measured once the slide settles).
    await page.waitForTimeout(500);
    const panelBox = await box('.g-panel.g-promoted');
    const wsBox = await box(ws);
    assert.ok(wsBox.l >= panelBox.r - 1, 'the viewer sits right of the talk');

    // ---- The tabs: open ones, then work in no pull request, merged ones last. ----
    const tab = (name) => ws.locator('.prw-top').getByRole('tab', { name });
    await tab(/^relay: not in a pull request yet/).waitFor();
    assert.deepEqual(await ws.locator('.prw-tab-t').allInnerTexts(), ['Load changes from the local copy', 'relay: not in a pull request yet', 'Cache PR status per commit']);
    assert.equal(await tab(/^Load changes/).getAttribute('aria-selected'), 'true');
    // Their words and the buttons beside them are on the top band's middle, and the open tab meets the page under it.
    for (const sel of ['.prw-tab.on .prw-tab-t', '.prw-tab.on .pr-dot', '.prw-tab.merged .prw-tab-t', '.prw-add', '.prw-out', '.prw-acts .iconbtn', '.prw-main']) near((await box(sel)).cy, 26, sel + ' on the top band');
    near((await box('.prw-tab.on')).b, (await box('.prw-bar')).t, 'the open tab meets the page');
    near((await box('.prw-top')).h, 52, 'the band');
    // The way back is as far from its side as the main button is from the other.
    near((await box('.prw-out')).l - wsBox.l - 1, 12, 'the way back sits 12px in'); near(wsBox.r - (await box('.prw-main')).r, 12, 'and so does the main button');
    near((await box('.prw-sub.on')).cy, 72, 'the words are on the row under it');
    // Pointing at one says its full title, number and state.
    // Any scrolling hides a tip, and on a busy Mac the talk may still be settling: point again, as a hand would.
    const tip = page.locator('.tip-bubble.on', { hasText: 'surfers #229 · Merged' });
    for (let n = 0; n < 5 && !(await tip.isVisible()); n++) {
      await page.mouse.move(5, 500);
      await tab(/^Cache PR/).hover();
      await tip.waitFor({ timeout: 2000 }).catch(() => {});
    }
    assert.ok(await tip.isVisible(), 'pointing at a tab says its title, number and state');
    // ⌃Tab goes to the next one and ⌃⇧Tab back.
    await page.keyboard.press('Control+Tab');
    assert.equal(await tab(/^relay/).getAttribute('aria-selected'), 'true', '⌃Tab goes on');
    await page.keyboard.press('Control+Shift+Tab');
    assert.equal(await tab(/^Load changes/).getAttribute('aria-selected'), 'true', '⌃⇧Tab goes back');

    // ---- Checks: a failing one opens there, with the log, and the one button is Fix checks. ----
    await ws.locator('.prw-log', { hasText: 'AssertionError' }).waitFor();
    assert.equal(await ws.getByRole('button', { name: 'Merge', exact: true }).count(), 0, 'no Merge while checks fail');
    await ws.getByRole('button', { name: 'Fix checks' }).waitFor();
    assert.equal((await ws.locator('[data-sub=checks]').innerText()).replace(/\s+/g, ' '), 'Checks 1 failed');
    await ws.getByText('4 commits behind main, no conflicts').waitFor();
    assert.equal(await ws.getByText('typecheck').count(), 0, 'the ones that passed are one line');
    await ws.getByRole('button', { name: '2 passed' }).click();
    await ws.getByText('typecheck').waitFor();
    const mids = await ws.locator('.prw-check-row').evaluateAll((rows) => rows.map((r) => { const b = r.getBoundingClientRect(); const i = r.querySelector('.prw-ck').getBoundingClientRect(); return [i.top + i.height / 2 - b.top - b.height / 2, i.left]; }));
    for (const [dy, left] of mids) (near(dy, 0, 'a check\'s mark on its row'), near(left, mids[0][1], 'the marks in one column'));
    await page.mouse.move(5, 5);
    await page.waitForTimeout(200);
    await shoot('checks');

    // ---- Files: from the copy, uncommitted change included, with the comment on its line, wrapped. ----
    const sub = (name) => ws.locator('.prw-subs').getByRole('tab', { name });
    const file = (name) => ws.locator(`.prw-file[data-path="src/${name}"]`);
    await sub(/^Files/).click();
    await file('diff.ts').click();
    await ws.locator('.df-code.wrap').waitFor();
    await ws.locator('.df-line.add', { hasText: 'readCopy' }).waitFor();
    await ws.locator('.prw-cmt', { hasText: 'Is readCopy cached?' }).waitFor();
    assert.equal(await ws.locator('.df-line.del .df-ln').first().innerText(), '2', 'a removed line keeps its old number');
    near((await box('.prw-file.on .prw-st')).cy, (await box('.prw-file.on')).cy, 'a letter on its row');
    near((await box('.prw-fh b')).cy, (await box('.prw-fh')).cy, 'the name on its row');
    // Every file was read on opening: going through them asks for nothing.
    const before = asked.length;
    assert.ok(asked.includes('diffs'), 'all read in one go');
    for (const f of ['a.ts', 'b.ts', 'long.ts', 'c.ts', 'diff.ts']) {
      const words = await file(f).evaluate((el, name) => { el.click(); return new Promise((r) => requestAnimationFrame(() => r(document.querySelector('.df-code')?.getAttribute('aria-label') + ' ' + document.querySelectorAll('.df-line').length))); }, f);
      assert.match(words, new RegExp(`^Diff of src/${f.replace('.', '\\.')} [1-9]`), f + ' is there in the next frame');
    }
    await file('logo.bin').click();
    await ws.getByText('A binary file.').waitFor();
    assert.equal(asked.length, before, 'nothing asked for: ' + asked.slice(before));
    // A new file is plain code with an edge, no signs.
    await file('a.ts').click();
    await ws.locator('.df-code.new').waitFor();
    // ("Updating…" may stand there while a busy Mac looks for changes.)
    await ws.locator('.prw-fsay', { hasText: 'New file' }).waitFor();
    // Your place in a file is kept.
    await file('long.ts').click();
    const sc = ws.locator('[data-diff-scroll]');
    await ws.locator('.df-line').nth(1500).waitFor({ state: 'attached' });
    await sc.evaluate((el) => (el.scrollTop = 12345));
    await page.waitForTimeout(100);
    await file('diff.ts').click();
    assert.equal(await sc.evaluate((el) => el.scrollTop), 0, 'the next one starts at its top');
    await file('long.ts').click();
    near(await sc.evaluate((el) => el.scrollTop), 12345, 'back where you were', 1);
    // ↑ and ↓ go from file to file; the diff scrolls with Space.
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    assert.equal(await ws.locator('.prw-file.on').getAttribute('data-path'), 'src/diff.ts', '↑ goes up the list');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');
    assert.equal(await ws.locator('.prw-file.on').evaluate((el) => el === document.querySelector('.prw-file')), true, 'Home is the first');
    // The crew changes a file: once anything looks, its new diff is here, and the old one never passes for it.
    await file('b.ts').click();
    // And its heading never blinks meanwhile: it says New file, or Updating… once that has taken a moment.
    await page.evaluate(() => {
      const w = (window.__says = { blinks: 0, on: true });
      const look = () => {
        const e = document.querySelector('.prw-fsay');
        if (!e?.textContent || Number(getComputedStyle(e).opacity) < 1) w.blinks++;
        if (w.on) requestAnimationFrame(look);
      };
      look();
    });
    fs.writeFileSync(path.join(copy, 'src', 'b.ts'), `export const b = 'newer ${scheme}';\n`);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await ws.locator('.df-line.add', { hasText: 'newer ' + scheme }).waitFor();
    assert.equal(await ws.locator('.prw-diff.old').count(), 0);
    assert.equal(await page.evaluate(() => ((window.__says.on = false), window.__says.blinks)), 0, 'the heading blinked');
    await file('diff.ts').click();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(300);
    await shoot('files');
    const crooked = (await measure(page)).filter((m) => off(m)).map((m) => `${m.what} dx ${m.dx?.toFixed(2)} dy ${m.dy?.toFixed(2)}`);
    assert.deepEqual(crooked, [], 'every icon is centred in its button');

    // ---- Reviews and About. ----
    await sub(/^Reviews/).click();
    await ws.locator('.prw-review', { hasText: 'asked for changes' }).waitFor();
    await ws.getByRole('button', { name: 'Show in file' }).click();
    await ws.locator('.df-line.flash', { hasText: 'readCopy' }).waitFor();
    await sub(/^About/).click();
    await ws.getByRole('heading', { name: 'Load changes from the local copy' }).waitFor();
    await ws.locator('.prw-branch', { hasText: 'main' }).waitFor();
    await ws.getByText('3, opened 1h ago by lucas').waitFor();
    await page.waitForTimeout(300);
    await shoot('about');

    // ---- + adds another task's pull request as a tab, with ×. ----
    await ws.getByRole('button', { name: 'Open another pull request' }).click();
    await ws.locator('.prw-pop').getByText('Open in this project').waitFor();
    await shoot('add');
    await page.keyboard.press('Escape');
    assert.equal(await ws.locator('.prw-pop').count(), 0, 'Esc closes the list, not the viewer');
    await ws.getByRole('button', { name: 'Open another pull request' }).click();
    await page.keyboard.type('last tab');
    await page.keyboard.press('Enter');
    assert.deepEqual(await ws.locator('.prw-tab-t').allInnerTexts(), ['Load changes from the local copy', 'relay: not in a pull request yet', 'Remember the last tab', 'Cache PR status per commit'], 'before the merged ones');
    assert.equal(await tab(/^Remember/).getAttribute('aria-selected'), 'true');
    await ws.getByRole('button', { name: 'Auto-merge' }).waitFor();
    // A change too long for the host to send says so, with the way to see it.
    await file('huge.ts').click();
    await ws.getByText('GitHub doesn’t send changes this long.').waitFor();
    await page.waitForTimeout(200);
    await shoot('tabs');
    await ws.getByRole('button', { name: /^Close the tab for Remember/ }).click();
    assert.equal(await ws.locator('.prw-tab').count(), 3, '× closes it');
    assert.equal(await tab(/^Cache PR/).getAttribute('aria-selected'), 'true', 'and the one beside it opens');

    // A merged one shows its files from the host, and has no main button.
    await ws.locator('.df-line.add', { hasText: 'const c = 4;' }).waitFor();
    assert.equal(await ws.locator('.prw-main').count(), 0);

    // Work in no pull request yet, from the relay copy.
    await tab(/^relay/).click();
    await ws.getByRole('button', { name: 'Open PR' }).waitFor();
    await ws.locator('.prw-file[data-path="FAKE_CHANGE.md"]').waitFor();

    // Back on the first: still on About, where it was left.
    await tab(/^Load changes/).click();
    assert.equal(await sub(/^About/).getAttribute('aria-selected'), 'true', 'each tab remembers');
    // The rest is in the ⋯ menu.
    await ws.getByRole('button', { name: 'More' }).click();
    for (const name of ['Open on GitHub', 'Check now', 'Wrap long lines ✓', 'Open in VS Code']) await page.getByRole('menuitem', { name, exact: true }).waitFor();
    await page.getByRole('menuitem', { name: 'Wrap long lines ✓' }).click();
    await sub(/^Files/).click();
    await ws.locator('.df-code.nowrap').waitFor();
    await ws.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Wrap long lines', exact: true }).click();
    await ws.locator('.df-code.wrap').waitFor();
    await ws.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Untrack' }).click();
    await page.waitForTimeout(200);
    assert.equal(untracked.length, 1, 'untrack asked');

    // A note on a line goes to the crew with the others, in one message.
    await file('diff.ts').click();
    await ws.locator('.df-line.add', { hasText: 'readCopy' }).first().click();
    await ws.locator('.df-notebox textarea').fill('Cache this read');
    // A line lands above it meanwhile: the note stays with its line, words and all.
    const src = path.join(copy, 'src', 'diff.ts');
    const was = fs.readFileSync(src, 'utf8');
    fs.writeFileSync(src, '// First.\n' + was);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await ws.locator('.df-line.noted[data-new="4"]', { hasText: 'readCopy' }).waitFor();
    assert.equal(await ws.locator('.df-notebox textarea').inputValue(), 'Cache this read');
    fs.writeFileSync(src, was);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await ws.locator('.df-line.noted[data-new="3"]', { hasText: 'readCopy' }).waitFor();
    await ws.getByRole('button', { name: 'Add note' }).click();
    await ws.locator('.df-pin', { hasText: 'Cache this read' }).waitFor();
    const tray = page.locator('.task-panel .notes-tray');
    await tray.locator('text=1 note on the changes').waitFor();
    await shoot('note');
    await tray.getByRole('button', { name: 'Send note' }).click();
    await tray.waitFor({ state: 'detached' });
    let sent = false;
    for (let i = 0; i < 25 && !sent; i++) {
      sent = (await call('GET', '/api/state')).messages.some((m) => m.taskId === task.id && m.role === 'user' && /diff\.ts, line \d+[\s\S]*Cache this read/.test(m.text));
      if (!sent) await page.waitForTimeout(400);
    }
    assert.ok(sent, 'the note went to the task as one message');
    // The answer to that note scrolls the chat, and a scroll closes any open menu: let it finish first.
    for (let i = 0; i < 100 && (await call('GET', '/api/state')).tasks.find((t) => t.id === task.id).busy; i++) await page.waitForTimeout(100);
    await calm(page);
    // Full screen and back keeps the file; ‹ Work closes it and brings the list back.
    await ws.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Full screen' }).click();
    await page.locator('.prw.aw-full .prw-file.on[data-path="src/diff.ts"]').waitFor();
    await page.waitForTimeout(400);
    await shoot('full');
    await page.keyboard.press('Escape');
    await ws.waitFor();
    // An artifact opened over the changes and closed leaves them as they were: the same view, the same file.
    await call('POST', `/api/tasks/${task.id}/messages`, { text: 'make an artifact called "Over it"' });
    const over = page.locator('.task-panel .artifact-card', { hasText: 'Over it' }).last();
    await over.waitFor({ timeout: 20000 });
    await ws.evaluate((el) => (el.__same = 1));
    await over.evaluate((el) => el.click());
    await page.locator('.aw.aw-full[aria-label="Over it"]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.aw[aria-label="Over it"]').waitFor({ state: 'detached' });
    assert.equal(await ws.evaluate((el) => el.__same), 1, 'the changes were there all along');
    await ws.locator('.prw-file.on[data-path="src/diff.ts"]').waitFor();
    await ws.getByRole('button', { name: 'Back to Work' }).click();
    await page.locator('.aw.prw').waitFor({ state: 'detached' });
    await page.locator('#side-panel .wrow.on').waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log('pr-workspace-e2e: ok. Shots in ' + shots);
} finally {
  await browser.close();
  server.kill();
}
