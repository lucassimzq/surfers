import { useEffect, useRef, useState, type ReactNode } from 'react';
import { backdropRef } from './backdrop';
import type { AgentId, ClaudeCodeUpdateView, Effort, Folder, GitHubAppStatus, GitHubDeviceState, GitHubRepoItem, Group, Project } from '../shared/types';
import { DEFAULT_EFFORT, agentLabel, defaultModel, modelName, pickEffort } from '../shared/types';
import { accessoryOf, avatarOf, defaultAccessoryOf, suggestAvatar, type AvatarId } from '../shared/avatars';
import { hasDirectChat, unassignedOnGroupDelete } from '../shared/active-chats';
import { Avatar, AvatarGrid } from './avatar';
import type { Ctx } from './App';
import { api } from './api';
import { useEscape } from './escape';
import { elapsed } from './install-bar';
import { confirmFirst, toast, toastError } from './menu';
import { Icon } from './ui';
import { AgentMark, AgentModelFields, modelsOf, useAgents } from './agents';
import { DevicesSettings, YourAccount } from './devices-settings';
import { keys, vault, MAC, shortHome, homeExample } from './platform';

const HOST_LABEL: Record<Folder['host'], string> = { github: 'GitHub', bitbucket: 'Bitbucket', other: 'Other host', none: 'Local only' };

function hostText(f: Folder) {
  return f.isGit ? HOST_LABEL[f.host] : 'Read only';
}

