import type { Message, PullRequest, Task } from '../shared/types';
import { tapKey } from '../shared/next-steps';
import { api } from './api';
import { mergeAsk } from './job';
import { taskMessages } from './msg-index';
import { snapNow } from './snap-now';
import type { Tap } from './tap';

/** The id of your newest message in a chat, or none yet: where an offer's key says it was made (tapKey). */
export function lastOfYours(msgs: Message[]): string | undefined {
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') return msgs[i].id;
  return undefined;
}

/** A task's step you tapped is no longer among the ones it offers now, such as Merge once its pull request is merged. */
export function staleStep(taskId: string, label: string): boolean {
  const t = snapNow()?.tasks.find((x) => x.id === taskId);
  return !!t && !t.busy && !!t.nextSteps?.length && !t.nextSteps.some((s) => s.label === label);
}

/** Something asked of the crew member that has a pull request, in its task's chat. away: that chat isn't on screen. */
export function prTap(t: Pick<Task, 'id'>, prId: string, what: string, text: string, away?: string): Tap {
  const key = tapKey.pr(prId, what, lastOfYours(taskMessages(snapNow()?.messages || [], t.id)));
  return { chat: (away ? 'away:' : 'task:') + t.id, key, label: what, text, away, run: () => api('POST', `/api/tasks/${t.id}/messages`, { text, idempotencyKey: key }) };
}

export const mergeTap = (t: Task, pr: PullRequest, away?: string): Tap => ({ ...prTap(t, pr.id, 'merge', mergeAsk(pr), away), stale: () => snapNow()?.prs.find((x) => x.id === pr.id)?.state !== 'open' });

/** What you last asked about a pull request in this chat, while the crew is on it: 'merge', 'fix'… */
export function askedOf(msgs: Message[], prId: string): string | undefined {
  const key = msgs.find((m) => m.id === lastOfYours(msgs))?.idempotencyKey || '';
  return key.startsWith(`pr:${prId}:`) ? key.slice(`pr:${prId}:`.length).split(':')[0] : undefined;
}
