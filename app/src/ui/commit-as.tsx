import { useEffect, useState, type ReactNode } from 'react';
import type { CommitAs, CommitAsView, Project } from '../shared/types';
import type { Ctx } from './App';
import { api } from './api';
import { Foam } from './surf';
import { MAC } from './platform';

/** The project's Commits as, loaded for its Details row and page. Reloads when the setting or its folders change. */
export function useCommitAs(project: Project): [CommitAsView | null, (v: CommitAsView) => void] {
  const [view, setView] = useState<CommitAsView | null>(null);
  const key = [project.id, JSON.stringify(project.commitAs || null), project.commitRefused || '', project.folders.map((f) => f.path).join('|')].join('\n');
  useEffect(() => {
    let live = true;
    api<CommitAsView>('GET', `/api/projects/${project.id}/commit-as`).then(
      (v) => live && setView(v),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [key]);
  return [view, setView];
}

/** The Details row's value: the name in use, with a warning mark when GitHub would refuse the email. */
export function commitAsLabel(view: CommitAsView | null): ReactNode {
  if (!view) return '…';
  return (
    <>
      {view.warn && <span className="ca-warn-mark" aria-label="Needs a look" />}
      <span>{view.current.name}</span>
    </>
  );
}

/** A name over its email, as a choice's second line. */
function Who({ name, email }: { name: string; email: string }) {
  return (
    <span className="ca-who">
      <span>{name}</span>
      <span className="mono">{email}</span>
    </span>
  );
}

/** Details, More, Commits as: who the project's commits are by, for the app and its agents alike. */
export function CommitAsPage({ ctx, project }: { ctx: Ctx; project: Project }) {
  const [view, setView] = useCommitAs(project);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!view || editing) return;
    const s = view.setting;
    setName(s.use === 'custom' ? s.name || '' : view.current.name);
    setEmail(s.use === 'custom' ? s.email || '' : view.current.email);
  }, [view, editing]);
  if (!view) return <Foam rows={2} />;
  const save = (v: CommitAs) => ctx.run(async () => setView(await api<CommitAsView>('PUT', `/api/projects/${project.id}/commit-as`, v)));
  const use = editing ? 'custom' : view.setting.use;
  const choice = (on: boolean, title: string, sub: ReactNode, pick: () => void, disabled = false) => (
    <button className="grow cp-choice" role="radio" aria-checked={on} disabled={disabled} onClick={() => !on && pick()}>
      <span className="cm-radio" />
      <span className="frow-name cp-col">
        <b>{title}</b>
        {sub}
      </span>
    </button>
  );
  const saveCustom = () => {
    if (!name.trim() || !email.trim()) return;
    if (view.setting.use === 'custom' && view.setting.name === name.trim() && view.setting.email === email.trim()) return setEditing(false);
    void save({ use: 'custom', name: name.trim(), email: email.trim() }).then(() => setEditing(false));
  };
  return (
    <div data-commit-as>
      <div className="group" role="radiogroup" aria-label="Commits as">
        {choice(
          use === 'git',
          'Your git settings',
          view.git.name || view.git.email ? <Who name={view.git.name || 'No name'} email={view.git.email || 'No email'} /> : <span>Not set on this {MAC}</span>,
          () => (setEditing(false), void save({ use: 'git' })),
        )}
        {choice(
          use === 'github',
          'Your GitHub private address',
          view.github ? <Who name={view.github.name} email={view.github.email} /> :<span>Sign in to GitHub in Settings, Accounts to use it.</span>,
          () => (setEditing(false), void save({ use: 'github' })),
          !view.github,
        )}
        {choice(use === 'custom', 'Custom', <span>A name and email of your choice.</span>, () => setEditing(true))}
        {use === 'custom' && (
          <div className="grow cp-stack ca-fields">
            <input className="cp-cmd" aria-label="Name on commits" placeholder="Name" value={name} onChange={(e) => (setEditing(true), setName(e.target.value))} onKeyDown={(e) => e.key === 'Enter' && saveCustom()} />
            <input className="cp-cmd mono" aria-label="Email on commits" placeholder="Email, like name@example.com" type="email" value={email} onChange={(e) => (setEditing(true), setEmail(e.target.value))} onKeyDown={(e) => e.key === 'Enter' && saveCustom()} />
            {editing && (
              <button className="btn ca-save" disabled={!name.trim() || !email.trim()} onClick={saveCustom}>
                Save
              </button>
            )}
          </div>
        )}
      </div>
      {view.warn && (
        <div className="ca-warn" role="alert">
          <span>{view.warn}</span>
          {view.github && view.setting.use !== 'github' && (
            <button className="btn" onClick={() => (setEditing(false), void save({ use: 'github' }))}>
              Use private address
            </button>
          )}
        </div>
      )}
      <p className="cp-note">
        Every commit this crew member makes uses <b className="mono">{view.current.name} &lt;{view.current.email}&gt;</b>: the agents' and the app's own. You can also ask the agent in chat to change it.
      </p>
      {view.hint && <p className="cp-note">{view.hint}</p>}
    </div>
  );
}
