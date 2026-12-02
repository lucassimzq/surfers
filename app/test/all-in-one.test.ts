import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { Store } from '../src/server/store.js';
import { SkillLibrary } from '../src/server/skills.js';
import { RoutineManager } from '../src/server/routines.js';
import { cloneRepo, fileDiff } from '../src/server/git.js';
import { formatTrigger } from '../src/shared/routines.js';
import { SHARED_SKILLS, type Project } from '../src/shared/types.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-aio-'));
}

function makeProject(store: Store, id = 'p_1', name = 'Surfers Dev'): Project {
  const p: Project = {
    id,
    kind: 'bot',
    name,
    face: 'k',
    folders: [],
    model: '',
    effort: 'medium',
    leadBusy: false,
    pending: [],
    lastActivity: Date.now(),
    lastLine: '',
  };
  store.data.projects.push(p);
  return p;
}

describe('Skills library (SKILL.md)', () => {
  it('creates, updates, shares, indexes, and runs agent tools', async () => {
    const store = new Store(tmpDir());
    const p = makeProject(store);
    const skills = new SkillLibrary(() => store.data, () => store.changed());

    const crewSkill = skills.create(p.id, {
      title: 'Release Mac & iOS',
      summary: 'Run tests and install on iPhone Air',
      body: '1. Run make check\n2. Run make phone',
    });
    expect(crewSkill.slug).toBe('release-mac-ios');

    const sharedSkill = skills.create(p.id, {
      title: 'PR review checklist',
      summary: 'Verify tokens and tests before Ready',
      body: 'Check design/tokens.json',
      shared: true,
    });
    expect(sharedSkill.projectId).toBe(SHARED_SKILLS);

    const prompt = skills.prompt(p.id);
    expect(prompt).toContain('crew · release-mac-ios');
    expect(prompt).toContain('shared · pr-review-checklist');
    expect(prompt).not.toContain('Run make phone'); // index-first, body stays unloaded

    const notes: string[] = [];
    const tools = skills.tools(p, (n) => notes.push(n));
    const readTool = tools.find((t) => t.name === 'read_skill')!;
    const saveTool = tools.find((t) => t.name === 'save_skill')!;
    const delTool = tools.find((t) => t.name === 'delete_skill')!;

    const readOut = await readTool.run({ slug: 'release-mac-ios' });
    expect(readOut).toContain('Run make phone');

    await saveTool.run({
      slug: 'weekly-finance',
      title: 'Weekly finance sort',
      summary: 'Sort Gmail receipts into Finance App',
      body: 'Step 1: search Gmail',
      shared: false,
    });
    expect(notes[0]).toContain('Saved skill "Weekly finance sort"');
    const saved = skills.find(p.id, 'weekly-finance');
    expect(saved?.unseen).toBe(true);
    skills.markSeen(saved!.id);
    expect(skills.find(p.id, 'weekly-finance')?.unseen).toBeUndefined();

    await delTool.run({ slug: 'weekly-finance' });
    expect(skills.find(p.id, 'weekly-finance')).toBeUndefined();
    store.close();
  });
});

describe('Event-driven Routines (Loops)', () => {
  it('supports GitHub event and webhook triggers without firing on clock schedule', () => {
    const store = new Store(tmpDir());
    const p = makeProject(store);
    const mgr = new RoutineManager(store);

    const gh = mgr.create({
      projectId: p.id,
      name: 'Fix failing CI',
      prompt: 'Inspect logs and fix failing tests.',
      trigger: { kind: 'github', event: 'ci_failed', repo: 'surfers' },
    });
    expect(gh.trigger).toEqual({ kind: 'github', event: 'ci_failed', repo: 'surfers' });
    expect(gh.nextRunAt).toBe(0);
    expect(formatTrigger(gh)).toContain('CI check fails on PR');
    expect(mgr.matchingGithub(p.id, 'surfers', 'ci_failed').map((r) => r.id)).toEqual([gh.id]);
    expect(mgr.matchingGithub(p.id, 'other-repo', 'ci_failed')).toEqual([]);

    const wh = mgr.create({
      projectId: p.id,
      name: 'Stripe signup log',
      prompt: 'Add new customer to Finance App.',
      trigger: { kind: 'webhook', token: '' },
    });
    expect(wh.trigger?.kind).toBe('webhook');
    const token = wh.trigger?.kind === 'webhook' ? wh.trigger.token : '';
    expect(token.startsWith('hk_')).toBe(true);
    expect(mgr.findByWebhookToken(token)?.id).toBe(wh.id);
    expect(mgr.findByWebhookToken('hk_wrong')).toBeUndefined();

    // Event-driven routines must never be returned by clock-based collectDue.
    expect(mgr.collectDue(Date.now() + 365 * 86400_000, () => false)).toEqual([]);
    store.close();
  });
});

describe('Diff Quick Look & Repo Clone safety', () => {
  it('computes unified diff for tracked modifications and brand-new untracked files', async () => {
    const repo = tmpDir();
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'hello.ts'), 'export const a = 1;\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();

    fs.writeFileSync(path.join(repo, 'hello.ts'), 'export const a = 2;\nexport const b = 3;\n');
    fs.writeFileSync(path.join(repo, 'new-file.ts'), 'export const fresh = true;\n');

    const tracked = await fileDiff(repo, base, 'hello.ts');
    expect(tracked.diff).toContain('-export const a = 1;');
    expect(tracked.diff).toContain('+export const a = 2;');

    const untracked = await fileDiff(repo, base, 'new-file.ts');
    expect(untracked.diff).toContain('+export const fresh = true;');
  });

  it('rejects unsafe git URLs on cloneRepo', async () => {
    await expect(cloneRepo('--upload-pack=evil')).rejects.toThrow(/valid git URL/i);
    await expect(cloneRepo('file:///etc/passwd')).rejects.toThrow(/valid git URL/i);
  });

  it('mounts DiffViewerSheet on the fixed fv-dim backdrop inside .app', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../src/ui/diff-viewer.tsx'), 'utf8');
    const css = fs.readFileSync(path.resolve(import.meta.dirname, '../src/ui/styles.css'), 'utf8');
    expect(src).toContain('className="fv-dim"');
    expect(src).toContain("document.querySelector('.app') || document.body");
    expect(css).toMatch(/\.fv-dim\s*\{[^}]*position:\s*fixed/);
  });
});
