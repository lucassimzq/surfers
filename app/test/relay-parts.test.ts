import { describe, expect, it } from 'vitest';
import { MAX_ATTACHMENT } from '../src/server/attachments';
import { MAX_SEALED_CHARS, PART_CHARS, Parts, sealedChars } from '../src/server/relay-crypto';

/* A file attached on the phone comes through the relay in parts: the largest file the app allows must fit. */
describe('parts of a big request from the phone', () => {
  it('has room for the largest file the app lets you attach, with its headers', () => {
    // 30 MB is about 53.4 million characters after both encodings. At the old 40 million, files over 22 MB vanished.
    expect(sealedChars(MAX_ATTACHMENT)).toBeGreaterThan(40 * 1024 * 1024);
    expect(MAX_SEALED_CHARS).toBeGreaterThanOrEqual(sealedChars(MAX_ATTACHMENT) + 1024 * 1024);
  });

  it('takes every part of a 30 MB file and hands back the whole, and still refuses what is far too big', () => {
    const n = Math.ceil((sealedChars(MAX_ATTACHMENT) + 4096) / PART_CHARS);
    const parts = new Parts();
    // Short stand-in parts: only the count decides whether it is let in.
    let whole: string | null = null;
    for (let i = 1; i <= n; i++) whole = parts.add('phone\nr1', `${i}/${n}/x`);
    expect(whole).toBe('x'.repeat(n));
    const tooMany = Math.ceil((MAX_SEALED_CHARS * 2) / PART_CHARS);
    let big: string | null = null;
    for (let i = 1; i <= 3; i++) big = parts.add('phone\nr2', `${i}/${tooMany}/x`);
    expect(big).toBeNull();
    expect(parts.add('phone\nr2', `${tooMany}/${tooMany}/x`)).toBeNull();
  });
});
