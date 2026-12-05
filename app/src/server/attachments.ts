import fs from 'node:fs';
import path from 'node:path';
import type { Attachment } from '../shared/types.js';
import { HttpError, newId } from './store.js';
import { RM_TREE, fileNameAnywhere } from './platform.js';

/** Biggest file you can attach. */
export const MAX_ATTACHMENT = 30 * 1024 * 1024;
/** Most files on one message. */
export const MAX_PER_MESSAGE = 10;
/** Images the model can see inline. Bigger ones are passed by path, and the agent opens them with Read. */
export const INLINE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const MAX_INLINE_IMAGE = Math.floor(3.75 * 1024 * 1024);

const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
  '.pdf': 'application/pdf', '.html': 'text/html', '.htm': 'text/html', '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json',
};

/** One file the agent gets with a message, where it is on disk. */
export interface AttachedFile extends Attachment {
  path: string;
}

/**
 * Files attached to chat messages. Each project keeps its own folder in the app's data
 * folder (never in your repos, so nothing lands in a commit): uploads/<project>/<id>/<name>.
 * The agents of that project get the folder as a read-only extra folder.
 */
export class Attachments {
  constructor(private dataDir: string) {}

  dirOf(projectId: string): string {
    return path.join(this.dataDir, 'uploads', projectId);
  }

  async save(projectId: string, rawName: string, mime: string, body: AsyncIterable<Buffer>): Promise<Attachment> {
    const name = cleanName(rawName);
    const id = newId('f');
    const dir = path.join(this.dirOf(projectId), id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, name);
    const out = fs.createWriteStream(file, { mode: 0o600 });
    let size = 0;
    try {
      for await (const chunk of body) {
        size += chunk.length;
        if (size > MAX_ATTACHMENT) throw new HttpError(413, `${name} is bigger than ${MAX_ATTACHMENT / 1024 / 1024} MB.`);
        if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', r));
      }
      await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
    } catch (e) {
      out.destroy();
      fs.rmSync(dir, RM_TREE);
      throw e;
    }
    return { id, name, size, mime: cleanMime(mime, name) };
  }

  /** The files for a message, checked to belong to this project. */
  resolve(projectId: string, list: unknown): AttachedFile[] {
    if (!Array.isArray(list) || !list.length) return [];
    if (list.length > MAX_PER_MESSAGE) throw new HttpError(400, `Attach up to ${MAX_PER_MESSAGE} files at a time.`);
    return list.map((a: any) => {
      const id = String(a?.id || '');
      const name = String(a?.name || '');
      if (!/^f_[\w-]+$/.test(id) || name !== cleanName(name)) throw new HttpError(400, 'That attachment is not valid.');
      const file = path.join(this.dirOf(projectId), id, name);
      if (!fs.existsSync(file)) throw new HttpError(400, `${name} is gone. Attach it again.`);
      return { id, name, size: fs.statSync(file).size, mime: cleanMime(String(a?.mime || ''), name), path: file };
    });
  }

  /** Path of one file, for showing it in the chat. */
  fileOf(projectId: string, id: string, name: string): string {
    const file = path.join(this.dirOf(projectId), id, name);
    if (!/^f_[\w-]+$/.test(id) || name !== cleanName(name) || !fs.existsSync(file)) throw new HttpError(404, 'Not found');
    return file;
  }

  /**
   * Gives files from one chat (a group) to another (a bot), under the same id, so the bot's agents can read them from
   * their own uploads folder. Files the bot already has stay as they are; returns the ones it got now.
   */
  share(from: string, to: string, files: Attachment[]): AttachedFile[] {
    const out: AttachedFile[] = [];
    for (const f of files) {
      const src = path.join(this.dirOf(from), f.id, f.name);
      const dir = path.join(this.dirOf(to), f.id);
      const dest = path.join(dir, f.name);
      if (!/^f_[\w-]+$/.test(f.id) || f.name !== cleanName(f.name) || fs.existsSync(dest) || !fs.existsSync(src)) continue;
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.copyFileSync(src, dest);
      out.push({ ...f, path: dest });
    }
    return out;
  }

  remove(projectId: string): void {
    fs.rmSync(this.dirOf(projectId), RM_TREE);
  }
}

/** What the agent reads in the prompt about the files. */
export function attachmentNote(files: AttachedFile[]): string {
  if (!files.length) return '';
  const lines = files.map((f) => `- ${f.name} (${f.mime}, ${sizeLabel(f.size)}): ${f.path}${inlineImage(f) ? ' (also shown above)' : ''}`);
  return `\n\n[Attached files]\nThe owner attached these files. Open them with Read. They live in the app's data folder, not in the repos; copy one into a repo only if the owner asks.\n${lines.join('\n')}`;
}

export function inlineImage(f: AttachedFile): boolean {
  return INLINE_IMAGE_TYPES.includes(f.mime) && f.size <= MAX_INLINE_IMAGE;
}

export function sizeLabel(n: number): string {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

/** A safe file name: no folders, no hidden files, no odd characters, at most 120 characters. */
export function cleanName(raw: string): string {
  const base = path.basename(String(raw || '').replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f/:*?"<>|]/g, '_').trim();
  let name = base.replace(/^\.+/, '') || 'file';
  if (name.length > 120) {
    const ext = path.extname(name).slice(0, 12);
    name = name.slice(0, 120 - ext.length) + ext;
  }
  // CON, NUL, COM1…: Windows would open a device, not a file.
  return fileNameAnywhere(name);
}

function cleanMime(mime: string, name: string): string {
  const m = mime.toLowerCase().split(';')[0].trim();
  if (/^[\w.+-]+\/[\w.+-]+$/.test(m) && m !== 'application/octet-stream') return m;
  return MIME[path.extname(name).toLowerCase()] || 'application/octet-stream';
}
