import { describe, expect, it } from 'vitest';
import { framedPage } from '../src/shared/page-frame';
import { FIND_LOOK, makeFinder } from '../src/shared/find';

// The real searching runs in a browser (test/find-e2e.mjs); here, that the page's copy of the finder is sound.
describe('find in artifact pages', () => {
  const page = framedPage('<!doctype html><html><head></head><body><p>hi</p></body></html>');
  const script = page.match(/<script>([\s\S]*?)<\/script>/)![1];

  it('puts a working copy of the finder into the page script', () => {
    expect(script).toContain("d.aoPage === 'find'");
    expect(script).toContain('surfers-find-now');
    // It parses as a script: the finder's source made it in whole.
    expect(() => new Function(script)).not.toThrow();
    expect(() => new Function('return (' + makeFinder.toString() + ')')()).not.toThrow();
  });

  it('forwards ⌘F from inside the page to the app', () => {
    expect(script).toContain("aoPage: 'findKey'");
  });

  it('keeps the page look free of single quotes', () => {
    expect(FIND_LOOK).not.toContain("'");
  });
});
