import { beforeEach, describe, expect, it } from 'vitest';
import { KEPT, isKept, keepPreview, localPreview, resetPreviews } from '../src/ui/sent-previews';

/* A picture you just sent draws from its local copy, so its bubble is never empty while the server's copy loads. */
describe('local pictures of sent images', () => {
  let freed: string[];
  beforeEach(() => {
    freed = [];
    resetPreviews((url) => freed.push(url));
  });

  it('gives the bubble the local copy of a picture that was just sent, and the server copy for any other', () => {
    keepPreview('f_1', 'blob:one');
    expect(localPreview('f_1')).toBe('blob:one');
    expect(localPreview('f_2')).toBeUndefined();
    // The message box must not free a picture its bubble still draws.
    expect(isKept('blob:one')).toBe(true);
    expect(isKept('blob:other')).toBe(false);
  });

  it('keeps only the newest few, and frees the older ones', () => {
    for (let i = 0; i < KEPT + 2; i++) keepPreview('f_' + i, 'blob:' + i);
    expect(freed).toEqual(['blob:0', 'blob:1']);
    expect(localPreview('f_0')).toBeUndefined();
    expect(localPreview('f_2')).toBe('blob:2');
    expect(localPreview('f_' + (KEPT + 1))).toBe('blob:' + (KEPT + 1));
    // Sending the same picture again keeps it among the newest.
    keepPreview('f_2', 'blob:2');
    keepPreview('f_new', 'blob:new');
    expect(localPreview('f_2')).toBe('blob:2');
    expect(freed).toEqual(['blob:0', 'blob:1', 'blob:3']);
  });
});
