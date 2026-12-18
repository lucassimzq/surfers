import fs from 'node:fs';
import path from 'node:path';
import type { ChecklistItem, CommitPerson, Message, PrCheck, PullRequest, ReviewFile, Task, Worktree } from '../shared/types.js';
import { AUTOFIX_TRIES, EFFORTS } from '../shared/types.js';
import type { AttachedFile } from './attachments.js';
import { changedFiles as changedSince, commitAll, copyFolders, forkPoint, git, ownsGit, workingChanges } from './git.js';
import { RM_TREE, realPath } from './platform.js';

/**
 * Transient provider / network errors that are safe to retry automatically with exponential backoff
 * (5xx, 529 overloaded, connection drops). Never retries auth errors, plan limits, model refusals, or manual stops.
 */
export function isTransientError(error: string): boolean {
  if (!error || /^stopped$/i.test(error.trim())) return false;
  if (/\b(401|403|404|invalid api key|unauthorized|authentication|not logged in|not signed in)\b/i.test(error)) return false;
  return /\b(500|502|503|504|529)\b|overloaded|service unavailable|bad gateway|internal server error|temporarily unavailable|econnreset|etimedout|econnrefused|enotfound|socket hang up|fetch failed|network error|connection reset|stream ended|unexpected eof/i.test(error);
}

/**
 * Reads an agent's error as "out of plan usage", and when it ends if it says. The wording each agent uses is
 * matched loosely: Claude Code has said "usage limit reached|<epoch seconds>" and "limit reached ∙ resets 3pm";
 * Codex "You've hit your usage limit … try again in 2 hours"; Gemini "429 RESOURCE_EXHAUSTED" or "quota".
 */
