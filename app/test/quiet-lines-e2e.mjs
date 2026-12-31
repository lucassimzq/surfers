// Quieter chats (owner, 2026-12-31): a pull request is one line that says how it stands, a turn's data changes are one
// line that opens to each with Undo, and what the app does to itself isn't said. Chats from before are tidied the same
// way when the app starts. On the fake engine with an older chat put in its state; WebKit by default (what the Mac app
// runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/quiet-lines-e2e.mjs   (or make quiet-lines-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
import { calm } from './calm.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-quiet-'));
const data = path.join(root, 'data');
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const port = testPort(7450, 200);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: data, SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
const start = async () => {
  const s = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => s.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  return s;
};
const stop = (s) => new Promise((r) => (s.once('exit', r), s.kill()));
const call = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body && JSON.stringify(body) });
  assert.ok(r.ok, `${method} ${p}: ${r.status}`);
  return r.json();
};
const state = () => call('GET', '/api/state');

// A project whose task is done working, then an older chat in its place.
const repo = path.join(root, 'website');
fs.mkdirSync(repo);
const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo });
git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'a.md'), 'a\n'); git('add', '.'); git('commit', '-q', '-m', 'init');
let server = await start();
const project = await call('POST', '/api/projects', { name: 'Otter', folders: [repo] });
await call('POST', `/api/projects/${project.id}/messages`, { text: 'Fix the login button' });
let task;
for (let i = 0; i < 300 && task?.status !== 'ready'; i++) {
  await new Promise((r) => setTimeout(r, 100));
  task = (await state()).tasks.find((t) => t.projectId === project.id);
}
assert.equal(task?.status, 'ready');
// Two changes in the live store, so Undo has something to take back.
const steps = [];
for (const [id, summary] of [['button', '1 row changed · Login button'], ['tests', '1 row changed · Login tests']]) {
  await call('POST', `/api/projects/${project.id}/data/mutate`, { collection: 'launch', op: 'upsert', items: [{ id, done: true }], summary });
}
await stop(server);
const file = path.join(data, 'state.json');
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const history = fs.readFileSync(path.join(data, 'stores', project.id, 'changes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
history.slice(-2).forEach((h) => steps.push({ entryId: h.id, collection: 'launch', summary: h.summary, rev: h.rev }));
const why = 'No fix pushed: GitHub never gave the iPhone job a machine. I looked at its last three runs and nothing in the code is involved.';
let at = Date.now() - 60_000;
const m = (role, text, over = {}) => ({ id: 'old' + at, projectId: project.id, taskId: task.id, role, text, at: at++, ...over });
s.messages = s.messages.filter((x) => x.taskId !== task.id).concat([
  m('system', 'Ran the setup command in website: npm ci (7s)'),
  m('assistant', 'Found it: the button had a fixed width. I’m fixing it and opening a pull request.'),
  m('system', 'Pull request opened.'),
  m('system', 'Auto-merge armed in Surfers (squash) for #42 — will merge as soon as checks pass while your Mac is awake.'),
  m('system', 'website #42: a check is failing.'),
  m('system', 'Autofix try 1 of 3: Tests failed on website #42. Fixing it.'),
  m('system', 'website #42: checks pass.'),
  m('data', '', { dataChange: steps[0] }), m('data', '', { dataChange: steps[1] }),
  m('system', 'website #42: checks pass.'),
  m('system', 'Auto-merged pull request #42 (squash) after checks passed.'),
  m('assistant', 'Done. The button now fits every screen size, and the change is merged.'),
  m('user', 'And the footer?'),
  m('system', 'Interjected mid-turn.'),
  m('system', 'Checking on its background work (1 of 5).'),
  m('assistant', 'That one is on its own pull request.'),
  m('system', `Autofix stopped on website #43. ${why}`),
]);
Object.assign(s.tasks.find((t) => t.id === task.id), { hasChanges: false, report: { files: [], notes: 1 } });
s.notes = (s.notes || []).concat({ id: 'n1', projectId: project.id, text: 'Buttons are ink', source: 'From a task', status: 'kept', at, unseen: true });
fs.writeFileSync(file, JSON.stringify(s));

server = await start();
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => /ResizeObserver loop/.test(e.message) || errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await calm(page);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  await page.locator('.side .prow', { hasText: 'Otter' }).first().click();
  await page.locator('#side-panel .wrow-t').first().click();
  const chat = page.locator('.task-focus .chatcol');
  await chat.locator('.pr-line').first().waitFor();
  await calm(page);

  // Nine lines of the first pull request and its data are two; what the app did to itself is gone.
  assert.deepEqual(await chat.locator('.pr-line').allInnerTexts(), ['#42 Merged', '#43 needs you. No fix pushed: GitHub never gave the iPhone job a machine.']);
  assert.doesNotMatch(await chat.innerText(), /setup command|Interjected|Checking on|checks pass|Autofix|Finished|Ended/);
  assert.equal(await chat.locator('.report').count(), 0, 'no card for a finish with nothing in it');
  const line = chat.locator('.run-sum', { hasText: 'Updated launch, 2 changes' });
  assert.equal(await line.count(), 1);
  // Every line's words start on the same edge as the replies.
  const lefts = await chat.evaluate((c) => [...c.querySelectorAll('.pr-line b, .run-sum .run-line')].map((x) => {
    const r = document.createRange(); r.selectNodeContents(x); return r.getBoundingClientRect().left;
  }));
  const reply = await chat.locator('.reply p').first().evaluate((p) => { const r = document.createRange(); r.selectNodeContents(p); return r.getBoundingClientRect().left; });
  for (const x of lefts) assert.ok(Math.abs(x - reply) <= 0.6, `words start at ${x}, the reply at ${reply}`);
  await shoot('task');

  // It opens to each change; Undo takes back that one and the line counts what still holds.
  await line.click();
  const rows = chat.locator('.data-steps li');
  assert.deepEqual(await rows.locator('span').allInnerTexts(), ['1 row changed · Login button', '1 row changed · Login tests']);
  await rows.nth(1).getByRole('button', { name: 'Undo' }).click();
  await chat.locator('.run-sum', { hasText: 'Updated launch, 1 change' }).waitFor();
  assert.equal(await rows.nth(1).locator('em').innerText(), 'Undone');
  // So does a long reason.
  await chat.locator('.pr-line .run-sum').click();
  assert.match(await chat.locator('.pr-line .run-note-text').innerText(), /nothing in the code is involved/);
  await shoot('open');
  await page.setViewportSize({ width: 760, height: 820 });
  await calm(page);
  await shoot('narrow');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'nothing runs off the side');
  await page.setViewportSize({ width: 1280, height: 820 });
  await calm(page);

  // Memory marks nothing as New.
  await page.getByRole('button', { name: /^Back/ }).first().click();
  await calm(page);
  if (!(await page.locator('[data-ps-more="memory"]').count())) await page.locator('.head-pill').click();
  const details = page.getByRole('tab', { name: 'Details' });
  if (await details.count()) await details.click();
  await page.locator('[data-ps-more="memory"]').click();
  await page.locator('#side-panel .pn-file', { hasText: 'Older notes' }).click();
  await page.locator('.mem-main .note', { hasText: 'Buttons are ink' }).waitFor();
  assert.equal(await page.locator('.mem-new, .newtag').count(), 0);
  await shoot('memory');
  // The record still has every old line.
  assert.equal((await state()).messages.filter((x) => x.taskId === task.id && x.quiet).length, 9);
  assert.deepEqual(errors, []);
  console.log('quiet lines e2e: all good. Screenshots in', shots);
} finally {
  await browser.close();
  server.kill();
}
