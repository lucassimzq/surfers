import { useState } from 'react';
import type { Task, TaskStep } from '../shared/types';
import type { Ctx } from './App';
import { token } from './api';
import { Icon } from './ui';
import { FileViewer, taskSource } from './file-viewer';

/**
 * Workflows: the owner's way of working as ordered steps. Projects and bots that have one keep following it,
 * and a task can't move past a proof step until the app has checked it. The screens to write and pick
 * workflows were removed at the owner's request (decisions.md, 2026-11-21); the server and API still run them.
 */

/** "Step 2 of 5 · Work on it" for a task's card, or nothing. */
export function stepLine(t: Task): string {
  const tw = t.workflow;
  if (!tw) return '';
  const i = tw.steps.findIndex((s) => s.state === 'live');
  if (i < 0) return '';
  return `Step ${i + 1} of ${tw.steps.length} · ${tw.steps[i].title}`;
}

/** Small bars, one per step, for the card. */
export function StepBars({ t }: { t: Task }) {
  if (!t.workflow) return null;
  return (
    <span className="wf-bars" aria-hidden="true">
      {t.workflow.steps.map((s) => (
        <i key={s.id} className={s.state === 'live' ? (t.status === 'needs' ? 'need' : 'live') : s.state === 'todo' ? '' : 'done'} />
      ))}
    </span>
  );
}

const ago = (a?: number, b?: number) => {
  if (!a || !b) return '';
  const s = Math.max(1, Math.round((b - a) / 1000));
  return s < 60 ? s + 's' : Math.round(s / 60) + 'm';
};

/** The task's workflow, step by step, with the proof each step handed in. */
export function TaskSteps({ ctx, task }: { ctx: Ctx; task: Task }) {
  const tw = task.workflow!;
  return (
    <div className="wf-run" data-task-steps>
      <div className="wf-run-cap"><Icon name="flow" size={14} />Workflow <b>{tw.name}</b></div>
      <ol>
        {tw.steps.map((s) => (
          <TaskStepRow key={s.id} ctx={ctx} task={task} s={s} />
        ))}
      </ol>
    </div>
  );
}

function TaskStepRow({ ctx, task, s }: { ctx: Ctx; task: Task; s: TaskStep }) {
  const needs = s.state === 'live' && task.status === 'needs' && !!task.question?.step;
  const running = s.state === 'live' && task.busy;
  const raw = (rel: string) => `/api/tasks/${task.id}/files/raw?path=${encodeURIComponent(rel)}&t=${encodeURIComponent(token)}`;
  const [viewing, setViewing] = useState<number | null>(null);
  const shots = (s.shots || []).map((p) => ({ path: p, size: 0 }));
  return (
    <li className={'wf-rs ' + s.state} data-step-state={s.state}>
      <span className="wf-mk">
        {s.state === 'done' ? <span className="ok"><Icon name="check" size={11} sw={2.4} /></span> : s.state === 'skipped' ? <span className="skip" /> : needs ? <span className="need" /> : s.state === 'live' ? <span className={running ? 'spin' : 'here'} /> : <span className="todo" />}
      </span>
      <div className="wf-rc">
        <div className="wf-rt">
          <b>{s.title}</b>
          <span className="faint">{s.state === 'done' || s.state === 'skipped' ? ago(s.startedAt, s.endedAt) : ''}</span>
        </div>
        {s.state === 'live' && s.sentBack && <span className="wf-back"><Icon name="back" size={12} />{s.sentBack}. The app sent it back.</span>}
        {s.shots && s.shots.length > 0 && (
          <span className="wf-shots">
            {s.shots.map((p, i) => (
              <button key={p} className="wf-shot" onClick={() => setViewing(i)} aria-label={`Open screenshot ${i + 1}`}>
                <img src={raw(p)} alt="" loading="lazy" />
              </button>
            ))}
          </span>
        )}
        {viewing !== null && shots[viewing] && <FileViewer source={taskSource(task.id)} files={shots} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} onLink={(u, w) => ctx.openLink(task.projectId, u, w, true)} />}
        {s.ran?.running && <span className="wf-sub"><span className="mono">{s.proof?.command}</span> · running</span>}
        {s.state === 'done' && s.ran?.ok && <span className="wf-proof done"><Icon name="check" size={12} sw={2.2} /><span className="mono">{s.proof?.command}</span> passed{s.ran.seconds ? ` in ${ago(0, s.ran.seconds * 1000)}` : ''}</span>}
        {s.state === 'live' && s.ran && !s.ran.ok && !s.ran.running && <span className="wf-sub"><span className="mono">{s.proof?.command}</span> failed. The agent is fixing it.</span>}
        {s.link && (
          <span className={'wf-proof' + (s.linkChecked ? ' done' : ' check')}>
            <Icon name="link" size={12} />
            <a href={s.link} target="_blank" rel="noreferrer" onClick={(e) => (e.preventDefault(), ctx.openLink(task.projectId, s.link!, 'external', true))}>{s.link.replace(/^https?:\/\//, '')}</a>
            {!s.linkChecked && <span className="faint"> · check it</span>}
          </span>
        )}
        {s.note && <span className="wf-proof check"><Icon name="note" size={12} />{s.note}<span className="faint"> · check it</span></span>}
        {s.state === 'skipped' && <span className="wf-proof skip">Skipped by you</span>}
        {s.state === 'live' && s.proof && !s.ran?.running && <ProofWaiting s={s} />}
      </div>
    </li>
  );
}

function ProofWaiting({ s }: { s: TaskStep }) {
  const p = s.proof!;
  const parts = [p.screenshots && !s.shots?.length ? 'screenshots' : '', p.command ? (s.ran?.ok ? '' : `${p.command} to pass`) : '', p.link && !s.link ? 'a link' : '', p.custom && !s.note ? p.custom : ''].filter(Boolean);
  if (!parts.length) return null;
  return <span className="wf-proof wait">Needs {parts.join(', ')}</span>;
}
