// Review fixes for the speed sweep's window work, in WebKit (BROWSER=chrome for Chrome), on the fake engine with a
// made-up long chat (long-chat-scene.mjs). Each part is one review finding; run some with: node test/review-e2e.mjs lazy rows
// Run: npm run build && node test/review-e2e.mjs   (or make review-e2e)
import assert from 'node:assert/strict';
import { longChat, frames, pw } from './long-chat-scene.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const want = process.argv.slice(2);
const parts = {};
const part = (name, fn) => (parts[name] = fn);
const res = {};

// 1. A screen whose script file fails to load shows a small message with Try again in place; the window stays.
part('lazy', async () => {
  let block = true;
  const { page, errors, stop } = await longChat({
    pairs: 10,
    before: async (page) => {
      await page.route(/\/assets\/settings-[^/]+\.js$/, (route) => (block ? route.abort('connectionrefused') : route.continue()));
    },
  });
  try {
    await page.waitForTimeout(2500); // the idle preload has failed by now
    await page.keyboard.press('Meta+Comma');
    await page.waitForTimeout(800);
    const r = {
      sideStays: await page.locator('.side').count(),
      alert: await page.getByRole('alert').filter({ hasText: /couldn.t open/i }).count(),
    };
    block = false;
    await page.getByRole('button', { name: 'Try again' }).click({ timeout: 3000 }).catch(() => {});
    r.settingsAfterRetry = await page.locator('[role=dialog][aria-label="Settings"]').waitFor({ timeout: 5000 }).then(() => true, () => false);
    r.errors = errors.filter((e) => !/Importing a module script failed|Failed to fetch dynamically|error loading dynamically/i.test(e));
    res.lazy = r;
    assert.equal(r.sideStays, 1, 'the window stays when a screen file fails');
    assert.equal(r.alert, 1, 'a small message says it could not open');
    assert.ok(r.settingsAfterRetry, 'Try again opens it once the file loads');
  } finally { await stop(); }
});

// 1b. Escape while a slow screen file is still on the way cancels the open.
part('lazy-escape', async () => {
  const { page, stop } = await longChat({
    pairs: 10,
    before: async (page) => {
      await page.route(/\/assets\/settings-[^/]+\.js$/, async (route) => { await new Promise((r) => setTimeout(r, 3000)); await route.continue(); });
    },
  });
  try {
    await page.keyboard.press('Meta+Comma');
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(4000);
    res.lazyEscape = { settingsOpen: await page.locator('[role=dialog][aria-label="Settings"]').count() };
    assert.equal(res.lazyEscape.settingsOpen, 0, 'Escape while the file loads cancels the open');
  } finally { await stop(); }
});

