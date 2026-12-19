import { describe, it, expect } from 'vitest';
import { workSummary } from '../src/shared/task-meta';
import { notesMessage } from '../src/ui/job-state';
import { noteRefusals, silentTurnLine, silentTurnPrompt } from '../src/server/silent-turn';

describe('a crew row says how much work it has, not one row per task', () => {
  it('counts what needs you first, then what runs, then what is ready', () => {
    expect(workSummary([])).toBe('');
    expect(workSummary([{ status: 'working' }])).toBe('Working on 1 thing');
    expect(workSummary([{ status: 'working' }, { status: 'working' }, { status: 'ready' }])).toBe('Working on 2 things · 1 ready');
    expect(workSummary([{ status: 'needs' }, { status: 'needs' }, { status: 'working' }])).toBe('2 need you · Working on 1 thing');
    expect(workSummary([{ status: 'done' }])).toBe('');
  });
});

describe('notes on the changes go to the crew as one message', () => {
  it('numbers each note with its file, line and code', () => {
    const text = notesMessage([
      { id: 'a', path: 'src/Login.tsx', line: 12, code: '  color: red;', body: 'Use the brand blue' },
      { id: 'b', path: 'src/App.tsx', line: 3, code: '', body: 'Drop this import' },
    ]);
    expect(text).toContain('2 notes on your changes:');
    expect(text).toContain('1. src/Login.tsx, line 12 (`color: red;`): Use the brand blue');
    expect(text).toContain('2. src/App.tsx, line 3: Drop this import');
  });
});

describe('a turn never ends in silence', () => {
  it('keeps what the app turned away, and sends it back with the turn', async () => {
    const refused: string[] = [];
    const gate = noteRefusals(refused, async (name) => (name === 'Bash' ? { allow: false, message: "That command needs the owner's OK first." } : { allow: true }));
    expect((await gate('Read', {})).allow).toBe(true);
    expect((await gate('Bash', { command: 'du -sh ~' })).allow).toBe(false);
    expect(refused).toEqual(["the command `du -sh ~`: That command needs the owner's OK first."]);
    const prompt = silentTurnPrompt(refused);
    expect(prompt).toContain('ended without a word');
    expect(prompt).toContain('du -sh ~');
    expect(silentTurnPrompt([])).not.toContain('turned away');
    expect(silentTurnLine('Laptop Guy', refused)).toBe('Laptop Guy stopped without replying. The app turned away one step it tried.');
  });
});
