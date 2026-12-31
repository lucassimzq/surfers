import { clip } from './format.js';

const GB_WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short' });
const GB_DAY_MONTH = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
import { prOfTask, prStatus, prTone, type PrTone } from './pr-status.js';
import { plainStep } from './plain-step.js';
import { replyText } from './reply-text.js';
import { DEFAULT_AGENT, type Message, type Project, type PullRequest, type Snapshot, type Task } from './types.js';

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

/** Classifies a raw shell command into a short plain-English activity phrase. */
function shellActivity(cmd: string): string {
  if (/\b(test|tests|vitest|jest|pytest|mocha|playwright|e2e|make check|xcodebuild test)\b/.test(cmd)) return 'Running tests';
  if (/^(git|gh)\b/.test(cmd) || /\b(git|gh)\s+(status|diff|log|branch|checkout|commit|push|pull|merge|pr)\b/.test(cmd)) return 'Using git';
  if (/\b(npm|pnpm|yarn|bun)\s+(i|install|ci|add)\b|\bpip install\b|\bbrew install\b/.test(cmd)) return 'Installing packages';
  if (/\b(build|tsc|vite build|cargo build|make app)\b/.test(cmd)) return 'Building';
  if (/\b(lint|eslint|prettier)\b/.test(cmd)) return 'Checking the code';
  return 'Running commands';
}

