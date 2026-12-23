import { useEffect, useState } from 'react';
import type { NextStep, Task } from '../shared/types';
import { checklistCount, nextIcon } from '../shared/next-steps';
import { Icon } from './ui';

/* Two cards in a task's chat that the agent keeps up to date: what it fixed and what is left (update_checklist),
   and what to do next (Task.nextSteps, worked out by the app). Same on iPhone. */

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
 * The next steps under a task's last reply: one row of buttons, the first filled. A tap sends the step as your message,
 * and the row goes as soon as the app has it. What a step does is its tip. quiet: another card in the thread is filled.
 */
export function NextCard({ steps, onPick, quiet }: { steps: NextStep[]; onPick: (label: string) => void; quiet?: boolean }) {
  // Tapped: off at once, so a second tap can't send it again before the row goes. Given back if it never went.
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (!sent) return;
    const t = setTimeout(() => setSent(false), 8000);
    return () => clearTimeout(t);
  }, [sent]);
  return (
    <nav className="next-card open" aria-label="Next">
      {steps.map((s) => (
        <button key={s.label} type="button" className={'choice' + (s.recommended && !quiet ? ' rec' : '')} disabled={sent} data-tip={s.line || undefined} onClick={() => { setSent(true); onPick(s.label); }}>
          {nextIcon(s.label) && <Icon name={nextIcon(s.label)!} size={16} />}
          <b>{s.label}</b>
        </button>
      ))}
    </nav>
  );
}
