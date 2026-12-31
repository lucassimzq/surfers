// Next steps: what the work's pull requests need, worked out from their real state, and one idea of the agent's.
// Also where a task's Next card sits, worked out from the task and its chat alone, so the Mac and the iPhone show the
// same (docs/phone-api.md, "Done, reopening, Fixed and left, Next").

import type { Message, NextStep, PullRequest, Task } from './types.js';
import { prStage } from './pr-status.js';

export interface NextCardPlace {
  /** The agent reply the card goes under. Empty: at the end of the chat (the task finished without a reply). */
  replyId: string;
}

/** The task takes a next step now: it isn't working or asking you something. */
export const takesSteps = (t: Pick<Task, 'busy' | 'status' | 'question'>): boolean =>
  !t.busy && !t.question && (t.status === 'ready' || t.status === 'done' || t.status === 'needs');

/**
 * The card goes under the task's last agent reply, and only while it can be tapped: once you write, or the task
 * works again, it is gone (the app drops the steps then, and works out new ones when the turn ends).
 * Progress notes don't count as replies: they fold away.
 */
export function nextCardPlace(t: Task, msgs: Pick<Message, 'id' | 'role' | 'text' | 'at' | 'progress' | 'react'>[]): NextCardPlace | null {
  if (!t.nextSteps?.length || !takesSteps(t)) return null;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === 'assistant' && !m.progress && !m.react && m.text.trim()) return { replyId: m.id };
  }
  return { replyId: '' };
}

/** What a step's words ask for: shipping the work is the app's own step, so an agent's idea never is one. */
export function stepAction(label: string): 'merge' | 'open_pr' | '' {
  if (/^(auto-?)?merge\b|^squash\b/i.test(label)) return 'merge';
  if (/\b(open|make|create|raise)\b.*\b(pull request|pr)\b/i.test(label)) return 'open_pr';
  return '';
}

/**
 * A step that mends a pull request ("Fix the conflicts on PR #7"). The app offers those itself while they are true, so
 * in a task one is never the agent's idea: kept as one, it would stand beside the app's own, or outlive the problem.
 */
