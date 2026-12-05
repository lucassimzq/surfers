import { useEffect, useState } from 'react';
import type { Project } from '../shared/types';
import { Icon } from './ui';
import type { Ctx } from './App';
import { NoSandbox, SandboxScreen, clearComputerHandoff, useComputerHandoff, useProjectComputer } from './computers';
import { ProjectRoutinesPage } from './routines';

/**
 * The project's sandbox. In the side panel's Computer tab you watch it; Take control lets your clicks through and
 * Open large shows it in the chat's place. Large, it has buttons to go back to the panel or close it.
 */
export function ComputerPane(props: { ctx: Ctx; project: Project; large?: boolean; onLarge: () => void; onClose: () => void }) {
  const { ctx, project, large } = props;
  const computer = useProjectComputer(project);
  const rawHandoff = useComputerHandoff();
  // Keep handoff active only while its task still waits on that question.
  const handoff = rawHandoff && rawHandoff.projectId === project.id && ctx.snap.tasks.some((t) => t.id === rawHandoff.taskId && t.status === 'needs' && t.question?.id === rawHandoff.questionId) ? rawHandoff : null;
  const [driving, setDriving] = useState(false);
  const running = computer?.sandbox?.state === 'running';
  useEffect(() => {
    if (handoff && running) setDriving(true);
    else if (!running) setDriving(false);
  }, [computer?.key, running, handoff?.questionId]);
  useEffect(() => {
    if (rawHandoff && rawHandoff.projectId === project.id && !handoff) clearComputerHandoff();
  }, [rawHandoff, handoff, project.id]);
  const corner = large ? (
    <span className="b-corner">
      <button className="iconbtn" aria-label="Show in the panel" title="Show in the panel" onClick={props.onLarge}>
        <Icon name="collapse" size={16} />
      </button>
      <button className="iconbtn" aria-label="Close sandbox" title="Close" onClick={props.onClose}>
        <Icon name="close" size={16} />
      </button>
    </span>
  ) : null;
  if (!computer) {
    const empty = <NoSandbox ctx={ctx} project={project} corner={corner} onClose={props.onClose} />;
    return large ? empty : (
      <div className="pn-computer">
        {empty}
        <div className="pn-routines">
          <ProjectRoutinesPage ctx={ctx} project={project} />
        </div>
      </div>
    );
  }
  const activeDrive = large || driving || !!handoff;
  const screen = (
    <SandboxScreen
      ctx={ctx}
      project={project}
      picked={computer}
      corner={corner}
      watch={!activeDrive}
      driving={!large && (driving || !!handoff)}
      handoff={handoff}
      onHandoffDone={() => setDriving(false)}
    />
  );
  if (large) return screen;
  return (
    <div className="pn-computer">
      {screen}
      {/* Ego mode: you watch and take over in Ego Lite itself, so there's no screen to drive here. */}
      {!computer.sandbox?.egoTools && <div className="pn-acts">
        {running && !handoff && (
          <button className="btn small quiet" aria-pressed={driving} onClick={() => setDriving((d) => !d)}>
            {driving ? 'Hand back' : 'Take control'}
          </button>
        )}
        <button className="btn small quiet" onClick={props.onLarge}>Open large</button>
      </div>}
      <div className="pn-routines">
        <ProjectRoutinesPage ctx={ctx} project={project} />
      </div>
    </div>
  );
}
