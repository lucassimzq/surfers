// The PR workspace on the fake engine in Chromium: a task's PRs pill opens every pull request beside the chat (no
// sheet over the window), with checks (a failed one's log), the files straight from the task's copy with a review
// comment on its line, reviews, "Not in a PR yet" work, Untrack, and Esc to close. The host's answers (checks,
// reviews) are stand-ins; the changes are the real copy's. SHOTS=dir keeps screenshots.
// Run: npm run build && node test/pr-workspace-e2e.mjs   (or make pr-workspace-e2e; BROWSER=chrome for Chrome)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testPort } from './test-port.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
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
server.kill();
await new Promise((r) => server.on('exit', r));

// Pull requests the fake engine never makes, added to the saved state (docs: the fake engine fills no PRs).
const state = JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8'));
const now = Date.now();
state.prs = [
  { id: 'pr_open', projectId: p.id, taskId: task.id, folderName: 'surfers', host: 'github', number: 231, url: 'https://github.com/me/surfers/pull/231', title: 'Load changes from the local copy', state: 'open', checks: 'fail', headSha: 'abc', branch: task.branch, base: 'main', mergeable: 'clean', updatedAt: now },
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
const browserName = process.env.BROWSER === 'chrome' ? { channel: 'chrome' } : {};
const browser = await chromium.launch(browserName);
try {
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
    await ctx.addInitScript(([pid, tid]) => {
      localStorage.setItem('surfers-project', pid);
      localStorage.setItem('surfers-opened', JSON.stringify({ [pid]: tid }));
    }, [p.id, task.id]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const untracked = [];
    await page.route('**/api/prs/pr_open/details*', (r) => r.fulfill({ json: details }));
    await page.route('**/api/prs/pr_done/details*', (r) => r.fulfill({ json: { prId: 'pr_done', checks: [], reviews: [], comments: [], at: now } }));
    await page.route('**/api/prs/pr_done/changes', (r) => r.fulfill({ json: { source: 'host', taskId: task.id, folderName: 'surfers', baseBranch: 'main', merged: true, files: [{ path: 'src/cache.ts', added: 12, removed: 2, status: 'M', patch: '@@ -1,2 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;' }] } }));
    await page.route('**/api/prs/*/checks/55/log', (r) => r.fulfill({ json: { text: ' FAIL  test/diff.test.ts > lists files fast\n  AssertionError: expected 412 to be below 200\n   ❯ test/diff.test.ts:48:22\nerror: Process completed with exit code 1.' } }));
    await page.route('**/api/prs/*/untrack', (r) => (untracked.push(r.request().url()), r.fulfill({ json: { ok: true } })));
    await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
    await page.locator('.task-panel').waitFor();

    // A job's pull requests and changes open beside its talk from the pill over its message box (owner, 2026-12-23):
    // no Changes button in its header.
    assert.equal(await page.locator('.task-panel .g-phead').getByRole('button', { name: 'Changes' }).count(), 0, 'no Changes button in the header');
    const changesBtn = page.locator('.task-panel .pills .pr-pill');
    assert.equal((await changesBtn.innerText()).replace(/\s+/g, ' '), 'PR #231 Needs a fix');
    await changesBtn.click();
    const ws = page.locator('.aw.prw.aw-split');
    await ws.waitFor();
    assert.equal(await page.locator('.fv-dim').count(), 0, 'no sheet over the window');
    assert.equal(await changesBtn.getAttribute('aria-expanded'), 'true', 'Changes shows pressed');
    // Beside the talk: the task panel moves left, the workspace on its right (measured once the slide settles).
    await page.waitForTimeout(500);
    const panelBox = await page.locator('.g-panel.g-promoted').boundingBox();
    const wsBox = await ws.boundingBox();
    assert.ok(wsBox.x >= panelBox.x + panelBox.width - 1, 'workspace sits right of the talk');

    // Tabs: rich 2-line pills (title + repo #number) for 2–4 entries: open PR, local relay work, merged PR last.
    await ws.getByRole('tab', { name: /relay · not in a PR/ }).waitFor();
    const tabTexts = await ws.locator('.prw-tab').allInnerTexts();
    assert.equal(tabTexts.length, 3);
    assert.ok(tabTexts[0].includes('Load changes from the local copy') && tabTexts[0].includes('surfers #231'));
    assert.ok(tabTexts[1].includes('relay · not in a PR'));
    assert.ok(tabTexts[2].includes('Cache PR status per commit') && tabTexts[2].includes('surfers #229'));

    // A failing PR opens on Checks, with the failed one's log.
    await ws.locator('.prw-log', { hasText: 'AssertionError' }).waitFor();
    assert.ok(await ws.getByRole('button', { name: 'Merge' }).isDisabled(), 'no merge while checks fail');
    await ws.getByRole('button', { name: 'Fix checks' }).waitFor();
    await ws.getByRole('button', { name: 'Open on GitHub' }).waitFor();
    await ws.locator('.prw-branch-pill', { hasText: 'main' }).waitFor();
    await ws.locator('.prw-strip', { hasText: '4 behind main' }).waitFor();
    await page.screenshot({ path: path.join(shots, `prw-checks-${scheme}.png`) });

    // Files come from the copy, uncommitted change included, with the review comment on its line and Wrap on by default.
    await ws.getByRole('tab', { name: /^Files/ }).click();
    await ws.getByRole('option', { name: /diff\.ts/ }).click();
    await ws.locator('.df-code.wrap').waitFor();
    await ws.getByRole('button', { name: 'Wrap' }).waitFor();
    await ws.locator('.df-line.add', { hasText: 'readCopy' }).waitFor();
    await ws.locator('.prw-cmt', { hasText: 'Is readCopy cached?' }).waitFor();
    await page.screenshot({ path: path.join(shots, `prw-files-${scheme}.png`) });

    await ws.getByRole('tab', { name: /^Reviews/ }).click();
    await ws.locator('.prw-review', { hasText: 'asked for changes' }).waitFor();
    await ws.getByRole('tab', { name: /^Overview/ }).click();
    await ws.locator('.prw-banner', { hasText: '4 commits behind main' }).waitFor();
    await page.screenshot({ path: path.join(shots, `prw-overview-${scheme}.png`) });

    // Work in no pull request yet, from the relay copy.
    await ws.getByRole('tab', { name: /relay · not in a PR/ }).click();
    await ws.getByRole('button', { name: 'Open PR' }).waitFor();
    await ws.getByRole('option', { name: /FAKE_CHANGE\.md/ }).waitFor();

    // A merged one shows its files from the host.
    await ws.getByRole('tab', { name: /surfers #229/ }).click();
    await ws.getByRole('tab', { name: /^Files/ }).click();
    await ws.locator('.df-line.add', { hasText: 'const c = 4;' }).waitFor();

    // Untrack is in the ⋯ menu.
    await ws.getByRole('tab', { name: /surfers #231/ }).click();
    await ws.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Untrack' }).click();
    await page.waitForTimeout(200);
    assert.equal(untracked.length, 1, 'untrack asked');

    // A note on a line goes to the crew with the others, in one message.
    await ws.getByRole('tab', { name: /surfers #231/ }).click();
    await ws.getByRole('tab', { name: /^Files/ }).click();
    await ws.getByRole('option', { name: /diff\.ts/ }).click();
    const line = ws.locator('.df-line.add', { hasText: 'readCopy' }).first();
    await line.click();
    await ws.locator('.df-notebox textarea').fill('Cache this read');
    await ws.getByRole('button', { name: 'Add note' }).click();
    await ws.locator('.df-pin', { hasText: 'Cache this read' }).waitFor();
    const tray = page.locator('.task-panel .notes-tray');
    await tray.locator('text=1 note on the changes').waitFor();
    if (scheme === 'dark') await page.screenshot({ path: path.join(shots, 'prw-note-dark.png') });
    await tray.getByRole('button', { name: 'Send note' }).click();
    await tray.waitFor({ state: 'detached' });
    let sent = false;
    for (let i = 0; i < 25 && !sent; i++) {
      sent = (await call('GET', '/api/state')).messages.some((m) => m.taskId === task.id && m.role === 'user' && /diff\.ts, line \d+[\s\S]*Cache this read/.test(m.text));
      if (!sent) await page.waitForTimeout(400);
    }
    assert.ok(sent, 'the note went to the task as one message');
    // Changes again hides it.
    await changesBtn.click();
    await page.locator('.aw.prw').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log('pr-workspace-e2e: ok. Shots in ' + shots);
} finally {
  await browser.close();
  server.kill();
}
