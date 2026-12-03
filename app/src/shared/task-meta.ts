import { clip } from './format.js';

const GB_WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short' });
const GB_DAY_MONTH = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
import { prOfTask, prStatus, prTone, type PrTone } from './pr-status.js';
import { replyText } from './reply-text.js';
import type { Message, Project, PullRequest, Task } from './types.js';

/*
 * The one short line under a task's title on the board (docs/screens.md, Board). The column already says the
 * status, so the line says only what matters for it: what a working task is doing and for how long, what a task
 * that needs you asks, a Ready task's pull request, and how and when a Resolved one ended. Never a raw command.
 */

export interface TaskMeta {
  text: string;
  /** A Lucide icon name that stands for the words left out of text (see stepLook, endLook). */
  icon?: string;
  /** The full words, for the hover tip and screen readers, when the icon replaced some of them. */
  tip?: string;
  /** Ready with a pull request: shown as a chip, green when it is ready to merge. */
  pr?: { text: string; tone: PrTone };
}

/** Plain words for a raw step line ("Ran npm test -- --run" → "Running tests"). */
export function activityOf(step: string): string {
  const s = step.trim().replace(/[.]+$/, '');
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^Ran\s+(.*)$/s))) {
    const cmd = m[1];
    if (/\b(test|tests|vitest|jest|pytest|mocha|playwright|e2e|make check|xcodebuild test)\b/.test(cmd)) return 'Running tests';
    if (/^(git|gh)\b/.test(cmd)) return 'Using git';
    if (/\b(npm|pnpm|yarn|bun)\s+(i|install|ci|add)\b|\bpip install\b|\bbrew install\b/.test(cmd)) return 'Installing packages';
    if (/\b(build|tsc|vite build|cargo build|make app)\b/.test(cmd)) return 'Building';
    if (/\b(lint|eslint|prettier)\b/.test(cmd)) return 'Checking the code';
    return 'Running commands';
  }
  if (/^Read\s+https?:/.test(s)) return 'Reading a web page';
  if (/^Read memory\b/.test(s)) return 'Reading memory';
  if (/^Read\s/.test(s)) return 'Reading files';
  if ((m = s.match(/^Edited\s+(.+)$/))) return 'Editing ' + m[1];
  if ((m = s.match(/^Wrote\s+(.+)$/))) return 'Writing ' + m[1];
  if (/^Searched the web\b/.test(s)) return 'Searching the web';
  if (/^(Searched for|Looked for)\b/.test(s)) return 'Searching the code';
  if (/^Setting up its copy\b/.test(s)) return 'Setting up its copy';
  return s;
}

/*
 * Fewer words, more icons (owner's pick, 2026-12-03): a step in plain words (activityOf) becomes an icon and a short
 * rest, like "Editing styles.css" → pencil + "styles.css". Steps with no fitting icon (a set_plan phase the agent
 * named itself) keep their words. The phone's TaskLooks.stepLook is the same table: keep them in step.
 */
const STEP_LOOKS: [RegExp, string, string | null][] = [
  [/^Running tests$/, 'flask-conical', 'Tests'],
  [/^Using git$/, 'git-branch', 'Git'],
  [/^Installing packages$/, 'package', 'Packages'],
  [/^Building$/, 'hammer', 'Build'],
  [/^Checking the code$/, 'list-checks', 'Checks'],
  [/^Running commands$/, 'terminal', 'Commands'],
  [/^Reading a web page$/, 'globe', 'Web page'],
  [/^Reading memory$/, 'bookmark', 'Memory'],
  [/^Reading files$/, 'book-open', 'Files'],
  [/^Editing (.+)$/, 'pencil', null],
  [/^Writing (.+)$/, 'file-plus', null],
  [/^Searching the web$/, 'globe', 'Search'],
  [/^Searching the code$/, 'search', 'Code'],
  [/^Setting up its copy$/, 'wrench', 'Setup'],
];

/** A step in plain words as an icon and what is left: "Editing styles.css" → { icon: 'pencil', text: 'styles.css' }. */
export function stepLook(doing: string): { icon?: string; text: string } {
  for (const [re, icon, short] of STEP_LOOKS) {
    const m = doing.match(re);
    if (m) return { icon, text: short ?? m[1] };
  }
  return { text: doing };
}