// 2. In dev mode (Vite, React StrictMode, as `make dev` runs it) the window gets its state and follows changes.
part('dev', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-dev-'));
  const port = testPort(5800, 300);
  const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
  delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
  const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
  const { createServer } = await import(path.join(APP, 'node_modules/vite/dist/node/index.js'));
  const react = (await import(path.join(APP, 'node_modules/@vitejs/plugin-react/dist/index.js'))).default;
  let vite, browser;
  try {
    await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
    const call = async (m, p, b) => (await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: b ? JSON.stringify(b) : undefined })).json();
    await call('POST', '/api/projects', { name: 'Dev crew', kind: 'bot', folders: [] });
    vite = await createServer({ configFile: false, root: path.join(APP, 'src/ui'), cacheDir: path.join(root, 'vite-cache'), plugins: [react()], logLevel: 'silent', server: { host: '127.0.0.1', port: port + 300, strictPort: true, proxy: { '/api/': `http://127.0.0.1:${port}` } } });
    await vite.listen();
    browser = process.env.BROWSER === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw.webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port + 300}/?t=e2e`);
    const crew = (name) => page.locator('.side button', { hasText: name }).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
    const r = { firstState: await crew('Dev crew') };
    await call('POST', '/api/projects', { name: 'Second crew', kind: 'bot', folders: [] });
    r.followsChanges = await crew('Second crew');
    res.dev = r;
    assert.ok(r.firstState, 'dev mode gets the state');
    assert.ok(r.followsChanges, 'dev mode follows changes');
  } finally {
    await browser?.close(); await vite?.close(); server.kill();
  }
});

// 3. Rows drawn once and kept (Same) still redraw when what they show changes: a routine card, an app's access card,
// a memory line, a task card's PR pill, the PR dot in a task chat, faces and names after a rename.
part('rows', async () => {
  const T = Date.now() - 3600e3;
  const NOW = Date.now();
  const sc = { rid: '', mcp: false, checks: 'pending', note: true, conflicts: false };
  const hdr = { 'content-type': 'application/json', 'x-surfers-token': 'e2e' };
  const { page, errors, stop, call, pid } = await longChat({
    pairs: 20,
    before: async (page, port) => {
      const s = await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: hdr })).json();
      sc.rid = (await (await fetch(`http://127.0.0.1:${port}/api/routines`, { method: 'POST', headers: hdr, body: JSON.stringify({ projectId: s.projects[0].id, name: 'Morning', prompt: 'say hi', schedule: { kind: 'daily', hour: 9 } }) })).json()).id;
    },
    mutate: (s, pid) => {
      s.tasks.push({ id: 'wt1', projectId: pid, title: 'Tidy the login page', brief: 'x', agent: 'claude', model: '', effort: 'medium', status: 'ready', busy: false, line: '', steps: [], branch: 'fix/w', dir: '', folders: [], worktrees: [], allowShell: false, createdAt: T, updatedAt: T });
      s.messages.push({ id: 'rtmsg', projectId: pid, role: 'routine', routine: { routineId: sc.rid }, text: 'Morning', at: NOW - 5000 });
      s.messages.push({ id: 'acc1', projectId: pid, role: 'access', access: { kind: 'app', why: 'To read your issues', app: 'Linear', status: 'open' }, text: '', at: NOW - 4000 });
      s.messages.push({ id: 'mem1', projectId: pid, role: 'memory', memory: { kind: 'saved', noteId: 'n1', text: 'Likes tea' }, text: '', at: NOW - 3000 });
      if (sc.note) s.notes.push({ id: 'n1', projectId: pid, text: 'Likes tea', at: T });
      s.messages.push({ id: 'wcard', projectId: pid, role: 'card', cardTaskId: 'wt1', text: '', at: NOW - 1000 });
      s.messages.push({ id: 'tu1', projectId: pid, taskId: 'wt1', role: 'user', text: 'Tidy it', at: T + 1000 });
      s.messages.push({ id: 'tr1', projectId: pid, taskId: 'wt1', role: 'assistant', text: 'Opened https://github.com/a/b/pull/3', at: T + 2000 });
      s.prs.push({ id: 'pr1', projectId: pid, taskId: 'wt1', folderName: 'kl', host: 'github', number: 3, url: 'https://github.com/a/b/pull/3', title: 'Tidy', state: 'open', checks: sc.checks, ...(sc.conflicts ? { mergeable: 'conflicts' } : {}), ...(sc.merged ? { state: 'merged' } : {}), updatedAt: T });
      if (sc.mcp) s.mcpServers = [...(s.mcpServers || []), { id: 'mcp1', name: 'Linear', key: 'linear', kind: 'remote', url: 'https://x', transport: 'http', secrets: [], useBy: 'all' }];
    },
  });
  const lead = '[aria-label="Chat"]';
  const CARD = `${lead} :is(.wrow, .task-card)`;
  const changed = async () => { await page.evaluate(() => window.__changed()); await page.waitForTimeout(700); };
  const txt = (sel) => page.locator(sel).first().innerText({ timeout: 3000 }).catch(() => null);
  const cls = (sel) => page.locator(sel).first().getAttribute('class', { timeout: 3000 }).catch(() => null);
  const r = {};
  try {
    // The routine card is one line that opens a drawer with its buttons.
    await page.locator(`${lead} .rt-line`).first().click();
    const btn = `${lead} .rt-drawer .rt-actions .btn.quiet`;
    r.routine = { before: await txt(btn) };
    await page.locator(btn).first().click();
    await page.waitForTimeout(1200);
    r.routine.after = await txt(btn);
    r.routine.enabled = (await call('GET', '/api/routines')).find((x) => x.id === sc.rid)?.enabled;
    await page.locator(btn).first().click();
    await page.waitForTimeout(1200);
    r.routine.enabledAfter2nd = (await call('GET', '/api/routines')).find((x) => x.id === sc.rid)?.enabled;
    r.access = { before: await txt(`${lead} .access-card .answers .btn`) };
    sc.mcp = true; await changed();
    r.access.after = await txt(`${lead} .access-card .answers .btn`);
    r.memory = { before: await page.locator(`${lead} .mem-line .linkbtn`, { hasText: 'Edit' }).count() };
    sc.note = false; await changed();
    r.memory.after = await page.locator(`${lead} .mem-line .linkbtn`, { hasText: 'Edit' }).count();
    // The thread strip no longer repeats PRs (threads.tsx CountPills); the PRs pill and the PR link in the task chat still follow it.
    sc.conflicts = true; await changed();
    await page.locator(`${lead} :is(.wrow, .task-card .card-title)`).last().evaluate((el) => el.click());
    await page.locator('[aria-label="Task"] .reply .pr-link').first().waitFor({ timeout: 5000 });
    const pr = async () => `${await txt('[aria-label="Task"] .pr-pill')}, ${/pr-(ready|merged|quiet)/.exec(await cls('[aria-label="Task"] .reply .pr-link'))?.[1]}`;
    r.pr = [await pr()];
    sc.conflicts = false; sc.checks = 'pass'; await changed();
    r.pr.push(await pr());
    sc.merged = true; await changed();
    r.pr.push(await pr());
    await call('PATCH', `/api/projects/${pid}`, { name: 'Kuala' });
    await page.waitForTimeout(1500);
    r.rename = {
      lead: await page.locator('.head-pill h1').evaluateAll((els) => [...new Set(els.map((e) => e.textContent))]),
      side: await page.locator('.prow-name').evaluateAll((els) => [...new Set(els.map((e) => e.textContent))]),
    };
    r.errors = errors;
  } finally { await stop(); }
  res.rows = r;
  assert.notEqual(r.routine.after, r.routine.before, 'the routine card shows Pause took');
  assert.equal(r.routine.enabled, false, 'Pause paused it');
  assert.equal(r.routine.enabledAfter2nd, true, 'a second click resumes it, not pauses again');
  assert.notEqual(r.access.after, r.access.before, 'the access card shows the app connected');
  assert.deepEqual([r.memory.before, r.memory.after], [1, 0], 'the memory line drops Edit when its note goes');
  assert.deepEqual(r.pr.map((x) => x.replace(/\s+/g, ' ')), ['PR #3 Has conflicts, ready', 'PR #3 Ready to merge, ready', 'PR #3 Merged, merged'], 'the pill and the link in the task chat follow their PR');
  assert.ok(!r.rename.lead.includes('KL') && r.rename.lead.includes('Kuala'), `lead header shows the new name (${r.rename.lead})`);
  assert.ok(!r.rename.side.includes('KL') && r.rename.side.includes('Kuala'), `sidebar shows the new name (${r.rename.side})`);
  assert.deepEqual(r.errors, [], 'no page errors');
});

