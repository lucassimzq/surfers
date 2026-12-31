import type { Message, PullRequest, Snapshot } from '../shared/types.js';
import { needsWords, prLineOf, prSays, type PrWords } from '../shared/pr-line.js';
import { prOfTask } from '../shared/pr-status.js';

/*
 * Chats from before 2026-12-31 hold lines the app no longer writes: what it did to itself ("Ran the setup command in…"),
 * and up to a dozen lines for one pull request. They stay in the record but leave the chat (Message.quiet), and the
 * first line of each pull request says how it ended up.
 */

/** Lines about the app's own work, which nothing followed from. */
const NOISE = /^(?:Ran the setup command in |Interjected mid-turn\.$|Checking on its background work \(\d+ of \d+\)\.$)/;

type Said = (m: RegExpExecArray) => Omit<PrWords, 'head'> | PrWords;
const say = (rest: string): Said => () => ({ rest });
const paused: Said = (m) => ({ rest: 'Auto-merge paused. ' + m[2], problem: true });

/** Each kind of old line: its number, and what the one line says when that was the last of them. */
const OLD: [RegExp, Said][] = [
  [/#(\d+) was merged\.$/, say('Merged')],
  [/#(\d+) was closed without merging\.$/, say('Closed without merging')],
  [/#(\d+): a check is failing\.$/, say('A check is failing')],
  [/#(\d+): checks pass(?: after .+)?\.$/, say('Opened')],
  [/^Autofix try \d+ of \d+: [\s\S]* on \S.*#(\d+)\. Fixing it\.$/, say('A check is failing')],
  [/^Autofix stopped on [^#]*#(\d+)\. ([\s\S]*)$/, (m) => needsWords('#' + m[1], m[2])],
  [/^Auto-merge (?:enabled on GitHub|armed in Surfers) \(\w+\) for #(\d+) /, say('Opened, merges by itself when checks pass')],
  [/^Auto-merge cancelled for pull request #(\d+)\.$/, say('Opened')],
  [/^Auto-merge paused on #(\d+): ([\s\S]*)$/, paused],
  [/^Auto-merged pull request #(\d+) /, say('Merged')],
  [/^Merged pull request #(\d+)\.$/, say('Merged')],
  [/^Found (?:draft )?pull request #(\d+) for .*Tracking it(?: here too)?\.$/, say('Opened')],
];
const OPENED = /^(?:Pull request opened|\d+ pull requests opened)\.$/;

/** What an old line was about: which pull request, and what it said. */
function read(text: string): { n: number; words: PrWords } | undefined {
  for (const [re, said] of OLD) {
    const m = re.exec(text);
    if (m) return { n: Number(m[1]), words: { head: '#' + m[1], ...said(m) } };
  }
  return undefined;
}

/** Takes the old lines out of the chats. true: something changed. */
export function quietOldLines(data: Pick<Snapshot, 'messages' | 'prs' | 'tasks'>): boolean {
  let touched = false;
  const hide = (m: Message) => ((m.quiet = true), (touched = true));
  const byTask = new Map<string, { m: Message; n?: number; words?: PrWords }[]>();
  for (const m of data.messages) {
    if (m.role !== 'system' || m.quiet || m.pr || m.app || m.handoff || m.blocked || !m.text) continue;
    if (NOISE.test(m.text)) {
      hide(m);
      continue;
    }
    if (!m.taskId) continue;
    const got = OPENED.test(m.text) ? {} : read(m.text);
    if (!got) continue;
    const list = byTask.get(m.taskId);
    if (list) list.push({ m, ...got });
    else byTask.set(m.taskId, [{ m, ...got }]);
  }
  for (const [taskId, lines] of byTask) {
    const prs = data.prs.filter((r) => prOfTask(r, taskId));
    const numbers = new Set([...lines.map((l) => l.n), ...prs.map((r) => r.number)].filter((n): n is number => !!n));
    // Two repos with the same number: which line is whose can't be told, so they stay as they are.
    if (prs.some((r) => r.number && prs.some((x) => x !== r && x.number === r.number))) continue;
    if (!numbers.size) continue;
    const repos = new Set(prs.map((r) => r.folderName)).size > 1;
    // "Pull request opened." names none: with one pull request it is that one's, with more their own lines say it.
    const only = numbers.size === 1 ? [...numbers][0] : undefined;
    const groups = new Map<number, typeof lines>();
    for (const l of lines) {
      const n = l.n ?? only;
      if (n === undefined) continue;
      groups.set(n, [...(groups.get(n) || []), l]);
    }
    if (!only && [...numbers].every((n) => groups.has(n))) for (const l of lines) if (!l.n) hide(l.m);
    for (const [n, own] of groups) {
      const pr: PullRequest | undefined = prs.find((r) => r.number === n);
      const words = pr ? prSays(pr, repos) : (own[own.length - 1].words ?? { head: '#' + n, rest: 'Opened' });
      const keep = words.problem ? own[own.length - 1] : own[0];
      for (const l of own) if (l !== keep) hide(l.m);
      Object.assign(keep.m, prLineOf(pr?.id ?? `old:${taskId}:${n}`, words));
      touched = true;
    }
  }
  return touched;
}
