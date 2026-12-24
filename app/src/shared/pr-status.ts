import type { PullRequest, Snapshot, Worktree } from './types.js';

/*
 * Where a pull request stands, for its dot and its words (PR rows, the PRs pills, PR links in replies).
 * First match wins: merged (purple), closed, not opened yet or draft (grey), a failed check (red), conflicts (red),
 * checks running (amber), waiting for review (amber), else ready to merge (green). Ready covers checks
 * passing or none, with GitHub saying clean, or nothing known yet (Bitbucket, or GitHub still working it out).
 */
/** Whether a task tracks a pull request: it opened it, or pushed to its branch (alsoTasks). */
export const prOfTask = (r: PullRequest, taskId: string) => r.taskId === taskId || !!r.alsoTasks?.includes(taskId);

export type PrStage ='untracked' | 'merged' | 'closed' | 'draft' | 'fail' | 'conflicts' | 'run' | 'blocked' | 'ready';

export function prStage(r: PullRequest): PrStage {
  if (r.state === 'untracked') return 'untracked';
  if (r.state === 'merged') return 'merged';
  if (r.state === 'closed') return 'closed';
  if (r.draft) return 'draft';
  if (r.checks === 'fail') return 'fail';
  if (r.mergeable === 'conflicts') return 'conflicts';
  if (r.checks === 'pending') return 'run';
  if (r.mergeable === 'blocked') return 'blocked';
  return 'ready';
}

const WORDS: Record<PrStage, string> = {
  // Pushed, but nobody opened a pull request for it yet: its link is the page that opens one.
  untracked: 'Not opened yet',
  merged: 'Merged',
  closed: 'Closed',
  draft: 'Draft',
  fail: 'Needs a fix',
  conflicts: 'Has conflicts',
  run: 'Checks running',
  blocked: 'Waiting for review',
  ready: 'Ready to merge',
};

export const prStatus = (r: PullRequest): string => WORDS[prStage(r)];

export type PrTone = 'ready' | 'wait' | 'fail' | 'merged' | 'quiet';

/**
 * The dot's and the words' class: ready (green, `add`), wait (amber, `wait`: checks running or waiting for review),
 * fail (red, `del`), merged (purple, `merge`, like GitHub), quiet (grey, `ink3`: closed, not opened yet, draft).
 * Amber is its own colour: yellow (`signal`) still only means "needs you".
 */
export function prTone(r: PullRequest): PrTone {
  const s = prStage(r);
  if (s === 'ready' || s === 'merged') return s;
  if (s === 'run' || s === 'blocked') return 'wait';
  if (s === 'fail' || s === 'conflicts') return 'fail';
  return 'quiet';
}

/**
 * The PRs pill's icon colour, from all the pull requests it counts. Grey ones (closed, not opened yet, draft) don't
 * count. Any red wins, then any amber; else green when every one is ready to merge, merged ones aside (they don't
 * block it), or purple when every one is merged. Undefined (a plain icon) when only grey ones are left.
 */
export function prPillTone(prs: PullRequest[]): Exclude<PrTone, 'quiet'> | undefined {
  // A failing one autofix is working on is amber, like checks running: it is being handled.
  const tones = prs.map((r) => (autofixing(r) && prTone(r) === 'fail' ? 'wait' : prTone(r))).filter((t) => t !== 'quiet');
  if (!tones.length) return undefined;
  if (tones.includes('fail')) return 'fail';
  if (tones.includes('wait')) return 'wait';
  return tones.includes('ready') ? 'ready' : 'merged';
}

/** Autofix is on a failing pull request right now: its crew member has the logs and is fixing it. */
export const autofixing = (r: PullRequest): boolean => r.state === 'open' && r.autofix?.state === 'fixing';

/**
 * What a PRs pill says after its count: "· N failing" in red, else "· N fixing" in amber (failing ones autofix is
 * working on), else "· N ready" in green, else nothing. Open PRs only.
 */
export function prPillNote(prs: PullRequest[]): { text: string; tone: 'fail' | 'wait' | 'ready' } | undefined {
  const live = prs.filter((r) => r.state === 'open');
  const failing = live.filter((r) => prStage(r) === 'fail');
  const fails = failing.filter((r) => !autofixing(r)).length;
  if (fails) return { text: `· ${fails} failing`, tone: 'fail' };
  if (failing.length) return { text: `· ${failing.length} fixing`, tone: 'wait' };
  const ready = live.filter((r) => prStage(r) === 'ready').length;
  if (ready) return { text: `· ${ready} ready`, tone: 'ready' };
  return undefined;
}

/**
 * The PRs pill in words. It counts the open ones, or all of them once none is open. One: its number and where it
 * stands ("PR #147", "Ready to merge"). Several: the count and what matters most ("3 PRs", "1 failing"). The iPhone's
 * PullRequest.pillSays says the same.
 */
export function prPillSays(prs: PullRequest[]): { main: string; note: string; tone: PrTone } {
  const live = prs.filter((r) => r.state === 'open' || r.state === 'untracked');
  const shown = live.length ? live : prs;
  const tone = prPillTone(shown) || 'quiet';
  if (shown.length === 1) return { main: shown[0].number ? 'PR #' + shown[0].number : 'PR', note: autofixing(shown[0]) ? 'Fixing' : prStatus(shown[0]), tone };
  const note = prPillNote(shown);
  return { main: shown.length + ' PRs', note: note ? note.text.replace(/^· /, '') : tone === 'merged' ? 'Merged' : '', tone: note?.tone || tone };
}

/**
 * The task copy (git worktree) a pull request's branch lives in, while it is still on this Mac: from the task that
 * opened it or one that pushed to it, same repo folder, preferring the copy on the PR's own branch.
 */
export function prCopy(snap: Snapshot, r: PullRequest): { taskId: string; copy: Worktree } | undefined {
  const found: { taskId: string; copy: Worktree }[] = [];
  for (const id of [r.taskId, ...(r.alsoTasks || [])]) {
    const t = snap.tasks.find((x) => x.id === id);
    for (const w of t?.worktrees || []) if (w.folderName === r.folderName && !w.merged && !w.removed) found.push({ taskId: id, copy: w });
  }
  return found.find((f) => r.branch && (f.copy.branch || snap.tasks.find((t) => t.id === f.taskId)?.branch) === r.branch) || found[0];
}

/**
 * A copy's folder path cut to one short line for the PR row: the home folder as ~, then …, then its last two folders,
 * like "~/…/worktrees/fix-login-button". Short paths stay whole.
 */
export function shortPath(p: string): string {
  // Windows paths (C:\Users\me\code) read the same way, with forward slashes.
  if (/^[A-Za-z]:\\/.test(p)) p = p.replace(/\\/g, '/').replace(/^[A-Za-z]:\/Users\/[^/]+(?=\/|$)/i, (m) => '/Users/' + m.split('/').pop());
  const home = /^\/(?:Users|home)\/[^/]+(?=\/|$)/.exec(p);
  const head = home ? '~' : '';
  const rest = (home ? p.slice(home[0].length) : p).split('/').filter(Boolean);
  if (rest.length <= 3) return head + '/' + rest.join('/');
  return head + '/…/' + rest.slice(-2).join('/');
}
