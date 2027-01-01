import { describe, expect, it } from 'vitest';
import { allApps, foldedRaw, foldedSections, lastWords, sideSections, type SideItem } from '../src/shared/side';
import type { Group, Message, Project } from '../src/shared/types';

const crew = (id: string, more: Partial<Project> = {}): SideItem => ({ id, p: { id, name: id, folders: [], ...more } as unknown as Project });
const repo = { folders: [{ name: 'app', path: '/x/app', isGit: true }] };
const group = (id: string, more: Partial<Group> = {}): SideItem => ({ id, g: { id, name: id, members: [], ...more } as unknown as Group });
const ids = (l: SideItem[]) => l.map((x) => x.id);

describe('the sidebar\'s one list', () => {
  it('puts pins first whatever they are, then crews with groups, then projects', () => {
    const s = sideSections([crew('a'), group('g'), crew('dev', repo), crew('b', { pinnedAt: 1 }), group('h', { pinnedAt: 2 }), crew('api', { ...repo, pinnedAt: 3 })]);
    expect(ids(s.pinned)).toEqual(['b', 'h', 'api']);
    expect(ids(s.crews)).toEqual(['a', 'g']);
    expect(ids(s.projects)).toEqual(['dev']);
  });

  it('keeps the order the rows came in', () => {
    expect(ids(sideSections([group('z'), crew('m'), group('a')]).crews)).toEqual(['z', 'm', 'a']);
  });
});

describe('the last words under a name', () => {
  it('says nothing for a chat where nothing was said', () => {
    expect([lastWords('Nothing running'), lastWords('No threads yet'), lastWords('**Done**, all four.')]).toEqual(['', '', 'Done, all four.']);
  });
});

describe('Apps in the sidebar', () => {
  const app = (id: string, at: number, projectId: string, text: string, more: object = {}): Message => ({ id, projectId, role: 'artifact', text, at, attachments: [{ name: 'page.html' }], artifact: { app: true, ...more } }) as unknown as Message;

  it('lists each App once, newest first', () => {
    const list = allApps([app('1', 1, 'p1', 'Spending'), app('2', 2, 'p1', 'Trips'), app('3', 3, 'p1', 'Spending')]);
    expect(list.map((a) => a.m.text)).toEqual(['Spending', 'Trips']);
    expect(list[0].m.id).toBe('3');
  });

  it('keeps two crew members\' Apps apart when they share a name', () => {
    expect(allApps([app('1', 1, 'p1', 'Watchlist'), app('2', 2, 'p2', 'Watchlist')])).toHaveLength(2);
  });

  it('leaves out pages that are only artifacts', () => {
    expect(allApps([app('1', 1, 'p1', 'Mock', { app: false })])).toEqual([]);
  });
});

describe('folded sections', () => {
  it('starts with Apps folded', () => expect(foldedSections(null)).toEqual(['apps']));
  it('remembers that every section is open', () => expect(foldedSections(foldedRaw([]))).toEqual([]));
  it('keeps what you folded', () => expect(foldedSections(foldedRaw(['projects', 'crews']))).toEqual(['crews', 'projects']));
  it('ignores names it does not know', () => expect(foldedSections('pinned,crews,old')).toEqual(['crews']));
});
