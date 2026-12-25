/**
 * Workflows: the owner's way of working, written once in Settings as ordered steps. A project or bot
 * picks one, and each new task gets a copy and follows it step by step. A step can need proof; the
 * task can't move past it until the app has checked that proof, or the owner skips it.
 *
 * Nothing about the steps is built in: names, wording, order, count and proof are all the owner's.
 * The app only knows the kinds of proof it can check.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Snapshot, StepProof, Task, TaskStep, TaskWorkflow, Workflow, WorkflowStep } from '../shared/types.js';
import type { ToolSpec } from './engine.js';
import { HttpError, newId } from './store.js';
import { runSetup } from './worktree-setup.js';
import { outside } from './outside.js';
import { realPath } from './platform.js';

export const MAX_STEPS = 20;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
const MAX_SHOTS = 8;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** A step as the owner typed it, cleaned. Empty proof parts are dropped. */
export function cleanStep(raw: unknown): WorkflowStep | null {
  const r = (raw || {}) as Record<string, unknown>;
  const title = str(r.title, 120);
  if (!title) return null;
  const pr = (r.proof || {}) as Record<string, unknown>;
  const proof: StepProof = {};
  if (pr.screenshots === true) proof.screenshots = true;
  const command = str(pr.command, 500);
  if (command) proof.command = command;
  if (pr.link === true) proof.link = true;
  const custom = str(pr.custom, 300);
  if (custom) proof.custom = custom;
  const text = str(r.text, 2000);
  return { id: typeof r.id === 'string' && /^[\w-]{1,40}$/.test(r.id) ? r.id : newId('ws'), title, ...(text ? { text } : {}), ...(Object.keys(proof).length ? { proof } : {}) };
}

/** The owner's workflows, kept in state.json next to projects. */
export class Workflows {
  constructor(private data: Snapshot, private changed: () => void) {}

  list(): Workflow[] {
    return (this.data.workflows ||= []);
  }

  get(id: string | undefined): Workflow | undefined {
    return id ? this.list().find((w) => w.id === id) : undefined;
  }

  private need(id: string): Workflow {
    const w = this.get(id);
    if (!w) throw new HttpError(404, 'No such workflow');
    return w;
  }

  create(b: { name?: unknown; steps?: unknown; copyOf?: unknown }): Workflow {
    const from = typeof b.copyOf === 'string' ? this.need(b.copyOf) : undefined;
    const name = str(b.name, 80) || (from ? 'Copy of ' + from.name : 'New workflow');
    const steps = from ? from.steps.map((s) => ({ ...structuredClone(s), id: newId('ws') })) : this.steps(b.steps);
    const now = Date.now();
    const w: Workflow = { id: newId('wf'), name, steps, createdAt: now, updatedAt: now };
    this.list().push(w);
    // The first workflow you make is what new projects start with, until you say otherwise.
    const s = (this.data.settings ||= {});
    if (!this.get(s.defaultWorkflow)) s.defaultWorkflow = w.id;
    this.changed();
    return w;
  }

  update(id: string, b: { name?: unknown; steps?: unknown; isDefault?: unknown }): Workflow {
    const w = this.need(id);
    if (b.name !== undefined) {
      const name = str(b.name, 80);
      if (!name) throw new HttpError(400, 'Give the workflow a name');
      w.name = name;
    }
    if (b.steps !== undefined) w.steps = this.steps(b.steps);
    const s = (this.data.settings ||= {});
    if (b.isDefault === true) s.defaultWorkflow = w.id;
    else if (b.isDefault === false && s.defaultWorkflow === w.id) delete s.defaultWorkflow;
    w.updatedAt = Date.now();
    this.changed();
    return w;
  }

  /** Projects using it go back to no workflow. Running tasks keep their own copy. */
  remove(id: string): { ok: true; projects: number } {
    this.need(id);
    this.data.workflows = this.list().filter((w) => w.id !== id);
    let n = 0;
    for (const p of this.data.projects) {
      if (p.workflow === id) {
        delete p.workflow;
        n++;
      }
    }
    if (this.data.settings?.defaultWorkflow === id) delete this.data.settings.defaultWorkflow;
    this.changed();
    return { ok: true, projects: n };
  }

