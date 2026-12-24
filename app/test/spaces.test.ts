import { describe, expect, it } from 'vitest';
import { spaceOf } from '../src/shared/spaces';

describe('Crews and Projects', () => {
  it('puts a crew with a git repo in Projects and everything else in Crews', () => {
    expect(spaceOf({ folders: [{ name: 'app', path: '/x/app', isGit: true }] })).toBe('projects');
    expect(spaceOf({ folders: [{ name: 'notes', path: '/x/notes', isGit: false }] })).toBe('crews');
    expect(spaceOf({ folders: [] })).toBe('crews');
    expect(spaceOf(undefined)).toBe('crews');
  });
});
