import { z } from 'zod';
import type { Run, RunPhase, StepMark } from '../shared/types.js';
import type { ToolSpec } from './engine.js';
import { ownToolName } from './tools-server.js';

const MAX_PHASES = 8;
const MAX_THINKING = 4000;
/** Most step marks one run keeps; later steps still show, without a time. state.json holds every run. */
export const MAX_MARKS = 300;
const MAX_TOOL_NAME = 40;

/** The plain group a tool step falls in when the agent set no plan. */
export function kindOf(tool: string | undefined, summary: string): string {
  const name = ownToolName(tool || '');
  if (name === 'Compact') return 'Tidied its session';
  if (name.startsWith('computer_')) return 'Used the sandbox';
  if (name === 'make_image') return 'Made images';
  if (['read_memory', 'search_memory', 'remember', 'forget'].includes(name)) return 'Used memory';
  if (name === 'Agent' || name === 'Task') return 'Used helpers';
  if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(name)) return 'Edited files';
  if (name === 'Bash') return /^Ran (git|gh) /.test(summary) ? 'Used git' : 'Ran commands';
  if (['WebSearch', 'WebFetch'].includes(name)) return 'Searched the web';
  if (/^mcp__/.test(name)) return 'Used tools';
  return 'Looked around';
}

/**
 * Keeps one turn's Run up to date: the plan the agent sets, the tool steps under the live
 * phase, and thinking summaries. Calls changed() after each update.
 *
 * Each step also gets a mark (StepMark): when it started and how long it took. A step with a tool call id ends when
 * its result comes back (toolResult); one without ends when the next step starts. Anything still open ends with the turn.
 */
export class RunTracker {
  private pendingThinking = '';
  /** Steps waiting for their tool's result, by tool call id. */
  private waiting = new Map<string, StepMark>();
  /** Steps with no id: they end when the next step starts. */
  private loose: StepMark[] = [];
  private markCount: number;
  constructor(public run: Run, private changed: () => void = () => {}) {
    this.markCount = run.phases.reduce((n, p) => n + (p.marks?.length || 0), 0);
  }

  private live(): RunPhase | undefined {
    return this.run.phases.find((p) => p.state === 'live');
  }

  private close(p: RunPhase, now: number) {
    p.state = 'done';
    p.endedAt ??= now;
    p.startedAt ??= now;
  }

  private static finish(m: StepMark, now: number) {
    m.ms ??= Math.max(0, now - m.at);
  }

  private endLoose(now: number) {
    for (const m of this.loose) RunTracker.finish(m, now);
    this.loose = [];
  }

  /** Marks the step just added to p, while the run is under its cap and p's marks line up with its steps. */
  private mark(p: RunPhase, now: number, tool?: string, id?: string) {
    if (this.markCount >= MAX_MARKS) return;
    const marks = p.marks || [];
    if (marks.length !== p.steps.length - 1) return;
    const name = tool ? ownToolName(tool).slice(0, MAX_TOOL_NAME) : '';
    const m: StepMark = { at: now, ...(name ? { tool: name } : {}) };
    marks.push(m);
    p.marks = marks;
    this.markCount++;
    if (id) this.waiting.set(id, m);
    else this.loose.push(m);
  }

  /** Replaces the plan. Phases before `current` are done, `current` is live, the rest are to do. */
  setPlan(titles: string[], current: number): string {
    const clean = titles.map((t) => String(t).trim().slice(0, 80)).filter(Boolean).slice(0, MAX_PHASES);
    if (!clean.length) return 'Give at least one phase.';
    const cur = Math.max(0, Math.min(clean.length - 1, Math.floor(Number(current) || 0)));
    const now = Date.now();
    this.endLoose(now);
    const old = this.run.phases;
    const byTitle = new Map(old.filter((p) => !p.auto).map((p) => [p.title.toLowerCase(), p]));
    const used = new Set<RunPhase>();
    const next = clean.map((title, i): RunPhase => {
      const prev = byTitle.get(title.toLowerCase());
      if (prev) used.add(prev);
      const p: RunPhase = prev ? { ...prev, title } : { title, state: 'todo', steps: [] };
      if (i < cur) this.close(p, now);
      else if (i === cur) {
        p.state = 'live';
        p.startedAt ??= now;
        p.endedAt = undefined;
      } else if (p.steps.length || p.thinking) this.close(p, now);
      else p.state = 'todo';
      return p;
    });
    // Work already shown stays, even when a new plan leaves it out.
    const kept = old.filter((p) => !used.has(p) && (p.steps.length || p.thinking));
    for (const p of kept) this.close(p, now);
    this.run.phases = [...kept, ...next];
    this.flushThinking();
    this.changed();
    return 'Plan saved.';
  }

