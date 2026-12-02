import { describe, expect, it } from 'vitest';
import { cacheControl } from '../src/server/main';

describe('UI file caching', () => {
  it('keeps hashed assets for good and checks index.html every launch', () => {
    expect(cacheControl('assets/index-BQ_w17FQ.js')).toBe('public, max-age=31536000, immutable');
    expect(cacheControl('assets/instrument-sans-latin-ext-oUstOPQL.woff2')).toBe('public, max-age=31536000, immutable');
    expect(cacheControl('assets/review-syntax.worker-BUiBvfZt.js')).toBe('public, max-age=31536000, immutable');
    expect(cacheControl('index.html')).toBe('no-cache');
    expect(cacheControl('assets/logo.svg')).toBe('no-cache');
    expect(cacheControl('favicon.png')).toBe('no-cache');
  });
});
