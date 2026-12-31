import type { Message, PullRequest } from './types.js';
import { AUTOFIX_TRIES } from './types.js';

/*
 * A pull request's one line in a task's chat (owner's pick, 2026-12-31). It used to be five kinds of line, up to 14 of
 * one in a task: now one line that says how it stands and changes as it goes. "#42 Opened", "#42 Merged".
 */

export interface PrWords {
  /** The start, drawn bolder: "#42", or "#42 needs you.". */
  head: string;
  /** What follows it. */
  rest: string;
  /** The whole reason, when `rest` only has its first sentence. */
  more?: string;
  /** It stopped and waits on you. */
  needs?: true;
  /** A problem goes at the end of the talk, where you see it, instead of changing a line further up. */
  problem?: true;
}

const LONGEST = 160;

/** The first sentence of a reason, cut short when it runs on. */
export function firstSentence(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  const end = /[.!?](?=\s+\S)/.exec(one);
  const s = end ? one.slice(0, end.index + 1) : one;
  if (s.length <= LONGEST) return s;
  const cut = s.slice(0, LONGEST);
  return cut.slice(0, cut.lastIndexOf(' ') > 80 ? cut.lastIndexOf(' ') : LONGEST).replace(/[\s,;:.]+$/, '') + '…';
}

/** "#42 needs you." and why, in one sentence. */
export function needsWords(name: string, why: string): PrWords {
  const rest = firstSentence(why);
  const all = why.trim();
  return { head: name + ' needs you.', rest, ...(rest !== all.replace(/\s+/g, ' ') ? { more: all } : {}), needs: true, problem: true };
}

/** How a pull request stands, in a few words. withRepo: the task works in several repos, so the number alone isn't enough. */
export function prSays(pr: PullRequest, withRepo = false): PrWords {
  const name = pr.number ? (withRepo ? pr.folderName + ' ' : '') + '#' + pr.number : pr.folderName;
  const say = (rest: string): PrWords => ({ head: name, rest });
  if (pr.state === 'merged') return say('Merged');
  if (pr.state === 'closed') return say('Closed without merging');
  if (pr.state === 'untracked') return say('Pushed, its pull request isn’t open yet');
  const af = pr.autofix;
  if (af?.state === 'stopped') return needsWords(name, af.why || 'A check is failing.');
  if (af?.state === 'fixing') return say(`Fixing a failed check, try ${af.tries} of ${AUTOFIX_TRIES}`);
  if (pr.autoMerge?.paused) return { ...say('Auto-merge paused. ' + pr.autoMerge.paused), problem: true };
  if (af?.state === 'pushed') return say('Pushed a fix, waiting for the checks');
  if (pr.checks === 'fail') return say('A check is failing');
  if (pr.autoMerge) return say('Opened, merges by itself when checks pass');
  return say(pr.draft ? 'Opened as a draft' : 'Opened');
}

/** The line as a message keeps it. text is all of it, for an app that doesn't know `pr`. */
export function prLineOf(id: string, w: PrWords): Pick<Message, 'text' | 'pr'> {
  return { text: w.head + ' ' + w.rest, pr: { id, head: w.head, ...(w.more ? { more: w.more } : {}), ...(w.needs ? { needs: true as const } : {}) } };
}
