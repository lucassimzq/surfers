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
 * "Next": the agent's suggested steps under its final reply, in the decision card's style. The recommended one is
 * filled. A tap sends the step as your message; once you write anything, the card goes quiet like an answered choice.
 */
export function NextCard({ steps, place, onPick, quiet, checked }: { steps: NextStep[]; place: NextCardPlace; onPick: (label: string) => void; quiet?: boolean; checked?: string }) {
  const { open, picked } = place;
  return (
    <>
    {/* What it ran to check its work (shared/proof.ts), one quiet line above its next steps. */}
    {checked && <p className="next-checked"><Icon name="check" size={13} sw={1.8} />{checked}</p>}
    <nav className={'choose next-card' + (open ? ' open' : '')} aria-label="Next">
      <div className="choose-q next-q"><Icon name="corner-down-right" size={13} sw={1.7} />Next</div>
      {steps.map((s, i) => (
        <button key={i} type="button" className={'choice' + (open && s.recommended && !quiet ? ' rec' : '') + (i === picked ? ' picked' : '')} disabled={!open} onClick={() => onPick(s.label)}>
          <span className="choice-top">
            <span className="choice-name">{nextIcon(s.label) && <Icon name={nextIcon(s.label)!} size={14} className="next-ic" />}<b>{s.label}</b></span>
            {i === picked && <span className="choice-ok" aria-label="Sent"><Icon name="check" size={15} sw={1.8} /></span>}
          </span>
          {s.line && <span className="choice-line">{s.line}</span>}
        </button>
      ))}
    </nav>
    </>
  );
}