/** Plain words for a raw step line ("Ran npm test -- --run" → "Running tests", "Running cmd='...'" → "Running commands"). */
export function activityOf(step: string): string {
  const s = step.trim().replace(/[.…]+$/, '');
  if (!s) return '';
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^Ran\s+(.*)$/s))) return shellActivity(m[1]);
  // ACP / CLI raw tool titles like "Running cmd='cd ... && ...'" or "Run cd /Users/..." or "Running bash ..."
  if ((m = s.match(/^(?:Running|Run)\s+(?:cmd\s*=\s*['"]?(.+?)['"]?|command\s+(.+)|(?:cd|bash|sh|zsh|python|node|curl|grep|rg|ls|cat|find|git|gh|npm|pnpm|yarn)\b.*)$/is))) {
    return shellActivity(m[1] || m[2] || s.replace(/^(?:Running|Run)\s+/i, ''));
  }
  if (/\bcmd\s*=\s*['"]/.test(s)) return shellActivity(s.replace(/^.*?\bcmd\s*=\s*['"]?/, ''));
  if (/^Run\s+mcp_/i.test(s)) return mcpActivity(s.replace(/^Run\s+mcp_/i, ''));
  if ((m = s.match(/^Used\s+(.+?)\s+\(([^)]+)\)$/))) return mcpActivity(m[1], m[2]);
  if (/^Read\s+https?:/.test(s)) return 'Reading a web page';
  if (/^Read memory\b/.test(s)) return 'Reading memory';
  if (/^Read\s/.test(s)) return 'Reading files';
  if ((m = s.match(/^Edited\s+(.+)$/))) return 'Editing ' + m[1];
  if ((m = s.match(/^Wrote\s+(.+)$/))) return 'Writing ' + m[1];
  if (/^Searched the web\b/.test(s)) return 'Searching the web';
  if (/^(Searched for|Looked for)\b/.test(s)) return 'Searching the code';
  if (/^Setting up its copy\b/.test(s)) return 'Setting up its copy';
  if ((m = s.match(/^Made\s+[“"](.+?)[”"]$/))) return 'Updating ' + m[1];
  if ((m = s.match(/^Opened\s+(.+?)\s+on the sandbox$/))) return 'Checking ' + m[1];
  if (/^Read the (?:whole )?page on the sandbox$/.test(s)) return 'Reading a web page';
  if (/on the sandbox$|^Looked at the sandbox|^Checked the sandbox|^Copied .+ from the sandbox$/.test(s)) return 'Using the sandbox';
  if (/^(?:Saved|Changed|Removed)\b.*memory$/i.test(s)) return 'Updating memory';
  if (/^Searched memory\b/.test(s)) return 'Checking memory';
  if ((m = s.match(/^Started a task:\s*(.+)$/))) return 'Starting ' + clip(m[1], 44);
  if ((m = s.match(/^Asked a helper to\s+(.+)$/))) return plainStep(m[1].charAt(0).toUpperCase() + m[1].slice(1));
  return plainStep(s);
}

/** Human-readable label for an internal or MCP tool name. */
function mcpActivity(tool: string, server?: string): string {
  const t = tool.toLowerCase().replace(/^surfers_/, '').replace(/_/g, ' ').trim();
  if (/^data read\b/.test(t)) return 'Checking saved data';
  if (/^data write\b/.test(t)) return 'Updating saved data';
  if (/^(run background|check job|stop job)\b/.test(t)) return 'Running in the background';
  if (/^ask crew\b/.test(t)) return 'Checking with crew';
  if (/^(read|save|delete) skill\b/.test(t)) return 'Checking playbooks';
  if (/^list prs\b/.test(t)) return 'Checking pull requests';
  if (/^open pr\b/.test(t)) return 'Opening a pull request';
  if (/^merge\b/.test(t)) return 'Merging changes';
  if (/^show artifact\b/.test(t)) return 'Updating the page';
  if (/^(read|search) memory\b/.test(t)) return 'Checking memory';
  if (/^(remember|forget)\b/.test(t)) return 'Updating memory';
  if (/^computer /.test(t)) return 'Using the sandbox';
  if (/^(set plan|update checklist)\b/.test(t)) return 'Planning next steps';
  if (server && server !== 'surfers') return `Using ${server}`;
  return 'Using tools';
}

/**
 * Clean, human-readable shimmer title for a live chat status line (never leaks raw shell commands,
 * file paths, flags, or MCP tool identifiers).
 */
export function shimmerTitle(raw: string | undefined): string {
  const s = (raw || '').trim().replace(/[\s.…:;,]+$/, '');
  if (!s) return 'Thinking';
  // Explicit web search query → keep it informative if short and clean.
  const web = s.match(/^Searched the web for\s+[“"]?([^”"]+)[”"]?$/);
  if (web && web[1] && web[1].length <= 44 && !/[|&;`]/.test(web[1])) return 'Searching ' + web[1].trim();
  // Explicit web fetch URL → show host cleanly.
  const url = s.match(/^Read\s+(https?:\/\/\S+)$/);
  if (url) {
    try {
      const host = new URL(url[1]).host.replace(/^www\./, '');
      if (host) return 'Reading ' + host;
    } catch {}
    return 'Reading a web page';
  }
  const clean = activityOf(s);
  // Final safety net: if an unknown ACP tool title still looks like a shell command or raw path, soften it.
  if (/\b(cmd=|&&|\|\||--[a-z])/i.test(clean) || /(?:^|\s)\/(?:Users|home|var|tmp|private)\//.test(clean)) {
    return shellActivity(clean);
  }
  return clip(clean, 64) || 'Thinking';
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

/**
 * A Ready task whose work is settled: "Merged #47 #48 #51" (up to three numbers, then +N), "Closed" or "Finished".
 * The phone's BoardLook.settled says the same.
 */
export function settledLook(t: Task, prs: PullRequest[]): TaskMeta {
  const kind = t.settled?.kind;
  if (kind === 'finished') return { icon: 'circle-check', text: 'Finished', tip: 'Finished, nothing to merge' };
  if (kind === 'closed') return { icon: 'circle-x', text: 'Closed', tip: 'Closed without merging' };
  const nums = [...new Set(prs.filter((r) => prOfTask(r, t.id) && r.state === 'merged' && r.number).map((r) => r.number!))].sort((a, b) => a - b);
  const shown = nums.slice(-3).map((n) => '#' + n).join(' ');
  return { icon: 'git-merge', text: ['Merged', shown, nums.length > 3 ? '+' + (nums.length - 3) : ''].filter(Boolean).join(' '), tip: 'Merged' };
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
    if (t.settled) return settledLook(t, ctx.prs);
    // One of the four status words. How it ended (Merged, Closed, Finished) stays on settled tasks.
    return { text: 'Ready' };
  }
  const end = endLook(t.line);
  return { icon: end.icon, text: endedLabel(t.updatedAt, now), tip: end.word };
}

/** Whether a project or bot is running: its lead is busy or any of its tasks is working. Stop all work uses it (the phone's AppStore.busy is the same rule). */
export function projectRunning(p: Pick<Project, 'id' | 'leadBusy'>, tasks: Pick<Task, 'projectId' | 'busy' | 'status'>[]): boolean {
  return p.leadBusy || tasks.some((t) => t.projectId === p.id && (t.busy || t.status === 'working'));
}

/** From this long without a line of output, a running job's pill says so ("quiet 12m"). */
export const JOB_QUIET_SHOWN_MS = 10 * 60_000;

/**
 * How long a running background job has printed nothing, once that is long enough to say (10 minutes), else 0.
 * A job that waits (for CI, say) is quiet by nature; one that hangs looks the same, so the pill shows it and you
 * can open its output or stop it. The iPhone has the same rule (JobLook.quiet).
 */
export function jobQuietMs(job: { status: string; startedAt: number; lastOutputAt?: number }, now: number): number {
  if (job.status !== 'running') return 0;
  const quiet = now - (job.lastOutputAt ?? job.startedAt);
  return quiet >= JOB_QUIET_SHOWN_MS ? quiet : 0;
}

/**
 * A crew's sidebar line while it has work going (the sidebar lists who you talk to, never task rows): how many things
 * it works on, and how many need you or are ready. Empty when it has none.
 */
export function workSummary(tasks: Pick<Task, 'status'>[]): string {
  const working = tasks.filter((t) => t.status === 'working').length;
  const needs = tasks.filter((t) => t.status === 'needs').length;
  const ready = tasks.filter((t) => t.status === 'ready').length;
  const parts: string[] = [];
  if (needs) parts.push(needs === 1 ? '1 needs you' : `${needs} need you`);
  if (working) parts.push(`Working on ${working} ${working === 1 ? 'thing' : 'things'}`);
  if (ready) parts.push(`${ready} ready`);
  return parts.join(' · ');
}

/** How the line of a task held back by its AI's plan limit starts (Orchestrator writes it while the turn waits). */
export const PAUSED_LINE = 'Paused by your ';

/** When a job waits for its AI's plan to reset, the time it is back; undefined when it isn't waiting for that. */
export function pausedUntil(t: Pick<Task, 'status' | 'agent' | 'line'>, usage: Snapshot['usage'], now = Date.now()): number | undefined {
  if (t.status !== 'working' || !t.line?.startsWith(PAUSED_LINE)) return undefined;
  const until = usage?.[t.agent || DEFAULT_AGENT]?.limitedUntil;
  return until && until > now ? until : undefined;
}

/** A report with neither files nor anything missing only said that it finished, which its mark shows already. */
export const saysSomething = (t: Task) => !!t.report && (t.report.files.length > 0 || (t.status === 'ready' && !!t.report.incomplete));
