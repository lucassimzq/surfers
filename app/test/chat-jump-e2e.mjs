// Jumping to an old message in a long chat lands on it: from ⌘K search (an old message, a middle one, a recent one),
// and with ⌘F find, including "Find in this chat" picked in ⌘K. WebKit by default, BROWSER=chrome for Chrome.
// Run: npm run build && node test/chat-jump-e2e.mjs   (or make chat-jump-e2e)
import './stand-in-apps.mjs';
import assert from 'node:assert/strict';
import { longChat, NEEDLES } from './long-chat-scene.mjs';

const { page, errors, stop, sc } = await longChat();
const res = { jumps: {} };
try {
  // Where a message's row is: in view, and how far from the middle of the chat.
  const spot = (id) => page.locator(sc).evaluate((el, id) => {
    const r = el.querySelector(`[data-msg="${id}"]`); if (!r) return { there: false };
    const b = el.getBoundingClientRect(); const t = r.getBoundingClientRect();
    return { there: true, inView: t.top >= b.top - 1 && t.top < b.bottom - 20, found: r.classList.contains('found') };
  }, id);
  // Keyed by turn: the fourth jump (back to q10, by then out of the drawn part) is checked on its own.
  for (const [n, [i, word]] of [[10, NEEDLES[10]], [150, NEEDLES[150]], [205, NEEDLES[205]], [10, NEEDLES[10]]].entries()) {
    await page.keyboard.press('Meta+k');
    await page.locator('.pal input').fill(word);
    await page.waitForTimeout(300);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    const soon = await spot('q' + i);
    await page.waitForTimeout(1600);
    const later = await spot('q' + i);
    res.jumps[`${n + 1}: ${word} (q${i})`] = { soon, later };
  }
  // ⌘F finds words in old messages too, and shows them.
  await page.locator(sc).click({ position: { x: 40, y: 200 } }) /* the header floats over the chat's top */;
  await page.keyboard.press('Meta+f');
  await page.locator('.findbar input').fill(NEEDLES[150]);
  await page.waitForTimeout(800);
  res.find = { count: await page.locator('.findbar-n').innerText(), row: await spot('q150') };
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  // "Find in this chat" picked in ⌘K opens the find bar on the chat, and it stays open.
  await page.keyboard.press('Meta+k');
  await page.locator('.pal input').fill('find in this chat');
  await page.waitForTimeout(300);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1200);
  res.findFromSearch = { open: await page.locator('.findbar').count(), focused: await page.evaluate(() => !!document.activeElement?.closest('.findbar')) };
} finally { await stop(); }
console.log(JSON.stringify(res, null, 1));
assert.deepEqual(errors, [], 'no page errors');
assert.equal(Object.keys(res.jumps).length, 4, 'four jumps checked');
for (const [k, v] of Object.entries(res.jumps)) {
  assert.ok(v.later.there && v.later.inView, `the jump to ${k} shows the message (${JSON.stringify(v.later)})`);
  assert.ok(v.soon.there && v.soon.inView, `the jump to ${k} is there at once, not after scrolling (${JSON.stringify(v.soon)})`);
}
assert.equal(res.find.count, '1 of 1', 'find counts the old message');
assert.ok(res.find.row.there && res.find.row.inView, 'find shows the old message');
assert.equal(res.findFromSearch.open, 1, '"Find in this chat" from search leaves the find bar open');
assert.ok(res.findFromSearch.focused, '"Find in this chat" puts the keyboard in the find bar');
console.log('Jumps to old messages land on them.');
