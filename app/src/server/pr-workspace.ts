import fs from 'node:fs';
import type {
  ChangeFile,
  DiffText,
  DiffTexts,
  Folder,
  HostFile,
  Message,
  PrCheck,
  PrDetails,
  PullRequest,
  RepoChanges,
  Snapshot,
  Task,
  TaskChanges,
  Worktree,
} from '../shared/types.js';
import { AUTOFIX_TRIES } from '../shared/types.js';
import { prOfTask, prStage } from '../shared/pr-status.js';
import { replyText } from '../shared/reply-text.js';
import { allDiffs, behindBase, branchExists, copyChanges, fileDiff, forkPoint, git, pushedBranches, worktreeBranches } from './git.js';
import { rollupChecks, type HostApi, type MergeMethod } from './hosts.js';
import { autofixPrompt, prIgnoreKeys } from './orchestrator-helpers.js';
import { MAC } from './platform.js';
import { RateLimited, type HostHints } from './pr-poll.js';
import { HttpError, newId, type Store } from './store.js';

/** Where a copy's changes are read: the folder, what they're compared with, and a branch for a copy that's gone or moved on. */
interface Spot { cwd: string; base: string; head?: string; baseBranch: string }

/** How long a list of changed files answers for its files' diffs, and how many are kept. */
const LIST_MS = 10 * 60_000;
const MAX_LISTS = 20;

export interface PrWorkspaceHost {
  readonly store: Store;
  readonly data: Snapshot;
  readonly isFakeEngine: boolean;
  readonly hints: Record<string, HostHints>;
  readonly prChecked: Map<string, number>;
  host(folder: Folder, hints?: HostHints): Promise<HostApi | undefined>;
  branchOf(t: Task, w: Worktree): Promise<string>;
  prsOf(t: Task): PullRequest[];
  running(t: Task): boolean;
  addMessage(m: Omit<Message, 'id' | 'at'>): Message;
  schedulePrs(): void;
  checkPrsSoon(): void;
  doneBy(t: Task): Promise<string | null>;
  settleBy(t: Task, how: string): void;
  showSteps(t: Task, force?: boolean): Promise<void>;
  refreshPrSteps(pr: PullRequest): Promise<void>;
  queueTurn(t: Task, fn: () => Promise<void>): void;
  taskTurn(t: Task, prompt: string): Promise<void>;
  waitOnOwner(t: Task, line: string): void;
}

/**
 * PR workspace operations extracted from Orchestrator: task/PR file diffs, host detail & check caching,
 * hybrid auto-merge (GitHub native + app-side watcher), CI autofix loops, and PR linking/untracking.
 */
export class PrWorkspace {
  private fetchedBase = new Map<string, number>();
  private prDetailCache = new Map<string, PrDetails>();
  /**
   * The newest list of changed files per pull request ("pr:id") or copy ("task:id:folder"), with where it was read.
   * Its files' diffs are read from the same spot, so opening one doesn't work out the base again (five git calls,
   * most of the wait), and what they are compared with always matches the list on screen.
   */
  private lists = new Map<string, Spot & { at: number; files: ChangeFile[] }>();
  private autoMerging = new Set<string>();
  private autofixLooking = new Set<string>();

  constructor(private h: PrWorkspaceHost) {}

  clearDetailCache(prId: string): void {
    this.prDetailCache.delete(prId);
  }

  /** Reads the changed files at a spot and keeps the list for their diffs. */
  private async listAt(key: string, spot: Spot): Promise<{ files: ChangeFile[]; uncommitted: number }> {
    // A branch by its commit, so its diffs stay the ones listed even when it moves meanwhile.
    const head = spot.head && ((await git(spot.cwd, ['rev-parse', '--verify', '--quiet', spot.head + '^{commit}']).catch(() => '')).trim() || spot.head);
    const got = await copyChanges(spot.cwd, spot.base, head);
    this.lists.delete(key);
    this.lists.set(key, { ...spot, head, files: got.files, at: Date.now() });
    if (this.lists.size > MAX_LISTS) this.lists.delete(this.lists.keys().next().value!);
    return got;
  }

  /** The list a diff belongs to: the one last sent, or read now (an older phone asks for a file on its own). */
  private async listOf(key: string, find: () => Promise<Spot | undefined>): Promise<(Spot & { files: ChangeFile[] }) | undefined> {
    const had = this.lists.get(key);
    if (had && Date.now() - had.at < LIST_MS && fs.existsSync(had.cwd)) return had;
    const spot = await find();
    if (!spot) return undefined;
    await this.listAt(key, spot);
    return this.lists.get(key);
  }

