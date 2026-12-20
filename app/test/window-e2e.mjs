// Small window behaviours from the sweep review, on the fake engine in WebKit (BROWSER=chrome for Chrome):
// - dialogs open at once while accounts are slow, accounts that failed are asked again, and the server's
//   "accounts" event asks again;
// - typing after a click in the chat goes to the chat's box, not the box of the task open beside it;
// - a message that went to the queue (the crew member turned out to be busy) shows once, not also as sending.
// Run: npm run build && node test/window-e2e.mjs   (or make window-e2e)
import assert from 'node:assert/strict';
import { longChat } from './long-chat-scene.mjs';

const res = {};

// ---------- accounts ----------
{
  let calls = 0;
  const { page, errors, stop } = await longChat({
    pairs: 20,
    before: (page) => page.route('**/api/accounts', async (route) => {
      calls++;
      // The first answer fails after a long wait (gh asking GitHub on a slow network), the rest come at once.
      if (calls === 1) return void setTimeout(() => route.fulfill({ status: 500, json: { error: 'GitHub timed out' } }).catch(() => {}), 4000);
      await route.continue();
    }),
  });
  try {
    await page.keyboard.press('Meta+n');
    await page.waitForTimeout(600);
    // The open crew has a repo, so the window is in Projects and ⌘N offers a new project.
    res.newWhileSlow = await page.locator('[role=dialog][aria-label="New project"]').count();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    // The failed answer is asked again by itself: the usage pill at the bottom of the sidebar then names the fake engine.
    await page.locator('.me-t small', { hasText: 'Fake engine' }).waitFor({ timeout: 20000 }).then(() => (res.retried = true), () => (res.retried = false));
    const before = calls;
    await page.evaluate(() => window.__event('accounts'));
    await page.waitForTimeout(800);
    res.askedOnEvent = calls > before;
    res.errors = errors;
  } finally { await stop(); }
}

// ---------- typing goes to the open task's box ----------
{
  const T = Date.now() - 3600e3;
  const { page, stop } = await longChat({
    pairs: 20,
    mutate: (s, pid) => {
      s.tasks.push({ id: 'wt1', projectId: pid, title: 'Tidy the login page', brief: 'x', agent: 'claude', model: '', effort: 'medium', status: 'ready', busy: false, line: '', steps: [], branch: 'fix/w', dir: '', folders: [], worktrees: [], allowShell: false, createdAt: T, updatedAt: T });
      s.messages.push({ id: 'wcard', projectId: pid, role: 'card', cardTaskId: 'wt1', text: '', at: Date.now() - 1000 });
    },
  });
  try {
    await page.locator('.wrow, .task-card .card-title').last().evaluate((el) => el.click());
    await page.locator('[aria-label="Task"] [role="textbox"]').waitFor();
    await page.waitForTimeout(500);
    res.taskBoxFirst = await page.evaluate(() => !!document.activeElement?.closest('[aria-label="Task"] .composer'));
    // The task has the chat's place, so there is one message box: a click in the task, then typing,
    // starts a message to the task and nothing reaches the crew chat's box behind it.
    await page.locator('[aria-label="Task"] .scroll').first().click({ position: { x: 200, y: 300 } });
    await page.keyboard.type('zz');
    await page.waitForTimeout(300);
    res.typedInTask = (await page.locator('[aria-label="Task"] [role="textbox"]').innerText()).includes('zz');
    res.typedInChat = await page.evaluate(() => [...document.querySelectorAll('main [role="textbox"]')].some((b) => (b.textContent || '').includes('zz')));
    res.chatHidden = (await page.locator('main.main.g-main-away').count()) === 1;
  } finally { await stop(); }
}

// ---------- a message that went to the queue shows once ----------
{
  const scene = { queued: false };
  const { page, stop } = await longChat({
    pairs: 20,
    // The crew member turned busy before the window heard: the server queues the message instead of adding it.
    before: (page) => page.route('**/api/projects/*/messages', (route) => (route.request().method() === 'POST' ? route.fulfill({ json: {} }) : route.continue())),
    mutate: (s, pid) => {
      if (scene.queued) s.queued = [...(s.queued || []), { id: 'wq1', projectId: pid, text: 'and the footer too', kind: 'next', createdAt: Date.now() }];
    },
  });
  try {
    const box = page.locator('[aria-label="Chat"] [role="textbox"]');
    await box.click();
    await box.fill('and the footer too');
    await box.press('Enter');
    await page.waitForTimeout(300);
    res.sendingShown = await page.locator('[aria-label="Chat"] .user-msg.pending').count();
    scene.queued = true;
    await page.evaluate(() => window.__changed());
    await page.waitForTimeout(1000);
    res.queuedShown = await page.locator('.qtray', { hasText: 'and the footer too' }).count();
    res.sendingAfterQueued = await page.locator('[aria-label="Chat"] .user-msg.pending').count();
  } finally { await stop(); }
}

console.log(JSON.stringify(res, null, 1));
assert.deepEqual(res.errors, [], 'no page errors while accounts are slow or fail');
assert.equal(res.newWhileSlow, 1, 'New crew member opens at once while accounts are slow');
assert.ok(res.retried, 'accounts that failed are asked again');
assert.ok(res.askedOnEvent, 'the server saying accounts changed asks again');
assert.ok(res.taskBoxFirst, 'opening a task puts the keyboard in its box');
assert.ok(res.chatHidden && res.typedInTask && !res.typedInChat, 'with a task in the chat\'s place, typing goes to the task, not to the chat behind it');
assert.equal(res.sendingShown, 1, 'your message shows at once');
assert.ok(res.queuedShown >= 1, 'the queued message shows in the queue');
assert.equal(res.sendingAfterQueued, 0, 'once queued, it no longer also shows as sending');
console.log('Window behaviours hold.');
