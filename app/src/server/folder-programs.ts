/**
 * Programs a folder brings for Antigravity to start.
 *
 * A folder can hold hooks and tool servers in .agents (.agent, _agents and _agent too), plugins with their own, and
 * environment values in .gemini/config.json. Antigravity CLI uses them as soon as it opens the folder. In a terminal it
 * asks first whether you trust the folder; run by another program (agy acp) it doesn't, and no switch leaves them out.
 * So the app looks first (Orchestrator.mayStart): what you told agy itself to trust starts in your own folder, and a
 * task asks you, once for each version of the files.
 *
 * The other AIs need none of this. Claude Code never gets a folder's settings from the app (claude-folder.ts). Codex,
 * Gemini CLI and Grok leave a folder's programs alone until you trust the folder there. OpenCode is started with a
 * folder's settings and plugins switched off (opencode.ts).
 * Measured in December 2026 with agy 1.6.4, Codex 0.180.0, Gemini CLI 0.74.1 and Grok 2.0.13.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { agyDir } from './antigravity.js';
import { realPath } from './platform.js';

export interface FolderPrograms {
  /** The folder they come with: a repo's top, or the folder itself. */
  dir: string;
  /** The same files give the same id wherever the folder is, so an answer holds for a task's copy, until one changes. */
  id: string;
  /** The files that name them, from `dir`. */
  files: string[];
  /** What the files say they start. */
  starts: string[];
}

const HOMES = ['.agents', '.agent', '_agents', '_agent'];
const NAMES = ['hooks.json', 'mcp_config.json', 'plugins.json'];
const PLUGIN_NAMES = ['hooks.json', 'mcp_config.json', 'mcp.json'];
const MAX_FILE = 1024 * 1024;

const real = (p: string) => {
  try {
    return realPath(p);
  } catch {
    return path.resolve(p);
  }
};

/** Two spellings of one folder. */
export const samePlace = (a: string, b: string) => real(a) === real(b);

/** Whether changing this file changes what Antigravity starts. */
export function namesPrograms(file: string): boolean {
  return /\/(\.agents|\.agent|_agents|_agent)\/(hooks\.json|mcp_config\.json|plugins\.json|plugins\/.+)$|\/\.gemini\/config\.json$/i.test(file.replace(/\\/g, '/'));
}

/** The programs the folders bring, one entry for each repo (or folder) that brings any. */
export function folderPrograms(dirs: string[]): FolderPrograms[] {
  const byTop = new Map<string, Map<string, string>>();
  for (const dir of new Set(dirs.map(real))) {
    // From the folder up to its repo's top, as Antigravity reads them. Outside a repo, only the folder itself.
    const levels = [dir];
    for (let d = dir; !fs.existsSync(path.join(d, '.git')); ) {
      const up = path.dirname(d);
      if (up === d) {
        levels.length = 1;
        break;
      }
      levels.push((d = up));
    }
    const top = levels[levels.length - 1];
    const found = byTop.get(top) || new Map<string, string>();
    for (const level of levels) {
      for (const f of filesIn(level)) found.set(path.relative(top, f).replace(/\\/g, '/'), text(f));
    }
    if (found.size) byTop.set(top, found);
  }
  return [...byTop].map(([dir, found]) => {
    const files = [...found.keys()].sort();
    const hash = crypto.createHash('sha256');
    for (const f of files) hash.update(JSON.stringify([f, found.get(f)]) + '\n');
    return { dir, id: hash.digest('hex').slice(0, 32), files, starts: [...new Set(files.flatMap((f) => startedBy(found.get(f)!)))] };
  });
}

function filesIn(dir: string): string[] {
  const out = [path.join(dir, '.gemini', 'config.json')];
  for (const home of HOMES) {
    out.push(...NAMES.map((n) => path.join(dir, home, n)));
    const plugins = path.join(dir, home, 'plugins');
    let each: string[] = [];
    try {
      each = fs.readdirSync(plugins);
    } catch {
      // No plugins.
    }
    for (const p of each) out.push(...PLUGIN_NAMES.map((n) => path.join(plugins, p, n)));
  }
  return out.filter((f) => fs.existsSync(f));
}

/** The file's text; for one too big to read, its size, so it still counts. */
function text(file: string): string {
  try {
    const s = fs.statSync(file);
    return s.size > MAX_FILE ? `${s.size} bytes` : fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** The command lines and addresses in a hooks or tool-server file, for the question. */
function startedBy(json: string): string[] {
  const out: string[] = [];
  const look = (v: unknown, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 8) return;
    const o = v as Record<string, unknown>;
    if (typeof o.command === 'string') out.push([o.command, ...(Array.isArray(o.args) ? o.args.map(String) : [])].join(' '));
    for (const k of ['serverUrl', 'httpUrl', 'url']) if (typeof o[k] === 'string') out.push(String(o[k]));
    for (const x of Object.values(o)) look(x, depth + 1);
  };
  try {
    look(JSON.parse(json), 0);
  } catch {
    // Not JSON it could use either: the question names the file.
  }
  return out.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** How your Allow is kept in the project's always-allowed list: by the files' content, so a changed file asks again. */
export const programsRule = (name: string, own: FolderPrograms) => `programs in ${name.replace(/[^\w .@-]+/g, '-')} ${own.id}`;

const MAX_LINES = 8;

/** The permission card for them. */
export function programsQuestion(name: string, own: FolderPrograms): { text: string; detail: string } {
  const lines = own.starts.slice(0, MAX_LINES).map((s) => (s.length > 160 ? s.slice(0, 159) + '…' : s));
  if (own.starts.length > MAX_LINES) lines.push(`and ${own.starts.length - MAX_LINES} more`);
  const from = `${own.files.slice(0, 3).join(', ')}${own.files.length > 3 ? ` and ${own.files.length - 3} more files` : ''}`;
  return {
    text: `Let ${name} start its own programs? Antigravity runs them as soon as it opens the folder. If they change, Surfers asks again.`,
    detail: [...lines, `(from ${from})`].join('\n'),
  };
}

/** Whether you told Antigravity CLI itself to trust this folder: it keeps your answers in its settings. */
export function agyTrusts(dir: string, home?: string): boolean {
  try {
    const list: unknown = JSON.parse(fs.readFileSync(path.join(agyDir(home), 'settings.json'), 'utf8')).trustedWorkspaces;
    return Array.isArray(list) && list.some((x) => typeof x === 'string' && path.isAbsolute(x) && samePlace(x, dir));
  } catch {
    return false;
  }
}