  private steps(raw: unknown): WorkflowStep[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: WorkflowStep[] = [];
    for (const r of raw.slice(0, MAX_STEPS)) {
      const s = cleanStep(r);
      if (!s) continue;
      if (seen.has(s.id)) s.id = newId('ws');
      seen.add(s.id);
      out.push(s);
    }
    return out;
  }

  /** The copy a new task follows, or nothing when the project has no workflow (or it has no steps). */
  forTask(workflowId: string | undefined): TaskWorkflow | undefined {
    const w = this.get(workflowId);
    if (!w || !w.steps.length) return undefined;
    const now = Date.now();
    return { id: w.id, name: w.name, steps: w.steps.map((s, i): TaskStep => ({ ...structuredClone(s), state: i === 0 ? 'live' : 'todo', ...(i === 0 ? { startedAt: now } : {}) })) };
  }
}

// ---------- a task following its workflow ----------

export const liveStep = (tw: TaskWorkflow | undefined): TaskStep | undefined => tw?.steps.find((s) => s.state === 'live');
export const workflowDone = (tw: TaskWorkflow | undefined): boolean => !tw || tw.steps.every((s) => s.state === 'done' || s.state === 'skipped');

/** "Step 2 of 5: Work on it", for the card and the agent. */
export function stepLabel(tw: TaskWorkflow, s: TaskStep): string {
  return `Step ${tw.steps.indexOf(s) + 1} of ${tw.steps.length}: ${s.title}`;
}

/** What a step's proof asks for, in plain words. */
export function proofWords(p: StepProof | undefined): string[] {
  if (!p) return [];
  const out: string[] = [];
  if (p.screenshots) out.push('screenshots');
  if (p.command) out.push(`\`${p.command}\` passing`);
  if (p.link) out.push('a link');
  if (p.custom) out.push(p.custom);
  return out;
}

/** Closes the live step (done or skipped) and opens the next. Returns the new live step, if any. */
export function advance(tw: TaskWorkflow, how: 'done' | 'skipped'): TaskStep | undefined {
  const s = liveStep(tw);
  if (!s) return undefined;
  const now = Date.now();
  s.state = how;
  s.endedAt = now;
  delete s.sentBack;
  const next = tw.steps[tw.steps.indexOf(s) + 1];
  if (next) {
    next.state = 'live';
    next.startedAt = now;
  }
  return next;
}

function stepBrief(tw: TaskWorkflow, s: TaskStep): string {
  const need = proofWords(s.proof);
  return `${stepLabel(tw, s)}.${s.text ? ' ' + s.text : ''}${need.length ? ` Proof needed: ${need.join(', ')}.` : ' No proof needed.'}`;
}

/** The workflow part of a task's system prompt. */
export function workflowRules(tw: TaskWorkflow): string {
  const steps = tw.steps
    .map((s, i) => {
      const need = proofWords(s.proof);
      const mark = s.state === 'done' ? ' (done)' : s.state === 'skipped' ? ' (skipped by the owner)' : s.state === 'live' ? ' (you are here)' : '';
      return `${i + 1}. ${s.title}${mark}${s.text ? '\n   ' + s.text.replace(/\n/g, '\n   ') : ''}${need.length ? '\n   Proof: ' + need.join(', ') : ''}`;
    })
    .join('\n');
  return `

The owner's workflow "${tw.name}". Follow these steps in order; they come before your own habits and the rules above:
${steps}

How to follow it:
- Work on the step marked "you are here". When it's done, call finish_step with its proof. The app checks the proof and tells you the next step.
- Screenshots: save image files (png or jpg) inside your working folder and pass their paths, or set sandbox_screenshot to have the app take one from the sandbox computer. A command: the app runs it itself in your copy and it must pass, so make it pass first. A link: pass the URL. Anything else the owner asked for: describe what you did in note.
- If a step asks you to commit, push or open a pull request, use open_pr. It saves your work, pushes your branch and opens a pull request per repo, and returns the links.
- You can't skip a step or call finish before the last one is done. If you truly can't get a step's proof, call stuck_on_step with what went wrong; the owner decides.
- Use set_plan for smaller phases inside the current step if you like.`;
}

