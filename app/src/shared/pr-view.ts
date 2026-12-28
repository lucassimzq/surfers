import type { ChangeFile, PrAutofix, PrAutoMerge, PrCheck, PrComment, PrReview, PullRequest } from './types.js';
import { prStage } from './pr-status.js';
import { AUTOFIX_TRIES } from './types.js';

/*
 * The PR workspace's words and shapes, kept free of React so the Mac (pr-workspace.tsx) and tests share them.
 * The iPhone mirrors them in Sources/Model/PRView.swift; keep the two in step.
 */

export interface PrNavGroup {
  key: 'attention' | 'running' | 'ready' | 'merged';
  label: string;
  prs: PullRequest[];
}

/** Filters pull requests by title, repo, #number or branch, and groups them by status, for the lists behind the tabs. */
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
    { key: 'running', label: 'Running and waiting', prs: running },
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

/** Files a tool writes (lock files, minified bundles, snapshots): long, and rarely read, so they load when opened. */
export function generatedFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  return /^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|cargo\.lock|gemfile\.lock|podfile\.lock|poetry\.lock|uv\.lock|composer\.lock|packages\.lock\.json|package\.resolved|go\.sum|flake\.lock)$/.test(name) || /\.(min\.(js|mjs|cjs|css)|map|snap)$/.test(name);
}

/** Files grouped by their folder, folders in path order. */
export function fileTree<T extends ChangeFile>(files: T[]): { dir: string; files: T[] }[] {
  const by = new Map<string, T[]>();
  for (const f of files) {
    const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    by.set(dir, [...(by.get(dir) || []), f]);
  }
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([dir, list]) => ({ dir, files: list }));
}

/** A folder's path cut in the middle when it's long: "app/…/third-party". Its first and last folders say the most. */
export function shortDir(dir: string, max = 30): string {
  const parts = dir.split('/');
  return dir.length <= max || parts.length < 3 ? dir : `${parts[0]}/…/${parts[parts.length - 1]}`;
}

/** A file's name in two parts, so a long one is cut in the middle and keeps its ending ("….integration.test.ts"). */
export function splitName(path: string): [string, string] {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return name.length > 20 ? [name.slice(0, -9), name.slice(-9)] : [name, ''];
}

/** How many unchanged lines each hunk's heading stands for (0 at a file's start), by its place in the lines. */
export function hiddenBefore(lines: ParsedLine[]): Map<number, number> {
  const out = new Map<number, number>();
  let next = 1;
  lines.forEach((l, i) => {
    if (l.kind === 'hunk') {
      const m = l.text.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (!m) return;
      // A side with no lines is written as the line before it: "+0,0", "+12,0".
      const at = Number(m[3]) + (m[4] === '0' ? 1 : 0);
      out.set(i, Math.max(0, at - next));
      next = at;
    } else if (l.newNo) next = l.newNo + 1;
  });
  return out;
}

/** Lines drawn together: from, up to and not including to. */
export interface Piece {
  from: number;
  to: number;
}

/** Lines first to last, in blocks, cut after every line that has something under it. */
export function pieces(count: number, after: Set<number>, block = 80): Piece[] {
  const out: Piece[] = [];
  let from = 0;
  for (let i = 0; i < count; i++) {
    if (after.has(i) || i - from + 1 >= block || i === count - 1) (out.push({ from, to: i + 1 }), (from = i + 1));
  }
  return out;
}

/** The line a comment belongs under, by line; those whose line isn't in the diff any more are left over. */
export function placeComments(lines: ParsedLine[], comments: PrComment[]): { at: Map<number, PrComment[]>; lost: PrComment[] } {
  const at = new Map<number, PrComment[]>();
  const placed = new Set<string>();
  if (comments.length)
    lines.forEach((l, i) => {
      const here = commentsAt(l, comments).filter((c) => !placed.has(c.id));
      if (here.length) at.set(i, here);
      here.forEach((c) => placed.add(c.id));
    });
  return { at, lost: comments.filter((c) => !placed.has(c.id)) };
}

/** Where a line went after the file changed: the same line, else the nearest one with the same words, or -1 once it's gone. */
export function sameLine(lines: ParsedLine[], was: ParsedLine): number {
  const at = was.newNo ?? was.oldNo ?? 0;
  let best = -1;
  let far = Infinity;
  lines.forEach((l, i) => {
    if (l.text !== was.text || (l.kind === 'del') !== (was.kind === 'del') || l.kind === 'hunk' || l.kind === 'meta') return;
    const d = Math.abs((l.newNo ?? l.oldNo ?? 0) - at);
    if (d < far) (best = i), (far = d);
  });
  return best;
}

/** The line a place stands for: the same number, or the next one still there after the file changed. */
export function lineAt(lines: ParsedLine[], place: { no: number; old?: boolean }): number {
  let best = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const no = place.old ? (l.kind === 'del' ? l.oldNo : undefined) : l.newNo;
    if (no === undefined) continue;
    if (no === place.no) return i;
    if (no > place.no && best < 0) best = i;
  }
  return best;
}
