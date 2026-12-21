import { describe, expect, it } from 'vitest';
import { projectJobs, resolvedJobs, spaceOf } from '../src/shared/spaces';

const job = (id: string, status: string, createdAt: number, updatedAt = createdAt) => ({ id, status, createdAt, updatedAt });
const ids = (list: { id: string }[]) => list.map((t) => t.id);

describe('Crews and Projects', () => {
  it('puts a crew with a git repo in Projects and everything else in Crews', () => {
    expect(spaceOf({ folders: [{ name: 'app', path: '/x/app', isGit: true }] })).toBe('projects');
    expect(spaceOf({ folders: [{ name: 'notes', path: '/x/notes', isGit: false }] })).toBe('crews');
    expect(spaceOf({ folders: [] })).toBe('crews');
    expect(spaceOf(undefined)).toBe('crews');
  });

  it('lists a project\'s open jobs as needs you, working, then ready', () => {
    const jobs = [job('r1', 'ready', 1, 50), job('w1', 'working', 2, 90), job('n1', 'needs', 3, 10), job('d1', 'done', 4, 99), job('w2', 'working', 5, 20), job('r2', 'ready', 6, 60)];
    // Working: newest started first. Ready: latest active first. Resolved jobs are left out.
    expect(ids(projectJobs(jobs))).toEqual(['n1', 'w2', 'w1', 'r2', 'r1']);
  });

  it('keeps the order it was given for jobs that tie', () => {
    const jobs = [job('a', 'needs', 1, 5), job('b', 'needs', 1, 5)];
    expect(ids(projectJobs(jobs))).toEqual(['a', 'b']);
  });

  it('lists resolved jobs, the one resolved last on top', () => {
    const jobs = [job('d1', 'done', 1, 10), job('w1', 'working', 2, 99), job('d2', 'done', 3, 30), job('d3', 'done', 4, 20)];
    expect(ids(resolvedJobs(jobs))).toEqual(['d2', 'd3', 'd1']);
  });
});