  /**
   * A tool step: goes under the live phase, or into a group by kind when there is no plan. `id` is the tool call's id
   * when the engine will say when it finished (toolResult); without it the step ends when the next one starts.
   */
  step(summary: string, tool?: string, id?: string) {
    const now = Date.now();
    this.endLoose(now);
    const live = this.live();
    let into: RunPhase;
    if (live && !live.auto) (into = live).steps.push(summary);
    else {
      const title = kindOf(tool, summary);
      if (live && live.title === title) (into = live).steps.push(summary);
      else {
        if (live) this.close(live, now);
        into = { title, state: 'live', steps: [summary], auto: true, startedAt: now };
        const at = this.run.phases.findIndex((x) => x.state === 'todo');
        this.run.phases.splice(at < 0 ? this.run.phases.length : at, 0, into);
        this.flushThinking();
      }
    }
    this.mark(into, now, tool, id);
    this.changed();
  }

  /** A tool call finished: its step ends now, marked failed when the tool said so. Unknown ids are ignored. */
  toolResult(id: string, failed: boolean) {
    const m = this.waiting.get(id);
    if (!m) return;
    this.waiting.delete(id);
    RunTracker.finish(m, Date.now());
    if (failed) m.err = true;
    this.changed();
  }

  thinking(text: string) {
    const t = text.trim();
    if (!t) return;
    this.pendingThinking = this.pendingThinking ? this.pendingThinking + '\n\n' + t : t;
    if (this.live()) this.flushThinking();
    this.changed();
  }

  private flushThinking() {
    const live = this.live();
    if (!live || !this.pendingThinking) return;
    const joined = live.thinking ? live.thinking + '\n\n' + this.pendingThinking : this.pendingThinking;
    live.thinking = joined.length > MAX_THINKING ? joined.slice(0, MAX_THINKING - 1) + '…' : joined;
    this.pendingThinking = '';
  }

  /** Ends the turn; `cut` says it didn't finish on its own. Returns false when nothing happened worth showing. */
  end(cut?: Run['cut']): boolean {
    const now = Date.now();
    const live = this.live();
    if (live) this.close(live, now);
    this.endLoose(now);
    for (const m of this.waiting.values()) RunTracker.finish(m, now);
    this.waiting.clear();
    if (this.pendingThinking && !this.run.phases.some((p) => p.steps.length || p.thinking)) {
      this.run.phases.push({ title: 'Thought it over', state: 'done', steps: [], auto: true, thinking: this.pendingThinking, startedAt: this.run.startedAt, endedAt: now });
      this.pendingThinking = '';
    }
    this.run.live = false;
    this.run.endedAt = now;
    if (cut) this.run.cut = cut;
    this.changed();
    return this.run.phases.some((p) => p.steps.length || p.thinking);
  }

  /** The app tool that lets the agent name its phases. */
  tool(): ToolSpec {
    return {
      name: 'set_plan',
      description:
        'Show the owner the phases of your work, like "Checking how the current flow works", "Building it", "Running tests". Call it before you start work that takes more than a couple of steps, and again each time you move to the next phase (raise current) or the plan changes. Not needed for a quick answer.',
      shape: {
        phases: z.array(z.string()).min(1).max(MAX_PHASES).describe('Short phase names in sentence case, in order, 2 to 6 is typical'),
        current: z.number().int().min(0).describe('Index of the phase you are working on now, from 0'),
      },
      run: async (a) => this.setPlan(a.phases, a.current),
    };
  }
}

/** A new, empty run that starts now. */
export function newRun(): Run {
  return { phases: [], live: true, startedAt: Date.now() };
}
