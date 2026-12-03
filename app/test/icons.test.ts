import { describe, expect, it } from 'vitest';
import { nextIcon } from '../src/shared/next-steps';
import { LUCIDE } from '../src/ui/lucide';
import { endLook, stepLook } from '../src/shared/task-meta';

describe('fewer words, more icons', () => {
  it('gives a next step the icon of its kind, or none', () => {
    expect(nextIcon('Merge PR #12')).toBe('git-merge');
    expect(nextIcon('Open a pull request')).toBe('git-pull-request');
    expect(nextIcon('Take screenshots')).toBe('camera');
    expect(nextIcon('Add a test for empty lists')).toBe('flask-conical');
    expect(nextIcon('Deploy to Vercel')).toBeUndefined();
  });

  it('only names icons the app has', () => {
    const names = [
      ...['Running tests', 'Using git', 'Installing packages', 'Building', 'Checking the code', 'Running commands', 'Reading a web page', 'Reading memory', 'Reading files', 'Editing a.ts', 'Writing a.ts', 'Searching the web', 'Searching the code', 'Setting up its copy'].map((s) => stepLook(s).icon),
      ...['Merged.', 'Closed.', 'Closed without merging.', ''].map((s) => endLook(s).icon),
      ...['Merge', 'Open a PR', 'Take a screenshot', 'Run tests', 'Fix it', 'Search'].map(nextIcon),
      'square-kanban', 'monitor', 'file-text', 'layout-grid', 'timer', 'circle-stop', 'message-square-text', 'message-square', 'circle-help', 'eye', 'terminal', 'corner-down-right',
    ];
    for (const n of names) expect(LUCIDE[n!], String(n)).toBeTypeOf('string');
  });
});
