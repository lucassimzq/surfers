// How fast a long chat feels, with loose budgets so it only fails when something got clearly slower: opening a
// 520-message chat (made up by the test), animations left running, frames while idle, typing, and typing while
// changes arrive ten times a second (as when the crew works). WebKit by default (what the Mac app runs in).
// Prints the numbers; SPEED_STRICT=0 skips only the time budgets. Run: npm run build && node test/speed-e2e.mjs (or make speed-e2e)
import './stand-in-apps.mjs';
import assert from 'node:assert/strict';
import { longChat } from './long-chat-scene.mjs';

// About three times what this test measures on a Mac mini M-series (open 125 ms, 6 animations, 60 fps, 25 ms a key
// idle and while changes arrive, 160 rows drawn), so it fails when something got clearly slower, not on a busy machine.
const BUDGET = { openMs: 400, animations: 20, idleFps: 45, typingMs: 75, typingWhileWorkingMs: 80, rows: 200 };
let other = '';
const { page, errors, stop, sc, call, grow, stats, pid } = await longChat({
  pairs: 260,
  before: async (page, port) => {
    // The same repo as KL, so both sit under Projects in the sidebar.
    const headers = { 'content-type': 'application/json', 'x-surfers-token': 'e2e' };
    const repo = (await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers })).json()).projects[0].folders[0].path;
    other = (await (await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers, body: JSON.stringify({ name: 'Other', kind: 'bot', folders: [repo] }) })).json()).id;
    await page.addInitScript(() => {
      window.__frames = 0; window.__keys = [];
      const tick = () => { window.__frames++; requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      window.addEventListener('keydown', () => { const t = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => window.__keys.push(performance.now() - t))); }, true);
    });
  },
});
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const res = {};
try {
  // Open: from another chat to the long one, until it has drawn.
  const open = (name) => page.evaluate((name) => {
    const b = [...document.querySelectorAll('.side button')].find((x) => x.textContent?.trim().startsWith(name));
    const t = performance.now(); b.click();
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - t))));
  }, name);
  const opens = [];
  for (let i = 0; i < 3; i++) { await open('Other'); await page.waitForTimeout(400); opens.push(await open('KL')); await page.waitForTimeout(600); }
  res.openMs = Math.round(median(opens));
  await page.waitForTimeout(1000);
  res.animations = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
  res.rows = await page.locator(`${sc} .feed > *`).count();
  await page.evaluate(() => (window.__frames = 0)); await page.waitForTimeout(2000);
  res.idleFps = Math.round((await page.evaluate(() => window.__frames)) / 2);
  const box = page.locator('[aria-label="Chat"] [role="textbox"]');
  await box.click();
  await page.evaluate(() => (window.__keys = []));
  await page.keyboard.type('the quick brown fox jumps over the lazy dog', { delay: 40 });
  await page.waitForTimeout(300);
  res.typingMs = Math.round(median(await page.evaluate(() => window.__keys)));
  // Changes arriving ten times a second while you type: real ones from the server (another chat marked seen), each
  // with the newest reply in this chat a little longer, all through the window's small-change route.
  await page.evaluate(() => (window.__keys = []));
  const before = { ...stats, requests: stats.requests.length };
  let storming = true;
  const storm = (async () => { for (let i = 0; storming; i++) { grow(' word' + i); await call('POST', `/api/projects/${other}/seen`); await new Promise((r) => setTimeout(r, 100)); } })();
  await page.keyboard.type(' and again while the crew works in the background', { delay: 80 });
  storming = false; await storm;
  await page.waitForTimeout(500);
  res.typingWhileWorkingMs = Math.round(median(await page.evaluate(() => window.__keys)));
  res.changes = { delta: stats.delta - before.delta, full: stats.full - before.full, fromServer: stats.requests.slice(before.requests).filter((x) => x === 'delta from server').length };
  res.grown = await page.locator(`${sc} .feed`).evaluate((f) => (f.textContent.match(/ word\d+/g) || []).length);
  // Draw counts (M01): a crew member working in another chat draws nothing in this one, and one message that
  // changes draws its own row only. The app counts draws only when window.__surfersDraws is set (scoped-ctx.ts).
  await page.evaluate(() => (window.__surfersDraws = {}));
  await call('POST', `/api/projects/${other}/messages`, { text: 'Can you plan the weekend?' });
  const t0 = Date.now();
  let busy = true;
  while (Date.now() - t0 < 20_000) {
    await call('POST', `/api/projects/${other}/seen`);
    await new Promise((r) => setTimeout(r, 100));
    busy = !!(await call('GET', '/api/state')).projects.find((p) => p.id === other)?.leadBusy;
    if (!busy && Date.now() - t0 > 1500) break;
  }
  await page.waitForTimeout(500);
  const otherReplies = (await call('GET', '/api/state')).messages.filter((m) => m.projectId === other && m.role === 'assistant').length;
  res.drawsWhileOtherWorks = { ...(await page.evaluate(() => window.__surfersDraws)), otherReplies };
  await page.evaluate(() => (window.__surfersDraws = {}));
  for (let i = 0; i < 5; i++) { grow(' more' + i); await page.evaluate(() => window.__changed()); await page.waitForTimeout(150); }
  await page.waitForTimeout(300);
  res.drawsOneMessage = await page.evaluate(() => window.__surfersDraws);
} finally { await stop(); }
console.log(JSON.stringify({ ...res, budget: BUDGET }, null, 1));
// What must hold on any machine; SPEED_STRICT=0 skips only the time budgets.
assert.deepEqual(errors, [], 'no page errors');
assert.ok(res.rows <= BUDGET.rows, `the long chat draws its newest part only (${res.rows} rows, budget ${BUDGET.rows})`);
{
  assert.ok(res.changes.delta >= 10 && res.changes.full === 0, `changes came as small changes (${JSON.stringify(res.changes)})`);
  assert.ok(res.changes.fromServer >= 10, `the server's own small changes reached the window (${res.changes.fromServer})`);
  assert.ok(res.grown >= 10, `the growing reply showed (${res.grown} words)`);
  const rows = (d) => Object.keys(d).filter((k) => k.startsWith('row:'));
  assert.ok(res.drawsWhileOtherWorks.otherReplies >= 1, 'the other crew member replied');
  assert.deepEqual(Object.keys(res.drawsWhileOtherWorks).filter((k) => k !== 'otherReplies'), [], 'nothing in this chat drew while another crew member worked');
  assert.deepEqual(rows(res.drawsOneMessage), ['row:grow'], 'one changed message drew one row');
  assert.ok(res.drawsOneMessage[`chat:${pid}`] >= 1, 'the chat itself drew for its own change');
}
if (process.env.SPEED_STRICT !== '0') {
  assert.ok(res.openMs <= BUDGET.openMs, `opening the long chat took ${res.openMs} ms (budget ${BUDGET.openMs})`);
  assert.ok(res.animations <= BUDGET.animations, `${res.animations} animations keep running (budget ${BUDGET.animations})`);
  assert.ok(res.idleFps >= BUDGET.idleFps, `${res.idleFps} frames a second while idle (budget ${BUDGET.idleFps})`);
  assert.ok(res.typingMs <= BUDGET.typingMs, `${res.typingMs} ms from key to screen (budget ${BUDGET.typingMs})`);
  assert.ok(res.typingWhileWorkingMs <= BUDGET.typingWhileWorkingMs, `${res.typingWhileWorkingMs} ms from key to screen while changes arrive (budget ${BUDGET.typingWhileWorkingMs})`);
}
console.log('The long chat is fast enough.');
