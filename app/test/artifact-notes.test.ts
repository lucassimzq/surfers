import { describe, expect, it } from 'vitest';
import { artifactMessage, pinPlace } from '../src/shared/artifact-notes';
import { framedPage, WHAT_SCRIPT } from '../src/shared/page-frame';
import { fitPlace, fitSplitWidth, resizePlace } from '../src/ui/artifact-place';

const pin = (n: number, note: string, what = '', x = 0.42, y = 380) => ({ n, x, y, what, note });

describe('artifact notes', () => {
  it('says where a pin with nothing to name is', () => {
    expect(pinPlace({ x: 0.424, y: 380.4 })).toBe('At 42% across, 380px down');
    expect(pinPlace({ x: 1.3, y: -5 })).toBe('At 100% across, 0px down');
  });

  it('turns typed words and pins into one message', () => {
    expect(artifactMessage('Onboarding mock', 2, [pin(1, 'say Get started', 'the "Continue" button'), pin(2, ' too\n grey ')], 'Make it warmer'))
      .toBe('Make it warmer\n\nNotes on "Onboarding mock" (v2):\n1. On the "Continue" button: say Get started\n2. At 42% across, 380px down: too grey');
  });

  it('numbers only the pins that have a note, and leaves the version off v1', () => {
    expect(artifactMessage('Plan', 1, [pin(1, ''), pin(2, 'shorter')], '')).toBe('Notes on "Plan":\n1. At 42% across, 380px down: shorter');
  });

  it('names the artifact when there are only words', () => {
    expect(artifactMessage('Plan', 3, [], ' looks good ')).toBe('About "Plan" (v3): looks good');
    expect(artifactMessage('Plan', 1, [pin(1, '')], '  ')).toBe('');
  });
});

describe('artifact window place', () => {
  it('keeps the window inside the chat', () => {
    expect(fitPlace({ right: -50, top: 900, w: 2000, h: 300 }, 1000, 700)).toEqual({ right: 8, top: 392, w: 984, h: 300 });
  });
  it('never goes below its smallest size unless the chat is smaller', () => {
    expect(fitPlace({ right: 16, top: 12, w: 100, h: 100 }, 1000, 700)).toMatchObject({ w: 320, h: 260 });
    expect(fitPlace({ right: 16, top: 12, w: 600, h: 600 }, 300, 200)).toMatchObject({ w: 284, h: 184, right: 8, top: 8 });
  });
  const s = { right: 100, top: 100, w: 400, h: 400 };
  it('resizes from any side, keeping the opposite side put', () => {
    expect(resizePlace(s, 'w', -50, 0, 1000, 700)).toEqual({ right: 100, top: 100, w: 450, h: 400 });
    expect(resizePlace(s, 'e', 50, 0, 1000, 700)).toEqual({ right: 50, top: 100, w: 450, h: 400 });
    expect(resizePlace(s, 'n', 0, -40, 1000, 700)).toEqual({ right: 100, top: 60, w: 400, h: 440 });
    expect(resizePlace(s, 's', 0, 40, 1000, 700)).toEqual({ right: 100, top: 100, w: 400, h: 440 });
    expect(resizePlace(s, 'nw', -30, -30, 1000, 700)).toEqual({ right: 100, top: 70, w: 430, h: 430 });
  });
  it('stops at the smallest size and the chat edges without sliding', () => {
    expect(resizePlace(s, 'n', 0, 300, 1000, 700)).toEqual({ right: 100, top: 240, w: 400, h: 260 });
    expect(resizePlace(s, 'e', 500, 0, 1000, 700)).toEqual({ right: 8, top: 100, w: 492, h: 400 });
    expect(resizePlace(s, 'sw', -900, 900, 1000, 700)).toEqual({ right: 100, top: 100, w: 892, h: 592 });
  });
  it('clamps the split panel width while keeping room for the chat', () => {
    expect(fitSplitWidth(500, 1000)).toBe(500);
    expect(fitSplitWidth(100, 1000)).toBe(320);
    expect(fitSplitWidth(900, 1000)).toBe(660);
    expect(fitSplitWidth(500, 600)).toBe(260);
  });
});

describe('framed page', () => {
  it('can name what is under a point and report its scroll', () => {
    const page = framedPage('<!doctype html><html><head></head><body><button>Go</button></body></html>');
    expect(page).toContain(WHAT_SCRIPT);
    expect(page).toContain("aoPage: 'scroll'");
  });
});
