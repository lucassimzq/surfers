import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeProjectName, dataFolders, moveDataFolder, moveScratchRoot, pickDataDir, swapPrefix } from '../src/server/data-move.js';

// Skipped on Windows for now: about the Mac data folder move.
const WIN = process.platform === 'win32';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });

describe('moving the Agent Orchestrator data folder to Surfers', () => {
  let root = '';
  let from = '';
  let to = '';
  let claude = '';
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-move-')));
    from = path.join(root, 'Application Support', 'Agent Orchestrator');
    to = path.join(root, 'Application Support', 'Surfers');
    claude = path.join(root, 'claude-projects');
    fs.mkdirSync(from, { recursive: true });
    fs.mkdirSync(claude);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it.skipIf(WIN)('names the folders per platform', () => {
    expect(dataFolders('/Users/me', 'darwin')).toEqual({ from: '/Users/me/Library/Application Support/Agent Orchestrator', to: '/Users/me/Library/Application Support/Surfers' });
    expect(dataFolders('/home/me', 'linux')).toEqual({ from: '/home/me/.agent-orchestrator', to: '/home/me/.surfers' });
  });

  it('renames the folder, rewrites paths in its JSON files and leaves a link behind', () => {
    const task = path.join(from, 'worktrees', 'p_1', 't_1');
    fs.mkdirSync(task, { recursive: true });
    fs.writeFileSync(path.join(task, 'notes.txt'), 'hi');
    const state = { tasks: [{ id: 't_1', cwd: task, worktree: path.join(from, 'worktrees', 'p_1', 't_1') }], uploads: from, other: from + ' Two/x' };
    fs.writeFileSync(path.join(from, 'state.json'), JSON.stringify(state));
    fs.writeFileSync(path.join(from, 'relay.json'), '{"x":1}');

    const r = moveDataFolder({ from, to, claudeProjects: claude });
    expect(r).toEqual({ dir: to, moved: true });
    expect(fs.readFileSync(path.join(to, 'worktrees', 'p_1', 't_1', 'notes.txt'), 'utf8')).toBe('hi');
    const now = JSON.parse(fs.readFileSync(path.join(to, 'state.json'), 'utf8'));
    expect(now.tasks[0].cwd).toBe(path.join(to, 'worktrees', 'p_1', 't_1'));
    expect(now.tasks[0].worktree).toBe(path.join(to, 'worktrees', 'p_1', 't_1'));
    expect(now.uploads).toBe(to);
    expect(now.other).toBe(from + ' Two/x'); // only whole path parts
    expect(fs.readFileSync(path.join(to, 'relay.json'), 'utf8')).toBe('{"x":1}');
    expect(fs.lstatSync(from).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(from, 'worktrees', 'p_1', 't_1', 'notes.txt'), 'utf8')).toBe('hi');
    expect(pickDataDir({ from, to })).toBe(to);
  });

  it('does nothing the second time, or on a new install', () => {
    moveDataFolder({ from, to, claudeProjects: claude });
    expect(moveDataFolder({ from, to, claudeProjects: claude })).toEqual({ dir: to, moved: false });
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root);
    expect(moveDataFolder({ from, to, claudeProjects: claude })).toEqual({ dir: to, moved: false });
    expect(pickDataDir({ from, to })).toBe(to);
  });

  it('moves into an empty Surfers folder, but keeps the old one when both have data', () => {
    fs.mkdirSync(to);
    expect(moveDataFolder({ from, to, claudeProjects: claude }).moved).toBe(true);

    fs.writeFileSync(path.join(to, 'state.json'), '{}');
    fs.rmSync(from);
    fs.mkdirSync(from);
    fs.writeFileSync(path.join(from, 'state.json'), '{}');
    const lines: string[] = [];
    const r = moveDataFolder({ from, to, claudeProjects: claude, log: (l) => lines.push(l) });
    expect(r.dir).toBe(from);
    expect(r.moved).toBe(false);
    expect(lines.join('\n')).toMatch(/keeps using/);
    expect(pickDataDir({ from, to })).toBe(from);
  });

  it.skipIf(WIN)('keeps using the old folder when the rename fails', () => {
    fs.chmodSync(path.dirname(from), 0o500);
    try {
      const r = moveDataFolder({ from, to: path.join(path.dirname(from), 'Surfers'), claudeProjects: claude });
      expect(r.moved).toBe(false);
      expect(r.dir).toBe(from);
      expect(pickDataDir({ from, to })).toBe(from);
    } finally {
      fs.chmodSync(path.dirname(from), 0o700);
    }
  });

  it("renames Claude Code's conversation folders that ran inside the old folder", () => {
    const a = claudeProjectName(from);
    fs.mkdirSync(path.join(claude, a + '-worktrees-p-1-t-1'));
    fs.writeFileSync(path.join(claude, a + '-worktrees-p-1-t-1', 's.jsonl'), '{}');
    fs.mkdirSync(path.join(claude, a + 'X-other')); // a different folder that only starts the same
    fs.mkdirSync(path.join(claude, '-Users-me-code'));
    moveDataFolder({ from, to, claudeProjects: claude });
    const b = claudeProjectName(to);
    expect(fs.readFileSync(path.join(claude, b + '-worktrees-p-1-t-1', 's.jsonl'), 'utf8')).toBe('{}');
    expect(fs.existsSync(path.join(claude, a + '-worktrees-p-1-t-1'))).toBe(false);
    expect(fs.existsSync(path.join(claude, a + 'X-other'))).toBe(true);
    expect(fs.existsSync(path.join(claude, '-Users-me-code'))).toBe(true);
  });

  it.skipIf(WIN)('reconnects git copies that lived in the old folder', () => {
    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'one');
    const copy = path.join(from, 'worktrees', 'p_1', 't_1', 'repo');
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    git(repo, 'worktree', 'add', '-q', '-b', 'feature/x', copy);

    moveDataFolder({ from, to, claudeProjects: claude });
    fs.rmSync(from); // without the link, so only the repair can make git find it
    const moved = path.join(to, 'worktrees', 'p_1', 't_1', 'repo');
    expect(git(moved, 'branch', '--show-current').trim()).toBe('feature/x');
    expect(git(repo, 'worktree', 'list')).toContain(moved);
  });

  it('swaps the folder in JSON text only where a whole path starts', () => {
    expect(swapPrefix('{"a":"/x/Agent Orchestrator","b":"/x/Agent Orchestrator/y","c":"/x/Agent Orchestrator2"}', '/x/Agent Orchestrator', '/x/Surfers')).toBe(
      '{"a":"/x/Surfers","b":"/x/Surfers/y","c":"/x/Agent Orchestrator2"}',
    );
  });
});

describe("moving tasks' scratch folders", () => {
  it('renames <tmp>/agent-orchestrator to <tmp>/surfers once, and never over an existing one', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-scratch-'));
    fs.mkdirSync(path.join(tmp, 'agent-orchestrator', 'tasks', 't_1'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'agent-orchestrator', 'tasks', 't_1', 'out.txt'), 'x');
    expect(moveScratchRoot(tmp)).toBe(true);
    expect(fs.readFileSync(path.join(tmp, 'surfers', 'tasks', 't_1', 'out.txt'), 'utf8')).toBe('x');
    fs.mkdirSync(path.join(tmp, 'agent-orchestrator'));
    expect(moveScratchRoot(tmp)).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'agent-orchestrator'))).toBe(true);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
