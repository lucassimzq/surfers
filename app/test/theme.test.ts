import { describe, expect, it } from 'vitest';
import { mediaFor } from '../src/ui/theme';

describe('forcing light or dark', () => {
  it('leaves the rules alone when matching the system', () => {
    expect(mediaFor('(prefers-color-scheme: dark)', 'system')).toBe('(prefers-color-scheme: dark)');
  });
  it('turns the chosen scheme on and the other off', () => {
    expect(mediaFor('(prefers-color-scheme: dark)', 'dark')).toBe('all');
    expect(mediaFor('(prefers-color-scheme: light)', 'dark')).toBe('not all');
    expect(mediaFor('(prefers-color-scheme: dark)', 'light')).toBe('not all');
    expect(mediaFor('(prefers-color-scheme:light)', 'light')).toBe('all');
  });
  it('keeps the rest of a condition', () => {
    expect(mediaFor('(prefers-color-scheme: dark) and (max-width: 500px)', 'dark')).toBe('all and (max-width: 500px)');
    expect(mediaFor('(max-width: 500px)', 'dark')).toBe('(max-width: 500px)');
  });
});