// 4. A fully drawn chat, read from its very top, keeps its oldest rows (and your place) while replies arrive.
part('keep-top', async () => {
  const { page, stop, reply, sc } = await longChat({ pairs: 60 });
  try {
    const rows = () => page.locator(`${sc} .feed > [data-msg]`).count();
    // Draw it all, as ⌘F does, then go to the very top with the wheel (your own scrolling).
    await page.locator(sc).evaluate((el) => window.dispatchEvent(new CustomEvent('surfers-reveal', { detail: { root: el } })));
    await frames(page, 4);
    const b = await page.locator(sc).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    for (let i = 0; i < 80 && (await page.locator(sc).evaluate((el) => el.scrollTop)) > 0; i++) { await page.mouse.wheel(0, -3000); await page.waitForTimeout(40); }
    const first = () => page.locator(`${sc} .feed > [data-msg]`).first().getAttribute('data-msg');
    const top = () => page.locator(`${sc} [data-msg="q0"]`).evaluate((el) => Math.round(el.getBoundingClientRect().top)).catch(() => null);
    const r = { rowsBefore: await rows(), firstBefore: await first(), topBefore: await top(), tops: [] };
    for (let i = 0; i < 30; i++) { await reply('Reply number ' + i + ' arrives while you read the top.'); await page.waitForTimeout(120); if (i % 5 === 4) r.tops.push(await top()); }
    await page.waitForTimeout(500);
    r.rowsAfter = await rows();
    r.firstAfter = await first();
    r.topAfter = await top();
    res.keepTop = r;
    assert.equal(r.firstAfter, r.firstBefore, 'the oldest row stays drawn');
    assert.ok(r.rowsAfter >= r.rowsBefore + 30, `rows only grow (${r.rowsBefore} -> ${r.rowsAfter})`);
    assert.ok([...r.tops, r.topAfter].every((t) => t !== null && Math.abs(t - r.topBefore) <= 2), `what you read stays put (${r.topBefore}: ${r.tops} ${r.topAfter})`);
  } finally { await stop(); }
});

