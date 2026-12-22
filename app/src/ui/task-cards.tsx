import type { NextStep, Task } from '../shared/types';
import { checklistCount, nextIcon, type NextCardPlace } from '../shared/next-steps';
import { Icon } from './ui';

/* Two cards in a task's chat that the agent keeps up to date: what it fixed and what is left (update_checklist),
   and what it suggests next (finish's next_steps). Same on iPhone. */

/** "Fixed and left": one card under the brief that changes in place each time the agent updates its list. */
export function ChecklistCard({ task }: { task: Task }) {
  const list = task.checklist || [];
  if (!list.length) return null;
  return (
    <section className="checklist" aria-label="Fixed and left">
      <div className="checklist-head"><b>Fixed and left</b><span>{checklistCount(task)}</span></div>
      <ul>
        {list.map((x, i) => (
          <li key={i} className={x.done ? 'done' : undefined}>
            <span className="checklist-mark" aria-label={x.done ? 'Done' : 'Open'}>{x.done ? <Icon name="check" size={14} sw={2} /> : '○'}</span>
            <span>{x.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The agent's suggested next steps under its final reply: one row of buttons, the recommended one filled. A tap sends
 * the step as your message; once you write anything, they go quiet like an answered choice. What a step does is its tip.
 */
export function NextCard({ steps, place, onPick, quiet }: { steps: NextStep[]; place: NextCardPlace; onPick: (label: string) => void; quiet?: boolean }) {
  const { open, picked } = place;
  return (
    <nav className={'next-card' + (open ? ' open' : '')} aria-label="Next">
      {steps.map((s, i) => (
        <button key={i} type="button" className={'choice' + (open && s.recommended && !quiet ? ' rec' : '') + (i === picked ? ' picked' : '')} disabled={!open} data-tip={s.line || undefined} onClick={() => onPick(s.label)}>
          {i === picked ? <Icon name="check" size={16} sw={1.8} /> : nextIcon(s.label) && <Icon name={nextIcon(s.label)!} size={16} />}
          <b>{s.label}</b>
        </button>
      ))}
    </nav>
  );
}
