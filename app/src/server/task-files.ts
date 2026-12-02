import fs from 'node:fs';
import { TEXT_LIMIT, type FileText } from '../shared/file-kinds.js';
import { highlightFile } from '../shared/syntax.js';

/**
 * A task's file as text for the in-app viewer: the first TEXT_LIMIT bytes, and whether it was cut.
 * A file with NUL bytes in its first 8 KB is binary, so the viewer offers Open in another app instead.
 */
export function readText(file: string, limit = TEXT_LIMIT): FileText {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(size, limit));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const head = buf.subarray(0, Math.min(n, 8192));
    if (head.includes(0)) return { text: '', size, truncated: false, binary: true };
    let text = buf.subarray(0, n).toString('utf8');
    // A cut can land inside a character; drop the broken end rather than show a replacement mark.
    if (size > n) text = text.replace(/�+$/, '');
    return { text, size, truncated: size > n, binary: false };
  } finally {
    fs.closeSync(fd);
  }
}

/** Colours for a whole file, or null when it stays plain (unknown language, too big, or a grammar choked). */
export function safeColour(rel: string, text: string): string[] | null {
  try {
    return highlightFile(rel, text.replace(/\n$/, ''));
  } catch {
    return null;
  }
}
