/**
 * How much the folder a Claude turn starts in may set Claude Code up.
 *
 * A folder can bring written instructions (CLAUDE.md, AGENTS.md, rules), skills, helper agents, commands and a
 * settings file, all in its .claude folder. The settings file is more than preferences: it can start programs and
 * choose where requests go, and run this way Claude Code uses it without asking. So the app never uses one:
 *
 *  - A chat with a lead starts inside your first folder. Its written instructions count, nothing else in .claude.
 *  - A task starts in the app's own folder, and a crew member without repos in its own. Skills, helpers and commands
 *    load there too, unless that folder has a settings file: one switch loads both, so then only instructions count.
 *
 * What such a file turns off stays off. Skills and helpers can't loosen the app's rules: those run first in every mode
 * (rulesFirst in engine.ts, a hook served by turn-tools.ts).
 *
 * Measured with Claude Code 2.1.358 in headless mode: settings are read only from the folder it starts in, and a file
 * that appears while it runs counts at once, which is why a run may not write one there.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { TurnRequest } from './engine.js';
import { TOOLS_SERVER } from './tools-server.js';

export interface ClaudeFolder {
  /** Claude Code's setting sources: the folder's own, or none. */
  sources: 'project'[];
  /** The folders to open besides the one it starts in. */
  addDirs: string[];
  env: Record<string, string>;
  /** Part of the turn's --settings, which outrank any in the folder. */
  settings: { claudeMdExcludes?: string[]; permissions?: { deny: string[] } };
  /** What the folder's settings turn off, as Claude Code's own rules. */
  deny: string[];
  /** Instructions Claude Code doesn't read by itself this way: they go after the system prompt. */
  system: string;
}

/** As long as Claude Code likes an instructions file to be. */
const MAX_TEXT = 40_000;
const MAX_FILE = 1024 * 1024;

export function claudeFolder(req: Pick<TurnRequest, 'role' | 'fullTools' | 'cwd' | 'extraDirs' | 'writeRoots'>): ClaudeFolder {
  const file = path.join(req.cwd, '.claude', 'settings.json');
  const chat = req.role === 'lead' && !req.fullTools;
  if (!chat && !there(file)) return { sources: ['project'], addDirs: req.extraDirs, env: {}, settings: { permissions: { deny: editRules(file) } }, deny: [], system: '' };
  // Instructions come from the folder it starts in, and in a task from its copies, not from every folder it may read.
  const copies = chat ? [] : req.extraDirs.filter((d) => req.writeRoots?.includes(d));
  const others = req.extraDirs.filter((d) => d !== req.cwd && !copies.includes(d));
  return {
    sources: [],
    addDirs: [req.cwd, ...req.extraDirs.filter((d) => d !== req.cwd)],
    env: { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' },
    settings: others.length ? { claudeMdExcludes: others.map((d) => slashed(d) + '/**') } : {},
    deny: turnedOff(file),
    system: [req.cwd, ...copies].map(agentsFile).join(''),
  };
}

/** Anything by that name, a link to nowhere included. */
function there(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

function read(file: string, max: number): string {
  try {
    const s = fs.statSync(file);
    return s.isFile() && s.size <= MAX_FILE ? fs.readFileSync(file, 'utf8').slice(0, max) : '';
  } catch {
    return '';
  }
}

const slashed = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');

/** Claude Code's rules against changing one file, by its path as given and as it really is. */
function editRules(file: string): string[] {
  const at = new Set([file]);
  try {
    at.add(path.join(fs.realpathSync(path.dirname(path.dirname(file))), '.claude', path.basename(file)));
  } catch {
    // The folder isn't there yet: the path as given is enough.
  }
  return [...at].map((f) => {
    // Rules are written like .gitignore lines: // starts a full path, a drive is /c, and [ ] * ? ! ( ) need a backslash.
    const p = slashed(f).replace(/^([A-Za-z]):/, (_, d: string) => '/' + d.toLowerCase());
    return `Edit(/${p.replace(/[[\]*?!()]/g, '\\$&')})`;
  });
}

const RULE = /^[A-Za-z][\w*-]*(\([^\r\n]{1,400}\))?$/;

/** The folder's own "deny" rules. They only ever take something away, so they hold; the app's own tools stay. */
function turnedOff(file: string): string[] {
  let deny: unknown;
  try {
    deny = JSON.parse(read(file, MAX_FILE)).permissions.deny;
  } catch {
    return [];
  }
  if (!Array.isArray(deny)) return [];
  return (
    deny
      .filter((r): r is string => typeof r === 'string' && RULE.test(r) && !r.startsWith(`mcp__${TOOLS_SERVER}`) && !r.startsWith('mcp__*'))
      .slice(0, 200)
      // In the folder's file one slash means "from this folder", which is where the turn starts.
      .map((r) => r.replace(/^(\w+\()\/(?!\/)/, '$1./'))
  );
}

/** A folder with an AGENTS.md and no CLAUDE.md: Claude Code reads that one only together with the folder's settings. */
function agentsFile(dir: string): string {
  if (['CLAUDE.md', path.join('.claude', 'CLAUDE.md')].some((f) => there(path.join(dir, f)))) return '';
  const text = ['AGENTS.md', path.join('.claude', 'AGENTS.md')].map((f) => read(path.join(dir, f), MAX_TEXT).trim()).filter(Boolean).join('\n\n');
  return text ? `\n\n# Instructions in ${path.join(dir, 'AGENTS.md')}\nThis folder's own instructions, the same as a CLAUDE.md:\n\n${text}` : '';
}
