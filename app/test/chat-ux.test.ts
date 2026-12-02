import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Attachments, attachmentNote } from '../src/server/attachments';
import { clockTime, isLongPaste, isPastedSnippet, messageTime, snippetLines } from '../src/shared/format';

async function* chunks(buf: Buffer) {
  yield buf;
}

describe('chat UX: video attachments & message timestamps', () => {
  it('saves video uploads with video MIME types and passes their path to agents', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-vid-'));
    try {
      const files = new Attachments(dir);
      const mov = await files.save('p1', 'Video 2026-11-24 at 08.45.00.mov', 'application/octet-stream', chunks(Buffer.from('fake-mov')));
      expect(mov.mime).toBe('video/quicktime');
      const mp4 = await files.save('p1', 'clip.mp4', '', chunks(Buffer.from('fake-mp4')));
      expect(mp4.mime).toBe('video/mp4');
      const resolved = files.resolve('p1', [mov, mp4]);
      const note = attachmentNote(resolved);
      expect(note).toContain('Video 2026-11-24 at 08.45.00.mov (video/quicktime');
      expect(note).toContain('clip.mp4 (video/mp4');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('formats messageTime as time only today and date + time when older', () => {
    const now = new Date(2026, 10, 24, 14, 30, 0).getTime();
    const todayEarlier = new Date(2026, 10, 24, 8, 41, 0).getTime();
    const yesterday = new Date(2026, 10, 23, 20, 15, 0).getTime();
    const todayStr = messageTime(todayEarlier, now);
    const oldStr = messageTime(yesterday, now);
    expect(todayStr).not.toContain(',');
    expect(oldStr).toContain(',');
    expect(oldStr).toMatch(/23|Nov/);
  });

  it('keeps the clock time in sender heads, even for yesterday', () => {
    const yesterday = new Date(2026, 10, 23, 20, 15, 0).getTime();
    const s = clockTime(yesterday);
    expect(s).toMatch(/\d{1,2}[:.]15/);
    expect(s).not.toMatch(/Yesterday|Nov|23,/);
  });

  it('detects long pastes and pasted-text snippet attachments', () => {
    expect(isLongPaste('short message')).toBe(false);
    expect(isLongPaste('a'.repeat(800))).toBe(true);
    expect(isLongPaste(Array.from({ length: 15 }, (_, i) => `line ${i}`).join('\n'))).toBe(true);
    expect(snippetLines('a\nb\nc')).toBe(3);
    expect(isPastedSnippet({ name: 'Pasted text 2026-11-24 at 09.30.00.txt', mime: 'text/plain' })).toBe(true);
    expect(isPastedSnippet({ name: 'notes.txt', mime: 'text/plain' })).toBe(false);
  });
});