export interface StepToolDeps {
  /** Folders the agent may hand in screenshots from. */
  roots: () => string[];
  /** Where proof commands run. */
  cwd: () => string;
  /** Takes a sandbox screenshot as base64 PNG, when the project has a sandbox. */
  sandboxShot?: () => Promise<string>;
  /** Pull request links this task opened. */
  prLinks: () => string[];
  /** Asks the owner; resolves with their answer. */
  ask: (text: string) => Promise<string>;
  changed: () => void;
  signal?: () => AbortSignal | undefined;
}

export interface PrOutcome {
  /** Links of pull requests opened now. */
  made: string[];
  /** Links of pull requests that were already open, so none was opened again. */
  already: string[];
  /** Of those, the ones the latest work was pushed to. */
  pushed: string[];
  errors: string[];
}

/** What open_pr and the lead's open_task_pr say back. */
export function prWords(r: PrOutcome): string {
  const out: string[] = [];
  if (r.made.length) out.push('Opened: ' + r.made.join(', ') + '.');
  if (r.already.length) out.push('A pull request is already open, so none was opened again: ' + r.already.join(', ') + '.');
  if (r.pushed.length) out.push('Pushed the latest work to ' + r.pushed.join(', ') + '.');
  if (r.errors.length) out.push(r.errors.join(' '));
  return out.join(' ') || 'Nothing to open: no repo has changes from its base branch yet.';
}

export const SKIP_STEP = 'Skip this step';
export const TRY_AGAIN = 'Try again';

