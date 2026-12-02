import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { computerTools, readableFile, type ComputerTarget } from '../src/server/computer-tools.js';
import type { ComputerAction } from '../src/server/sandboxes.js';
import { describeFields } from '../src/server/sandbox-page.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-upload-'));
const work = path.join(root, 'work');
const attached = path.join(root, 'attached');
const outside = path.join(root, 'outside');
for (const d of [work, attached, outside, path.join(work, '.git'), path.join(work, 'docs')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(work, 'docs', 'resume.pdf'), '%PDF resume');
fs.writeFileSync(path.join(work, '.env'), 'SECRET=1');
fs.writeFileSync(path.join(work, '.git', 'config'), '[core]');
fs.writeFileSync(path.join(attached, 'cover letter.docx'), 'letter');
fs.writeFileSync(path.join(outside, 'id_rsa'), 'key');
fs.symlinkSync(path.join(outside, 'id_rsa'), path.join(work, 'sneaky.pdf'));
const roots = [work, attached];
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('readableFile', () => {
  it('takes files in the working folder (relative or absolute) and in other allowed folders', () => {
    expect(readableFile('docs/resume.pdf', roots).real).toBe(fs.realpathSync(path.join(work, 'docs', 'resume.pdf')));
    expect(readableFile(path.join(attached, 'cover letter.docx'), roots).size).toBe(6);
  });
  it('refuses files outside, including through ../ and links that point outside', () => {
    expect(() => readableFile(path.join(outside, 'id_rsa'), roots)).toThrow(/outside the folders you may read/);
    expect(() => readableFile('../outside/id_rsa', roots)).toThrow(/outside/);
    expect(() => readableFile('sneaky.pdf', roots)).toThrow(/outside/);
  });
  it('refuses hidden files and anything in hidden folders', () => {
    expect(() => readableFile('.env', roots)).toThrow(/hidden/);
    expect(() => readableFile('.git/config', roots)).toThrow(/hidden/);
  });
  it('refuses folders, missing files and the root itself', () => {
    expect(() => readableFile('docs', roots)).toThrow(/not a file/);
    expect(() => readableFile('nope.pdf', roots)).toThrow(/does not exist/);
    expect(() => readableFile('.', roots)).toThrow(/outside/);
  });
});

describe('computer_upload_file', () => {
  const calls: ComputerAction[] = [];
  const target: ComputerTarget = {
    label: 'Linux 1',
    act: async (a) => {
      calls.push(a);
      if (a.action === 'write_file') return { text: `Copied ${a.name} (11 B) into Downloads.`, name: a.name };
      if (a.action === 'attach_file') return { text: `Put ${a.name} into upload field 1.`, image: 'IMG' };
      throw new Error('unexpected');
    },
  };
  const tool = computerTools(target, work, roots).find((t) => t.name === 'computer_upload_file')!;

  it('copies the bytes in, then fills the field', async () => {
    const r = await tool.run({ path: 'docs/resume.pdf' });
    expect(r).toEqual({ text: 'Copied resume.pdf (11 B) into Downloads. Put resume.pdf into upload field 1.', image: 'IMG' });
    const w = calls[0] as Extract<ComputerAction, { action: 'write_file' }>;
    expect(Buffer.from(w.file, 'base64').toString()).toBe('%PDF resume');
    expect(calls[1]).toEqual({ action: 'attach_file', name: 'resume.pdf', field: undefined });
  });
  it('can copy without touching the page', async () => {
    calls.length = 0;
    expect(await tool.run({ path: 'docs/resume.pdf', copy_only: true })).toMatch(/^Copied resume\.pdf/);
    expect(calls.map((c) => c.action)).toEqual(['write_file']);
  });
  it('sends nothing for a file it may not read', async () => {
    calls.length = 0;
    expect(await tool.run({ path: '.env' })).toMatch(/^Failed: .*hidden/);
    expect(calls).toEqual([]);
  });
});

describe('describeFields', () => {
  it('numbers the upload fields with what they say', () => {
    expect(describeFields([
      { label: 'Resume', accept: '.pdf,.doc', multiple: false, disabled: false },
      { label: '', accept: '', multiple: true, disabled: true },
    ])).toBe('1. "Resume", takes .pdf,.doc\n2. no label, several files, turned off');
  });
});
