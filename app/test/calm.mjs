// Waits until the page has stopped moving: no animation or transition with an end is still running, for two frames in
// a row. A fixed wait is long enough on a quick Mac and too short on a slow one, where a measurement then lands in the
// middle of a slide. Things that spin or blink forever don't count.
export async function calm(page, ms = 10_000) {
  await page.waitForFunction(() => {
    const moving = document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity);
    window.__calm = moving ? 0 : (window.__calm || 0) + 1;
    return window.__calm > 2;
  }, null, { timeout: ms, polling: 'raf' });
}
