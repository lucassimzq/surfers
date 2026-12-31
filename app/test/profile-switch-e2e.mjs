// Switching between two profiles (this computer's own, "Work", and another computer's account, "Personal"): two real
// servers, a small stand-in relay between them, one window on Work. The hard case throughout: both hold the same ids, as
// when one Mac's data was moved to the other, so nothing but the profile itself tells them apart.
// Checks: no loading screen for an account that had time to load; you come back to the same chat, sidebar, panel, message
// and unsent text, and only what is new is fetched; switching as fast as the keys go, switching while a message is
// sent, while a reply is written and right after hiding a crew; a crew deleted, a computer gone offline or not answering,
// and an account removed while you were away; no painted frame shows one profile's words in the other, and none of the
// other account's words are on this computer's disk.
// Run: npm run build && node test/profile-switch-e2e.mjs   (or make profile-switch-e2e; BROWSER=chrome, SHOTS=<dir>)
import { testPort } from './test-port.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { calm } from './calm.mjs';
import { startFakeRelay } from './fake-relay.mjs';

const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { SHOTS } = process.env;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-switch-'));
const relay = await startFakeRelay();
relay.o.delay = 30; // each way, like two homes on the internet
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SURFERS_|AO_)/.test(k)));
const children = new Set();
const ports = { Personal: testPort(5800, 200), Work: testPort(6010, 200) };
// Every name, title and message of a profile has its mark in it, so words in the wrong place show.
const MARK = { Personal: 'Homeside', Work: 'Officeside' };

const until = async (what, f, ms = 15_000) => {
  for (const end = Date.now() + ms; ; ) {
    const v = await Promise.resolve().then(f).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out: ' + what);
    await new Promise((r) => setTimeout(r, 40));
  }
};
const ok = (cond, what) => (assert.ok(cond, what), console.log('ok  ' + what));