export function mendsPr(label: string): boolean {
  const m = /^(?:fix|resolve|solve|sort out|repair)\b.*?\b(?:conflicts?|(?:failed|failing|broken|red) (?:[\w-]+ )?checks?|ci)\b(.*)$/i.exec(label.trim());
  return !!m && (!m[1].replace(/[.!\s]/g, '') || /#\d|\bprs?\b|\bpull requests?\b|\b(?:main|master|branch|github|bitbucket)\b/i.test(label));
}

/** The steps with each one once, the first of its words. */
export function uniqueSteps<T extends Pick<NextStep, 'label'>>(steps: T[]): T[] {
  const seen = new Set<string>();
  return steps.filter((s) => !seen.has(sameStep(s.label)) && seen.add(sameStep(s.label)));
}

/** What the app knows about a task's work that isn't in main yet. */
export interface ShipState {
  /** Its pull requests that are open, or pushed and not opened yet. */
  prs: PullRequest[];
  /** Repos with changes no pull request carries: whether a pull request can go there, and the branch it came from. */
  repos: { hosted: boolean; base?: string }[];
  /** The brief or the owner said no pull request. */
  noPr: boolean;
  /** Autofix is on this one, or about to be. */
  autofixing: (pr: PullRequest) => boolean;
}

const named = (prs: PullRequest[]) => (prs.length === 1 ? 'PR #' + prs[0].number : 'PRs ' + prs.map((r) => '#' + r.number).join(prs.length === 2 ? ' and ' : ', '));

/**
 * The true steps for the work, from its real state: one, or two when its pull requests need different fixes (one failed,
 * another clashes). None when there is nothing for you to do about it.
 */
export function shipSteps({ prs, repos, noPr, autofixing }: ShipState): NextStep[] {
  const unopened = repos.some((r) => r.hosted) || prs.some((r) => r.state === 'untracked');
  if (unopened && !noPr) return [{ label: 'Open a pull request', line: 'Pushes the branch and opens one for review.' }];
  // Drafts wait on purpose, and an armed one merges by itself.
  const open = prs.filter((r) => r.state === 'open' && r.number && !r.draft && !(r.autoMerge && !r.autoMerge.paused));
  if (open.length) {
    const at = (stage: string) => open.filter((r) => prStage(r) === stage);
    const failed = at('fail');
    const stuck = failed.filter((r) => !autofixing(r));
    // Autofix has them all: the task is about to work, so nothing is offered.
    if (failed.length && !stuck.length) return [];
    const clash = at('conflicts');
    const fixes: NextStep[] = [];
    if (stuck.length) fixes.push({ label: 'Fix the failed checks on ' + named(stuck), line: 'Finds out why and pushes a fix.' });
    if (clash.length) fixes.push({ label: 'Fix the conflicts on ' + named(clash), line: 'Brings in the latest changes and sorts out the clashes.' });
    if (fixes.length) return fixes;
    // A review by someone else is missing: nothing for the task to do.
    if (at('blocked').length) return [];
    const it = open.length === 1 ? 'it' : 'them';
    const line = `Merges ${it} on ${open.every((r) => r.host === 'bitbucket') ? 'Bitbucket' : 'GitHub'}.`;
    if (at('run').length) return [{ label: `Merge ${named(open)} when checks pass`, line: `Merges ${it} once the checks are green.` }];
    return [{ label: 'Merge ' + named(open), line }];
  }
  const local = !prs.length && repos.length > 0 && !repos.some((r) => r.hosted);
  return local ? [{ label: 'Merge into ' + (repos[0].base || 'main'), line: "Merges it into your folder's branch." }] : [];
}

/**
 * The key a tapped offer is sent with, the same on every device, so the server takes it once: what was tapped, on what,
 * and the point in the chat it was offered at (your newest message there, or the reply that offers it). Once you have
 * written again, the same words are a new offer. The phone's TapKey is the same table: keep them in step.
 */
export const tapKey = {
  /** A task's next step. last: the id of your newest message in the chat it shows in. */
  step: (taskId: string, last: string | undefined, label: string) => `next:${taskId}:${last || ''}:${label}`,
  /** A suggestion under one reply of a crew chat. */
  idea: (replyId: string, label: string) => `next:${replyId}:${label}`,
  /** A reply's choice card takes one answer, whichever option. */
  pick: (replyId: string) => `pick:${replyId}`,
  /** Something asked about a pull request: 'merge', 'fix', 'conflicts'… */
  pr: (prId: string, what: string, last: string | undefined) => `pr:${prId}:${what}:${last || ''}`,
  /** Continue on a cut-off note. */
  resume: (noteId: string) => `continue:${noteId}`,
};

export const sameStep = (label: string): string => label.replace(/\s+/g, ' ').trim().toLowerCase();

/** Steps that aren't ideas: options of a question ("A · List"), and closing the task, which the app offers itself. */
const NOT_IDEAS = /^[A-E]\s*·|^mark (?:it|this|as)\b|^(?:close|resolve) (?:it|this|(?:the|this) task)$/i;

/** The first of the agent's suggestions worth showing: something new it can do, that isn't about shipping the work. */
export function pickIdea(raw: unknown, skip: (label: string) => boolean = () => false): NextStep | undefined {
  for (const s of Array.isArray(raw) ? raw.slice(0, 3) : []) {
    const label = String(s?.label || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!label || s.action === 'merge' || s.action === 'open_pr' || stepAction(label) || NOT_IDEAS.test(label) || skip(label)) continue;
    const line = String(s.line || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    return { label, ...(line ? { line } : {}) };
  }
  return undefined;
}

/** A reply without its `> [!NEXT]` block, and the steps that were in it. The app checks them; chats never draw the block. */
export function cutNext(text: string): { text: string; steps: NextStep[] } {
  if (!/\[!NEXT\]/i.test(text)) return { text, steps: [] };
  const out: string[] = [];
  const steps: NextStep[] = [];
  let inside = false;
  let fence = false;
  for (const raw of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) fence = !fence;
    if (!fence && /^[ \t]*>[ \t]*\[!NEXT\]/i.test(raw)) {
      inside = true;
      continue;
    }
    if (inside && /^[ \t]*>/.test(raw)) {
      const item = /^[ \t]*>[ \t]*(?:[-*+•]|\d+[.)])[ \t]+(.+)$/.exec(raw);
      if (item) steps.push({ label: item[1].replace(/[*`]/g, '').trim() });
      continue;
    }
    inside = false;
    out.push(raw);
  }
  return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), steps };
}

/** "3 of 4" for a task's Fixed and left list, or '' when it has none. */
export function checklistCount(t: Pick<Task, 'checklist'>): string {
  const list = t.checklist || [];
  return list.length ? `${list.filter((x) => x.done).length} of ${list.length}` : '';
}

/*
 * A next step's icon, from its words, so Merge or Take screenshots stand out at a glance. The label always stays
 * (it is what gets sent); steps that match nothing get no icon rather than a wrong one. The phone's NextIcon.of is
 * the same table: keep them in step.
 */
const NEXT_ICONS: [RegExp, string][] = [
  [/^merge\b/i, 'git-merge'],
  [/^(fix|repair)\b/i, 'wrench'],
  [/\b(pull request|pr)\b/i, 'git-pull-request'],
  [/\bscreenshots?\b/i, 'camera'],
  [/\btests?\b/i, 'flask-conical'],
  [/^(search|find|look up|research)\b/i, 'search'],
];

export function nextIcon(label: string): string | undefined {
  return NEXT_ICONS.find(([re]) => re.test(label))?.[1];
}
