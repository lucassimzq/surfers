import type { ChangeFile, PrAutofix, PrAutoMerge, PrCheck, PrComment, PrReview, PullRequest } from './types.js';
import { prStage } from './pr-status.js';
import { AUTOFIX_TRIES } from './types.js';

/*
 * The PR workspace's words and shapes, kept free of React so the Mac (pr-workspace.tsx) and tests share them.
 * The iPhone mirrors them in Sources/Model/PRView.swift; keep the two in step.
 */

export type PrNavMode = 'single' | 'pills' | 'switcher';

/** Adaptive PR workspace navigation: 1 item = no tab chrome; 2–4 = rich 2-line title pills; 5+ = searchable grouped switcher. */
export function navModeFor(count: number): PrNavMode {
  if (count <= 1) return 'single';
  if (count <= 4) return 'pills';
  return 'switcher';
}

export interface PrNavGroup {
  key: 'attention' | 'running' | 'ready' | 'merged';
  label: string;
  prs: PullRequest[];
}

/** Filters pull requests by title, repo, #number or branch, and groups them by status for the switcher popover. */
export function groupPrsForNav(prs: PullRequest[], query = ''): PrNavGroup[] {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? prs.filter((r) => `${r.title || ''} ${r.folderName} #${r.number || ''} ${r.branch || ''}`.toLowerCase().includes(q))
    : prs;
  const attention: PullRequest[] = [];
  const running: PullRequest[] = [];
  const ready: PullRequest[] = [];
  const merged: PullRequest[] = [];
  for (const r of filtered) {
    const s = prStage(r);
    if (s === 'fail' || s === 'conflicts') attention.push(r);
    else if (s === 'run' || s === 'blocked' || s === 'draft' || s === 'untracked') running.push(r);
    else if (s === 'ready') ready.push(r);
    else if (s === 'merged') merged.push(r);
  }
  const out: PrNavGroup[] = [
    { key: 'attention', label: 'Needs attention', prs: attention },
    { key: 'running', label: 'Running & waiting', prs: running },
    { key: 'ready', label: 'Ready to merge', prs: ready },
    { key: 'merged', label: 'Merged', prs: merged },
  ];
  return out.filter((g) => g.prs.length > 0);
}

/** Plain label for a pull request's auto-merge state. */
export function autoMergeLabel(am: PrAutoMerge): string {
  if (am.paused) return `Auto-merge paused: ${am.paused}`;
  return am.mode === 'host' ? `Auto-merge on (${am.method} · GitHub)` : `Auto-merge on (${am.method} · while this computer is awake)`;
}

/** The autofix chip on a pull request: its words, its colour, and the longer reason for its tooltip. */
export function autofixLabel(af: PrAutofix): { text: string; tone: 'wait' | 'quiet' | 'fail'; tip?: string } {
  const of = `try ${af.tries} of ${AUTOFIX_TRIES}`;
  if (af.state === 'fixing') return { text: `Autofix · ${of}`, tone: 'wait', tip: af.failed?.length ? 'Fixing ' + af.failed.join(', ') : undefined };
  if (af.state === 'pushed') return { text: `Autofix pushed a fix · ${of}`, tone: 'quiet' };
  return { text: af.tries >= AUTOFIX_TRIES && /after \d+ tries/.test(af.why || '') ? `Autofix stopped after ${af.tries} tries` : 'Autofix stopped', tone: 'fail', tip: af.why };
}

export interface ParsedLine {
  kind: 'hunk' | 'add' | 'del' | 'ctx' | 'meta';
  oldNo?: number;
  newNo?: number;
  text: string;
}

export function parseUnifiedDiff(raw: string): ParsedLine[] {
  const out: ParsedLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  // git's header lines (diff, index, ---, +++) come before the first hunk; inside one, "--- x" is a removed "-- x".
  let inHunk = false;
  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ')) inHunk = false;
    const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (!m && !inHunk) continue;
    if (m) {
      inHunk = true;
      oldNo = Number(m[1]);
      newNo = Number(m[2]);
      out.push({ kind: 'hunk', text: line });
    } else if (line.startsWith('+')) out.push({ kind: 'add', newNo: newNo++, text: line.slice(1) });
    else if (line.startsWith('-')) out.push({ kind: 'del', oldNo: oldNo++, text: line.slice(1) });
    else if (line.startsWith(' ')) out.push({ kind: 'ctx', oldNo: oldNo++, newNo: newNo++, text: line.slice(1) });
    else if (line.startsWith('\\')) out.push({ kind: 'meta', text: line });
  }
  return out;
}

/** Whether a diff row gets the faint zebra band: unchanged lines at an odd position in the parsed list. The phone's
 *  PRView.zebra uses the same rule, so both stripe the same lines. */
export function zebraRow(l: ParsedLine, i: number): boolean {
  return l.kind === 'ctx' && i % 2 === 1;
}

/** The review comments that belong under a diff line: on the new side by its new number, on the old side by its old one. */
export function commentsAt(l: ParsedLine, comments: PrComment[]): PrComment[] {
  if (l.kind === 'hunk' || l.kind === 'meta') return [];
  return comments.filter((c) => c.line !== undefined && (c.side === 'old' ? l.kind === 'del' && l.oldNo === c.line : l.kind !== 'del' && l.newNo === c.line));
}

export function took(c: Pick<PrCheck, 'startedAt' | 'finishedAt'>, now = Date.now()): string {
  if (!c.startedAt) return '';
  const s = Math.max(0, Math.round(((c.finishedAt || now) - c.startedAt) / 1000));
  const t = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return c.finishedAt ? t : t + '…';
}

/** "1 failed · 1 running · 2 passed", leaving out what's zero. */
export function checkCounts(checks: PrCheck[]): string {
  const n = (s: PrCheck['state'][]) => checks.filter((c) => s.includes(c.state)).length;
  const parts = [
    [n(['fail']), 'failed'],
    [n(['running', 'queued']), 'running'],
    [n(['pass']), 'passed'],
    [n(['skipped', 'neutral']), 'skipped'],
  ] as const;
  return parts.filter(([k]) => k > 0).map(([k, w]) => `${k} ${w}`).join(' · ') || 'No checks';
}

/** Each reviewer's latest say: approved or asked for changes win over later plain comments. */
export function reviewVerdict(reviews: PrReview[]): { tone: 'ready' | 'fail' | 'wait' | 'quiet'; text: string } {
  const last = new Map<string, PrReview>();
  for (const r of [...reviews].sort((a, b) => a.at - b.at)) if (r.state !== 'commented' || !last.has(r.user)) last.set(r.user, r);
  const said = [...last.values()];
  const changes = said.filter((r) => r.state === 'changes');
  const ok = said.filter((r) => r.state === 'approved');
  if (changes.length) return { tone: 'fail', text: `${changes.map((r) => r.user).join(', ')} asked for changes` };
  if (ok.length) return { tone: 'ready', text: `Approved by ${ok.map((r) => r.user).join(', ')}` };
  if (said.length) return { tone: 'wait', text: 'Comments, no approval yet' };
  return { tone: 'quiet', text: 'No reviews yet' };
}

/** Files grouped by their folder, folders in path order. */
export function fileTree(files: ChangeFile[]): { dir: string; files: ChangeFile[] }[] {
  const by = new Map<string, ChangeFile[]>();
  for (const f of files) {
    const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    by.set(dir, [...(by.get(dir) || []), f]);
  }
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([dir, list]) => ({ dir, files: list }));
}