async function start(name) {
  const dataDir = path.join(root, name);
  const child = spawn('node', ['dist/server/main.js'], {
    cwd: APP,
    env: { ...env, HOME: root, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: dataDir, SURFERS_PORT: String(ports[name]), SURFERS_TOKEN: 'tok', SURFERS_FILE_SECRETS: '1', SURFERS_GH: 'off', SURFERS_RELAY_URL: relay.url, SURFERS_APP_VERSION: '9.9.9' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  children.add(child);
  await new Promise((res, rej) => (child.once('exit', (c) => rej(new Error(`${name} stopped (${c})`))), child.stdout.on('data', (d) => String(d).includes('Open:') && res())));
  const api = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${ports[name]}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${name} ${method} ${p}: ${r.status} ${j.error}`);
    return j;
  };
  const stop = async () => {
    child.removeAllListeners('exit');
    const gone = new Promise((r) => child.once('exit', r));
    child.kill('SIGTERM');
    if (!(await Promise.race([gone.then(() => true), new Promise((r) => setTimeout(r, 4000))]))) child.kill('SIGKILL');
    children.delete(child);
  };
  const state = async () => (await api('GET', '/api/state'));
  return { name, dataDir, api, stop, state };
}

/** Two crews and two projects with chats and tasks; the same ones, ids and all, in both profiles. */
async function seed() {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  g('init', '-q', '-b', 'main'), fs.writeFileSync(path.join(repo, 'a.md'), 'x'), g('add', '.'), g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x');
  const m = await start('Personal');
  const ids = [];
  for (const [n, folders] of [['crew 1'], ['crew 2'], ['project 1', [repo]], ['project 2', [repo]]]) ids.push((await m.api('POST', '/api/projects', { name: `MARK ${n}`, folders })).id);
  await m.api('PATCH', '/api/settings', { setupSeen: true });
  await m.stop();
  const file = path.join(m.dataDir, 'state.json');
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  const now = Date.now();
  s.messages = [], s.tasks = [];
  const chat = (projectId, taskId, n) => {
    for (let i = 0; i < n; i++) s.messages.push({ id: `m_${taskId || projectId}_${i}`, projectId, ...(taskId ? { taskId } : {}), role: i % 2 ? 'assistant' : 'user', ...(i % 2 ? {} : { delivery: 'read' }), text: `MARK message ${i}. ` + 'The crew checked the swell and waxed the boards before paddling out. '.repeat(2 + (i % 4)), at: now - 86_400_000 + i * 1000 });
  };
  ids.forEach((id) => chat(id, '', 60));
  ids.slice(2).forEach((projectId, p) => {
    for (let i = 0; i < 3; i++) {
      const id = `t_${p}_${i}`;
      s.tasks.push({ id, projectId, title: `MARK task ${p + 1}.${i + 1}`, brief: 'MARK brief', agent: 'claude', model: 'claude-fable-5-2', effort: 'medium', status: 'ready', busy: false, line: 'MARK line', steps: [], branch: '', dir: '', folders: [], worktrees: [], allowShell: false, createdAt: now - 9e6, updatedAt: now - 8e6, readyAt: now - 8e6, seenAt: now + 864e5 });
      chat(projectId, id, 40);
    }
  });
  // One pull request in both, under the same id. What it changed comes from page.route below.
  s.prs = [{ id: 'pr_same', projectId: ids[3], taskId: 't_1_2', folderName: 'repo', host: 'github', number: 7, url: 'https://github.com/me/repo/pull/7', title: 'MARK pull request', state: 'open', checks: 'pass', headSha: 'abc', branch: 'feature/x', base: 'main', mergeable: 'clean', updatedAt: now }];
  s.projects.forEach((p, i) => ((p.seenAt = now + 864e5), (p.lastActivity = now - i * 1000)));
  s.settings = { ...s.settings, setupSeen: true, tipsSeen: ['first-task', 'first-ask'] };
  const text = JSON.stringify(s);
  fs.cpSync(m.dataDir, path.join(root, 'Work'), { recursive: true, filter: (f) => !/secrets\.json$/.test(f) });
  for (const [name, mark] of Object.entries(MARK)) fs.writeFileSync(path.join(root, name, 'state.json'), text.replaceAll('MARK', mark));
  return { crew1: ids[0], crew2: ids[1], project1: ids[2], project2: ids[3] };
}

let browser;
try {
  const id = await seed();
  let [personal, work] = await Promise.all([start('Personal'), start('Work')]);
  const signIn = async (m, email) => {
    const { email: e } = await m.api('POST', '/api/relay/email', { email });
    await m.api('POST', '/api/relay/email/verify', { code: e.testCode });
  };
  await signIn(personal, 'home@example.com');
  await signIn(work, 'office@example.com');
  const { testCode } = await work.api('POST', '/api/remote-accounts/email/start', { email: 'home@example.com' });
  const far = await work.api('POST', '/api/remote-accounts/email/verify', { email: 'home@example.com', code: testCode, label: 'Personal' });
  const farIs = (online) => until(`Personal ${online ? 'online' : 'offline'}`, async () => !!(await work.api('GET', '/api/remote-accounts')).accounts[0]?.host?.online === online);
  await farIs(true);

  browser = process.env.BROWSER === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw.webkit.launch();
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  // Compact: folding a section is one of the things each account keeps (Classic has no sections to fold).
  await page.addInitScript(() => window === top && localStorage.setItem('surfers-side-look', 'compact'));
  const errors = [];
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  /** What the window asked the other computer for. */
  const asked = [];
  page.on('request', (r) => r.url().includes('/api/r/') && asked.push(r.url().replace(/.*\/api\/r\/[^/]+/, '')));
  /** Every state it asked for has been answered, and it asks for no more. */
  const waiting = new Set();
  let lastState = Date.now();
  page.on('request', (r) => r.url().includes('/state/window') && r.url().includes('/api/r/') && (waiting.add(r), (lastState = Date.now())));
  for (const ev of ['requestfinished', 'requestfailed']) page.on(ev, (r) => waiting.delete(r) && (lastState = Date.now()));
  const answered = () => until('every answer in', () => !waiting.size && Date.now() - lastState > 700);
  await page.goto(`http://127.0.0.1:${ports.Work}/?t=tok`);
  const side = page.locator('.side-scroll');
  await side.getByText('Officeside crew 1').first().waitFor();

  // Watches every painted frame: whose words are on screen, and whether they are all of the profile it says it is.
  await page.evaluate((MARK) => {
    const w = (window.__watch = { mixed: [], loading: 0, who: '' });
    const words = () => document.body.innerText + ' ' + [...document.querySelectorAll('input,textarea')].map((x) => x.value).join(' ');
    const look = () => {
      // With no other account there is no switcher, and it is Work.
      const who = document.querySelector('[data-account-line]:not([data-account-line="local"])') ? 'Personal' : 'Work';
      const other = MARK[who === 'Work' ? 'Personal' : 'Work'];
      const text = words();
      if (text.includes(other)) w.mixed.push(`${who} shows: ${text.slice(Math.max(0, text.indexOf(other) - 40), text.indexOf(other) + 60)}`);
      if (document.querySelector('[data-remote-state="loading"]')) w.loading++;
      w.who = text.includes(MARK[who]) ? who : '';
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, MARK);
  const keys = { Work: 'Control+Meta+1', Personal: 'Control+Meta+2' };
  const go = async (who) => {
    await page.keyboard.press(keys[who]);
    await page.waitForFunction((who) => window.__watch.who === who, who, { polling: 'raf' });
  };
  /** Where you are: the sidebar's folded sections, the chat, the message at the top of it and how far down it sits, the panel, the text. */
  const place = () => page.evaluate(() => {
    const box = document.querySelector('.g-panel .scroll') || document.querySelector('.main .chatbody .scroll');
    const top = box.getBoundingClientRect().top;
    const row = [...box.querySelectorAll('[data-msg]')].find((r) => r.getBoundingClientRect().bottom > top + 1);
    return {
      side: [...document.querySelectorAll('.side-h-fold[aria-expanded="false"]')].map((x) => x.textContent).join(),
      chat: (document.querySelector('.g-panel .task-pill') || document.querySelector('.main .head-pill'))?.textContent,
      at: `${row.dataset.msg} ${Math.round(row.getBoundingClientRect().top - top)}`,
      end: Math.round(box.scrollHeight - box.clientHeight - box.scrollTop) < 3,
      panel: !!document.querySelector('.panel.open, .panel:not(.closed)'),
      text: [...document.querySelectorAll('.composer .rich')].pop()?.textContent,
    };
  });
  const scrollUp = async (sel, dy) => {
    const b = await page.locator(sel).first().boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.wheel(0, -20);
    await page.mouse.wheel(0, -dy);
    await page.waitForFunction((sel) => { const e = document.querySelector(sel); const same = e.scrollTop === window.__top; window.__top = e.scrollTop; window.__still = same ? (window.__still || 0) + 1 : 0; return window.__still > 6 && e.scrollHeight - e.clientHeight - e.scrollTop > 100; }, sel, { polling: 'raf' });
  };
  const box = () => page.locator('.composer .rich').last();
  const mixed = async (what) => assert.deepEqual(await page.evaluate(() => window.__watch.mixed.splice(0, 3)), [], what + ': one profile’s words in the other');
  const shot = async (name) => SHOTS && (fs.mkdirSync(SHOTS, { recursive: true }), await page.screenshot({ path: path.join(SHOTS, name + '.png') }));

  // 1. It loaded by itself a few seconds after the window opened, so the first switch waits for nothing.
  await until('Personal loaded in the background', () => asked.some((u) => u === '/state/window'));
  await page.waitForLoadState('networkidle').catch(() => {});
  await go('Personal');
  assert.equal(await page.evaluate(() => window.__watch.loading), 0);
  ok(true, 'the first switch shows Personal with no loading screen');

  // 2. A place in each: Personal in a crew's chat, scrolled up, with unsent text; Work in a task of a project, scrolled
  // up, with Crews folded in the sidebar, the side panel open and unsent text.
  await side.getByText('Homeside crew 2').first().click();
  await calm(page);
  await box().click();
  await page.keyboard.type('Homeside note');
  await scrollUp('.main .chatbody .scroll', 900);
  const home1 = await place();
  await go('Work');
  const crews = page.locator('.side-h[data-section=crews] .side-h-fold');
  await crews.click();
  await side.getByText('Officeside project 2').first().click();
  await page.locator('#side-panel').getByText('Officeside task 2.2').first().click();
  await page.locator('.g-panel [data-msg]').first().waitFor();
  await calm(page);
  await box().click();
  await page.keyboard.type('Officeside note');
  await page.locator('.task-pill').first().click();
  await calm(page);
  await scrollUp('.g-panel .scroll', 700);
  const work1 = await place();
  assert.notEqual(home1.chat, work1.chat);
  assert.ok(!home1.end && !work1.end && home1.text && work1.text && work1.side === 'Crews' && !home1.side, JSON.stringify([home1, work1]));
  asked.length = 0;
  await go('Personal');
  assert.deepEqual(await place(), home1);
  await go('Work');
  // The very first frame: nothing slides or fades in.
  assert.deepEqual(await place(), work1);
  await shot('work-back');
  ok(true, 'both come back to the same sidebar, chat, message, panel and unsent text');
  await until('it asked what is new', () => asked.some((u) => u.startsWith('/state/window')));
  assert.deepEqual(asked.filter((u) => u.startsWith('/state/window') && !u.includes('since=')), []);
  ok(true, 'and only what is new is fetched');
  await mixed('back and forth');

  // 3. As fast as the keys go, then a mix of short waits.
  for (let i = 0; i < 12; i++) await page.keyboard.press(keys[i % 2 ? 'Work' : 'Personal']);
  await page.waitForFunction(() => window.__watch.who === 'Work', null, { polling: 'raf' });
  assert.deepEqual(await place(), work1);
  for (const ms of [0, 16, 40, 5, 90, 25, 60, 10]) (await page.keyboard.press(keys.Personal)), await page.waitForTimeout(ms), await page.keyboard.press(keys.Work), await page.waitForTimeout(ms / 2);
  assert.deepEqual(await place(), work1);
  await go('Personal');
  assert.deepEqual(await place(), home1);
  await mixed('fast switching');
  ok(true, 'fast switching keeps both places and mixes nothing');

  // 4. A message sent in Personal, and gone to Work before the answer: it arrives once, there only, and nothing is said.
  await box().click();
  await page.keyboard.press('Meta+A');
  await page.keyboard.type('Homeside hello, sent on the way out');
  await page.keyboard.press('Enter');
  await page.keyboard.press(keys.Work);
  const got = async (m) => (await m.state()).messages.filter((x) => x.role === 'user' && x.text.includes('sent on the way out')).length;
  await until('the message in Personal', async () => (await got(personal)) === 1);
  await page.waitForFunction(() => window.__watch.who === 'Work', null, { polling: 'raf' });
  assert.equal(await got(work), 0);
  assert.equal(await page.locator('.toast').count(), 0);
  assert.equal((await place()).text, work1.text);
  await go('Personal');
  await page.getByText('Homeside hello, sent on the way out').first().waitFor();
  assert.equal((await place()).text, '');
  assert.equal(await page.locator('.main [data-msg]').filter({ hasText: 'sent on the way out' }).count(), 1);
  ok(true, 'a message sent on the way out arrives once, in Personal only, with no error in Work');

  // 5. A reply being written in Personal, in the chat that has the same id in Work.
  await until('the crew done with that', async () => !(await personal.state()).projects.find((p) => p.id === id.crew2).leadBusy);
  await page.keyboard.type('Homeside long answer please');
  await page.keyboard.press('Enter');
  await page.locator('.live-reply').waitFor();
  await go('Work');
  await crews.click();
  await side.getByText('Officeside crew 2').first().click();
  await page.locator('.main .head-pill').filter({ hasText: 'Officeside crew 2' }).waitFor();
  const same = () => page.evaluate(() => document.body.innerText.includes('This is the fake engine, so this long answer'));
  for (let i = 0; i < 10; i++) assert.equal(await same(), false), await page.waitForTimeout(50);
  await go('Personal');
  await page.locator('.live-reply, [data-msg]').filter({ hasText: 'This is the fake engine, so this long answer' }).first().waitFor();
  await until('the reply written to the end', async () => (await personal.state()).messages.some((m) => m.role === 'assistant' && m.text.includes('That is all for now.')), 30_000);
  await page.locator('[data-msg]').filter({ hasText: 'That is all for now.' }).waitFor();
  await page.locator('.live-reply').waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-msg]').filter({ hasText: 'That is all for now.' }).count(), 1);
  assert.equal((await work.state()).messages.some((m) => m.text.includes('That is all for now.')), false);
  await mixed('a reply being written');
  ok(true, 'a reply being written shows in Personal only, goes on while you are away, and is there once');

  // 6. Something you can undo, done on the way out: it holds for Personal only, and its Undo doesn't follow you.
  await side.getByText('Homeside crew 1').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide from sidebar' }).click();
  await page.locator('.toast').filter({ hasText: 'Hid Homeside crew 1' }).waitFor();
  await go('Work');
  assert.equal(await page.locator('.toast').count(), 0);
  const hidden = async (m) => !!(await m.state()).projects.find((p) => p.id === id.crew1).hiddenFromSidebar;
  await until('hidden in Personal', () => hidden(personal));
  assert.equal(await hidden(work), false);
  await mixed('hiding a crew');
  ok(true, 'hiding a crew in Personal leaves the one with the same id in Work alone');

  // 7. While you are in Work: a new message there, and the crew you had open is deleted.
  await go('Personal');
  await side.getByText('Homeside crew 1').first().waitFor({ state: 'hidden' });
  await go('Work');
  await personal.api('DELETE', `/api/projects/${id.crew2}`);
  await personal.api('POST', `/api/projects/${id.project1}/messages`, { text: 'Homeside news from the phone' });
  await go('Personal');
  await until('the deleted crew gone', async () => !(await page.evaluate(() => document.body.innerText)).includes('Homeside crew 2'));
  await page.locator('.main .head-pill').filter({ hasText: 'Homeside project' }).waitFor();
  assert.equal(await page.locator('.toast').count(), 0);
  await side.getByText('Homeside project 1').first().click();
  await page.locator('.main [data-msg]').filter({ hasText: 'Homeside news from the phone' }).waitFor();
  await go('Work');
  assert.ok((await work.state()).projects.some((p) => p.id === id.crew2));
  await side.getByText('Officeside crew 2').first().waitFor();
  await mixed('a crew deleted meanwhile');
  ok(true, 'what changed while you were away is there: a deleted crew is gone, a new message shows');

  // 7b. The PR viewer, open on the same pull request in both: each shows its own files, also when you left while they
  // were still being read, and coming back opens the file you had open.
  let slow = 0;
  await page.route('**/prs/pr_same/**', async (r) => {
    const u = new URL(r.request().url());
    const mark = u.pathname.includes('/api/r/') ? 'Homeside' : 'Officeside';
    const what = u.pathname.split('/').pop();
    const file = (n) => ({ path: `${mark}-${n}.md`, added: 1, removed: 0, status: 'M', v: '1' });
    const text = (path) => ({ diff: `@@ -1 +1 @@\n+${mark} words of ${path}` });
    if (slow) await new Promise((go) => setTimeout(go, slow));
    const json = { changes: { source: 'copy', taskId: 't_1_2', folderName: 'repo', branch: 'feature/x', baseBranch: 'main', files: [1, 2, 3, 4, 5].map(file) }, diffs: { files: [1, 2, 3, 4, 5].map((n) => ({ path: `${mark}-${n}.md`, ...text(`${mark}-${n}.md`) })) }, file: text(u.searchParams.get('path')), details: { checks: [], reviews: [], comments: [], body: '', author: 'me', commits: 1, additions: 2, deletions: 0, behindBy: 0, at: Date.now() } }[what];
    await r.fulfill({ json: json || {} }).catch(() => {});
  });
  const viewer = page.locator('.prw');
  const code = (words) => viewer.locator('.df-code').filter({ hasText: words }).waitFor();
  const openPr = async (mark) => {
    await side.getByText(`${mark} project 2`).first().click();
    await page.locator('#side-panel').getByText(`${mark} task 2.3`).first().click();
    await page.locator('.task-panel [data-changes]').click();
    await code(`${mark} words of ${mark}-1.md`);
  };
  await openPr('Officeside');
  await viewer.getByRole('option', { name: /Officeside-2/ }).click();
  await code('Officeside words of Officeside-2.md');
  await go('Personal');
  await openPr('Homeside');
  assert.ok(asked.some((u) => /pr_same\/diffs\?max=\d+$/.test(u)), 'less at once from the other computer');
  for (let i = 0; i < 3; i++) {
    await go('Work');
    await code('Officeside words of Officeside-2.md');
    await go('Personal');
    await code('Homeside words of Homeside-1.md');
  }
  slow = 150;
  for (const ms of [0, 60, 170, 20, 320]) (await go('Work')), await page.waitForTimeout(ms), await go('Personal'), await page.waitForTimeout(ms / 2);
  await code('Homeside words of Homeside-1.md');
  await go('Work');
  await code('Officeside words of Officeside-2.md');
  slow = 0;
  await mixed('the PR viewer');
  await shot('work-pr');
  await viewer.getByRole('button', { name: 'Back to Work' }).click();
  await side.getByText('Officeside crew 2').first().click();
  ok(true, 'the PR viewer shows each profile its own files, at the file you had open');

  // 7c. An artifact open in both: docked in Personal, full screen in Work. Each comes back the way it was, and closing
  // Work's closes it there only.
  const made = async (m, mark) => {
    await m.api('POST', `/api/projects/${id.project1}/messages`, { text: `make an artifact called "${mark} page"` });
    await until(mark + ' page', async () => (await m.state()).messages.some((x) => x.role === 'artifact'), 20_000);
  };
  await made(personal, 'Homeside'), await made(work, 'Officeside');
  const openPage = async (mark) => {
    await side.getByText(`${mark} project 1`).first().click();
    const card = page.locator('.main .artifact-card').filter({ hasText: `${mark} page` }).first();
    await card.waitFor();
    await card.evaluate((el) => el.click());
    await page.locator('.aw.aw-full').waitFor();
  };
  await go('Work'), await openPage('Officeside');
  await go('Personal'), await openPage('Homeside');
  await page.locator('.aw').getByRole('button', { name: 'Dock to right' }).click();
  await page.locator('.aw.aw-split').waitFor();
  await go('Work');
  await page.locator('.aw.aw-full[aria-label="Officeside page"]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.aw').waitFor({ state: 'detached' });
  await go('Personal');
  await page.locator('.aw.aw-split[aria-label="Homeside page"]').waitFor();
  await page.locator('.aw').getByRole('button', { name: 'Close' }).click();
  await page.locator('.aw').waitFor({ state: 'detached' });
  await go('Work');
  assert.equal(await page.locator('.aw').count(), 0);
  await mixed('an artifact open in both');
  await side.getByText('Officeside crew 2').first().click();
  ok(true, 'an artifact open in each profile comes back docked or full screen as it was, and closes there only');

  // 8. Personal's computer goes offline while you are in it, and comes back: today's offline screen, then your place.
  await go('Personal');
  await side.getByText('Homeside project 2').first().click();
  await page.locator('#side-panel').getByText('Homeside task 2.1').first().click();
  await page.locator('.g-panel [data-msg]').first().waitFor();
  await calm(page);
  await box().click();
  await page.keyboard.type('Homeside half');
  await scrollUp('.g-panel .scroll', 600);
  const home2 = await place();
  await personal.stop();
  await page.locator('[data-remote-state="offline"]').waitFor();
  await go('Work').catch(() => {});
  personal = await start('Personal');
  await farIs(true);
  await go('Personal');
  await page.locator('.g-panel [data-msg]').first().waitFor();
  assert.deepEqual(await place(), home2);
  ok(true, 'offline and back: the same place');

  // 9. Online, but it doesn't answer: the copy shows, the line says it is connecting, then that it isn't answering.
  await until('live', () => page.locator('[data-account-line="live"]').count());
  await go('Work');
  await answered();
  relay.o.deaf = [...relay.devices.values()].find((d) => d.kind === 'mac' && d.accountId === [...relay.devices.values()].find((v) => v.kind === 'viewer').accountId).id;
  await go('Personal');
  assert.deepEqual(await place(), home2);
  await page.locator('[data-account-line="loading"]').waitFor({ timeout: 12_000 });
  await page.locator('[data-remote-state="error"]').waitFor({ timeout: 25_000 });
  relay.o.deaf = '';
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.locator('[data-account-line="live"]').waitFor();
  assert.deepEqual(await place(), home2);
  ok(true, 'a computer that doesn’t answer says so, and Try again brings your place back');

  // 10. The account is removed (as it is when you sign out there) while you are in it: back to Work, as it was left.
  await mixed('offline, not answering');
  await work.api('DELETE', `/api/remote-accounts/${far.id}`);
  await page.waitForFunction(() => window.__watch.who === 'Work', null, { polling: 'raf' });
  await page.locator('.toast').filter({ hasText: 'Disconnected' }).waitFor();
  assert.equal((await place()).chat.includes('Officeside crew 2'), true);
  await mixed('the account removed');
  ok(true, 'a removed account sends you back to Work');

  // 11. Nothing of Personal was written on this computer: not by the window, not by its server.
  const saved = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
  assert.ok(saved.includes('Officeside note'), saved);
  assert.ok(!saved.includes('Homeside') && !saved.includes('ra_'), saved);
  await work.stop();
  const files = fs.readdirSync(work.dataDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));
  assert.deepEqual(files.filter((f) => fs.readFileSync(f).includes('Homeside')), []);
  ok(true, 'nothing of Personal is on this computer’s disk');
  assert.deepEqual(errors, []);
  console.log('all good');
} finally {
  await browser?.close();
  for (const c of children) c.kill('SIGKILL');
  await relay.close();
}