/** Folder rows in one group, with Add folder as the last row. */
/** `onRemoved` runs after a folder was taken out and saved, so Project settings can offer Undo. */
export function FolderRows({ ctx, folders, onChange, onRemoved }: { ctx: Ctx; folders: Folder[]; onChange: (f: Folder[]) => Promise<unknown> | void; onRemoved?: (f: Folder, at: number) => void }) {
  const [typing, setTyping] = useState(false);
  const [path, setPath] = useState('');
  const add = async (f: Folder) => {
    if (folders.some((x) => x.path === f.path)) return;
    await onChange([...folders, f]);
  };
  const pick = async () => {
    if (!ctx.acc.canPickFolder) return setTyping(true);
    await ctx.run(async () => {
      const r = await api<Folder & { cancelled?: boolean }>('POST', '/api/folders/pick');
      if (!r.cancelled) await add(r);
    });
  };
  const submit = async () => {
    if (!path.trim()) return;
    const ok = await ctx.run(async () => add(await api<Folder>('POST', '/api/folders/describe', { path })));
    if (ok) {
      setPath('');
      setTyping(false);
    }
  };
  return (
    <div className="group">
      {folders.map((f) => (
        <div key={f.path} className="grow">
          <span className="faint" style={{ display: 'flex' }}><Icon name="folder" size={16} sw={1.4} /></span>
          <span className="frow-name" title={f.path}><b>{f.name}</b><span>{shortHome(f.path)}</span></span>
          <span className="faint" style={{ fontSize: 13, flex: 'none' }}>{hostText(f)}</span>
          <button
            className="x"
            aria-label={'Remove ' + f.name}
            onClick={async () => {
              const at = folders.indexOf(f);
              if ((await onChange(folders.filter((x) => x.path !== f.path))) !== false) onRemoved?.(f, at);
            }}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
      {typing ? (
        <div className="grow">
          <span className="faint" style={{ display: 'flex' }}><Icon name="folder" size={16} sw={1.4} /></span>
          <label className="sr" htmlFor="fp">Folder path</label>
          <input id="fp" autoFocus placeholder={homeExample('code/my-repo')} value={path} onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => (e.key === 'Enter' ? void submit() : e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setTyping(false)))} />
          <button className="btn small" disabled={!path.trim()} onClick={() => void submit()}>Add</button>
        </div>
      ) : (
        <div className="grow">
          <button className="linkbtn" onClick={() => void pick()}><Icon name="plus" size={16} />Add folder</button>
        </div>
      )}
    </div>
  );
}

export function Dialog({ label, onClose, children, width, closing }: { label: string; onClose: () => void; children: ReactNode; width?: number; closing?: boolean }) {
  useEscape(!closing, onClose);
  return (
    <div ref={backdropRef} className={'backdrop' + (closing ? ' closing' : '')} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={label} style={width ? { width } : undefined}>
        {children}
      </div>
    </div>
  );
}

/** "Cloning… 40 s": a big repo takes a while, so the button shows the clone is still going. */
function Cloning({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <>{now - since < 3000 ? 'Cloning…' : `Cloning… ${elapsed(now - since)}`}</>;
}

/** 1-step repo clone (from GitHub CLI list or any git URL) and local folder picker. */
export function RepoAttachPicker({
  ctx,
  folders,
  onChange,
}: {
  ctx: Ctx;
  folders: Folder[];
  onChange: (next: Folder[]) => Promise<unknown> | void;
}) {
  const [mode, setMode] = useState<'github' | 'url' | 'local'>('github');
  const [repos, setRepos] = useState<GitHubRepoItem[] | null>(null);
  const [query, setQuery] = useState('');
  const [url, setUrl] = useState('');
  const [dest, setDest] = useState(homeExample('code'));
  const [cloning, setCloning] = useState<string | null>(null);
  const [cloneAt, setCloneAt] = useState(0);

  useEffect(() => {
    if (mode !== 'github' || repos !== null) return;
    let alive = true;
    api<{ repos: GitHubRepoItem[] }>('GET', '/api/github/repos?limit=40')
      .then((r) => alive && setRepos(r.repos || []))
      .catch(() => alive && setRepos([]));
    return () => {
      alive = false;
    };
  }, [mode, repos]);

  const cloneAndAdd = async (repoUrl: string, label?: string) => {
    if (!repoUrl.trim() || cloning) return;
    setCloning(label || repoUrl);
    setCloneAt(Date.now());
    try {
      const f = await api<Folder>('POST', '/api/folders/clone', { url: repoUrl.trim(), dest: dest.trim() || undefined });
      if (!folders.some((x) => x.path === f.path)) await onChange([...folders, f]);
      toast(`Attached ${f.name}`);
      setUrl('');
    } catch (e) {
      toastError((e as Error).message);
    } finally {
      setCloning(null);
    }
  };

  const filtered = (repos || []).filter((r) => !query.trim() || r.fullName.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div className="repo-pick">
      <div className="seg-bar" role="tablist" aria-label="How to attach a folder or repository">
        <button type="button" role="tab" aria-selected={mode === 'github'} className={mode === 'github' ? 'on' : ''} onClick={() => setMode('github')}>GitHub</button>
        <button type="button" role="tab" aria-selected={mode === 'url'} className={mode === 'url' ? 'on' : ''} onClick={() => setMode('url')}>Clone URL</button>
        <button type="button" role="tab" aria-selected={mode === 'local'} className={mode === 'local' ? 'on' : ''} onClick={() => setMode('local')}>Local folder</button>
      </div>

      {mode === 'local' && <FolderRows ctx={ctx} folders={folders} onChange={onChange} />}

      {mode === 'url' && (
        <div className="group">
          <div className="grow nb-field">
            <label className="lbl" htmlFor="clone-url">Git URL (GitHub, GitLab, Bitbucket, SSH)</label>
            <input
              id="clone-url"
              className="mono"
              placeholder="https://github.com/owner/repo.git"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void cloneAndAdd(url)}
            />
          </div>
          <div className="grow">
            <span className="faint" style={{ fontSize: 13 }}>Clone into</span>
            <input className="mono" style={{ maxWidth: 160, textAlign: 'right' }} value={dest} onChange={(e) => setDest(e.target.value)} aria-label="Clone destination" />
            <button type="button" className="btn small" disabled={!url.trim() || !!cloning} onClick={() => void cloneAndAdd(url)}>
              {cloning ? <Cloning since={cloneAt} /> : 'Clone & add'}
            </button>
          </div>
        </div>
      )}

      {mode === 'github' && (
        <div className="group">
          <div className="grow">
            <Icon name="search" size={14} />
            <input placeholder="Filter your GitHub repos…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter GitHub repositories" />
          </div>
          {repos === null ? (
            <div className="grow"><span className="faint">Loading repos via gh CLI…</span></div>
          ) : !filtered.length ? (
            <div className="grow">
              <span className="faint">{repos.length ? 'No matching repos.' : 'Sign in to GitHub under Settings › Account (gh CLI), or use Clone URL.'}</span>
            </div>
          ) : (
            <div className="gh-repo-list">
              {filtered.slice(0, 12).map((r) => {
                const already = folders.some((f) => f.owner && f.repo && `${f.owner}/${f.repo}`.toLowerCase() === r.fullName.toLowerCase());
                return (
                  <div key={r.fullName} className="grow">
                    <span className="frow-name">
                      <b>{r.fullName}</b>
                      {r.description && <span>{r.description}</span>}
                    </span>
                    <button
                      type="button"
                      className={'btn small' + (already ? ' quiet' : '')}
                      disabled={already || !!cloning}
                      onClick={() => void cloneAndAdd(r.url, r.fullName)}
                    >
                      {already ? 'Added' : cloning === r.fullName ? <Cloning since={cloneAt} /> : 'Clone'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * New bot: a face, a name and what it should do. Folders/repos stay folded by default so personal crew
 * setup stays effortless; dev crew can expand to pick or clone a repo in one step.
 */
/** What you typed in New crew member or New group, kept when the dialog closes without adding, for the next time it opens. */
const botDraft: { name: string; job: string; picked: AvatarId | null } = { name: '', job: '', picked: null };
const groupDraft: { name: string; about: string; members: string[] } = { name: '', about: '', members: [] };

export function NewBot({ ctx, project, closing, onClose, onCreated }: {
  ctx: Ctx;
  /** Opened from Projects: the same crew member, asked for with its code folder first, since a repo is what makes it a project. */
  project?: boolean;
  closing?: boolean;
  onClose: () => void;
  onCreated: (p: Project) => void;
}) {
  const [name, setName] = useState(botDraft.name);
  const [job, setJob] = useState(botDraft.job);
  const [faces, setFaces] = useState(false);
  const [more, setMore] = useState(false);
  const [runsOpen, setRunsOpen] = useState(false);
  const [reposOpen, setReposOpen] = useState(!!project);
  const [folders, setFolders] = useState<Folder[]>([]);
  const agents = useAgents();
  const [pick, setPick] = useState<{ agent: AgentId; model: string; effort: Effort } | null>(null);
  const def = agents.view?.default || 'claude';
  const first = defaultModel(modelsOf(agents.view, def));
  const { agent, model, effort } = pick || { agent: def, model: first?.id || '', effort: pickEffort(first, DEFAULT_EFFORT) };
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<AvatarId | null>(botDraft.picked);
  useEffect(() => void Object.assign(botDraft, { name, job, picked }), [name, job, picked]);
  // Esc with the face or model picker open closes that picker only, one layer per Esc (escape.ts).
  useEscape(faces || runsOpen, () => {
    if (runsOpen) setRunsOpen(false);
    else setFaces(false);
    return true;
  });
  const avatar = picked || suggestAvatar(name + ' ' + job);
  const create = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    await ctx.run(async () => {
      const made = await api<Project>('POST', '/api/projects', {
        name,
        kind: 'bot',
        job: job.trim() || undefined,
        folders: folders.map((f) => f.path),
        agent,
        model,
        effort,
        avatar,
      });
      Object.assign(botDraft, { name: '', job: '', picked: null });
      onCreated(made);
    });
    setBusy(false);
  };
  return (
    <Dialog label={project ? 'New project' : 'New crew member'} onClose={onClose} closing={closing}>
      <h1>{project ? 'New project' : 'New crew member'}</h1>
      <div className="nb-face">
        <button type="button" className="nb-face-btn" aria-label="Change face" aria-expanded={faces} onClick={() => setFaces(!faces)}>
          <Avatar id={avatar} size={56} bump={avatar} />
        </button>
      </div>
      {faces && (
        <div className="nb-faces">
          <AvatarGrid value={avatar} size={40} labels={false} cols={6} onPick={(a) => setPicked(a)} />
        </div>
      )}
      <div className="group">
        <div className="grow nb-field">
          <label className="lbl" htmlFor="np-name">Name</label>
          <input id="np-name" autoFocus placeholder={project ? 'Surfers app' : 'Surfers finance'} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void create()} />
        </div>
        <div className="grow nb-field nb-job">
          <label className="lbl" htmlFor="np-job">What should it do? <span className="faint">· optional</span></label>
          <textarea id="np-job" rows={3} placeholder={project ? 'Build and look after the Surfers app: fix bugs, add features and open pull requests.' : 'Keep the books for Surfers: sort expenses each month and chase missing receipts.'} value={job} onChange={(e) => setJob(e.target.value)} />
        </div>
      </div>
      <div className="group">
        <div className="grow">
          <Icon name="folder" size={16} sw={1.4} />
          <span className="frow-name">
            <b>{project ? 'Code folder' : 'Folders or git repos'}</b>
            <span>{folders.length ? folders.map((f) => f.name).join(', ') : project ? 'Add its git repo. Without one it joins Crews' : 'Optional. Attach a repo now or let it ask later'}</span>
          </span>
          <button type="button" className="btn small quiet" aria-expanded={reposOpen} onClick={() => setReposOpen(!reposOpen)}>
            {reposOpen ? 'Done' : folders.length ? 'Edit' : 'Add'}
          </button>
        </div>
      </div>
      {reposOpen && <RepoAttachPicker ctx={ctx} folders={folders} onChange={setFolders} />}
      <button type="button" className="linkbtn nb-more" aria-expanded={more} onClick={() => setMore((v) => !v)}>{more ? 'Fewer options' : 'More options'}</button>
      {more && (
        <>
          <div className="group">
            <div className="grow" data-runs-on>
              <AgentMark id={agent} />
              <span className="frow-name"><b>Runs on {agentLabel(agent)}</b><span>{modelName(agent, model, modelsOf(agents.view, agent)) + (agent === def ? ' · your default' : '')}</span></span>
              <button type="button" className="btn small quiet" aria-expanded={runsOpen} onClick={() => setRunsOpen(!runsOpen)}>{runsOpen ? 'Done' : 'Change'}</button>
            </div>
          </div>
          {runsOpen && (
            <div className="np-agent">
              <AgentModelFields view={agents.view} agent={agent} model={model} effort={effort} onChange={setPick} idPrefix="np" folded={false} />
            </div>
          )}
        </>
      )}
      <div className="actions">
        <button className="btn quiet" onClick={onClose}>Cancel</button>
        {/* Greyed out until it has a name: the tip says so, since nothing else on the form does. */}
        <span className="tip-wrap" data-tip={!name.trim() ? 'Give it a name first' : undefined}>
          <button className="btn" disabled={!name.trim() || busy} onClick={() => void create()}>{project ? 'Add project' : 'Add to crew'}</button>
        </span>
      </div>
    </Dialog>
  );
}

/**
 * New group (or edit group): a name, what it's for, and which crew members are in it.
 * Supports creating brand-new crew members inline (hidden from the sidebar until DMed directly),
 * so setting up a group never leaves dead 0-message rows in the left sidebar.
 */
export function NewGroup({ ctx, group, closing, onClose, onSaved }: { ctx: Ctx; group?: Group; closing?: boolean; onClose: () => void; onSaved: (g: Group) => void }) {
  const [name, setName] = useState(group ? group.name : groupDraft.name);
  const [about, setAbout] = useState(group ? group.about || '' : groupDraft.about);
  const [members, setMembers] = useState<string[]>(group ? group.members : groupDraft.members.filter((id) => ctx.snap.projects.some((p) => p.id === id)));
  useEffect(() => {
    if (!group) Object.assign(groupDraft, { name, about, members });
  }, [group, name, about, members]);
  const [added, setAdded] = useState<Project[]>([]);
  const [creating, setCreating] = useState(() => ctx.snap.projects.length === 0);
  const [newName, setNewName] = useState('');
  const [newJob, setNewJob] = useState('');
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [busy, setBusy] = useState(false);

  const bots = [...ctx.snap.projects, ...added.filter((a) => !ctx.snap.projects.some((p) => p.id === a.id))];
  const toggle = (id: string) => setMembers((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));

  const createInlineCrew = async () => {
    const trimmed = newName.trim();
    if (!trimmed || creatingBusy) return;
    setCreatingBusy(true);
    await ctx.run(async () => {
      const avatar = suggestAvatar(trimmed + ' ' + newJob);
      const created = await api<Project>('POST', '/api/projects', {
        name: trimmed,
        kind: 'bot',
        job: newJob.trim() || undefined,
        folders: [],
        avatar,
        hiddenFromSidebar: true,
      });
      setAdded((prev) => [...prev, created]);
      setMembers((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
      setNewName('');
      setNewJob('');
      setCreating(false);
    });
    setCreatingBusy(false);
  };

  const save = async () => {
    if (!name.trim() || !members.length || busy) return;
    setBusy(true);
    await ctx.run(async () => {
      const saved = await api<Group>(group ? 'PATCH' : 'POST', group ? `/api/groups/${group.id}` : '/api/groups', { name, about, members });
      if (!group) Object.assign(groupDraft, { name: '', about: '', members: [] });
      onSaved(saved);
    });
    setBusy(false);
  };

  const newAvatar = suggestAvatar(newName + ' ' + newJob);
  return (
    <Dialog label={group ? 'Group settings' : 'New group'} onClose={onClose} closing={closing}>
      <h1>{group ? group.name : 'New group'}</h1>
      <div className="group">
        <div className="grow nb-field">
          <label className="lbl" htmlFor="ng-name">Name</label>
          <input id="ng-name" autoFocus={!group} placeholder="Surfers team" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
        </div>
        <div className="grow nb-field">
          <label className="lbl" htmlFor="ng-about">What's it for? <span className="faint">· optional</span></label>
          <input id="ng-about" placeholder="Building and launching Surfers" value={about} onChange={(e) => setAbout(e.target.value)} />
        </div>
      </div>
      <div>
        <div className="gcap">
          <span>Crew in this group</span>
          <span>{members.length ? `${members.length} selected` : 'Pick at least one'}</span>
        </div>
        <div className="group ng-members">
          {bots.map((b) => (
            <label key={b.id} className="grow np-folder" data-member={b.name}>
              <Avatar id={avatarOf(b)} accessory={accessoryOf(b)} size={28} />
              <span className="frow-name"><b>{b.name}</b><span>{b.job || (b.folders.length ? b.folders.map((f) => f.name).join(', ') : 'No job written yet')}</span></span>
              <input type="checkbox" className="np-check" aria-label={'Add ' + b.name} checked={members.includes(b.id)} onChange={() => toggle(b.id)} />
            </label>
          ))}
          {creating ? (
            <div className="grow ng-inline-new" data-inline-crew>
              <div className="ng-inline-top">
                <Avatar id={newAvatar} accessory={defaultAccessoryOf(newAvatar)} size={28} />
                <input
                  autoFocus={bots.length > 0}
                  placeholder="New crew member name"
                  aria-label="New crew member name"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void createInlineCrew();
                    } else if (e.key === 'Escape' && bots.length > 0) {
                      e.preventDefault();
                      e.stopPropagation();
                      setCreating(false);
                    }
                  }}
                />
              </div>
              <input
                className="ng-inline-job"
                placeholder="What should it do? (optional)"
                aria-label="What should it do"
                value={newJob}
                onChange={(e) => setNewJob(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void createInlineCrew();
                  }
                }}
              />
              <div className="ng-inline-foot">
                <span className="faint">Added to this group without cluttering your sidebar.</span>
                <span className="row" style={{ gap: 6 }}>
                  {bots.length > 0 && (
                    <button type="button" className="btn small quiet" onClick={() => setCreating(false)}>Cancel</button>
                  )}
                  <button type="button" className="btn small" disabled={!newName.trim() || creatingBusy} onClick={() => void createInlineCrew()}>
                    {creatingBusy ? 'Adding…' : 'Add'}
                  </button>
                </span>
              </div>
            </div>
          ) : (
            <div className="grow">
              <button type="button" className="linkbtn" onClick={() => setCreating(true)} data-add-inline-crew>
                <Icon name="plus" size={15} />
                New crew member
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="actions">
        <button className="btn quiet" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={!name.trim() || !members.length || busy} onClick={() => void save()}>{group ? 'Save' : 'Create group'}</button>
      </div>
    </Dialog>
  );
}

/**
 * Smart Delete Group dialog (Model 1): leaves no ambiguity about what happens to crew members.
 * Safe crew (in other groups or with direct chats) are untouched. Unassigned crew (only in this group, 0 DMs)
 * can either be kept out of the sidebar (reachable in + New, Add crew, ⌘K) or deleted along with the group.
 */
export function DeleteGroupDialog({
  ctx,
  group,
  closing,
  onClose,
  onDeleted,
}: {
  ctx: Ctx;
  group: Group;
  closing?: boolean;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { safe, unassigned } = unassignedOnGroupDelete(group, ctx.snap);
  const [mode, setMode] = useState<'keep' | 'delete'>('keep');
  const [busy, setBusy] = useState(false);
  const threadCount = (ctx.snap.threads || []).filter((th) => th.groupId === group.id).length;

  const reasonOf = (p: Project) => {
    const others = (ctx.snap.groups || []).filter((g) => g.id !== group.id && g.members.includes(p.id));
    const hasDm = hasDirectChat(p, ctx.snap.messages, ctx.snap.tasks);
    if (others.length && hasDm) return `In ${others[0].name} · direct chat`;
    if (others.length) return `Also in ${others[0].name}`;
    return 'Has a direct chat';
  };

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    const ok = await ctx.run(async () => {
      await api('DELETE', `/api/groups/${group.id}`, {
        deleteCrew: mode === 'delete' ? unassigned.map((p) => p.id) : [],
        keepHidden: mode === 'keep',
      });
      toast(`Deleted ${group.name}`);
      onDeleted();
    });
    if (!ok) setBusy(false);
  };

  return (
    <Dialog label={`Delete ${group.name}`} onClose={onClose} closing={closing} width={480}>
      <h1>Delete “{group.name}”?</h1>
      <p className="muted" style={{ margin: 0, fontSize: 14, lineHeight: 1.5 }}>
        {threadCount > 0
          ? `Deletes this group and its ${threadCount} ${threadCount === 1 ? 'thread' : 'threads'}. Your folders and git branches stay.`
          : 'Deletes this group and its Apps. Your folders and git branches stay.'}
      </p>

      {safe.length > 0 && (
        <div>
          <div className="gcap"><span>Crew that stay untouched</span></div>
          <div className="group">
            {safe.map((p) => (
              <div key={p.id} className="grow">
                <Avatar id={avatarOf(p)} accessory={accessoryOf(p)} size={26} />
                <span className="frow-name"><b>{p.name}</b><span>{reasonOf(p)}</span></span>
              </div>
            ))}
          </div>
        </div>
      )}

      {unassigned.length > 0 && (
        <div>
          <div className="gcap">
            <span>Only in this group ({unassigned.length})</span>
            <span>No direct chat</span>
          </div>
          <div className="dg-choices" role="radiogroup" aria-label="What to do with unassigned crew">
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'keep'}
              className={'dg-choice' + (mode === 'keep' ? ' on' : '')}
              onClick={() => setMode('keep')}
            >
              <span className="cm-radio" />
              <span className="dg-choice-body">
                <b>Keep crew</b>
                <span>
                  {unassigned.length === 1
                    ? `${unassigned[0].name} stays out of your sidebar, with its memory intact. Reach it anytime in + New, Add crew, or ${keys('⌘K')}.`
                    : `${unassigned.map((p) => p.name).join(', ')} stay out of your sidebar, with their memory intact. Reach them anytime in + New, Add crew, or ${keys('⌘K')}.`}
                </span>
              </span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'delete'}
              className={'dg-choice danger' + (mode === 'delete' ? ' on' : '')}
              onClick={() => setMode('delete')}
            >
              <span className="cm-radio" />
              <span className="dg-choice-body">
                <b>Delete {unassigned.length === 1 ? unassigned[0].name : `all ${unassigned.length} unassigned crew`} too</b>
                <span>Removes their memory and task copies. Your folders and git branches stay.</span>
              </span>
            </button>
          </div>
        </div>
      )}

      <div className="actions">
        <button className="btn quiet" onClick={onClose}>Cancel</button>
        <button className="btn danger" disabled={busy} onClick={() => void remove()}>
          {busy ? 'Deleting…' : mode === 'delete' && unassigned.length > 0 ? 'Delete group & crew' : 'Delete group'}
        </button>
      </div>
    </Dialog>
  );
}

type AccountKey = 'bitbucket' | 'claude' | 'openai';

const TOKEN_HELP: Record<AccountKey, { href: string; label: string; placeholder: string }> = {
  bitbucket: { href: 'https://id.atlassian.com/manage-profile/security/api-tokens', label: 'Make an API token', placeholder: 'Bitbucket API token' },
  claude: { href: 'https://console.anthropic.com/settings/keys', label: 'Get a key from the Claude Console', placeholder: 'sk-ant-…' },
  openai: { href: 'https://platform.openai.com/api-keys', label: 'Get a key from OpenAI', placeholder: 'sk-…' },
};

/** Account page of Settings: Surfers account, paired devices, and connected Git accounts. */
export function AccountsSection({ ctx }: { ctx: Ctx }) {
  const acc = ctx.acc;
  return (
    <>
      <YourAccount ctx={ctx} />
      <DevicesSettings ctx={ctx} inline />
      <div>
        <div className="gcap"><span>Git accounts</span></div>
        <div className="group">
          <GitHubRow ctx={ctx} />
          {acc.bitbucket.set && <Account ctx={ctx} k="bitbucket" name="Bitbucket" state={acc.bitbucket} />}
        </div>
      </div>
    </>
  );
}

const INSTALL_WORD: Record<ClaudeCodeUpdateView['install'], string> = { native: "Anthropic's installer", npm: 'npm', homebrew: 'Homebrew', unknown: '' };

/**
 * Only when a newer Claude Code is out on your channel: the versions and an Update button. It reads the background
 * check's answer from the snapshot, the same one the gear's dot and card use, so both show the same update.
 * The update runs the way it was installed (claude update, or brew upgrade for Homebrew).
 */
export function ClaudeCodeUpdate({ ctx }: { ctx: Ctx }) {
  useEffect(() => {
    // Settings is open: look again (Claude Code remembers the answer for an hour).
    void api('GET', '/api/accounts/claude-code/update').catch(() => undefined);
  }, []);
  const cc = ctx.snap.claudeCode;
  const u = cc?.update;
  const busy = !!cc?.updating;
  if (!busy && (!u?.available || !u.latest)) return null;
  const update = () =>
    void ctx.run(async () => {
      const r = await api<{ version?: string }>('POST', '/api/accounts/claude-code/update');
      toast('Claude Code updated to ' + (r.version || u?.latest));
      window.dispatchEvent(new Event('surfers-agents'));
    });
  return (
    <div className="group" style={{ marginTop: 8 }}>
      <div className={'grow' + (busy ? '' : ' mcp-warn')}>
        <span className="frow-name" style={{ whiteSpace: 'normal' }}>
          <b className={busy ? 'acct-status work' : undefined}>{busy ? 'Updating Claude Code' : 'Claude Code update available'}</b>
          <span>{busy ? `Updating${u?.latest ? ' to ' + u.latest : ''}${u && INSTALL_WORD[u.install] ? ' with ' + INSTALL_WORD[u.install] : ''}…` : `${u!.current} → ${u!.latest}` + (u!.canUpdate ? '' : '. Update it the way you installed it.')}</span>
        </span>
        {busy ? <span className="faint" style={{ fontSize: 13 }}>Updating…</span> : u!.canUpdate && <button className="btn small" onClick={update}>Update</button>}
      </div>
    </div>
  );
}

function Account({ ctx, k, name, state }: { ctx: Ctx; k: AccountKey; name: string; state: { set: boolean; login?: string } }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [user, setUser] = useState('');
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) first.current?.focus();
  }, [editing]);
  const login = 'login' in state ? state.login : undefined;
  const isKey = k === 'claude' || k === 'openai';
  const sub = !state.set ? (isKey ? 'Not set' : 'Not signed in') : isKey ? (k === 'openai' ? `Saved in ${vault('Keychain')} · billed per image` : `Saved in ${vault('Keychain')}`) : login ? 'Signed in as ' + login : `Token saved in ${vault('Keychain')}`;
  const save = async () => {
    setBusy(true);
    const ok = await ctx.run(async () => {
      await api('POST', '/api/accounts', { name: k, value, user });
      await ctx.refreshAcc();
    });
    setBusy(false);
    if (ok) {
      setEditing(false);
      setValue('');
    }
  };
  const remove = () =>
    confirmFirst({
      title: k === 'openai' ? 'Delete the OpenAI API key?' : `Sign out of ${name}?`,
      body:
        k === 'openai'
          ? `The key is deleted from this ${MAC}. Images then need your ChatGPT sign-in, or a key pasted again.`
          : `The saved ${name} token is deleted from this ${MAC}. To use ${name} again, you paste a token again.`,
      action: k === 'openai' ? 'Delete' : 'Sign out',
      done: k === 'openai' ? 'Deleted the OpenAI API key' : `Signed out of ${name}`,
      run: async () => {
        await api('DELETE', '/api/accounts/' + k);
        await ctx.refreshAcc();
      },
    });
  const help = TOKEN_HELP[k];
  return (
    <>
      <div className="grow">
        <span className="frow-name"><b>{name}</b><span style={{ color: 'var(--ink2)' }}>{sub}</span></span>
        {!editing && (state.set ? (
          k === 'claude' ? (
            <button className="btn small quiet" onClick={() => setEditing(true)}>Change</button>
          ) : (
            <button className="btn small quiet" onClick={remove}>{k === 'openai' ? 'Delete…' : 'Sign out…'}</button>
          )
        ) : (
          <button className={'btn small' + (k === 'openai' ? ' quiet' : '')} onClick={() => setEditing(true)}>{isKey ? 'Add' : 'Sign in'}</button>
        ))}
      </div>
      {editing && (
        <div className="grow" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8, padding: '10px 12px 12px 14px' }}>
          {k === 'bitbucket' && (
            <input ref={first} placeholder="Atlassian email or username" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" style={{ background: 'var(--bg)', borderRadius: 8, padding: '7px 10px' }} />
          )}
          <input
            ref={k === 'bitbucket' ? undefined : first}
            type="password"
            placeholder={help.placeholder}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => (e.key === 'Enter' ? void save() : e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setEditing(false)))}
            autoComplete="off"
            style={{ background: 'var(--bg)', borderRadius: 8, padding: '7px 10px' }}
          />
          <div className="row">
            <a href={help.href} target="_blank" rel="noreferrer" className="muted" style={{ fontSize: 13, flex: 1 }}>{help.label}</a>
            <button className="btn small quiet" onClick={() => setEditing(false)}>Cancel</button>
            <button className="btn small" disabled={!value.trim() || busy} onClick={() => void save()}>{busy ? 'Checking…' : 'Save'}</button>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * GitHub is the GitHub CLI's sign-in, the one your agents use too. Signed in: who, no sign-out here (that would sign
 * the agents out as well). Not installed: where to get gh. Otherwise the sign-in below.
 */
function GitHubRow({ ctx }: { ctx: Ctx }) {
  const gh = ctx.acc.github;
  if (gh.set) {
    return (
      <>
        <div className="grow">
          <span className="frow-name"><b>GitHub</b><span style={{ color: 'var(--ink2)' }}>{gh.login ? 'Signed in as ' + gh.login : 'Signed in'} · shared with the gh CLI</span></span>
        </div>
        <GitHubInstantRow ctx={ctx} />
      </>
    );
  }
  if (!gh.gh) {
    return (
      <div className="grow">
        <span className="frow-name"><b>GitHub</b><span style={{ color: 'var(--ink2)' }}>Needs the GitHub CLI (gh)</span></span>
        <a className="btn small" href="https://cli.github.com" target="_blank" rel="noreferrer">Get gh</a>
      </div>
    );
  }
  return <GitHubSignIn ctx={ctx} />;
}

/** 1-click Surfers GitHub App row under GitHub: enables E2E-sealed <1s PR webhooks through Relay. */
function GitHubInstantRow({ ctx }: { ctx: Ctx }) {
  const [st, setSt] = useState<GitHubAppStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    void api<GitHubAppStatus>('GET', '/api/github/app').then(setSt, () => undefined);
  };

  useEffect(() => {
    load();
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const enable = async () => {
    setBusy(true);
    try {
      await api<{ url: string }>('POST', '/api/github/app/install');
      toast('Finish installing the Surfers app on GitHub, then return here');
    } catch (e) {
      toastError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async (ids: string[]) => {
    setBusy(true);
    try {
      let last: GitHubAppStatus | null = null;
      for (const id of ids) last = await api<GitHubAppStatus>('DELETE', `/api/github/app/${encodeURIComponent(id)}`);
      if (last) setSt(last);
      toast('Instant PR updates turned off · using smart polling');
    } catch (e) {
      toastError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!st) return null;

  const installs = st.installations;
  const allRepos = installs.some((i) => i.repos === '*');
  const repoCount = new Set(installs.flatMap((i) => (i.repos === '*' ? [] : i.repos))).size;
  const activeText = allRepos
    ? 'On · all repositories'
    : `On · ${repoCount} ${repoCount === 1 ? 'repository' : 'repositories'}`;

  return (
    <div className="grow">
      <span className="frow-name">
        <b>Instant PR updates</b>
        <span style={{ color: 'var(--ink2)' }}>
          {!st.relaySignedIn
            ? 'Sign in to Surfers above for instant webhooks · using smart polling'
            : !st.configured
              ? 'Not enabled on this relay yet · using smart polling'
              : installs.length > 0
                ? activeText + (st.relayConnected ? '' : ' · relay offline')
                : 'Get instant CI, review and merge updates without polling'}
        </span>
      </span>
      {st.relaySignedIn && st.configured && (
        installs.length > 0 ? (
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="btn small quiet" disabled={busy} onClick={() => void enable()}>Manage</button>
            <button type="button" className="btn small quiet" disabled={busy} onClick={() => void turnOff(installs.map((i) => i.installationId))}>Turn off</button>
          </div>
        ) : (
          <button type="button" className="btn small" disabled={busy} onClick={() => void enable()}>{busy ? 'Opening…' : 'Enable'}</button>
        )
      )}
    </div>
  );
}

/**
 * Signs in the gh CLI: we show a short code, you enter it on github.com/login/device and approve,
 * and gh waits until GitHub says yes.
 */
function GitHubSignIn({ ctx }: { ctx: Ctx }) {
  const [st, setSt] = useState<GitHubDeviceState>({ status: 'idle' });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (st.status !== 'waiting') return;
    const t = setInterval(async () => {
      const next = await api<GitHubDeviceState>('GET', '/api/accounts/github/device').catch(() => null);
      if (!next) return;
      if (next.status === 'done') {
        clearInterval(t);
        await ctx.refreshAcc();
      }
      setSt(next);
    }, 1500);
    return () => clearInterval(t);
  }, [st.status, ctx]);

  // The server copies the code (macOS) and opens GitHub's page, so you only paste and approve.
  const start = () => ctx.run(async () => {
    const r = await api<GitHubDeviceState & { copied?: boolean }>('POST', '/api/accounts/github/device');
    let ok = !!r.copied;
    if (!ok && r.status === 'waiting') {
      try {
        await navigator.clipboard.writeText(r.userCode);
        ok = true;
      } catch {}
    }
    setCopied(ok);
    setSt(r);
  });
  const cancel = async () => {
    await api('DELETE', '/api/accounts/github/device').catch(() => undefined);
    setSt({ status: 'idle' });
  };
  // Opened by the server: the Mac app's web view ignores window.open.
  const openAgain = (href: string) => api('POST', '/api/accounts/github/open').catch(() => window.open(href, '_blank', 'noopener'));

  if (st.status === 'waiting') {
    return (
      <div className="grow" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10, padding: '12px 12px 12px 14px' }}>
        <span className="frow-name"><b>GitHub</b><span style={{ color: 'var(--ink2)' }}>{copied ? 'Code copied. Paste it on the GitHub page that opened' : 'Enter this code on the GitHub page that opened'}</span></span>
        <div className="row" style={{ gap: 12 }}>
          <span className="mono" aria-label="Your code" style={{ fontSize: 22, fontWeight: 600, letterSpacing: '0.08em', userSelect: 'all' }}>{st.userCode}</span>
        </div>
        <div className="row">
          <span className="faint" style={{ fontSize: 13, flex: 1 }} role="status">Waiting for your approval…</span>
          <button className="btn small quiet" onClick={() => void openAgain(st.verificationUri)}>Open GitHub again</button>
          <button className="btn small quiet" onClick={() => void cancel()}>Cancel</button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="grow">
        <span className="frow-name"><b>GitHub</b><span style={{ color: 'var(--ink2)' }}>{st.status === 'error' ? st.error : 'Not signed in'}</span></span>
        <button className="btn small" onClick={() => void start()}>{st.status === 'error' ? 'Try again' : 'Sign in with GitHub'}</button>
      </div>
    </>
  );
}
