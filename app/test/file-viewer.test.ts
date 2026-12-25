import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileKind, parseDelimited, rawMime, runsWhenOpened } from '../src/shared/file-kinds';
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

describe('files that would run if opened', () => {
  it('names scripts, programs, installers, settings and shortcuts', () => {
    const runs = 'setup.command build.sh x.zsh x.bash fix.tool Thing.app Thing.pkg Thing.dmg a.scpt a.workflow a.action a.terminal a.jar ' +
      'Setup.EXE run.bat run.cmd x.com x.msi x.ps1 x.vbs x.js x.lnk x.scr x.reg x.desktop x.webloc x.url x.py ' +
      'Wi-Fi.mobileconfig Tidy.shortcut old.wflow vpn.networkconnect me.p12 site.crt disk.iso disk.img Screen.vncloc nas.afploc nas.smbloc ' +
      'app.msix x.appinstaller x.msc help.chm a.xll office.rdp files.library-ms';
    for (const name of runs.split(' ')) expect(runsWhenOpened('scripts/' + name), name).toBe(true);
    expect(runsWhenOpened('C:\\repo\\setup.exe. ')).toBe(true);
  });

  it('lets documents, pictures, text and code open', () => {
    for (const name of 'README.md notes.txt report.pdf shot.png budget.xlsx letter.docx data.csv page.html a.json main.ts main.c style.css LICENSE Makefile clip.mp4 x.zip'.split(' '))
      expect(runsWhenOpened('docs/' + name), name).toBe(false);
  });

  it('treats a file marked executable as a program unless its name is a known kind of document', () => {
    expect(runsWhenOpened('bin/setup', { executable: true })).toBe(true);
    expect(runsWhenOpened('bin/setup.xyz', { executable: true })).toBe(true);
    expect(runsWhenOpened('docs/report.pdf', { executable: true })).toBe(false);
    expect(runsWhenOpened('src/main.ts', { executable: true })).toBe(false);
  });

  it('opens folders, except the ones macOS runs or installs', () => {
    expect(runsWhenOpened('/code/chart.js', { folder: true })).toBe(false);
    expect(runsWhenOpened('/code/scripts.sh/', { folder: true })).toBe(false);
    expect(runsWhenOpened('/code/repo', { folder: true })).toBe(false);
    expect(runsWhenOpened('/Applications/Thing.app', { folder: true })).toBe(true);
    expect(runsWhenOpened('/x/Do.workflow/', { folder: true })).toBe(true);
    expect(runsWhenOpened('/x/Try.playground', { folder: true })).toBe(true);
    expect(runsWhenOpened('/x/Backup.sparsebundle', { folder: true })).toBe(true);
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
