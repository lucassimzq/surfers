import type { NextStep, Task } from '../shared/types';
import { checklistCount, nextIcon } from '../shared/next-steps';
import { TapButton, useOffersOut, type Tap } from './tap';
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
 * The next steps under a task's last reply: one row of buttons, the first filled. A tap waits two seconds with Undo,
 * then sends the step as your message (tap.tsx), and the row goes with it. What a step does is its tip.
 * quiet: another card in the thread is filled.
 */
export function NextCard({ steps, tap, quiet }: { steps: NextStep[]; tap: (label: string) => Tap; quiet?: boolean }) {
  const taps = steps.map((s) => tap(s.label));
  const out = useOffersOut(taps[0]?.chat || '', taps.map((t) => t.key));
  if (out) return null;
  return (
    <nav className="next-card open" aria-label="Next">
      {steps.map((s, i) => (
        <TapButton key={s.label} tap={taps[i]} className={'choice' + (s.recommended && !quiet ? ' rec' : '')} tip={s.line || undefined}>
          {nextIcon(s.label) && <Icon name={nextIcon(s.label)!} size={16} />}
          <b>{s.label}</b>
        </TapButton>
      ))}
    </nav>
  );
}

/** Suggestions under a reply in a crew's own chat. queued: the keys of offers that wait in the queue, which stand there instead. */
export function IdeaRow({ steps, tap, queued = [], className = '' }: { steps: NextStep[]; tap: (label: string) => Tap; queued?: string[]; className?: string }) {
  const taps = steps.map((s) => tap(s.label));
  const out = useOffersOut(taps[0]?.chat || '', taps.map((t) => t.key));
  if (out || taps.some((t) => queued.includes(t.key))) return null;
  return (
    <div className={'next ' + className}>
      {steps.map((s, i) => <TapButton key={s.label} tap={taps[i]} className="idea" tip={s.line}><span>{s.label}</span></TapButton>)}
    </div>
  );
}
