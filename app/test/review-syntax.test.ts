import { describe, expect, it } from 'vitest';
import { languageFor } from '../src/ui/review-syntax';

describe('review syntax colours', () => {
  it('picks a language from the file name, or none', () => {
    expect(languageFor('app/src/ui/review.tsx')).toBe('typescript');
    expect(languageFor('app/Services/Report.php')).toBe('php');
    expect(languageFor('resources/views/home.blade.php')).toBe('xml');
    expect(languageFor('docker/Dockerfile')).toBe('dockerfile');
    expect(languageFor('Makefile')).toBe('makefile');
    expect(languageFor('notes.txt')).toBeNull();
    expect(languageFor('LICENSE')).toBeNull();
  });
});
