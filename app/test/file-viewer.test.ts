import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileKind, parseDelimited, rawMime } from '../src/shared/file-kinds';
import { readText } from '../src/server/task-files';

describe('file kinds', () => {
  it('shows common files in the app and sends the rest outside', () => {
    expect(fileKind('applications/00_CHECKLIST.md')).toBe('markdown');
    expect(fileKind('jobs.CSV')).toBe('csv');
    expect(fileKind('profile.json')).toBe('json');
    expect(fileKind('score.py')).toBe('code');
    expect(fileKind('Dockerfile')).toBe('code');
    expect(fileKind('notes.txt')).toBe('text');
    expect(fileKind('shot.webp')).toBe('image');
    expect(fileKind('letter.pdf')).toBe('pdf');
    expect(fileKind('portfolio.zip')).toBe('external');
    expect(fileKind('budget.xlsx')).toBe('external');
    // Unknown names are tried as text.
    expect(fileKind('LICENSE')).toBe('text');
    expect(rawMime('a.svg')).toBe('image/svg+xml');
    expect(rawMime('a.md')).toBeNull();
  });
});

describe('reading text', () => {
  it('cuts big files without breaking a character, and spots binary files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-fv-'));
    const f = path.join(dir, 'a.txt');
    fs.writeFileSync(f, 'ab€cd');
    expect(readText(f, 3)).toEqual({ text: 'ab', size: 7, truncated: true, binary: false });
    expect(readText(f)).toMatchObject({ text: 'ab€cd', truncated: false });
    fs.writeFileSync(f, Buffer.from([65, 0, 66]));
    expect(readText(f).binary).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('CSV', () => {
  it('reads quotes, commas and line breaks inside fields', () => {
    expect(parseDelimited('a,b\n"x, y","say ""hi"""\r\n"two\nlines",3\n', ',')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['two\nlines', '3'],
    ]);
    expect(parseDelimited('a\tb\n1\t2', '\t')).toEqual([['a', 'b'], ['1', '2']]);
  });
});
