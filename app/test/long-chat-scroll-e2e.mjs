// A long chat (420 messages) scrolls exactly as far as the wheel says, up past the newest rows and back down, with
// the pointer over the chat, and keeps your place while a reply arrives. Earlier rows that show up as you scroll up
// never push what you read. WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome.
// Run: npm run build && node test/long-chat-scroll-e2e.mjs   (or make long-chat-scroll-e2e)
import './stand-in-apps.mjs';
import assert from 'node:assert/strict';
import { longChat, frames } from './long-chat-scene.mjs';

const { page, errors, reply, stop, sc } = await longChat();
const res = {};
try {
  const box = await page.locator(sc).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // Where each message row in view sits, from the top of the scroll area.
  const look = () => page.locator(sc).evaluate((el) => {
    const b = el.getBoundingClientRect(); const rows = {};
    for (const r of el.querySelectorAll('.feed > [data-msg]')) { const t = r.getBoundingClientRect(); if (t.bottom > b.top && t.top < b.bottom) rows[r.dataset.msg] = Math.round(t.top - b.top); }
    return { rows, top: Math.round(el.scrollTop), max: Math.round(el.scrollHeight - el.clientHeight) };
  });
  // One wheel notch at a time: the rows in view move by exactly the notch, never back and never further.
  const notches = async (step, n) => {
    const bad = []; let prev = await look(); let moved = 0;
    for (let k = 0; k < n; k++) {
      await page.mouse.wheel(0, step); await frames(page);
      const cur = await look();
      const id = Object.keys(cur.rows).find((i) => i in prev.rows);
      // At either end the wheel can't go its full way.
      const atEnd = step < 0 ? cur.top <= 0 : cur.top >= cur.max - 1;
      if (!atEnd && !id) bad.push(`notch ${k}: no row in view before and after`);
      if (id && !atEnd) {
        const d = cur.rows[id] - prev.rows[id];
        moved += d;
        if (Math.abs(d + step) > 3) bad.push(`notch ${k}: ${id} moved ${d}px, wanted ${-step}`);
      }
      prev = cur;
    }
    return { bad, moved };
  };
  const up = await notches(-120, 140);
  res.up = { badNotches: up.bad.length, first: up.bad.slice(0, 4) };
  res.reachedOld = await page.locator(sc).evaluate((el) => !!el.querySelector('[data-msg="q150"]'));
  const down = await notches(120, 70);
  res.down = { badNotches: down.bad.length, first: down.bad.slice(0, 4) };
  const fast = await notches(-400, 40);
  res.fastUp = { badNotches: fast.bad.length, first: fast.bad.slice(0, 4) };
  // On up to the very top: the oldest message, at scroll position 0.
  for (let k = 0; k < 400 && !(await page.locator(sc).evaluate((el) => el.scrollTop === 0 && !!el.querySelector('[data-msg="q0"]'))); k++) { await page.mouse.wheel(0, -1200); await frames(page, 1); }
  res.reachedTop = await page.locator(sc).evaluate((el) => el.scrollTop === 0 && !!el.querySelector('[data-msg="q0"]'));
  await page.mouse.wheel(0, 2400); await frames(page);
  // Sitting still while earlier rows settle: nothing drifts.
  const a = await look(); await page.waitForTimeout(1500); const b = await look();
  res.drift = Object.keys(a.rows).filter((i) => i in b.rows).map((i) => b.rows[i] - a.rows[i]).filter((d) => Math.abs(d) > 1); // a pixel of rounding is fine (chat-scroll-e2e allows 2)
  // A reply arriving while you read up there doesn't move you.
  const c = await look(); await reply('A new reply arrived while you were reading further up.'); await page.waitForTimeout(1500); const d = await look();
  res.replyDrift = Object.keys(c.rows).filter((i) => i in d.rows).map((i) => d.rows[i] - c.rows[i]).filter((x) => Math.abs(x) > 1);
  // Jump to the end with the round button: at the very end.
  await page.locator('.jump-down').click();
  await page.waitForTimeout(1500);
  res.endGap = await page.locator(sc).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
} finally { await stop(); }
console.log(JSON.stringify(res, null, 1));
assert.deepEqual(errors, [], 'no page errors');
assert.ok(res.reachedOld, 'scrolling up reaches old messages');
assert.ok(res.reachedTop, 'scrolling up reaches the very top');
assert.equal(res.up.badNotches, 0, `scrolling up moves exactly with the wheel (${res.up.first.join('; ')})`);
assert.equal(res.down.badNotches, 0, `scrolling down moves exactly with the wheel (${res.down.first.join('; ')})`);
assert.equal(res.fastUp.badNotches, 0, `fast scrolling up moves exactly with the wheel (${res.fastUp.first.join('; ')})`);
assert.deepEqual(res.drift, [], 'nothing drifts while you sit still');
assert.deepEqual(res.replyDrift, [], 'a new reply does not move what you read');
assert.ok(res.endGap <= 1, `the round button goes to the very end (${res.endGap}px off)`);
console.log('A long chat scrolls with the wheel and keeps your place.');
