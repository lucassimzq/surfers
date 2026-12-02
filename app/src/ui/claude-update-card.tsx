import type { ClaudeCardState } from '../shared/types';

/** What the gear's Claude Code card says in each state (claude-update.tsx places it). */
export function UpdateCard({ s, onUpdate, onLater, onClose, onSettings }: { s: ClaudeCardState; onUpdate: () => void; onLater: (version: string) => void; onClose: () => void; onSettings: () => void }) {
  if (s.kind === 'offer')
    return (
      <>
        <h4><span className="sdot" aria-hidden="true" />Claude Code {s.latest} is out</h4>
        <p>
          {s.current ? `You have ${s.current}. ` : ''}
          {s.canUpdate ? 'Running tasks keep going; their next turn uses the new version.' : 'The app can’t tell how Claude Code was installed. Update it the way you installed it.'}
        </p>
        <div className="cc-actions">
          <button className="linkbtn" style={{ marginRight: 'auto', fontSize: 13 }} onClick={onSettings}>Settings</button>
          <button className="btn small quiet" onClick={() => onLater(s.latest)}>Later</button>
          {s.canUpdate && <button className="btn small" onClick={onUpdate} data-cc-update>Update</button>}
        </div>
      </>
    );
  if (s.kind === 'updating')
    return (
      <>
        <h4>Updating Claude Code…</h4>
        <span className="cc-bar" role="progressbar" aria-label="Updating Claude Code"><i /></span>
        <p className="faint">Usually under a minute. You can keep working.</p>
      </>
    );
  if (s.kind === 'done')
    return (
      <h4 className="cc-done">
        <span className="cc-check" aria-hidden="true">✓</span>
        <span>Claude Code {s.version} · Updated. <span className="cc-quiet">New turns use it.</span></span>
      </h4>
    );
  return (
    <>
      <h4>Couldn’t update Claude Code</h4>
      <p>{s.error}</p>
      <div className="cc-actions">
        <button className="btn small quiet" onClick={onClose}>Close</button>
        <button className="btn small quiet" onClick={onUpdate}>Try again</button>
        <button className="btn small" onClick={onSettings}>Open Settings</button>
      </div>
    </>
  );
}