// 5. Pressing on the scroll bar draws the whole chat first, so a drag moves through it like any long page.
part('scrollbar', async () => {
  const { page, stop, sc } = await longChat({ pairs: 210 });
  try {
    const rows = () => page.locator(`${sc} .feed > [data-msg]`).count();
    const b = await page.locator(sc).boundingBox();
    const sb = await page.locator(sc).evaluate((el) => ({ w: el.offsetWidth - el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight }));
    const x = b.x + b.width - Math.max(3, sb.w / 2);
    const thumbH = Math.max(20, (sb.ch * sb.ch) / sb.sh);
    const r = { rowsBefore: await rows() };
    await page.mouse.move(x, b.y + b.height - thumbH / 2 - 2);
    await page.mouse.down();
    await frames(page, 4);
    r.rowsOnPress = await rows();
    await page.evaluate(() => { window.__fr = []; let l = performance.now(); const f = (t) => { window.__fr.push(t - l); l = t; if (window.__fr.length < 400) requestAnimationFrame(f); }; requestAnimationFrame(f); });
    for (let i = 0; i < 30; i++) { await page.mouse.move(x, b.y + b.height - thumbH / 2 - 2 - i * 8); await page.waitForTimeout(16); }
    await page.mouse.up();
    await page.waitForTimeout(300);
    const fr = await page.evaluate(() => window.__fr);
    r.rowsAfterDrag = await rows();
    r.framesOver50 = fr.filter((f) => f > 50).length;
    res.scrollbar = r;
    assert.ok(r.rowsBefore < 200, `the chat opens drawing its newest part (${r.rowsBefore})`);
    assert.ok(r.rowsOnPress >= 400, `pressing on the scroll bar draws the whole chat (${r.rowsOnPress})`);
    assert.equal(r.rowsAfterDrag, r.rowsOnPress, 'dragging adds nothing more');
    if (process.env.SMOOTH_STRICT !== '0') assert.ok(r.framesOver50 <= 1, `dragging stays smooth (${r.framesOver50} frames over 50 ms)`);
  } finally { await stop(); }
});