export function planLimit(error: string, now = Date.now()): { resetAt?: number } | null {
  if (!/usage limit|plan limit|rate limit|limit reached|hit your (usage )?limit|quota|resource_exhausted|too many requests|\b429\b|out of (credits|usage)/i.test(error)) return null;
  const epoch = error.match(/\|(\d{10})\b/);
  if (epoch) return { resetAt: Number(epoch[1]) * 1000 };
  const iso = error.match(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))\b/);
  if (iso) {
    const ms = Date.parse(iso[1]);
    if (Number.isFinite(ms) && ms > now) return { resetAt: ms };
  }
  const sec = error.match(/\b(?:retry[- ]after[:\s]+|in\s+)(\d+)\s*s(?:ec(?:ond)?s?)?\b/i);
  if (sec) return { resetAt: now + Number(sec[1]) * 1000 };
  const inN = [...error.matchAll(/\bin\s+(?:(\d+)\s*days?)?\s*(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?/gi)].find((x) => x[1] || x[2] || x[3]);
  if (inN && (inN[1] || inN[2] || inN[3])) return { resetAt: now + ((Number(inN[1] || 0) * 24 + Number(inN[2] || 0)) * 60 + Number(inN[3] || 0)) * 60_000 };
  // Clock time like "resets 3pm", "resets at 4:10 PM", "until 10:26 pm".
  const clock = error.match(/\b(?:resets?(?:\s+at)?|until|at)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (clock) {
    let h = Number(clock[1]) % 12;
    const min = Number(clock[2] || 0);
    if (clock[3].toLowerCase() === 'pm') h += 12;
    const d = new Date(now);
    d.setHours(h, min, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return { resetAt: d.getTime() };
  }
  return {};
}

/**
 * Reads an agent's error as "this model can't be used": Claude Code's "model … not found" or "may not exist or you
 * may not have access", Codex's "model is not supported when using Codex with a ChatGPT account", and the like.
 * Matched loosely; a miss only means the turn's error shows as it is.
 */
export function modelRefused(error: string): boolean {
  if (planLimit(error)) return false;
  return /\bmodel\b[^\n]{0,160}?\b(not supported|isn't supported|is not available|isn't available|not available|does not exist|doesn't exist|may not exist|not found|no access|not have access|not allowed|unsupported|invalid)\b/i.test(error)
    || /\b(unsupported|unknown|invalid) model\b/i.test(error);
}

/** The first sentence of a reply as plain text, for a card: no code blocks, backticks, bold or list marks. */
export function plainSummary(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*|__|~~/g, '')
    .replace(/^\s*(#+|[-*+]|\d+\.)\s+/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const first = plain.split(/(?<=[.!?])\s/)[0] || plain;
  return first.length > 200 ? first.slice(0, 199).trimEnd() + '…' : first;
}

/** Files a task wrote in its own folder, skipping your repos (its worktrees) and hidden files. Newest first, at most 20. */
export function writtenFiles(t: Task): { path: string; size: number }[] {
  const repos = new Set(t.worktrees.map((w) => path.resolve(w.path)));
  const out: { path: string; size: number; at: number }[] = [];
  const walk = (dir: string, depth: number) => {
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of names) {
      if (d.name.startsWith('.') || d.name === 'node_modules') continue;
      const abs = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (!repos.has(path.resolve(abs)) && depth < 3) walk(abs, depth + 1);
      } else if (d.isFile() && out.length < 200) {
        try {
          const st = fs.statSync(abs);
          // Always with forward slashes, as the window and the iPhone split them (Windows reads them back fine).
          out.push({ path: path.relative(t.dir, abs).split(path.sep).join('/'), size: st.size, at: st.mtimeMs });
        } catch {}
      }
    }
  };
  walk(t.dir, 0);
  return out.sort((a, b) => b.at - a.at).slice(0, 20).map(({ path, size }) => ({ path, size }));
}

export function inside(dir: string, file: string): boolean {
  if (!file) return false;
  const abs = path.resolve(dir, file);
  let real = abs;
  // Resolve symlinks on the nearest existing parent, so a link cannot point outside.
  let cur = abs;
  while (!fs.existsSync(cur) && path.dirname(cur) !== cur) cur = path.dirname(cur);
  try {
    real = path.join(realPath(cur), path.relative(cur, abs));
  } catch {}
  const root = fs.existsSync(dir) ? realPath(dir) : dir;
  return real === root || real.startsWith(root + path.sep);
}

const SKIP_SEARCH_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.nuxt', 'target', '.turbo', '.cache', 'vendor', '__pycache__', '.venv', '.surfers', '.ao']);

/** Bounded search inside allowed roots for a relative path or bare filename (e.g. `002_member_presets.sql`). */
export function findFileInRoots(roots: string[], normRel: string): { file: string; displayPath: string; size: number } | null {
  const want = normRel.replace(/^\/+/, '');
  const wantSlash = '/' + want;
  let visited = 0;
  const MAX_VISITED = 4000;
  const MAX_DEPTH = 7;

  for (const root of roots) {
    const queue: { dir: string; prefix: string; depth: number }[] = [{ dir: root, prefix: '', depth: 0 }];
    while (queue.length && visited < MAX_VISITED) {
      const cur = queue.shift()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(cur.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (++visited > MAX_VISITED) break;
        if (e.isSymbolicLink()) continue;
        const rel = cur.prefix ? `${cur.prefix}/${e.name}` : e.name;
        const full = path.join(cur.dir, e.name);
        if (e.isDirectory()) {
          if (cur.depth < MAX_DEPTH && !SKIP_SEARCH_DIRS.has(e.name)) {
            queue.push({ dir: full, prefix: rel, depth: cur.depth + 1 });
          }
          continue;
        }
        if (e.isFile() && (rel === want || rel.endsWith(wantSlash))) {
          if (!inside(root, full)) continue;
          try {
            const st = fs.statSync(full);
            if (st.isFile()) return { file: full, displayPath: rel, size: st.size };
          } catch {}
        }
      }
    }
  }
  return null;
}

export function effortLabel(id: string) {
  return EFFORTS.find((e) => e.id === id)?.label || id;
}

/** Image making is hidden for now: on only when SURFERS_IMAGES=1 (its tests and e2e set it). */
export const imagesOn = () => process.env.SURFERS_IMAGES === '1';

/** Deletes a task's branch once it is fully in the base branch, so nothing is lost. Never the branch your folder is on. */
export async function deleteMergedBranchIn(repo: string, branch: string, base: string) {
  if (!branch || branch === base) return;
  const merged = await git(repo, ['merge-base', '--is-ancestor', 'refs/heads/' + branch, 'refs/heads/' + base]).then(() => true, () => false);
  if (!merged) return;
  const cur = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
  if (cur === branch) return;
  await git(repo, ['branch', '-D', branch]).catch(() => undefined);
}

/** A path with links resolved (an old data-folder path goes through the link the move left), or as is. */
export function realOr(p: string): string {
  try {
    return realPath(p);
  } catch {
    return p;
  }
}

/** Where a task's copy of a repo lives: <repo>/.surfers/worktrees/<branch with / as ->, plus -2… if taken. */
export function copyPath(repo: string, branch: string): string {
  const base = path.join(copyFolders(repo)[0], branch.replace(/\//g, '-'));
  let dest = base;
  for (let i = 2; fs.existsSync(dest); i++) dest = base + '-' + i;
  return dest;
}

export function duration(seconds: number): string {
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's';
}

export function day() {
  return new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export function prLines(list: PullRequest[]): string {
  return list.map((r) => `${r.folderName} ${r.number ? '#' + r.number : ''} · ${r.title} · ${r.state} · checks ${r.checks}${r.mergeable ? ' · mergeable ' + r.mergeable : ''} · ${r.url}`).join('\n') || 'No pull requests yet.';
}

/** What an autofix turn tells the task's agent: the failing checks, their logs, and how to fix and push. */
export function autofixPrompt(pr: PullRequest, failing: PrCheck[], logs: string[], attempt: number): string {
  const label = pr.folderName + (pr.number ? ' #' + pr.number : '');
  const checks = failing.length
    ? failing
        .map((c, i) => {
          const log = (logs[i] || '').trim();
          const head = `- ${c.name}${c.summary ? ': ' + c.summary : ''}${c.url ? ` (${c.url})` : ''}`;
          return log ? `${head}\n  Log around the first error:\n\`\`\`\n${log.length > 6000 ? log.slice(-6000) : log}\n\`\`\`` : head;
        })
        .join('\n')
    : '- The host did not say which check failed. Open the pull request to see.';
  return [
    `[Autofix · try ${attempt} of ${AUTOFIX_TRIES}] CI failed on your pull request ${label}${pr.url ? ` (${pr.url})` : ''}, branch ${pr.branch || '?'}, commit ${(pr.headSha || '').slice(0, 7)}.`,
    '',
    'Failing checks:',
    checks,
    '',
    `Find what makes these checks fail and fix it in your copy of ${pr.folderName}. Run the failing check locally when you can. Then call open_pr to push the fix to the same pull request, and call finish with one plain sentence on what you fixed.`,
    "If the failure isn't caused by the code (a flaky test, a CI outage, a missing secret or permission), change nothing: say why in one plain line and call finish. Never skip, disable or loosen tests or checks just to make them pass.",
  ].join('\n');
}

export function prNews(pr: PullRequest, state: PullRequest['state'], checks: PullRequest['checks']): string {
  const n = pr.folderName + (pr.number ? ' #' + pr.number : '');
  if (state === 'merged' && pr.state !== 'merged') return n + ' was merged.';
  if (state === 'closed' && pr.state !== 'closed') return n + ' was closed without merging.';
  if (checks === 'fail' && pr.checks !== 'fail') return n + ': a check is failing.';
  if (checks === 'pass' && pr.checks !== 'pass') return n + ': checks pass.';
  return '';
}

/** A group message that is only files: what it reads as in the thread. */
export function filesLine(files: AttachedFile[]): string {
  return files.length === 1 ? `Sent ${files[0].name}` : `Sent ${files.length} files`;
}

/** Tells the group's coordinator which files came with your message; the bots get the files themselves. */
export const FILES_NOTE_RE = /\n\n\[Files attached: [^\]]*\]$/;
export function filesNote(files: AttachedFile[]): string {
  return files.length ? `\n\n[Files attached: ${files.map((f) => f.name).join(', ')}]` : '';
}

export function attachedTo(files: AttachedFile[]): Pick<Message, 'attachments'> {
  return files.length ? { attachments: files.map(({ id, name, size, mime }) => ({ id, name, size, mime })) } : {};
}

/** True when every changed file is new: none of them was there when the task started, so nothing of yours was edited or deleted. */
export async function onlyAdded(changed: { w: Worktree; files: ReviewFile[] }[]): Promise<boolean> {
  for (const { w, files } of changed) {
    const root = w.removed ? w.folderPath : w.path;
    const base = w.inPlace ? w.baseCommit : await forkPoint(w.path, w.baseBranch, w.baseCommit);
    for (const f of files) {
      const there = await git(root, ['cat-file', '-e', base + ':' + f.path]).then(() => true, () => false);
      if (there) return false;
    }
  }
  return true;
}

/** Copies the files a task added to your repos into its own folder, by name, so the report lists them and they outlive its copy. */
export function copyOutputs(t: Task, changed: { w: Worktree; files: ReviewFile[] }[]): number {
  const used = new Set<string>();
  let n = 0;
  for (const { w, files } of changed) {
    for (const f of files) {
      const src = path.join(w.path, f.path);
      const ext = path.extname(f.path);
      const stem = path.basename(f.path, ext);
      let name = stem + ext;
      // Skip names taken in this round and the links to repo copies; a copy from an earlier finish is replaced.
      for (let i = 2; used.has(name) || isLink(path.join(t.dir, name)); i++) name = `${stem}-${i}${ext}`;
      used.add(name);
      try {
        fs.copyFileSync(src, path.join(t.dir, name));
        n++;
      } catch {}
    }
  }
  return n;
}

export function isLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * True when the brief or the owner said not to open a pull request ("No PR", "don't open a pull request", "a PR
 * isn't needed"). The latest text that mentions one decides, so a later "now open a PR" wins.
 */
export function noPrWanted(texts: (string | undefined)[]): boolean {
  const pr = String.raw`(?:prs?|pull[ -]requests?)`;
  const mentions = new RegExp(String.raw`\b${pr}\b`, 'i');
  const verb = String.raw`(?:(?:need|want|have)\s+to\s+)?(?:(?:open|create|make|raise|file|submit|send|need)(?:ing)?\s+)?(?:an?\s+|any\s+|the\s+)?`;
  const no = new RegExp(
    String.raw`\b(?:no|don[’']?t|do not|never|without|skip)\s+${verb}${pr}\b|\bno need (?:for|to open) (?:an?\s+)?${pr}\b|\b${pr}\s+(?:is\s+|are\s+)?(?:not needed|isn[’']?t needed|not required|unnecessary)`,
    'i',
  );
  for (let i = texts.length - 1; i >= 0; i--) {
    const text = texts[i] || '';
    if (mentions.test(text)) return no.test(text);
  }
  return false;
}

/** A task's changes: only what it did since it left its base branch. */
export async function changedFiles(w: Worktree): Promise<ReviewFile[]> {
  if (w.inPlace) return workingChanges(w.path, w.baseCommit);
  if (w.removed) {
    const branch = w.branch || '';
    return changedSince(w.folderPath, await forkPoint(w.folderPath, w.baseBranch, w.baseCommit, branch), branch);
  }
  return changedSince(w.path, await forkPoint(w.path, w.baseBranch, w.baseCommit));
}

/** The prIgnore keys that untracking a pull request adds: its number and its branch. */
export function prIgnoreKeys(pr: Pick<PullRequest, 'projectId' | 'folderName' | 'number' | 'branch'>): string[] {
  return [...(pr.number !== undefined ? [`${pr.projectId}:${pr.folderName}#${pr.number}`] : []), ...(pr.branch ? [`${pr.projectId}:${pr.folderName}@${pr.branch}`] : [])];
}

/** Clears what is left of an earlier copy at this path (a folder without its .git), so a new copy can go there. */
export function clearLeftover(dir: string) {
  if (!fs.existsSync(dir) || ownsGit(dir)) return;
  try {
    fs.rmSync(dir, RM_TREE);
  } catch {
    // Still held by a program: making the copy says so in its own words.
  }
}

/** Commits what a task left uncommitted in its copy. Never in your own folder, and not in a removed copy. */
export async function saveWork(w: Worktree, title: string, who: () => Promise<CommitPerson>): Promise<boolean> {
  if (w.inPlace || w.removed || w.merged) return false;
  // A folder left behind without its .git isn't the copy any more: a commit there would land in your own repo.
  if (!ownsGit(w.path)) return false;
  return commitAll(w.path, title, who).catch(() => false);
}

/** A Fixed and left list as sent by the agent: trimmed, no empty lines, at most 12 items of 160 characters. */
export function cleanChecklist(items: unknown): ChecklistItem[] {
  if (!Array.isArray(items)) return [];
  return items
    .map((x) => ({ text: String(x?.text || '').replace(/\s+/g, ' ').trim().slice(0, 160), done: x?.done === true }))
    .filter((x) => x.text)
    .slice(0, 12);
}

/** What a next step's label asks for, when the agent gave no action: merging, opening a pull request, or something else. */
export function stepAction(label: string): 'merge' | 'open_pr' | '' {
  if (/^(merge\b|squash\b)/i.test(label)) return 'merge';
  if (/\b(open|make|create|raise)\b.*\b(pull request|pr)\b/i.test(label)) return 'open_pr';
  return '';
}

/** The label names a pull request ("PR #1", "pull request #1", "#1") that is merged or closed already. */
export function namesGonePr(label: string, prs: Pick<PullRequest, 'number' | 'state'>[]): boolean {
  for (const m of label.matchAll(/(?:\bPRs?\s*|\bpull requests?\s*|^|\s)#(\d+)\b/gi)) {
    const n = Number(m[1]);
    if (prs.some((r) => r.number === n && (r.state === 'merged' || r.state === 'closed'))) return true;
  }
  return false;
}