/** How a Resolved task ended, as an icon and its word: merged, closed or just resolved. */
export function endLook(line: string | undefined): { icon: string; word: string } {
  const how = (line || '').trim();
  if (/^Merged\b/.test(how)) return { icon: 'git-merge', word: 'Merged' };
  if (/^Closed without merging\b/.test(how)) return { icon: 'circle-x', word: 'Closed without merging' };
  if (/^Closed\b/.test(how)) return { icon: 'circle-x', word: 'Closed' };
  return { icon: 'circle-check', word: 'Resolved' };
}

/** "now", "5m", "2h", "3d". */
export function since(from: number, now: number): string {
  const m = Math.floor((now - from) / 60000);
  if (m < 1) return 'now';
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h';
  return Math.floor(h / 24) + 'd';
}

/** When something ended: "2h" today, "yesterday", "Fri" this week, else "12 Nov". */
export function endedLabel(at: number, now: number): string {
  const d = new Date(at);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return since(at, now);
  const y = new Date(now);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'yesterday';
  if (now - at < 6 * 864e5) return GB_WEEKDAY.format(d);
  return GB_DAY_MONTH.format(d);
}

/** The question a task asks, short: "Allow a command?", "Use Figma?", or its first sentence. */
export function askOf(t: Task): string {
  const q = t.question;
  // Waiting on your pick from a plan or mock: its line is the choice question.
  if (!q) return t.line?.trim() ? clip(t.line.replace(/\s+/g, ' ').trim(), 60) : 'Needs you';
  if (q.kind === 'permission') return /^Use .+\?$/.test(q.text) && q.text.length <= 40 ? q.text : 'Allow a command?';
  if (q.kind === 'form') return 'Fill in a form';
  const first = q.text.replace(/\s+/g, ' ').trim().match(/^.*?[.?!](?=\s|$)/)?.[0] || q.text.trim();
  return clip(first, 60);
}

/** The live phase the agent named with set_plan in the task's running turn, and when that turn started. */
export function livePlan(msgs: Message[], taskId: string): { phase?: string; startedAt?: number } {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.taskId !== taskId || !m.run) continue;
    if (!m.run.live) return {};
    const p = m.run.phases.find((x) => x.state === 'live' && !x.auto);
    return { phase: p?.title, startedAt: m.run.startedAt };
  }
  return {};
}

export function taskMeta(t: Task, ctx: { prs: PullRequest[]; msgs: Message[]; now: number }): TaskMeta {
  const { now } = ctx;
  if (t.status === 'working') {
    const plan = livePlan(ctx.msgs, t.id);
    const last = t.steps[t.steps.length - 1];
    const doing = plan.phase || (last ? activityOf(last) : '') || activityOf(replyText(t.line || '')) || 'Starting';
    const look = stepLook(doing);
    const ago = since(plan.startedAt || t.createdAt, now);
    return look.icon ? { icon: look.icon, text: clip(look.text, 60) + ' · ' + ago, tip: doing } : { text: clip(doing, 60) + ' · ' + ago };
  }
  if (t.status === 'needs') return { text: askOf(t) };
  if (t.status === 'ready') {
    const mine = ctx.prs.filter((r) => prOfTask(r, t.id) && r.state === 'open');
    const pr = mine[0];
    if (pr) return { text: '', pr: { text: (pr.number ? '#' + pr.number + ' ' : '') + prStatus(pr).toLowerCase(), tone: prTone(pr) } };
    return { icon: 'eye', text: 'Review', tip: 'Ready for review' };
  }
  const end = endLook(t.line);
  return { icon: end.icon, text: endedLabel(t.updatedAt, now), tip: end.word };
}

/** Whether a project or bot is running: its lead is busy or any of its tasks is working. The sidebar's green dot and Stop all work use it (the phone's AppStore.busy is the same rule). */
export function projectRunning(p: Pick<Project, 'id' | 'leadBusy'>, tasks: Pick<Task, 'projectId' | 'busy' | 'status'>[]): boolean {
  return p.leadBusy || tasks.some((t) => t.projectId === p.id && (t.busy || t.status === 'working'));
}
