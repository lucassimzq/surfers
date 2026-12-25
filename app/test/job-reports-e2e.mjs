// What the app sends an agent never looks like something you said (shared/app-sent.ts, ui/app-sent.tsx): a background
// job's report joins the activity row of the turn it started, a job you stopped and notes get a quiet row, and a running
// job is in the strip over the message box, not in the chat. Measures that every row lines up. Screenshots go to $SHOTS.
// WebKit by default, BROWSER=chrome for Chrome. Run: npm run build && node test/job-reports-e2e.mjs   (or make job-reports-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { routeScene } from './scene-route.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-job-reports-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
// A crew with a repo: its work opens in a chat of its own.
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = testPort(6400, 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const T0 = Date.now() - 1800e3;
let n = 0;
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 }, colorScheme: 'light', deviceScaleFactor: 2 })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const scene = { tasks: [], messages: [], jobs: [], queued: [] };
  await routeScene(page, (s) => {
    for (const k of Object.keys(scene)) s[k] = [...scene[k], ...(s[k] || [])];
    s.settings = { ...s.settings, tipsSeen: ['first-task', 'first-ask'] };
  });
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  const made = await r.text();
  assert.ok(r.ok, made);
  const pid = JSON.parse(made).id;
  scene.tasks.push({ id: 'jt1', projectId: pid, title: 'Switch look', brief: 'Build the switch', agent: 'claude', model: '', effort: 'high', status: 'working', busy: false, line: 'Waiting on Full check…', steps: [], branch: '', dir: '', folders: [], worktrees: [], allowShell: false, createdAt: T0, updatedAt: T0, fromMessageId: 'jl1' });
  scene.messages.push({ id: 'jl1', projectId: pid, role: 'user', text: 'Build the switch', at: T0 - 60e3 }, { id: 'jc1', projectId: pid, role: 'card', text: '', cardTaskId: 'jt1', at: T0 - 30e3 });
  const msg = (role, text, more = {}) => { const m = { id: 'jm' + ++n, projectId: pid, taskId: 'jt1', role, text, at: T0 + n * 30e3, ...more }; scene.messages.push(m); return m; };
  /** Reports, then the run of the turn they started. */
  const turn = (secs, jobs, phases = [{ title: 'Ran commands', state: 'done', steps: ['Ran make check'], auto: true, startedAt: T0, endedAt: T0 + 5e3 }]) => {
    const id = 'jrun' + ++n;
    for (const j of jobs) msg('system', `${j.label} ${j.state}.`, { app: { kind: 'job', job: { id: 'job_' + n, ms: 1000, ...j, runId: id } } });
    msg('run', '', { id, run: { startedAt: T0, endedAt: T0 + secs * 1e3, live: false, phases } });
  };
  msg('assistant', "The project's full check is running now, and I'll confirm here when it finishes.");
  turn(14, [{ label: 'Full check', state: 'failed', exitCode: 2, tail: "make[2]: *** No rule to make target `check'.  Stop." }]);
  msg('assistant', 'The first full check failed because I started it from the wrong folder. It is running properly now.');
  turn(9, [{ label: 'Full check', state: 'passed', ms: 252e3, tail: 'Test Files  212 passed' }], []);
  msg('assistant', 'The full check passes.');
  turn(31, [{ label: 'Full check', state: 'passed' }, { label: 'iPhone tests', state: 'failed', tail: '1 failed' }, { label: 'Lint', state: 'passed' }]);
  msg('assistant', 'Two passed. The iPhone tests failed on one label, so I am fixing that now.');
  msg('system', 'You stopped Dev server.', { app: { kind: 'job', job: { id: 'job_s', label: 'Dev server', state: 'stopped', ms: 128e3, byYou: true } } });
  msg('system', 'From KL: Also cover the share sheet', { app: { kind: 'note', from: 'KL', words: 'Also cover the iPhone share sheet, and keep the same wording as on the Mac, so that both of them read the same way everywhere they show.' } });
  msg('system', 'Check the release', { app: { kind: 'followup', words: 'Check the release', at: T0 } });
  msg('user', 'Check whether the build finished', { scheduled: { at: T0 } });
  msg('assistant', "It did. I'm running the full check once more.");
  scene.jobs.push({ id: 'job_w', projectId: pid, taskId: 'jt1', label: 'Full check', command: 'make check', cwd: '', status: 'running', startedAt: Date.now() - 134e3, lastOutputAt: Date.now(), tail: 'queue.test.ts passed' });
  scene.queued.push({ id: 'qj', projectId: pid, taskId: 'jt1', kind: 'next', text: 'Lint passed after 9s.', app: { kind: 'job' }, createdAt: T0 });

  await page.goto(`http://127.0.0.1:${port}/?t=e2e`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  await page.locator('.crew-chat .wrow', { hasText: 'Switch look' }).first().click();
  const chat = page.locator('.task-focus');
  await chat.locator('.jobstrip').waitFor();
  await page.waitForTimeout(600);

  // Yours is only what you said.
  assert.deepEqual(await chat.locator('.bubble').evaluateAll((els) => els.map((e) => e.querySelector('p')?.textContent)), ['Check whether the build finished']);
  assert.match(await chat.locator('.sched-line').innerText(), /^Scheduled by you for \d/);
  const rows = await chat.locator('.run-sum').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
  assert.equal(rows.length, 6, rows.join(' | '));
  assert.deepEqual(rows.slice(0, 4), ['14s · Full check failed', '9s · Full check passed', '31s · 3 jobs finished, 1 failed', 'You stopped Dev server · 2m 8s']);
  assert.match(rows[4], /^KL sent a note: Also cover/);
  assert.match(rows[5], /^Follow-up it set for .+: Check the release$/);
  assert.match((await chat.locator('.jobstrip').innerText()).replace(/\s+/g, ' '), /^Full check 2m \d+s Stop$/);
  const words = await chat.innerText();
  assert.ok(!/job_|Carry on from here|exit code/.test(words), 'no ids or instructions in the chat');
  assert.equal(await page.locator('.qtray').count(), 0, "a report on its way isn't in your queue");
  assert.equal(await chat.locator('.pill-job-label').count(), 0, 'the pill steps aside while the strip says it');

  // Every row starts on the same line, and everything in it is centred on the row.
  const look = await chat.locator('.run-sum').evaluateAll((els) => els.map((e) => {
    const b = e.getBoundingClientRect(), mid = b.top + b.height / 2;
    const parts = [...e.querySelectorAll('svg, .run-line, .wdots, :scope > span:not([class])')].map((x) => { const r = x.getBoundingClientRect(); return { left: r.left, right: r.right, off: r.top + r.height / 2 - mid }; });
    return { left: b.left, h: b.height, right: b.right, parts, col: e.closest('.chatcol').getBoundingClientRect().right };
  }));
  for (const [i, l] of look.entries()) {
    assert.equal(l.left, look[0].left, `row ${i} starts where the others do`);
    assert.equal(l.h, look[0].h, `row ${i} is as tall as the others (${l.h} and ${look[0].h})`);
    assert.equal(l.parts[1].left, look[0].parts[1].left, `row ${i}: its icon is under the others`);
    assert.ok(l.right <= l.col, `row ${i} stays in the chat`);
    for (const p of l.parts) assert.ok(Math.abs(p.off) <= 0.5, `row ${i}: a part sits ${p.off}px off its middle`);
  }

  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  await shoot('closed');
  // Open: the output is one click away, several jobs are a list.
  await chat.locator('.run-sum').nth(0).click();
  assert.match(await chat.locator('.jobout-cap').first().innerText(), /^Last lines of output, exit code 2, ran for 1s$/);
  assert.match(await chat.locator('.jobout-log').first().innerText(), /No rule to make target/);
  await chat.locator('.run-sum', { hasText: '3 jobs finished' }).click();
  await chat.locator('.run-sum', { hasText: 'iPhone tests failed' }).click();
  await chat.locator('.jobout-log', { hasText: '1 failed' }).waitFor();
  await chat.locator('.scroll').evaluate((el) => (el.scrollTop = 0));
  await shoot('open');
  await chat.locator('.jobstrip-sum').click();
  await chat.locator('.jobstrip .jobout-log', { hasText: 'queue.test.ts passed' }).waitFor();
  await chat.locator('.scroll').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await shoot('waiting');
  assert.deepEqual(errors, []);
  console.log(`job-reports-e2e: ok (${engine}). Screenshots in ${shots}`);
} finally {
  await browser.close();
  server.kill();
}
