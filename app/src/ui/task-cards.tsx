import type { NextStep, Task } from '../shared/types';
import { checklistCount, stepAction, uniqueSteps } from '../shared/next-steps';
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

/** "Merge PR #147" is Merge on the button: the task it is in says which. Its full words are its label and what is sent. */
const shortStep = (label: string) => label.replace(/^(Merge) PRs? #\d+(?:(?:, | and )#\d+)*(?= when checks pass$|$)/, '$1');

/**
 * What to do now, under a task's last reply: one row of buttons, the first filled. A tap waits two seconds with Undo,
 * then sends the step as your message (tap.tsx), and the row goes with it. What a step does is its tip.
 * merge: Merge, when the steps don't offer it themselves. changes: opens what it changed, right after the step for it.
 * beside: the changes stand beside this chat, with their own Merge on top, so the row leaves both out. quiet: another card in the thread is filled.
 */
export function NextCard({ steps, tap, merge, changes, beside, quiet }: { steps: NextStep[]; tap: (label: string) => Tap; merge?: { tap: Tap; tip: string }; changes?: { open: () => void; tip?: string }; beside?: boolean; quiet?: boolean }) {
  const all = uniqueSteps(steps).map((s) => ({ s, tap: tap(s.label), ship: !!stepAction(s.label) }));
  const out = useOffersOut(all[0]?.tap.chat || merge?.tap.chat || '', [...all.map((x) => x.tap.key), ...(merge ? [merge.tap.key] : [])]);
  const shown = out ? [] : all.filter((x) => !(beside && x.ship));
  const ship = shown.filter((x) => x.ship);
  const ideas = shown.filter((x) => !x.ship);
  const showMerge = !!merge && !out && !beside;
  const showChanges = !!changes && !beside;
  if (!shown.length && !showMerge && !showChanges) return null;
  const button = ({ s, tap: t }: (typeof all)[number], i: number) => (
    <TapButton key={s.label} tap={t} className={'btn small' + (s.recommended && i === 0 && !showMerge && !quiet ? '' : ' quiet')} label={s.label} tip={s.line || undefined}>{shortStep(s.label)}</TapButton>
  );
  return (
    <nav className="next-card open" aria-label="Next">
      {showMerge && <TapButton tap={merge.tap} className="btn small" tip={merge.tip}>Merge</TapButton>}
      {ship.map(button)}
      {showChanges && <button type="button" className="btn small quiet" data-changes data-tip={changes.tip} onClick={changes.open}>Changes</button>}
      {ideas.map((x) => button(x, ship.length ? 1 : 0))}
    </nav>
  );
}

/** Suggestions under a reply in a crew's own chat. queued: the keys of offers that wait in the queue, which stand there instead. */
export function IdeaRow({ steps: given, tap, queued = [], className = '' }: { steps: NextStep[]; tap: (label: string) => Tap; queued?: string[]; className?: string }) {
  const steps = uniqueSteps(given);
  const taps = steps.map((s) => tap(s.label));
  const out = useOffersOut(taps[0]?.chat || '', taps.map((t) => t.key));
  if (out || taps.some((t) => queued.includes(t.key))) return null;
  return (
    <div className={'next ' + className}>
      {steps.map((s, i) => <TapButton key={s.label} tap={taps[i]} className="idea" tip={s.line}><span>{s.label}</span></TapButton>)}
    </div>
  );
}
