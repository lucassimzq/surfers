// Sending a message from the end of a chat never moves it up: the view ends at the very end, on your message and
// then the reply. Every way of sending is tried, in the lead chat and in a task: Enter, the Send button, a decision
// card, a Next step, writing while the agent is still working, writing under a "N new" line, and writing to a merged task.
// Runs the built app on the fake engine in WebKit (what the Mac app runs in), or BROWSER=chrome.
// The test serves a long lead chat and a long task chat on top of the real state, as chat-scroll-e2e does.
// Run: npm run build && node test/chat-send-e2e.mjs   (or make chat-send-e2e). TRACE=1 prints what moved the chat.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { routeScene } from './scene-route.mjs';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const TRACE = !!process.env.TRACE;
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-send-'));
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
// BROWSER=chrome uses the Chrome installed on this Mac.
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const port = testPort(6300, 360); // below 6665-6669, which Node's fetch refuses
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const call = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  assert.ok(r.ok, await r.clone().text());
  return r.json();
};

// ---------- the chats the test serves ----------
const T0 = Date.now() - 3 * 3600e3;
// Older messages put before the real ones: eight exchanges in the lead chat, and the same in the task once it exists.
const scene = { pid: '', taskId: '', lead: [], task: [], seenAt: undefined, next: false };
let n = 0;
const msg = (role, extra = {}) => ({ id: 'sm' + ++n, projectId: scene.pid, role, text: '', at: T0 + n * 60e3, ...extra });
const para = (i, k) => Array.from({ length: k }, (_, j) => `Paragraph ${j + 1} of reply ${i}. The fake engine wrote this so the chat is long enough to scroll; it says what changed and why, in a few plain sentences.`).join('\n\n');
const exchanges = (extra) => Array.from({ length: 8 }, (_, i) => [msg('user', { text: `Msg ${i + 1}: what about part ${i + 1}?`, ...extra }), msg('assistant', { text: para(i + 1, 2 + (i % 3)), ...extra })]).flat();
const NEXT = [{ label: 'What is this project about, in one line?' }];

