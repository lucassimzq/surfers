/**
 * Artifacts: pages, documents and pictures an agent shows you inside the app. An agent calls
 * show_artifact with HTML or Markdown (or the path of a file it wrote); the app keeps a copy with the
 * chat's files (uploads/<project>/<id>/<name>, never in a repo) and the chat shows a card that opens it.
 * The window and the phone open a new one by themselves. HTML is shown in a locked-down frame (ui/file-viewer.tsx).
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ToolSpec } from './engine.js';
import { fileKind } from '../shared/file-kinds.js';
import { cleanIcon, usesLiveData } from '../shared/apps.js';
import { realPath, MAC } from './platform.js';

/** Biggest artifact the app keeps. */
export const MAX_ARTIFACT = 10 * 1024 * 1024;

/** File types an artifact can be. */
const SHOWN = new Set(['html', 'markdown', 'image', 'pdf']);

/** Whether a text is an HTML page (true) or Markdown (false), when the agent didn't say. */
export function looksLikeHtml(text: string): boolean {
  return /^\s*(<!doctype html|<html[\s>]|<head[\s>]|<body[\s>]|<!--|<(div|main|section|svg|style|script|table|header|article)[\s>])/i.test(text);
}

/** A file name from the title: "Server routing mock" -> server-routing-mock.html */
export function artifactName(title: string, format: 'html' | 'markdown'): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 60)
    .replace(/-$/, '');
  return (slug || 'artifact') + (format === 'html' ? '.html' : '.md');
}

const MIME: Record<string, string> = {
  html: 'text/html', htm: 'text/html', md: 'text/markdown', markdown: 'text/markdown', mdx: 'text/markdown',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf',
};
export const artifactMime = (name: string) => MIME[name.toLowerCase().split('.').pop() || ''] || 'application/octet-stream';

/** A file the agent names, checked to be one it may read and one the app can show. */
export function readableArtifact(raw: string, roots: string[]): string {
  const real = (() => {
    try {
      return realPath(path.resolve(roots[0] || '/', raw));
    } catch {
      throw new Error(`${raw} does not exist.`);
    }
  })();
  const inside = roots.some((r) => {
    try {
      const root = realPath(r);
      return real === root || real.startsWith(root + path.sep);
    } catch {
      return false;
    }
  });
  if (!inside) throw new Error(`${raw} is outside the folders you may read.`);
  if (!SHOWN.has(fileKind(real))) throw new Error(`${path.basename(real)} can't be shown. Show an HTML page, a Markdown document, an image or a PDF.`);
  const size = fs.statSync(real).size;
  if (size > MAX_ARTIFACT) throw new Error(`${path.basename(real)} is bigger than ${MAX_ARTIFACT / 1024 / 1024} MB.`);
  return real;
}

/** What show_artifact hands to the orchestrator: a title and the bytes to keep, with a file name. */
export interface ArtifactInput {
  title: string;
  name: string;
  data: Buffer;
  /** The file it came from, when the agent passed a path. */
  from?: string;
  /** What the agent said it is. Missing: an App when the page uses the live data store or the title is already an App. */
  kind?: 'app' | 'artifact';
  /** For an App: the emoji on its icon. */
  icon?: string;
  /** The page uses window.surfers.data. */
  live?: boolean;
}

/** Turns the tool's arguments into one file to keep. `roots` are the folders a path may come from. */
export function artifactInput(a: { title?: string; content?: string; path?: string; format?: 'html' | 'markdown'; kind?: 'app' | 'artifact'; icon?: string }, roots: string[]): ArtifactInput {
  const title = String(a.title || '').trim().slice(0, 100);
  if (!title) throw new Error('Give the artifact a short title.');
  if (a.path && a.content) throw new Error('Pass content or path, not both.');
  const kind = a.kind === 'app' || a.kind === 'artifact' ? a.kind : undefined;
  const icon = cleanIcon(a.icon);
  const extra = { ...(kind ? { kind } : {}), ...(icon ? { icon } : {}) };
  if (a.path) {
    const file = readableArtifact(String(a.path), roots);
    const data = fs.readFileSync(file);
    const live = fileKind(file) === 'html' && usesLiveData(data.toString('utf8'));
    return { title, name: path.basename(file), data, from: file, ...extra, ...(live ? { live } : {}) };
  }
  const content = String(a.content || '');
  if (!content.trim()) throw new Error('Pass the page as content, or the path of a file you wrote.');
  const data = Buffer.from(content, 'utf8');
  if (data.length > MAX_ARTIFACT) throw new Error(`That is bigger than ${MAX_ARTIFACT / 1024 / 1024} MB.`);
  const format = a.format || (looksLikeHtml(content) ? 'html' : 'markdown');
  const live = format === 'html' && usesLiveData(content);
  return { title, name: artifactName(title, format), data, ...extra, ...(live ? { live } : {}) };
}

/** The show_artifact tool. `show` keeps the file and puts the card in the chat. */
export function artifactTool(roots: () => string[], show: (a: ArtifactInput) => Promise<{ app: boolean }>, canWrite: boolean): ToolSpec {
  return {
    name: 'show_artifact',
    description:
      `Show the owner something to look at, inside this app: an HTML page (a mock, prototype, app, report, diagram, dashboard or slide), a Markdown document, or an image or PDF. The app keeps a copy and opens it for the owner right away, on their ${MAC} and their phone. HTML runs in a locked-down frame: one self-contained file, CSS and JavaScript inline; scripts, styles and fonts may load from https CDNs; it can't read local files or reach this computer directly. For live data (trackers, dashboards, mini-apps), use the injected window.surfers.data API backed by data_read/data_write so data updates refresh the open artifact automatically without calling show_artifact again. To change the UI itself, call show_artifact again with the same title. A page that keeps its own data is an App: it lives on this bot's page and Apps pill, not just this chat, and showing it again with the same title updates it in place with its data kept. Pages that use window.surfers.data become Apps by themselves; pass kind 'app' when the owner asks to keep a page as an App, and give Apps an icon.`,
    shape: {
      title: z.string().describe('Short name in sentence case, like "Server routing mock"'),
      content: z.string().optional().describe('The whole HTML page or Markdown document.' + (canWrite ? ' Use this unless the file belongs in the repo.' : '')),
      // A lead writes no files, but can show a PDF or picture already in its folders or the owner's attachments.
      path: z.string().optional().describe(canWrite ? 'Instead of content: a file you made (.html, .md, an image or .pdf). Use it for a PDF or image you made (in $TMPDIR is fine), or a page the owner asked for in the repo' : "Instead of content: a PDF, image or page already in this bot's folders or the owner's attachments"),
      format: z.enum(['html', 'markdown']).optional().describe('What content is. Empty guesses from the content.'),
      kind: z.enum(['app', 'artifact']).optional().describe("'app' for a page the owner comes back to (tracker, log, dashboard) that keeps its data; 'artifact' for something to look at once. Empty: an App when the page uses window.surfers.data or this title is already an App."),
      icon: z.string().optional().describe('For an App: one emoji for its icon, like 🏄'),
    },
    run: async (a) => {
      const input = artifactInput(a, roots());
      const { app } = await show(input);
      if (app) return `Saved "${input.title}" as an App on this bot and opened it for the owner. It shows in the Apps pill and on the bot's page, and showing it again with the same title updates it with its data kept. Don't paste a path or explain how to open it, and never mention claude.ai. Say in a line or two what it does.`;
      return `Showed "${input.title}" to the owner. It opened in the app for them, so don't paste a path or explain how to open it, and never mention claude.ai. Say in a line or two what it shows and ask what to change.`;
    },
  };
}