  private async changeSpot(t: Task, w: Worktree, prBase?: string, branch?: string): Promise<Spot> {
    if (w.inPlace) return { cwd: w.path, base: w.baseCommit, baseBranch: w.baseBranch };
    const baseBranch = prBase || w.baseBranch;
    if (w.removed) {
      const head = branch || w.branch || t.branch;
      return { cwd: w.folderPath, head, baseBranch, base: await forkPoint(w.folderPath, baseBranch, w.baseCommit, head) };
    }
    const head = branch && branch !== (await this.h.branchOf(t, w)) ? branch : undefined;
    this.fetchBaseSoon(t, w, baseBranch);
    return { cwd: w.path, head, baseBranch, base: await forkPoint(w.path, baseBranch, w.baseCommit, head) };
  }

  /** Brings origin's base up to date at most every 10 minutes per copy, without waiting, so the next look compares with it. */
  private fetchBaseSoon(t: Task, w: Worktree, base: string) {
    const host = this.h.data.projects.find((p) => p.id === t.projectId)?.folders.find((f) => f.path === w.folderPath)?.host;
    if (!host || host === 'none' || !base || base === 'HEAD' || this.h.isFakeEngine) return;
    const key = w.path + '\0' + base;
    if (Date.now() - (this.fetchedBase.get(key) ?? 0) < 10 * 60_000) return;
    this.fetchedBase.set(key, Date.now());
    void git(w.path, ['fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], 15000).catch(() => undefined);
  }

  private async repoChanges(t: Task, w: Worktree): Promise<RepoChanges> {
    const branch = w.inPlace ? undefined : await this.h.branchOf(t, w);
    const pr = this.trackedPr(t, w.folderName, branch);
    const head: RepoChanges = { taskId: t.id, folderName: w.folderName, ...(branch ? { branch } : {}), baseBranch: pr?.base || w.baseBranch, files: [], ...(w.inPlace ? { inPlace: true } : {}), ...(w.removed ? { removed: true } : {}) };
    if (w.merged) return { ...head, merged: true };
    const at = await this.changeSpot(t, w, pr?.state === 'open' ? pr.base : undefined);
    const { files, uncommitted } = await this.listAt(`task:${t.id}:${w.folderName}`, at);
    const behind = !w.removed && !w.inPlace ? await behindBase(w.path, at.baseBranch).catch(() => ({ commits: 0, files: [] })) : { commits: 0, files: [] };
    const mine = new Set(files.map((f) => f.path));
    return {
      ...head,
      baseBranch: at.baseBranch,
      files,
      ...(uncommitted ? { uncommitted } : {}),
      ...(behind.commits ? { behind: behind.commits, behindOverlap: behind.files.filter((f) => mine.has(f)) } : {}),
    };
  }

  /** GET /api/tasks/:id/changes: the task's changes in each repo, from its copies. */
  async taskChanges(taskId: string): Promise<TaskChanges> {
    const t = this.h.store.task(taskId);
    const repos = await Promise.all(t.worktrees.map((w) => this.repoChanges(t, w).catch((): RepoChanges => ({ taskId, folderName: w.folderName, baseBranch: w.baseBranch, files: [] }))));
    return { taskId, repos };
  }

  /** GET /api/tasks/:id/changes/file: one file's diff in one of the task's copies. */
  async taskFileDiff(taskId: string, folder: string, file: string): Promise<DiffText> {
    const at = await this.taskList(taskId, folder);
    return fileDiff(at.cwd, at.base, file, at.head);
  }

  /** GET /api/tasks/:id/changes/diffs: every file's diff in one of the task's copies, in one go. */
  async taskDiffs(taskId: string, folder: string, maxChars?: number): Promise<DiffTexts> {
    const at = await this.taskList(taskId, folder);
    return { files: await allDiffs(at.cwd, at.base, at.files, at.head, maxChars) };
  }

  private async taskList(taskId: string, folder: string): Promise<Spot & { files: ChangeFile[] }> {
    const t = this.h.store.task(taskId);
    const w = t.worktrees.find((x) => x.folderName === folder);
    if (!w || w.merged) throw new HttpError(404, 'No copy of ' + folder);
    const list = await this.listOf(`task:${t.id}:${w.folderName}`, async () => {
      const branch = w.inPlace ? undefined : await this.h.branchOf(t, w);
      const pr = this.trackedPr(t, w.folderName, branch);
      return this.changeSpot(t, w, pr?.state === 'open' ? pr.base : undefined);
    });
    return list!;
  }

  /** The copy a pull request's branch can be read from on this Mac: its task's, on that branch or with it locally. */
  private async prSpot(pr: PullRequest): Promise<(Spot & { t: Task; w: Worktree }) | undefined> {
    if (pr.state === 'merged' || pr.state === 'closed') return undefined;
    for (const id of [pr.taskId, ...(pr.alsoTasks || [])]) {
      const t = this.h.data.tasks.find((x) => x.id === id);
      const w = t?.worktrees.find((x) => x.folderName === pr.folderName && !x.merged && !x.inPlace);
      if (!t || !w) continue;
      const on = w.removed ? w.branch || t.branch : await this.h.branchOf(t, w);
      const cwd = w.removed ? w.folderPath : w.path;
      if (pr.branch && on !== pr.branch && !(await branchExists(cwd, pr.branch))) continue;
      return { t, w, ...(await this.changeSpot(t, w, pr.base, pr.branch)) };
    }
    return undefined;
  }

  /**
   * GET /api/prs/:id/changes: a pull request's files. From its copy while there is one (source 'copy', uncommitted
   * work included, diffs from /api/prs/:id/file), else from the host with each file's patch (source 'host').
   */
  async prChanges(prId: string): Promise<RepoChanges & { source: 'copy' | 'host'; files: HostFile[] }> {
    const pr = this.prById(prId);
    const spot = await this.prSpot(pr);
    if (spot) {
      const { files, uncommitted } = await this.listAt('pr:' + pr.id, spot);
      return { source: 'copy', taskId: spot.t.id, folderName: pr.folderName, branch: pr.branch, baseBranch: spot.baseBranch, files, ...(uncommitted ? { uncommitted } : {}) };
    }
    const { folder, api } = await this.prHost(pr);
    const files = api?.files && pr.number ? await api.files(folder, pr.number) : [];
    return { source: 'host', taskId: pr.taskId, folderName: pr.folderName, branch: pr.branch, baseBranch: pr.base || '', files, ...(pr.state === 'merged' ? { merged: true } : {}) };
  }

  /** GET /api/prs/:id/file: one file's diff from the pull request's copy. */
  async prFileDiff(prId: string, file: string): Promise<DiffText> {
    const at = await this.prList(prId);
    return fileDiff(at.cwd, at.base, file, at.head);
  }

  /** GET /api/prs/:id/diffs: every file's diff from the pull request's copy, in one go. */
  async prDiffs(prId: string, maxChars?: number): Promise<DiffTexts> {
    const at = await this.prList(prId);
    return { files: await allDiffs(at.cwd, at.base, at.files, at.head, maxChars) };
  }

  private async prList(prId: string): Promise<Spot & { files: ChangeFile[] }> {
    const pr = this.prById(prId);
    // Merged since: its copy may be on something else by now, so nothing kept counts.
    const list = pr.state === 'merged' || pr.state === 'closed' ? undefined : await this.listOf('pr:' + pr.id, () => this.prSpot(pr));
    if (!list) throw new HttpError(404, `This pull request has no copy on this ${MAC}.`);
    return list;
  }

  private prById(id: string): PullRequest {
    const pr = this.h.data.prs.find((r) => r.id === id);
    if (!pr) throw new HttpError(404, 'No such pull request');
    return pr;
  }

  private async prHost(pr: PullRequest): Promise<{ folder: Folder; api?: HostApi }> {
    const folder = this.h.data.projects.find((p) => p.id === pr.projectId)?.folders.find((f) => f.name === pr.folderName);
    if (!folder) throw new HttpError(404, 'Its repo is no longer in this project.');
    return { folder, api: await this.h.host(folder, this.h.hints[folder.host]).catch(() => undefined) };
  }

  /** GET /api/prs/:id/details: checks, reviews and comments from the host, kept 15 seconds (fresh=1 asks again). */
  async prDetails(prId: string, fresh = false): Promise<PrDetails> {
    const pr = this.prById(prId);
    const had = this.prDetailCache.get(prId);
    if (had && !fresh && Date.now() - had.at < 15_000) return had;
    const empty = { prId, checks: [], reviews: [], comments: [], at: Date.now() };
    if (!pr.number) return { ...empty, error: 'Not opened yet, so there is nothing on the host to show.' };
    const { folder, api } = await this.prHost(pr);
    if (!api?.details) return { ...empty, error: folder.host === 'github' ? "The GitHub CLI (gh) isn't signed in, so checks and reviews can't be read. Sign in under Settings, Git." : 'This host has no checks or reviews to show here.' };
    try {
      const d: PrDetails = { ...(await api.details(folder, pr.number)), prId, at: Date.now() };
      this.prDetailCache.set(prId, d);
      return d;
    } catch (e) {
      if (had) return had;
      return { ...empty, error: e instanceof RateLimited ? 'GitHub asked us to slow down. Try again in a minute.' : (e as Error).message };
    }
  }

  /** GET /api/prs/:id/checks: lighter CI-only poll (2 GitHub calls vs 7) for active workspace watching. */
  async prChecks(prId: string): Promise<{ checks: PrCheck[]; summary: PullRequest['checks']; at: number }> {
    const pr = this.prById(prId);
    const now = Date.now();
    if (!pr.number) return { checks: [], summary: 'none', at: now };
    const { folder, api } = await this.prHost(pr);
    if (!api?.checksOnly) {
      const d = await this.prDetails(prId, true);
      return { checks: d.checks, summary: rollupChecks(d.checks), at: d.at };
    }
    const r = await api.checksOnly(folder, pr.number, pr.headSha);
    const summary = rollupChecks(r.checks);
    const had = this.prDetailCache.get(prId);
    if (had) this.prDetailCache.set(prId, { ...had, checks: r.checks, at: now });
    if (pr.state === 'open' && pr.checks !== summary) {
      pr.checks = summary;
      if (r.headSha) pr.headSha = r.headSha;
      pr.updatedAt = now;
      this.h.store.changed();
      void this.evaluateAutoMerge(pr).catch(() => undefined);
    }
    return { checks: r.checks, summary, at: now };
  }

  /**
   * POST /api/prs/:id/auto-merge: Hybrid auto-merge. Tries GitHub native auto-merge first (merges even when the Mac
   * sleeps); falls back cleanly to a Surfers app-side watcher pinned to headSha (works on Bitbucket and GitHub repos
   * without branch-protection auto-merge).
   */
  async enableAutoMerge(prId: string, method: MergeMethod = 'squash'): Promise<{ pr: PullRequest; mode: 'host' | 'app' | 'merged'; note: string }> {
    const pr = this.prById(prId);
    if (pr.state !== 'open' || !pr.number) throw new HttpError(400, 'Only open pull requests can use auto-merge.');
    if (pr.draft) throw new HttpError(400, 'This pull request is still a draft. Mark it ready before enabling auto-merge.');
    if (pr.mergeable === 'conflicts') throw new HttpError(400, 'This pull request has conflicts. Resolve them first.');
    const { folder, api } = await this.prHost(pr);
    if (!api) throw new HttpError(400, folder.host === 'github' ? "The GitHub CLI (gh) isn't signed in. Sign in under Settings, Git." : `Not signed in to ${folder.host}.`);

    // Try GitHub's native auto-merge first so it still merges if the Mac goes to sleep.
    if (api.enableAutoMerge) {
      const native = await api.enableAutoMerge(folder, pr.number, method).catch((e) => ({ enabled: false, reason: (e as Error).message }));
      if (native.enabled) {
        pr.autoMerge = { mode: 'host', method, headSha: pr.headSha, armedAt: Date.now() };
        pr.updatedAt = Date.now();
        const note = `Auto-merge enabled on GitHub (${method}) for #${pr.number} — will merge when checks pass, even if your ${MAC} sleeps.`;
        this.h.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: note });
        this.h.store.changed();
        this.h.schedulePrs();
        await this.h.refreshPrSteps(pr);
        return { pr, mode: 'host', note };
      }
    }

    // Fallback: Surfers app-side watcher (works on Bitbucket and GitHub repos without branch rules).
    pr.autoMerge = { mode: 'app', method, headSha: pr.headSha, armedAt: Date.now() };
    pr.updatedAt = Date.now();
    // If checks already passed and PR is clean right now, merge immediately.
    if (prStage(pr) === 'ready' && pr.checks === 'pass') {
      const merged = await this.tryAppAutoMerge(pr);
      if (merged) {
        return { pr, mode: 'merged', note: `All checks already passed — merged pull request #${pr.number} (${method}).` };
      }
    }
    const note = `Auto-merge armed in Surfers (${method}) for #${pr.number} — will merge as soon as checks pass while your ${MAC} is awake.`;
    this.h.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: note });
    this.h.store.changed();
    this.h.schedulePrs();
    await this.h.refreshPrSteps(pr);
    return { pr, mode: 'app', note };
  }

  /** DELETE /api/prs/:id/auto-merge: cancels GitHub native or Surfers watcher auto-merge. */
  async disableAutoMerge(prId: string): Promise<{ ok: true }> {
    const pr = this.prById(prId);
    const prev = pr.autoMerge;
    if (prev?.mode === 'host' && pr.number) {
      const { folder, api } = await this.prHost(pr).catch(() => ({ folder: undefined, api: undefined }));
      if (folder && api?.disableAutoMerge) await api.disableAutoMerge(folder, pr.number).catch(() => undefined);
    }
    delete pr.autoMerge;
    pr.updatedAt = Date.now();
    if (prev && pr.number) {
      this.h.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: `Auto-merge cancelled for pull request #${pr.number}.` });
    }
    this.h.store.changed();
    this.h.schedulePrs();
    await this.h.refreshPrSteps(pr);
    return { ok: true };
  }

  /** Evaluates app-side auto-merge safety guardrails and merges when ready. */
  async evaluateAutoMerge(pr: PullRequest): Promise<void> {
    if (pr.state !== 'open') {
      if (pr.autoMerge) {
        delete pr.autoMerge;
        this.h.store.changed();
      }
      return;
    }
    const am = pr.autoMerge;
    if (!am || am.mode !== 'app' || am.paused) return;
    // Safety guardrail #1: new commits pushed after arming pause auto-merge so unreviewed commits aren't merged.
    if (am.headSha && pr.headSha && am.headSha !== pr.headSha) {
      am.paused = 'New commits were pushed after auto-merge was armed.';
      this.h.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: `Auto-merge paused on #${pr.number}: ${am.paused}` });
      this.h.store.changed();
      return;
    }
    // Safety guardrail #2: failed checks or conflicts pause auto-merge and notify.
    if (pr.checks === 'fail' || pr.mergeable === 'conflicts') {
      am.paused = pr.checks === 'fail' ? 'A check failed.' : 'Pull request has conflicts.';
      this.h.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: `Auto-merge paused on #${pr.number}: ${am.paused}` });
      this.h.store.changed();
      return;
    }
    // Merge once ready: immediately if checks passed, or after a 30s grace window if the repo has no CI checks.
    const readyNow = prStage(pr) === 'ready' && (pr.checks === 'pass' || (pr.checks === 'none' && Date.now() - am.armedAt >= 30_000));
    if (readyNow) await this.tryAppAutoMerge(pr);
  }

  private async tryAppAutoMerge(pr: PullRequest): Promise<boolean> {
    const am = pr.autoMerge;
    if (!am || pr.state !== 'open' || !pr.number || this.autoMerging.has(pr.id)) return false;
    this.autoMerging.add(pr.id);
    try {
      const { folder, api } = await this.prHost(pr);
      if (!api) return false;
      await api.mergePr(folder, pr.number, am.method);
      pr.state = 'merged';
      delete pr.mergeable;
      delete pr.autoMerge;
      pr.updatedAt = Date.now();
      const msg = `Auto-merged pull request #${pr.number} (${am.method}) after checks passed.`;
      this.h.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: msg });
      const p = this.h.data.projects.find((x) => x.id === pr.projectId);
      if (p) p.pending.push(`"${pr.title}" ${msg}`);
      for (const t of this.h.data.tasks.filter((x) => prOfTask(pr, x.id))) {
        if (t.id !== pr.taskId) this.h.addMessage({ projectId: pr.projectId, taskId: t.id, role: 'system', text: msg });
        if (t.status === 'done') continue;
        const how = await this.h.doneBy(t);
        if (how) this.h.settleBy(t, how);
      }
      await this.h.refreshPrSteps(pr);
      this.h.store.changed();
      return true;
    } catch (e) {
      if (pr.autoMerge) {
        pr.autoMerge.paused = 'Could not auto-merge: ' + (e as Error).message;
        this.h.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: `Auto-merge paused on #${pr.number}: ${pr.autoMerge.paused}` });
        this.h.store.changed();
      }
      return false;
    } finally {
      this.autoMerging.delete(pr.id);
    }
  }

  /** GET /api/prs/:id/checks/:job/log: the end of a CI job's log, around its first error. */
  async prCheckLog(prId: string, job: number): Promise<{ text: string }> {
    const { folder, api } = await this.prHost(this.prById(prId));
    if (!api?.jobLog) throw new HttpError(400, "This host's logs can't be read here. Open the check on the host.");
    return { text: await api.jobLog(folder, job) };
  }

  /** POST /api/prs/:id/checks/:job/rerun: runs a CI job again; the PR's status follows on its next check. */
  async prRerun(prId: string, job: number): Promise<{ ok: true }> {
    const pr = this.prById(prId);
    const { folder, api } = await this.prHost(pr);
    if (!api?.rerunJob) throw new HttpError(400, "This host's checks can't be re-run from here.");
    await api.rerunJob(folder, job);
    this.prDetailCache.delete(prId);
    setTimeout(() => this.h.checkPrsSoon(), 5000).unref?.();
    return { ok: true };
  }

  /** Autofix is on for this pull request: Settings (on unless turned off) and its own ⋯ menu. */
  private autofixOn(pr: PullRequest): boolean {
    return this.h.data.settings?.prAutofix !== false && !pr.autofixOff;
  }

  /** The task (and its copy) that can fix a pull request: the one that opened it, else one that pushed to it. */
  private autofixTask(pr: PullRequest): Task | undefined {
    for (const id of [pr.taskId, ...(pr.alsoTasks || [])]) {
      const t = this.h.data.tasks.find((x) => x.id === id);
      if (t && t.status !== 'done' && t.worktrees.some((w) => w.folderName === pr.folderName && !w.merged && !w.removed && !w.inPlace)) return t;
    }
    return undefined;
  }

  /** Autofix is working on this one, or will as soon as it can: nothing for you to do yet. */
  autofixing(pr: PullRequest): boolean {
    return this.autofixOn(pr) && pr.autofix?.state !== 'stopped' && !!pr.number && !!pr.headSha && !!this.autofixTask(pr);
  }

  /** After each look at a pull request: starts, follows or ends autofix on it. force: Fix checks, from you. */
  async considerAutofix(pr: PullRequest, force = false): Promise<boolean> {
    if (pr.state !== 'open') return false;
    const af = pr.autofix;
    const label = pr.folderName + (pr.number ? ' #' + pr.number : '');
    if (pr.checks === 'pass') {
      if (!af) return false;
      const t = this.autofixTask(pr);
      if (t && af.state !== 'stopped') {
        const line = `${label}: checks pass after ${af.tries === 1 ? 'one autofix try' : af.tries + ' autofix tries'}.`;
        this.h.addMessage({ projectId: pr.projectId, taskId: t.id, role: 'system', text: line });
        // CI is green again: that is when you hear about it (the fix itself didn't ping).
        if (t.status === 'ready' && !this.h.running(t)) {
          t.line = line;
          t.readyAt = Date.now();
        }
      }
      delete pr.autofix;
      this.h.store.changed();
      return false;
    }
    if (pr.checks !== 'fail' || !pr.number || !pr.headSha || (pr.draft && !force)) return false;
    if (!force) {
      if (!this.autofixOn(pr)) return false;
      if (af?.state === 'stopped' || af?.state === 'fixing' || af?.sha === pr.headSha) return false;
    }
    if (this.autofixLooking.has(pr.id)) return false;
    const t = this.autofixTask(pr);
    if (!t) return false;
    // Busy, or waiting on your answer: it is tried again on the next look.
    if (!force && (this.h.running(t) || t.status === 'needs' || t.question)) return false;
    const tries = force ? 0 : af?.tries || 0;
    if (tries >= AUTOFIX_TRIES) {
      this.stopAutofix(pr, t, `Checks still fail after ${AUTOFIX_TRIES} tries.`);
      return false;
    }
    this.autofixLooking.add(pr.id);
    try {
      const { folder, api } = await this.prHost(pr);
      if (!api) return false;
      const checks = api.checksOnly ? (await api.checksOnly(folder, pr.number, pr.headSha)).checks : api.details ? (await api.details(folder, pr.number)).checks : [];
      // Every check has its say first, so one turn sees every failure.
      if (!force && checks.some((c) => c.state === 'running' || c.state === 'queued')) return false;
      const failing = checks.filter((c) => c.state === 'fail');
      if (!failing.length && !force) return false;
      const logs = await Promise.all(failing.slice(0, 3).map((c) => (c.job && api.jobLog ? api.jobLog(folder, c.job).catch(() => '') : Promise.resolve(''))));
      const sha = pr.headSha;
      const names = failing.map((c) => c.name);
      pr.autofix = { state: 'fixing', tries: tries + 1, sha, failed: names, at: Date.now() };
      pr.updatedAt = Date.now();
      const said = `Autofix try ${tries + 1} of ${AUTOFIX_TRIES}: ${names.length ? names.join(', ') + ' failed' : 'checks failed'} on ${label}. Fixing it.`;
      this.h.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: said });
      t.status = 'working';
      t.line = 'Fixing CI on ' + label + '.';
      t.updatedAt = Date.now();
      this.h.store.changed();
      const prompt = autofixPrompt(pr, failing, logs, tries + 1);
      this.h.queueTurn(t, async () => {
        await this.h.taskTurn(t, prompt);
        const cur = this.h.data.prs.find((r) => r.id === pr.id);
        if (cur?.autofix?.state === 'fixing' && cur.autofix.sha === sha) {
          const why = replyText(t.summary || t.line || '').trim();
          this.stopAutofix(cur, t, why ? 'No fix pushed: ' + why : 'No fix was pushed.');
        } else if (cur?.autofix?.state === 'pushed' && t.readyAt && t.seenAt !== undefined) {
          // The fix is out, CI runs again: no Ready ping yet. You hear when checks pass, or when autofix stops.
          t.seenAt = Math.max(t.seenAt, t.readyAt);
        }
      });
      return true;
    } catch (e) {
      console.error('[autofix]', pr.id, e);
      return false;
    } finally {
      this.autofixLooking.delete(pr.id);
    }
  }

  /** Autofix gave up: the pull request says why, and the task needs you. */
  private stopAutofix(pr: PullRequest, t: Task | undefined, why: string) {
    pr.autofix = { ...(pr.autofix || { tries: AUTOFIX_TRIES }), state: 'stopped', why, at: Date.now() };
    pr.updatedAt = Date.now();
    const label = pr.folderName + (pr.number ? ' #' + pr.number : '');
    if (t) {
      this.h.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: `Autofix stopped on ${label}. ${why}` });
      if (!this.h.running(t) && t.status !== 'done') {
        this.h.waitOnOwner(t, `Autofix stopped on ${label}: ${why}`);
        void this.h.showSteps(t, true).catch(() => undefined);
      }
    }
    this.h.store.changed();
  }

  /** A push reached a pull request autofix was working on: CI runs again on the fix. */
  autofixPushed(pr: PullRequest) {
    if (pr.autofix?.state !== 'fixing') return;
    pr.autofix = { ...pr.autofix, state: 'pushed', at: Date.now() };
    pr.updatedAt = Date.now();
  }

  /** POST /api/prs/:id/autofix { off }: turns autofix off or on for one pull request. */
  setPrAutofix(prId: string, off: boolean): { note: string } {
    const pr = this.prById(prId);
    const label = pr.folderName + (pr.number ? ' #' + pr.number : '');
    if (off) pr.autofixOff = true;
    else {
      delete pr.autofixOff;
      if (pr.autofix?.state === 'stopped') delete pr.autofix;
    }
    pr.updatedAt = Date.now();
    this.h.store.changed();
    if (!off) void this.considerAutofix(pr).catch(() => undefined);
    void this.h.refreshPrSteps(pr).catch(() => undefined);
    const global = this.h.data.settings?.prAutofix === false;
    return { note: off ? `Autofix is off for ${label}` : global ? `Autofix is on for ${label}, though it is off in Settings` : `Autofix is on for ${label}` };
  }

  /**
   * POST /api/prs/:id/fix, the Fix checks button: a try right now with the failing logs, the count started over.
   * started false: no copy of its branch is left on this Mac, so the caller asks the crew in words instead.
   */
  async fixPrNow(prId: string): Promise<{ started: boolean }> {
    const pr = this.prById(prId);
    if (pr.autofix?.state === 'fixing') return { started: true };
    return { started: await this.considerAutofix(pr, true) };
  }

  /**
   * POST /api/prs/:id/untrack: Surfers stops following a pull request. It stays on the host as it is; linkPrs won't
   * pick it up again (prIgnore), until a task opens a pull request from that branch again.
   */
  untrackPr(prId: string): { ok: true } {
    const pr = this.prById(prId);
    const keys = prIgnoreKeys(pr);
    this.h.data.prIgnore = [...new Set([...(this.h.data.prIgnore || []), ...keys])].slice(-500);
    this.h.data.prs = this.h.data.prs.filter((r) => r !== pr);
    this.prDetailCache.delete(prId);
    this.h.prChecked.delete(prId);
    for (const id of [pr.taskId, ...(pr.alsoTasks || [])]) {
      if (this.h.data.tasks.some((t) => t.id === id)) this.h.addMessage({ projectId: pr.projectId, taskId: id, role: 'system', text: `Stopped following ${pr.number ? 'pull request #' + pr.number : 'the pushed branch ' + (pr.branch || '')}. It stays on ${pr.host === 'bitbucket' ? 'Bitbucket' : 'GitHub'} as it is.` });
    }
    this.h.store.changed();
    return { ok: true };
  }

  private ignoredPr(projectId: string, folderName: string, x: { number?: number; branch?: string }): boolean {
    const keys = new Set(this.h.data.prIgnore || []);
    return (x.number !== undefined && keys.has(`${projectId}:${folderName}#${x.number}`)) || (!!x.branch && keys.has(`${projectId}:${folderName}@${x.branch}`));
  }

  /** The pull request a task tracks for a repo, from the given branch when there is one (older ones have no branch), open first. */
  trackedPr(t: Task, folderName: string, branch?: string): PullRequest | undefined {
    const mine = this.h.prsOf(t).filter((r) => r.folderName === folderName && r.state !== 'closed' && (!branch || !r.branch || r.branch === branch));
    return mine.find((r) => r.state === 'open' || r.state === 'untracked') || mine[0];
  }

  /**
   * Picks up pull requests opened outside the Open pull request button, usually by the agent
   * itself with gh or git push, so Review and the task card know about them. A copy on a branch whose pull request
   * another task opened (it checked that branch out and pushed to it) tracks that pull request too.
   */
  async linkPrs(t: Task): Promise<void> {
    const p = this.h.store.project(t.projectId);
    for (const w of t.worktrees.filter((x) => !x.merged)) {
      const folder = p.folders.find((f) => f.path === w.folderPath);
      if (!folder || folder.host === 'none' || folder.host === 'other') continue;
      if (!w.inPlace) await this.h.branchOf(t, w);
      // A task can open more than one pull request from the same repo, one per branch it pushed. Track each of them.
      // One pushed but never opened by the app (untracked) is looked for too: the agent may have opened, even merged, it with gh.
      const known = (branch: string) => this.ignoredPr(p.id, w.folderName, { branch }) || this.h.prsOf(t).some((r) => r.folderName === w.folderName && r.branch === branch && r.state !== 'closed' && r.state !== 'untracked');
      // Branches the copy is on now (and pushes to): fetched once and shared by worktreeBranches and cross-task tracking.
      const now = w.removed ? [] : await pushedBranches(w.path);
      // Your own folder (same-folder tasks) has your whole history, so only its pushed branch counts there.
      const branches = [...new Set(w.inPlace ? [...now, t.branch] : await worktreeBranches(w.path, [t.branch, w.branch || t.branch], now))].filter((b) => b && b !== w.baseBranch && !known(b));
      if (!branches.length) continue;
      const api = await this.h.host(folder).catch(() => undefined);
      if (!api) continue;
      const trackNow = w.inPlace ? [] : now;
      for (const branch of branches) {
        const found = await api.findPr(folder, branch).catch(() => undefined);
        if (!found || this.ignoredPr(p.id, w.folderName, found)) continue;
        const pushed = this.h.prsOf(t).find((r) => r.folderName === w.folderName && r.branch === branch && r.state === 'untracked');
        if (pushed && !this.h.data.prs.some((r) => r !== pushed && r.projectId === p.id && r.folderName === w.folderName && r.number === found.number)) {
          Object.assign(pushed, { number: found.number, url: found.url, title: found.title || pushed.title, state: found.state, headSha: found.headSha, base: found.base, draft: found.draft, updatedAt: Date.now() });
          this.h.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: `Found pull request #${found.number} for ${branch}${found.state === 'merged' ? ', already merged' : found.state === 'closed' ? ', closed' : ''}. Tracking it.` });
          this.h.store.changed();
          continue;
        }
        if (found.state === 'closed') continue;
        const had = this.h.data.prs.find((r) => r.projectId === p.id && r.folderName === w.folderName && r.number === found.number);
        if (had) {
          if (prOfTask(had, t.id) || !trackNow.includes(branch)) continue;
          had.alsoTasks = [...(had.alsoTasks || []), t.id];
          const owner = this.h.data.tasks.find((x) => x.id === had.taskId);
          this.h.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: `Found pull request #${found.number} for ${branch}${owner ? `, opened by "${owner.title}"` : ''}. Tracking it here too.` });
          this.h.store.changed();
          continue;
        }
        this.h.data.prs.push({
          id: newId('pr'),
          projectId: p.id,
          taskId: t.id,
          folderName: w.folderName,
          host: folder.host,
          number: found.number,
          url: found.url,
          title: found.title,
          state: found.state,
          checks: 'none',
          headSha: found.headSha,
          branch,
          base: found.base,
          draft: found.draft,
          updatedAt: Date.now(),
        });
        this.h.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: `Found ${found.draft && found.state === 'open' ? 'draft ' : ''}pull request #${found.number} for ${branch}${found.state === 'merged' ? ', already merged' : ''}. Tracking it.` });
        this.h.store.changed();
      }
    }
  }
}