/** finish_step and stuck_on_step for a task that follows a workflow. Every task with its own copy also gets open_pr (orchestrator.ts). */
export function stepTools(t: Task, d: StepToolDeps): ToolSpec[] {
  const tw = t.workflow!;
  const nextWords = (next: TaskStep | undefined) => (next ? 'Next: ' + stepBrief(tw, next) : 'That was the last step. Call finish now.');
  return [
    {
      name: 'finish_step',
      description: "Hand in the current workflow step with its proof. The app checks the proof and moves you to the next step, or tells you what's missing.",
      shape: {
        screenshots: z.array(z.string()).max(MAX_SHOTS).optional().describe('Paths of screenshot images (png or jpg) you saved inside your working folder'),
        sandbox_screenshot: z.boolean().optional().describe("Let the app take a screenshot of the sandbox computer's screen as it is now"),
        link: z.string().optional().describe('The link the step asks for, like the pull request URL'),
        note: z.string().optional().describe('For a proof in the owner’s own words: what you did, in one or two sentences'),
      },
      run: async (a) => {
        const s = liveStep(tw);
        if (!s) return 'Every step is finished. Call finish.';
        const p = s.proof || {};
        const missing: string[] = [];
        const shots: string[] = [];
        if (p.screenshots) {
          for (const raw of (a.screenshots as string[] | undefined) || []) {
            const got = keepShot(t, s, raw, d.roots(), shots.length);
            if (typeof got === 'string' && got.startsWith('.proof/')) shots.push(got);
            else if (got) missing.push(got);
          }
          if (a.sandbox_screenshot && d.sandboxShot) {
            try {
              const b64 = await d.sandboxShot();
              shots.push(writeShot(t, s, Buffer.from(b64, 'base64'), '.png', shots.length));
            } catch (e) {
              missing.push('the sandbox screenshot failed: ' + (e as Error).message);
            }
          } else if (a.sandbox_screenshot) missing.push('this project has no sandbox computer, so save screenshots as files instead');
          if (!shots.length) missing.push('at least one screenshot');
        }
        let link = '';
        if (p.link) {
          link = String(a.link || '').trim();
          if (!/^https?:\/\/\S+$/i.test(link)) missing.push(link ? `a real link (got "${link.slice(0, 60)}")` : 'the link');
        }
        const note = String(a.note || '').trim();
        if (p.custom && !note) missing.push(`a note on: ${p.custom}`);
        if (missing.length) {
          s.sentBack = 'Missing ' + missing.join('; ');
          d.changed();
          return `Not yet. Step "${s.title}" still needs: ${missing.join('; ')}. Get it, then call finish_step again.`;
        }
        if (shots.length) s.shots = [...(s.shots || []), ...shots].slice(-MAX_SHOTS);
        if (link) {
          s.link = link;
          s.linkChecked = d.prLinks().includes(link);
        }
        if (note) s.note = note.slice(0, 1000);
        if (p.command) {
          s.ran = { ok: false, running: true, at: Date.now() };
          d.changed();
          const r = await runSetup(p.command, d.cwd(), d.signal?.());
          s.ran = { ok: r.ok, at: Date.now(), seconds: r.seconds, ...(r.output ? { output: r.output } : {}) };
          if (!r.ok) {
            s.sentBack = `\`${p.command}\` failed`;
            d.changed();
            return `Not yet. The app ran \`${p.command}\` and it failed. Last lines:\n${outside('its output', r.output || '(no output)')}\nFix it, then call finish_step again.`;
          }
        }
        const next = advance(tw, 'done');
        d.changed();
        return `Step "${s.title}" is done.${s.linkChecked === false && link ? ' (The app could not match that link to a pull request this task opened, so the owner will check it.)' : ''} ${nextWords(next)}`;
      },
    },
    {
      name: 'stuck_on_step',
      description: "Tell the owner you can't finish the current workflow step or get its proof, and why. They pick Try again or Skip this step. Use it only after you really tried.",
      shape: { reason: z.string().describe('What went wrong, in one or two plain sentences, with the error if there is one') },
      run: async (a) => {
        const s = liveStep(tw);
        if (!s) return 'Every step is finished. Call finish.';
        const answer = await d.ask(String(a.reason || '').trim() || `I can't finish "${s.title}".`);
        if (answer === SKIP_STEP) {
          const next = advance(tw, 'skipped');
          d.changed();
          return `The owner skipped "${s.title}". ${nextWords(next)}`;
        }
        if (answer === TRY_AGAIN) return `The owner says try "${s.title}" again.`;
        return `The owner answered: ${answer}`;
      },
    },
  ];
}

/** Copies a screenshot the agent saved into the task's .proof folder. Returns its path there, or what was wrong. */
function keepShot(t: Task, s: TaskStep, raw: string, roots: string[], n: number): string {
  if (!IMAGE_EXT.test(raw)) return `${raw} is not a png or jpg image`;
  let real: string;
  try {
    real = realPath(path.resolve(t.dir, raw));
  } catch {
    return `${raw} does not exist`;
  }
  const ok = [t.dir, ...roots].some((r) => {
    try {
      const rr = realPath(r);
      return real === rr || real.startsWith(rr + path.sep);
    } catch {
      return false;
    }
  });
  if (!ok) return `${raw} is outside your working folder`;
  const st = fs.statSync(real);
  if (!st.isFile() || st.size === 0) return `${raw} is empty`;
  if (st.size > 20 * 1024 * 1024) return `${raw} is over 20 MB`;
  return writeShot(t, s, fs.readFileSync(real), path.extname(real).toLowerCase(), n);
}

function writeShot(t: Task, s: TaskStep, bytes: Buffer, ext: string, n: number): string {
  const dir = path.join(t.dir, '.proof');
  fs.mkdirSync(dir, { recursive: true });
  const name = `${s.id}-${Date.now().toString(36)}-${n + 1}${ext}`;
  fs.writeFileSync(path.join(dir, name), bytes);
  return '.proof/' + name;
}