// 7. A long group feed (500 threads) and a long thread (500 messages) draw their newest part, like a long chat, so
// they open fast; scrolling up reaches the oldest. Before: 628 ms and 887 ms to open, all 500 drawn.
part('groups', async () => {
  const T = Date.now() - 864e5;
  const para = (i) => `Post ${i}: the quick brown fox jumps over the lazy dog while the surfers wait for the next set.\n\nA second line for post ${i}, so each one is a few lines tall.`;
  const out = {};
  for (const variant of ['as built']) {
    const { page, stop } = await longChat({
      pairs: 5,
      mutate: (s, pid) => {
        s.groups = [...(s.groups || []), { id: 'gbig', name: 'Crew room', members: [pid], createdAt: T, lastActivity: T + 1e6, lastLine: 'x', seenAt: Date.now() + 864e5 }];
        const threads = [];
        for (let i = 0; i < 500; i++) {
          threads.push({ id: 'th' + i, groupId: 'gbig', title: i === 499 ? 'Big thread' : 'Thread ' + i, createdAt: T + i * 1000, lastActivity: T + i * 1000, lastLine: 'x', seenAt: Date.now() + 864e5, steps: 0, stepLimit: 10 });
          s.messages.push({ id: 'gp' + i, projectId: 'gbig', groupId: 'gbig', threadId: 'th' + i, role: 'user', text: para(i), at: T + i * 1000 });
        }
        for (let i = 0; i < 500; i++) s.messages.push({ id: 'gm' + i, projectId: 'gbig', groupId: 'gbig', threadId: 'th499', role: i % 2 ? 'assistant' : 'user', ...(i % 2 ? { botId: pid } : {}), text: para(i), at: T + 600e3 + i * 1000 });
        s.threads = [...(s.threads || []), ...threads];
      },
    });
    try {
      const click = (sel) => page.evaluate((sel) => { const b = document.querySelector(sel); const t = performance.now(); b.click(); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(Math.round(performance.now() - t))))); }, sel);
      const opens = [];
      for (let i = 0; i < 3; i++) {
        // KL is a project and the group lives in Crews: the rail's Crews button opens the group (the only chat there).
        await page.locator('.rail-btn[data-space="projects"]').click(); await page.waitForTimeout(400);
        opens.push(await page.evaluate(() => { const b = document.querySelector('.rail-btn[data-space="crews"]'); const t = performance.now(); b.click(); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(Math.round(performance.now() - t))))); }));
        await page.waitForTimeout(600);
      }
      const feedPosts = await page.locator('.g-feed > .g-post').count();
      const threadOpen = await click('.g-post[data-thread="Big thread"] .g-post-stat').catch(() => -1);
      await page.waitForTimeout(800);
      const threadMsgs = await page.locator('.g-threadcol > .g-msg').count();
      // Typing in the thread's box with 500 messages above.
      await page.evaluate(() => { window.__k = []; window.addEventListener('keydown', () => { const t = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => window.__k.push(performance.now() - t))); }, true); });
      const box = page.locator('.g-thread-body ~ * [role="textbox"], [aria-label*="hread"] [role="textbox"]').last();
      await box.click().catch(() => {});
      await page.keyboard.type('typing in a long thread', { delay: 50 });
      const k = (await page.evaluate(() => window.__k)).sort((a, b) => a - b);
      // Up to the oldest post with the wheel.
      const fb = await page.locator('.scroll:has(> .g-feed)').first().boundingBox();
      await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2);
      for (let i = 0; i < 300 && !(await page.locator('.g-post[data-thread="Thread 0"]').count()); i++) { await page.mouse.wheel(0, -3000); await page.waitForTimeout(30); }
      const reachedOldest = (await page.locator('.g-post[data-thread="Thread 0"]').count()) === 1;
      out[variant] = { feedOpenMs: opens.sort((a, b) => a - b)[1], feedPosts, reachedOldest, threadOpenMs: threadOpen, threadMsgs, typingMs: Math.round(k[Math.floor(k.length / 2)] || 0) };
    } finally { await stop(); }
  }
  res.groups = out;
  console.log(JSON.stringify(out));
  const a = out['as built'];
  assert.ok(a.feedPosts <= 100, `the long feed draws its newest posts (${a.feedPosts})`);
  assert.ok(a.threadMsgs <= 100, `the long thread draws its newest messages (${a.threadMsgs})`);
  assert.ok(a.reachedOldest, 'scrolling up reaches the oldest post');
  if (process.env.SMOOTH_STRICT === '0') return; // the times below are for a real Mac
  assert.ok(a.feedOpenMs <= 250, `the long group feed opens fast (${a.feedOpenMs} ms, was 628)`);
  assert.ok(a.threadOpenMs > 0 && a.threadOpenMs <= 250, `the long thread opens fast (${a.threadOpenMs} ms, was 887)`);
});