const res = {};
const fails = [];
try {
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctxB.newPage();
  await page.addInitScript((trace) => {
    // Lets the test say "changed" as the server does, next to the real event stream.
    const Real = window.EventSource; const all = [];
    window.EventSource = function (url) { const es = new Real(url); all.push(es); return es; };
    window.__changed = () => all.forEach((es) => es.onmessage?.({ data: 'changed' }));
    // TRACE=1: every time a script moves a chat, with where it came from.
    window.__moves = [];
    if (!trace) return;
    const log = (el, how, to) => el.classList?.contains('scroll') && window.__moves.push({ t: Math.round(performance.now()), how, from: Math.round(el.scrollTop), to: Math.round(to), max: el.scrollHeight - el.clientHeight, stack: (new Error().stack || '').split('\n').slice(2, 6).map((s) => s.trim().replace(/https?:\/\/[^/]+\/assets\//, '')).join(' < ') });
    const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    Object.defineProperty(Element.prototype, 'scrollTop', { get: d.get, set(v) { log(this, 'scrollTop=', v); d.set.call(this, v); }, configurable: true });
    const st = Element.prototype.scrollTo;
    Element.prototype.scrollTo = function (...a) { log(this, 'scrollTo ' + (a[0]?.behavior || ''), a[0]?.top ?? a[1]); return st.apply(this, a); };
    const siv = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (...a) { const sc = this.closest?.('.scroll'); if (sc) log(sc, 'scrollIntoView', -1); return siv.apply(this, a); };
  }, TRACE);
  // The scene goes on top of the real state, through the window's own small-change route (scene-route.mjs).
  await routeScene(page, (s) => {
    if (scene.pid) {
      // By time, so replies the test adds later land among the real ones where they belong.
      s.messages = [...scene.lead, ...scene.task, ...s.messages].sort((a, b) => a.at - b.at);
      if (scene.seenAt !== undefined) s.projects = s.projects.map((p) => (p.id === scene.pid ? { ...p, seenAt: scene.seenAt } : p));
      // The lead's newest reply offers next steps, as real replies often do.
      const last = [...s.messages].reverse().find((m) => m.projectId === scene.pid && !m.taskId && (m.role === 'assistant' || m.role === 'user'));
      if (scene.next && last?.role === 'assistant' && !last.text.includes('[!CHOOSE]')) last.next = NEXT;
      s.settings = { ...s.settings, tipsSeen: ['first-task', 'first-ask'] };
    }
  });
  scene.pid = (await call('POST', '/api/projects', { name: 'KL', folders: [dir] })).id ?? (await call('GET', '/api/state')).projects.find((p) => p.name === 'KL').id;
  scene.lead = exchanges();
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  await page.locator('.reply').first().waitFor();
  await page.waitForTimeout(600);
  res.engine = engine;

  const settle = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30)))));
  const push = async (ms = 120) => { await page.evaluate(() => window.__changed()); await page.waitForTimeout(ms); await settle(); };
  // After every painted frame: how far the chat moved up since the frame before. Getting shorter at the end (steps
  // folding when a turn ends, the message box shrinking back) takes the position with it and isn't a move up.
  await page.evaluate(() => {
    window.__w = null;
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      const w = window.__w;
      if (!w) return;
      const top = w.el.scrollTop; const max = w.el.scrollHeight - w.el.clientHeight;
      w.up = Math.max(w.up, w.top - top - Math.max(0, w.max - max));
      w.top = top; w.max = max;
      w.frames.push([Math.round(performance.now() - w.t0), Math.round(top), Math.round(max - top)]);
    };
    const f = () => { ch.port2.postMessage(0); requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });
  const lead = '[aria-label="Chat"] .scroll';
  const taskSc = '[aria-label="Task"] .scroll';
  const gapOf = (sel) => page.locator(sel).first().evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
  const wheelToEnd = async (sel) => {
    const b = await page.locator(sel).first().boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    for (let i = 0; i < 80 && (await gapOf(sel)) > 0; i++) { await page.mouse.wheel(0, 800); await page.waitForTimeout(40); }
    await page.mouse.wheel(0, 200);
  };
  /**
   * One way of sending, from the very end of the chat: `send` does it, `done` waits for the reply to have come in.
   * The chat must be longer than the view, must never move up while the message and the reply arrive, and must
   * end at the very end with your message there.
   */
  const sending = async (name, sel, send, { done, wait = 900, fromAbove = false } = {}) => {
    if (fromAbove) await page.mouse.wheel(0, -700);
    else await wheelToEnd(sel);
    await page.waitForTimeout(wait); // long enough after the wheel that nothing counts as your own scrolling
    const before = await page.locator(sel).first().evaluate((el) => {
      window.__moves.length = 0;
      window.__w = { el, top: el.scrollTop, max: el.scrollHeight - el.clientHeight, up: 0, frames: [], t0: performance.now() };
      return { gap: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop), tall: el.scrollHeight > el.clientHeight * 1.5, users: el.querySelectorAll('.bubble').length };
    });
    await send();
    if (done) await done();
    await page.waitForTimeout(1600);
    await settle();
    const out = await page.locator(sel).first().evaluate((el) => {
      const w = window.__w; window.__w = null;
      return { up: Math.round(w.up), gap: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop), users: el.querySelectorAll('.bubble').length, frames: w.frames, moves: window.__moves.slice() };
    });
    res[name] = { startGap: before.gap, up: out.up, endGap: out.gap, sent: out.users - before.users };
    if (TRACE) { console.log('\n== ' + name, JSON.stringify(res[name])); console.log(out.frames.filter((f, i, a) => !i || f[1] !== a[i - 1][1] || f[2] !== a[i - 1][2]).map((f) => f.join('/')).join('  ')); for (const m of out.moves) console.log('  ', m.t, m.how, m.from, '->', m.to, 'max', m.max, m.stack); }
    const bad = [];
    if (!before.tall) bad.push('the chat is not longer than the view');
    if (!fromAbove && before.gap > 1) bad.push(`did not start at the end (${before.gap}px off)`);
    if (fromAbove && before.gap < 300) bad.push(`did not start further up (${before.gap}px from the end)`);
    if (out.users <= before.users) bad.push('nothing was sent');
    if (out.up > 4) bad.push(`the chat moved up ${out.up}px`);
    if (out.gap > 1) bad.push(`it ended ${out.gap}px above the end`);
    if (bad.length) fails.push(`${name}: ${bad.join(', ')}`);
  };
  const leadBox = page.getByRole('textbox', { name: 'Message KL' });
  // The agent has finished its turn (the lead, or the task once there is one to ask about).
  const idle = async (taskId) => {
    for (let i = 0; i < 200; i++) {
      const st = await call('GET', '/api/state');
      const busy = taskId ? st.tasks.find((t) => t.id === taskId).busy : st.projects.find((p) => p.id === scene.pid).leadBusy;
      if (!busy) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('the agent never finished');
  };
  const replyAfter = (sel, count, taskId) => async () => { await page.waitForFunction(([sel, count]) => document.querySelectorAll(sel + ' .reply').length > count, [sel, count], { timeout: 20000 }); await idle(taskId); };
  const replies = (sel) => page.locator(sel + ' .reply').count();

  // ---------- the lead chat ----------
  await sending('lead: Enter', lead, async () => { await leadBox.fill('what is this project about?'); await leadBox.press('Enter'); }, { done: replyAfter(lead, await replies(lead)) });

  // The message box becomes your bubble (ui/lift.ts): a picture starts as the box, goes straight to the bubble and is
  // gone once it is there, also when the saved copy takes over on the way. With Reduce motion it is simply there.
  const lifted = async (words) => {
    await wheelToEnd(lead);
    await page.waitForTimeout(900);
    await leadBox.fill(words);
    await calm(page);
    await page.evaluate((words) => {
      const r = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, h: b.height }; };
      const seen = (window.__lift = { box: r(document.querySelector('[aria-label="Chat"] .composer')), frames: [] });
      const t0 = performance.now();
      const look = () => {
        const el = [...document.querySelectorAll('[aria-label="Chat"] .user-msg > .bubble')].filter((e) => e.textContent.includes(words)).at(-1);
        const pic = document.querySelectorAll('.lift');
        if (el) seen.frames.push({ t: Math.round(performance.now() - t0), n: pic.length, pic: pic[0] && r(pic[0]), to: r(el), hidden: getComputedStyle(el).visibility === 'hidden' });
        if (performance.now() - t0 < 1500) requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, words);
    await leadBox.press('Enter');
    await page.waitForTimeout(1600);
    await idle();
    return page.evaluate(() => window.__lift);
  };
  const { box: boxAt, frames: up } = await lifted('what does the lift look like?');
  const way = up.filter((f) => f.pic);
  if (TRACE) console.log('lift', JSON.stringify(way));
  const near = (a, b, px) => Math.abs(a - b) <= px;
  assert.ok(way.length > 3, 'the box becomes the bubble: ' + JSON.stringify(up.slice(0, 6)));
  assert.ok(near(way[0].pic.l, boxAt.l, 60) && near(way[0].pic.r, boxAt.r, 4) && near(way[0].pic.t, boxAt.t, 12), 'it starts as the box: ' + JSON.stringify([boxAt, way[0].pic]));
  way.forEach((f, k) => assert.ok(f.n === 1 && f.hidden && (!k || (f.pic.t <= way[k - 1].pic.t + 0.5 && f.pic.l >= way[k - 1].pic.l - 0.5)), 'one picture, straight to its place: ' + JSON.stringify([way[k - 1], f])));
  const end = way.at(-1);
  assert.ok(near(end.pic.l, end.to.l, 1.5) && near(end.pic.r, end.to.r, 1.5) && near(end.pic.t, end.to.t, 1.5) && near(end.pic.h, end.to.h, 1.5), 'and ends on the bubble: ' + JSON.stringify(end));
  assert.ok(up.at(-1).n === 0 && !up.at(-1).hidden, 'which then shows itself');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal((await lifted('and with less motion?')).frames.filter((f) => f.pic || f.hidden).length, 0, 'with Reduce motion it is simply there');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // A long draft makes the message box tall; sending shrinks it again, which resizes the chat above it.
  await sending('lead: Send button, tall message box', lead, async () => {
    await leadBox.fill('what is this project about?\n\nline 2\n\nline 3\n\nline 4\n\nline 5');
    await page.waitForTimeout(900);
    await page.locator('[aria-label="Chat"] button.send').click();
  }, { done: replyAfter(lead, await replies(lead)) });

  // A reply that offers next steps: tapping one sends it.
  scene.next = true; await push(200);
  await sending('lead: Next step', lead, async () => { await page.locator(lead + ' .reply .next button').first().click(); }, { done: replyAfter(lead, await replies(lead)) });
  scene.next = false; await push(200);

  // A decision card: tapping an option sends it, and the card goes quiet.
  await leadBox.fill('which way should we go?'); await leadBox.press('Enter');
  await page.locator(lead + ' .choose .choice').first().waitFor({ timeout: 20000 });
  await idle();
  await sending('lead: decision card', lead, async () => { await page.locator(lead + ' .choose .choice').first().click(); }, { done: replyAfter(lead, await replies(lead)) });

  // Two messages in a row: the second goes out while the lead is still answering the first.
  await sending('lead: while it is still working', lead, async () => {
    await leadBox.fill('what is this project about?'); await leadBox.press('Enter');
    await page.waitForTimeout(150);
    await leadBox.fill('and what are its folders for?'); await leadBox.press('Enter');
  }, { done: replyAfter(lead, (await replies(lead)) + 1) });

  // Right after scrolling to the end yourself (the wheel still counts as yours for a moment).
  await sending('lead: just after scrolling to the end', lead, async () => { await leadBox.fill('what is this project about?'); await leadBox.press('Enter'); }, { done: replyAfter(lead, await replies(lead)), wait: 100 });

  // Reading further up: sending glides down to the end from there.
  await sending('lead: from further up', lead, async () => { await leadBox.fill('what is this project about?'); await leadBox.press('Enter'); }, { done: replyAfter(lead, await replies(lead)), fromAbove: true });

  // You write, look away, the reply comes in, you come back: the "N new" line shows above it. Writing again stays at the end.
  const away = async (more = []) => {
    await page.evaluate(() => { window.__hf = document.hasFocus; document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
    scene.seenAt = Date.now();
    await call('POST', `/api/projects/${scene.pid}/messages`, { text: 'what is this project about?' });
    await new Promise((r) => setTimeout(r, 300));
    await idle();
    // More of the same reply, for one that is taller than the view.
    for (const text of more) scene.lead.push(msg('assistant', { text, at: Date.now() + 1000 }));
    await push(200);
    await page.evaluate(() => { document.hasFocus = window.__hf; window.dispatchEvent(new Event('focus')); });
    await page.waitForTimeout(400); await settle();
    return { lines: await page.locator(lead + ' .newline').count(), gap: await gapOf(lead) };
  };
  res.shortNew = await away();
  await sending('lead: under a "N new" line', lead, async () => { await leadBox.fill('and what are its folders for?'); await leadBox.press('Enter'); }, { done: replyAfter(lead, await replies(lead)) });
  res.tallNew = await away([para(50, 9), para(51, 9)]);
  await sending('lead: under a "N new" line a screen up', lead, async () => { await leadBox.fill('and what are its folders for?'); await leadBox.press('Enter'); }, { done: replyAfter(lead, await replies(lead)) });
  res.newLineAfterSending = await page.locator(lead + ' .newline').count();

  // ---------- a task ----------
  await leadBox.fill('Fix the login button on Safari'); await leadBox.press('Enter');
  // The task shows as a card in the crew's reply.
  const card = page.locator('.wrow').first();
  await card.locator('.sicon[aria-label="Ready"]').waitFor({ timeout: 30000 });
  const task = (await call('GET', '/api/state')).tasks[0];
  scene.taskId = task.id;
  scene.task = exchanges({ taskId: task.id });
  await card.click();
  await page.locator('nav.next-card.open').waitFor();
  await page.waitForTimeout(600);
  const taskBox = page.locator('[aria-label="Task"] [role="textbox"]');
  // The task's status sits in the task panel's header (TaskPanel in views.tsx): its status icon, labelled with the word.
  const chip = (word) => page.locator(`.task-panel .g-pmeta .sicon[aria-label="${word}"]`).waitFor({ timeout: 30000 });
  const taskDone = async () => { await page.waitForTimeout(300); await idle(task.id); await chip('Ready'); };

  await sending('task: Enter', taskSc, async () => { await taskBox.fill('Also fix the logout button'); await taskBox.press('Enter'); }, { done: taskDone });
  await sending('task: Send button', taskSc, async () => { await taskBox.fill('And the sign-up button\n\nwith a second line\n\nand a third'); await page.waitForTimeout(900); await page.locator('[aria-label="Task"] button.send').click(); }, { done: taskDone });
  // The Next card under its final reply: tapping a step sends it, and the card goes. Its idea was passed over already.
  await page.locator('nav.next-card.open').waitFor();
  await sending('task: Next step', taskSc, async () => { await page.locator('nav.next-card.open button', { hasText: 'Merge into main' }).click(); await page.waitForTimeout(2200); }, { done: taskDone }); // a tapped step waits two seconds (tap.tsx)
  await sending('task: while it is still working', taskSc, async () => {
    await taskBox.fill('Also fix the header'); await taskBox.press('Enter');
    await page.waitForTimeout(150);
    await taskBox.fill('and the footer'); await taskBox.press('Enter');
  }, { done: taskDone });
  // Merged, so it stays Ready, settled as merged. Writing to it picks it up again: a "Picked up again" line, a new branch, Working again.
  await call('POST', `/api/tasks/${task.id}/merge`);
  assert.equal((await call('GET', '/api/state')).tasks.find((x) => x.id === task.id)?.settled?.kind, 'merged');
  await chip('Ready');
  await sending('task: writing to a merged task', taskSc, async () => { await taskBox.fill('One more thing: fix the footer link'); await taskBox.press('Enter'); }, { done: async () => { await page.locator('[aria-label="Task"] .sys-mid', { hasText: 'Picked up again' }).waitFor({ timeout: 20000 }); await taskDone(); } });
  res.reopened = await page.locator('[aria-label="Task"] .sys-mid', { hasText: 'Picked up again' }).count();
} catch (e) { if (process.env.SHOTS) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(process.env.SHOTS, 'chat-send-failed.png') }); console.log(JSON.stringify(res, null, 1)); throw e; } finally { await browser.close(); server.kill(); }
console.log(JSON.stringify(res, null, 1));
assert.deepEqual(fails, [], 'sending stays at the end:\n' + fails.join('\n'));
assert.equal(res.shortNew.lines, 1, 'the "N new" line shows after coming back');
assert.ok(res.shortNew.gap <= 1, 'a short unread reply leaves the chat at the end');
assert.ok(res.tallNew.lines === 1 && res.tallNew.gap > 300, 'coming back to an unread reply taller than the view starts at its "N new" line');
assert.equal(res.newLineAfterSending, 0, 'the "N new" line goes once you write back');
assert.ok(res.reopened >= 1, 'writing to the merged task picked it up again');
console.log(`Sending keeps the chat at the end (${engine}).`);
