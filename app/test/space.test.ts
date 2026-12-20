import { describe, expect, it } from 'vitest';
import { buildProjectLink, buildTaskLink, noteApp, parseBuildLink, spaceOf, spaceOfGroup, type Space } from '../src/shared/space';
import { thingsOf } from '../src/server/notify';
import type { Folder, Project, Snapshot, Task } from '../src/shared/types';

const git: Folder = { path: '/code/surfers', name: 'surfers', isGit: true, host: 'github' };
const plain: Folder = { path: '/Docs/finance', name: 'finance', isGit: false, host: 'none' };

describe('spaceOf', () => {
  it('guesses build for a crew with a git repo and personal otherwise', () => {
    expect(spaceOf({ folders: [git] })).toBe('build');
    expect(spaceOf({ folders: [plain, git] })).toBe('build');
    expect(spaceOf({ folders: [plain] })).toBe('personal');
    expect(spaceOf({ folders: [] })).toBe('personal');
  });

  it('keeps the space you set', () => {
    expect(spaceOf({ folders: [git], space: 'personal' })).toBe('personal');
    expect(spaceOf({ folders: [], space: 'build' })).toBe('build');
  });

  it('puts a group in build only when every crew in it is', () => {
    const projects = [
      { id: 'a', folders: [git] },
      { id: 'b', folders: [git] },
      { id: 'c', folders: [] },
    ];
    expect(spaceOfGroup({ members: ['a', 'b'] }, projects)).toBe('build');
    expect(spaceOfGroup({ members: ['a', 'c'] }, projects)).toBe('personal');
    expect(spaceOfGroup({ members: [] }, projects)).toBe('personal');
    expect(spaceOfGroup({ members: ['a', 'c'], space: 'build' }, projects)).toBe('build');
  });
});

describe('surfers-build links', () => {
  it('round-trips task and project links', () => {
    expect(buildTaskLink('t_abc')).toBe('surfers-build://task/t_abc');
    expect(parseBuildLink(buildTaskLink('t_abc'))).toEqual({ kind: 'task', id: 't_abc' });
    expect(parseBuildLink(buildProjectLink('p_1') + '/')).toEqual({ kind: 'project', id: 'p_1' });
  });

  it('refuses anything else', () => {
    expect(parseBuildLink('surfers://task/t_abc')).toBeNull();
    expect(parseBuildLink('surfers-build://task/../../etc')).toBeNull();
    expect(parseBuildLink('surfers-build://task/a%2Fb')).toBeNull();
    expect(parseBuildLink('surfers-build://thing/t_1')).toBeNull();
  });
});

describe('noteApp', () => {
  const both = new Set<Space>(['personal', 'build']);
  it('sends a note to its own app when that one is attached', () => {
    expect(noteApp('build', both)).toBe('build');
    expect(noteApp('personal', both)).toBe('personal');
    expect(noteApp(undefined, both)).toBe('personal');
  });

  it('falls back to whichever app is open, so nothing is lost', () => {
    expect(noteApp('build', new Set(['personal']))).toBe('personal');
    expect(noteApp('personal', new Set(['build']))).toBe('build');
    expect(noteApp('build', new Set())).toBeNull();
  });
});

describe('notifications carry their space', () => {
  it('a build crew task opens Surfers Build; a personal one has no link', () => {
    const base = { kind: 'bot' as const, face: 'k' as const, model: '', effort: 'medium' as const, leadBusy: false, pending: [], createdAt: 1, lastActivity: 1, lastLine: '' };
    const code: Project = { ...base, id: 'p_code', name: 'Dev', folders: [git] };
    const life: Project = { ...base, id: 'p_life', name: 'Life', folders: [] };
    const task = (id: string, projectId: string): Task => ({
      id, projectId, title: 'T ' + id, brief: '', model: '', effort: 'medium', status: 'needs', busy: false, line: 'waiting', steps: [], branch: '', dir: '', folders: [], worktrees: [], allowShell: false, createdAt: 1, updatedAt: 2,
      question: { id: 'q', kind: 'question', text: 'Which one?', options: ['A', 'B'] },
    });
    const data = { projects: [code, life], tasks: [task('t_code', 'p_code'), task('t_life', 'p_life')], messages: [], prs: [], notes: [] } as Snapshot;
    const things = thingsOf(data, new Map());
    const c = things.find((t) => t.taskId === 't_code')!;
    const l = things.find((t) => t.taskId === 't_life')!;
    expect(c.space).toBe('build');
    expect(c.open).toBe('surfers-build://task/t_code');
    expect(l.space).toBe('personal');
    expect(l.open).toBeUndefined();
  });
});
