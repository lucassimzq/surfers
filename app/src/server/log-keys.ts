import fs from 'node:fs';

const CHUNK = 1 << 20;
/** Longer than any link, so one that sits across two chunks is whole in the second. */
const OVERLAP = 512;

/**
 * Blanks the window's keys in a log ("Open: http://127.0.0.1:4317/?t=…"), which older builds wrote there. In place
 * and the same length, because this very process may have the log open for adding to. Only your account can read the
 * log afterwards. Returns how many keys it blanked.
 */
export async function blankKeys(file: string): Promise<number> {
  const f = await fs.promises.open(file, 'r+').catch(() => null);
  if (!f) return 0;
  try {
    await f.chmod(0o600);
    const buf = Buffer.alloc(CHUNK + OVERLAP);
    let blanked = 0;
    for (let at = 0; ; at += CHUNK) {
      const { bytesRead } = await f.read(buf, 0, buf.length, at);
      const text = buf.toString('latin1', 0, bytesRead);
      for (const m of text.matchAll(/\?t=([\w-]{8,})/g)) {
        // Cut off by the chunk's end: the next one has it whole.
        if (bytesRead === buf.length && m.index + m[0].length === text.length) continue;
        await f.write('*'.repeat(m[1].length), at + m.index + 3, 'latin1');
        blanked++;
      }
      if (bytesRead <= CHUNK) return blanked;
    }
  } finally {
    await f.close();
  }
}