// 8. Typing after a click on the sidebar's empty part goes to the chat's box (or the column clicked before), and
// letters typed when a box takes the keyboard again land at the end of its draft.
part('focus', async () => {
  const T = Date.now() - 3600e3;
  const { page, stop } = await longChat({
    pairs: 20,
    mutate: (s, pid) => {
      s.tasks.push({ id: 'wt1', projectId: pid, title: 'Tidy the login page', brief: 'x', agent: 'claude', model: '', effort: 'medium', status: 'ready', busy: false, line: '', steps: [], branch: 'fix/w', dir: '', folders: [], worktrees: [], allowShell: false, createdAt: T, updatedAt: T });
      s.messages.push({ id: 'wcard', projectId: pid, role: 'card', cardTaskId: 'wt1', text: '', at: Date.now() - 1000 });
    },
  });
  const chatBox = page.locator('[aria-label="Chat"] [role="textbox"]');
  const taskBox = page.locator('[aria-label="Task"] [role="textbox"]');
  // The sidebar's empty part: below its last row.
  const sideEmpty = async () => {
    const b = await page.locator('nav.side').boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height - 90);
  };
  const r = {};
  try {
    // Caret: a draft, the keyboard taken away, then letters typed.
    await chatBox.click();
    await page.keyboard.type('bb');
    await sideEmpty();
    await page.keyboard.type('dd');
    await page.waitForTimeout(300);
    r.draft = (await chatBox.innerText()).trim();
    // A task opens beside the chat and takes the keyboard; then a click in the sidebar's empty part.
    await page.locator('.wrow, .task-card .card-title').last().evaluate((el) => el.click());
    await taskBox.waitFor();
    await page.waitForTimeout(500);
    await sideEmpty();
    await page.keyboard.type('qq');
    await page.waitForTimeout(300);
    r.afterSideToChat = (await chatBox.innerText()).includes('qq');
    r.afterSideToTask = (await taskBox.innerText()).includes('qq');
    // Clicked in the task, then the sidebar: typing goes back to the task.
    await page.locator('[aria-label="Task"] .feed').first().click({ position: { x: 20, y: 20 } });
    await sideEmpty();
    await page.keyboard.type('ww');
    await page.waitForTimeout(300);
    r.taskAfterTaskClick = (await taskBox.innerText()).includes('ww');
    // The task closes (Escape in its empty box): the chat's box takes the keyboard again, with its draft.
    await taskBox.click();
    await page.keyboard.press('Meta+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Escape');
    r.taskClosed = (await page.locator('[aria-label="Task"]').count()) === 0;
    await page.waitForTimeout(600);
    await page.keyboard.type('ee');
    await page.waitForTimeout(300);
    r.draftAfterClose = (await chatBox.innerText()).trim();
  } finally { await stop(); }
  res.focus = r;
  assert.equal(r.draft, 'bbdd', 'letters typed later land at the end of the draft');
  assert.ok(r.draftAfterClose.endsWith('ee'), `letters typed when the box takes the keyboard again land at the end (${r.draftAfterClose})`);
  console.log(JSON.stringify(r));
  // box-focus.ts: the box that opened last (the task beside the chat) keeps the keyboard; the sidebar is no column.
  assert.ok(r.afterSideToTask && !r.afterSideToChat, 'after a click in the sidebar, typing stays with the task that opened last');
  assert.ok(r.taskAfterTaskClick, 'after a click in the task and then the sidebar, typing goes to the task');
});

const only = want.length ? want : Object.keys(parts);
for (const n of only) await parts[n]();
console.log(JSON.stringify(res, null, 1));
console.log('Review fixes hold.');
