import { describe, expect, it } from 'vitest';
import { describeScroll, wheelClicks, where } from '../src/server/sandbox-page.js';

describe('wheelClicks', () => {
  it('turns distances into clicks of the measured size', () => {
    // 740px visible, 120px a click: a few lines, half a screen, most of a screen.
    expect(wheelClicks('small', 740, 120)).toBe(1);
    expect(wheelClicks('half', 740, 120)).toBe(3);
    expect(wheelClicks('screen', 740, 120)).toBe(5);
  });
  it('never jumps a whole screen at once', () => {
    for (const h of [400, 740, 900, 1400]) expect(wheelClicks('screen', h, 120) * 120).toBeLessThan(h);
  });
  it('follows a learned click size, and always sends at least one', () => {
    expect(wheelClicks('half', 740, 53)).toBe(7);
    expect(wheelClicks('small', 200, 300)).toBe(1);
  });
});

describe('scroll wording', () => {
  it('says where the page is', () => {
    expect(where(0, 2000)).toBe('at the top, more below');
    expect(where(1000, 2000)).toBe('50% of the way down, more below');
    expect(where(2000, 2000)).toBe('at the bottom, nothing more below');
    expect(where(5, 2000)).toBe('near the top, more below');
    expect(where(0, 0)).toBe('it all fits on screen, nothing to scroll');
  });
  it('describes a page move, a panel move, and no move', () => {
    expect(describeScroll({ what: 'page', moved: 360, top: 360, max: 3000, viewH: 740 }, 'down', 'half')).toBe(
      'Scrolled down half a screen (360px of 740px visible). The page is now 12% of the way down, more below.',
    );
    expect(describeScroll({ what: 'panel', moved: -120, top: 0, max: 900, viewH: 300 }, 'up', 'small')).toMatch(/^Scrolled up a little \(120px.*A panel inside the page \(not the page itself\) is now at the top/);
    expect(describeScroll({ what: 'nothing', moved: 0, top: 3000, max: 3000, viewH: 740 }, 'down', 'half')).toBe('Scrolled down, but the page in Chromium did not move. It is already at the bottom.');
    expect(describeScroll(null, 'down', 'screen')).toBe('Scrolled down one screen. Check the screenshot for where you are.');
  });
});
