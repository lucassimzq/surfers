// Where a task's Next card sits and whether it still takes taps. Worked out from the task and its chat alone,
// so the Mac and the iPhone show the same (docs/phone-api.md, "Done, reopening, Fixed and left, Next").

import type { Message, NextStep, Task } from './types.js';

export interface NextCardPlace {
  /** The agent reply the card goes under. Empty: at the end of the chat (the task finished without a reply). */
  replyId: string;
  /** Takes taps: nothing came from the owner since the task finished, and it isn't working. */
  open: boolean;
  /** Once answered: the step whose label the owner sent, or -1. */
  picked: number;
}

// A step the crew member sent its task reads "From <its name>: …" (older ones "From the lead: …").
const norm = (s: string) => s.replace(/^From [^:\n]{1,60}:\s*/i, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The card belongs to the task's last finish (readyAt). It goes under the last agent reply before the owner's first
 * message after that finish (or the last reply, when there is none yet), and goes quiet once the owner writes.
 * Progress notes don't count as replies: they fold away.
 */
export function nextCardPlace(t: Task, msgs: Pick<Message, 'id' | 'role' | 'text' | 'at' | 'progress'>[]): NextCardPlace | null {
  if (!t.nextSteps?.length) return null;
  const since = t.readyAt ?? 0;
  const firstOwner = msgs.findIndex((m) => m.role === 'user' && m.at > since);
  const before = firstOwner < 0 ? msgs : msgs.slice(0, firstOwner);
  let replyId = '';
  for (let i = before.length - 1; i >= 0; i--) {
    if (before[i].role === 'assistant' && !before[i].progress && before[i].text.trim()) {
      replyId = before[i].id;
      break;
    }
  }
  const answer = firstOwner < 0 ? '' : norm(msgs[firstOwner].text);
  return {
    replyId,
    open: firstOwner < 0 && !t.busy && (t.status === 'ready' || t.status === 'done'),
    picked: answer ? t.nextSteps.findIndex((s: NextStep) => norm(s.label) === answer) : -1,
  };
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
  [/\b(pull request|pr)\b/i, 'git-pull-request'],
  [/\bscreenshots?\b/i, 'camera'],
  [/\btests?\b/i, 'flask-conical'],
  [/^(fix|repair)\b/i, 'wrench'],
  [/^(search|find|look up|research)\b/i, 'search'],
];

export function nextIcon(label: string): string | undefined {
  return NEXT_ICONS.find(([re]) => re.test(label))?.[1];
}
