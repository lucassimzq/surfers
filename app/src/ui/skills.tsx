import { useEffect, useMemo, useState } from 'react';
import { SHARED_SKILLS, type Project, type Skill } from '../shared/types';
import { cleanSlug, skillToMarkdown, skillsOf } from '../shared/skills';
import type { Ctx } from './App';
import { api } from './api';
import { confirmFirst, copyToast, toast, toastError } from './menu';
import { Icon } from './ui';

/** Compact list inside Details > Skills sub-page (mirrors MemoryList). */
export function SkillsList({ ctx, project, current, onOpen }: { ctx: Ctx; project: Project; current?: string; onOpen: (id: string) => void }) {
  const tree = useMemo(() => skillsOf(ctx.snap, project.id), [ctx.snap, project.id]);
  const row = (s: Skill) => (
    <button key={s.id} type="button" className={'grow ps-row' + (current === s.id ? ' on' : '')} onClick={() => onOpen(s.id)}>
      <span className="frow-name">
        <b>{s.title}</b>
        <span>{s.summary || s.slug}</span>
      </span>
      {s.unseen && <span className="mem-new">New</span>}
      <Icon name="fwd" size={14} />
    </button>
  );
  return (
    <div className="ps-stack">
      <div>
        <div className="gcap">
          <span>This crew</span>
          <button type="button" className="linkbtn inline" onClick={() => onOpen('__new_crew__')}>+ New</button>
        </div>
        {tree.crew.length ? (
          <div className="group ps-list">{tree.crew.map(row)}</div>
        ) : (
          <p className="muted" style={{ fontSize: 13.5, margin: '4px 14px 0' }}>No skills yet. Create one here or tell {project.name} to save a workflow as a skill.</p>
        )}
      </div>
      <div>
        <div className="gcap">
          <span>Shared by all crew</span>
          <button type="button" className="linkbtn inline" onClick={() => onOpen('__new_shared__')}>+ New</button>
        </div>
        {tree.shared.length ? (
          <div className="group ps-list">{tree.shared.map(row)}</div>
        ) : (
          <p className="muted" style={{ fontSize: 13.5, margin: '4px 14px 0' }}>Shared SKILL.md playbooks appear for every crew member.</p>
        )}
      </div>
    </div>
  );
}

/** Full 2-column Skills library view in the chat's place (mirrors Memory). */
export function SkillsView({
  ctx,
  project,
  want,
  onCurrent,
}: {
  ctx: Ctx;
  project: Project;
  want?: { id: string; n: number };
  onCurrent?: (id: string) => void;
}) {
  const tree = useMemo(() => skillsOf(ctx.snap, project.id), [ctx.snap, project.id]);
  const all = useMemo(() => [...tree.crew, ...tree.shared], [tree]);
  const [selectedId, setSelectedId] = useState<string | null>(() => all[0]?.id ?? null);
  const [creating, setCreating] = useState<null | { shared: boolean }>(null);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [summary, setSummary] = useState('');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!want?.id) return;
    if (want.id === '__new_crew__') {
      setCreating({ shared: false });
      setSelectedId(null);
      setTitle('');
      setSlug('');
      setSummary('');
      setBody('');
      return;
    }
    if (want.id === '__new_shared__') {
      setCreating({ shared: true });
      setSelectedId(null);
      setTitle('');
      setSlug('');
      setSummary('');
      setBody('');
      return;
    }
    setCreating(null);
    setSelectedId(want.id);
  }, [want?.id, want?.n]);

  const current = useMemo(() => (creating ? null : all.find((s) => s.id === selectedId) || all[0] || null), [all, selectedId, creating]);

  useEffect(() => {
    onCurrent?.(current?.id || '');
  }, [current?.id, onCurrent]);

  useEffect(() => {
    if (!current) return;
    setTitle(current.title);
    setSlug(current.slug);
    setSummary(current.summary);
    setBody(current.body);
    if (current.unseen) void api('POST', `/api/skills/${current.id}/seen`).catch(() => undefined);
  }, [current?.id]);

  const startNew = (shared: boolean) => {
    setCreating({ shared });
    setSelectedId(null);
    setTitle('');
    setSlug('');
    setSummary('');
    setBody('');
  };

  const save = async () => {
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      if (creating) {
        const created = await api<Skill>('POST', `/api/projects/${project.id}/skills`, {
          title: title.trim(),
          slug: slug.trim() || cleanSlug(title),
          summary: summary.trim(),
          body: body.trim(),
          shared: creating.shared,
        });
        setCreating(null);
        setSelectedId(created.id);
        toast(`Saved skill "${created.title}"`);
      } else if (current) {
        await api<Skill>('PATCH', `/api/skills/${current.id}`, {
          title: title.trim(),
          slug: slug.trim() || cleanSlug(title),
          summary: summary.trim(),
          body: body.trim(),
        });
        toast('Skill saved');
      }
    } catch (e) {
      toastError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const toggleShared = async () => {
    if (!current) return;
    const toShared = current.projectId !== SHARED_SKILLS;
    if (!(await ctx.run(() => api('PATCH', `/api/skills/${current.id}`, { shared: toShared, projectId: project.id })))) return;
    toast(toShared ? 'Shared with all crew' : `Moved to ${project.name}`);
  };

  const remove = () => {
    if (!current) return;
    confirmFirst({
      title: `Delete skill “${current.title}”?`,
      body: 'Crew members will no longer see or follow this playbook.',
      action: 'Delete',
      done: `Deleted ${current.title}`,
      run: async () => {
        await api('DELETE', `/api/skills/${current.id}`);
        setSelectedId(null);
      },
    });
  };

  const dirty = creating
    ? !!(title.trim() || body.trim())
    : !!current && (title.trim() !== current.title || (slug.trim() || cleanSlug(title)) !== current.slug || summary.trim() !== current.summary || body.trim() !== current.body);

  return (
    <div className="sk-wrap">
      <aside className="sk-tree" aria-label="Skills">
        <div className="gcap">
          <span>This crew</span>
          <button type="button" className="linkbtn inline" onClick={() => startNew(false)}>+ New</button>
        </div>
        {tree.crew.map((s) => (
          <button key={s.id} type="button" className={'sk-item' + (!creating && current?.id === s.id ? ' on' : '')} onClick={() => (setCreating(null), setSelectedId(s.id))}>
            <span>{s.title}</span>
            {s.unseen && <span className="mem-new">New</span>}
          </button>
        ))}
        {!tree.crew.length && <p className="faint sk-empty">None yet</p>}

        <div className="gcap" style={{ marginTop: 14 }}>
          <span>Shared by all crew</span>
          <button type="button" className="linkbtn inline" onClick={() => startNew(true)}>+ New</button>
        </div>
        {tree.shared.map((s) => (
          <button key={s.id} type="button" className={'sk-item' + (!creating && current?.id === s.id ? ' on' : '')} onClick={() => (setCreating(null), setSelectedId(s.id))}>
            <span>{s.title}</span>
            {s.unseen && <span className="mem-new">New</span>}
          </button>
        ))}
        {!tree.shared.length && <p className="faint sk-empty">None yet</p>}
      </aside>

      <div className="sk-main">
        {!creating && !current ? (
          <div className="sk-zero">
            <h2>Skills library</h2>
            <p className="muted">
              Save repeatable workflows as portable <code>SKILL.md</code> playbooks. Crew members see the index automatically and open a skill when a task matches. Or just ask in chat to “save how we just did that as a skill”.
            </p>
            <div className="row" style={{ gap: 8 }}>
              <button type="button" className="btn" onClick={() => startNew(false)}>New skill for {project.name}</button>
              <button type="button" className="btn quiet" onClick={() => startNew(true)}>New shared skill</button>
            </div>
          </div>
        ) : (
          <div className="sk-editor">
            <div className="sk-meta">
              <span className="faint mono">
                {(creating ? creating.shared : current?.projectId === SHARED_SKILLS) ? 'shared' : 'crew'} · {(slug || cleanSlug(title) || 'new-skill')}/SKILL.md
              </span>
              <div className="row" style={{ gap: 6 }}>
                {current && (
                  <>
                    <button type="button" className="btn small quiet" onClick={() => void copyToast(skillToMarkdown(current), 'Copied SKILL.md')}>
                      Copy SKILL.md
                    </button>
                    <button type="button" className="btn small quiet" onClick={() => void toggleShared()}>
                      {current.projectId === SHARED_SKILLS ? `Move to ${project.name}` : 'Share with all crew'}
                    </button>
                    <button type="button" className="btn small quiet" style={{ color: 'var(--del)' }} onClick={remove}>
                      Delete
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="group">
              <div className="grow nb-field">
                <label className="lbl" htmlFor="sk-title">Title</label>
                <input
                  id="sk-title"
                  placeholder="PR review checklist"
                  value={title}
                  onChange={(e) => {
                    const next = e.target.value;
                    if (!slug || slug === cleanSlug(title)) setSlug(cleanSlug(next));
                    setTitle(next);
                  }}
                />
              </div>
              <div className="grow nb-field">
                <label className="lbl" htmlFor="sk-summary">When should crew open this?</label>
                <input
                  id="sk-summary"
                  placeholder="One short line so agents know when this workflow applies"
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                />
              </div>
            </div>

            <div className="group sk-body-grp">
              <div className="grow nb-field">
                <label className="lbl" htmlFor="sk-body">Playbook instructions (Markdown)</label>
                <textarea
                  id="sk-body"
                  rows={12}
                  placeholder={'1. Check tests pass.\n2. Verify UI tokens come from design/tokens.json.\n3. Attach summary and screenshots before marking Ready.'}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </div>
            </div>

            <div className="sk-foot">
              <span className="faint" style={{ fontSize: 13 }}>
                Agents see only the title and one-line summary until they open the skill, keeping context small.
              </span>
              <div className="row" style={{ gap: 8 }}>
                {creating && (
                  <button type="button" className="btn quiet" onClick={() => setCreating(null)}>
                    Cancel
                  </button>
                )}
                <button type="button" className="btn" disabled={!title.trim() || !dirty || saving} onClick={() => void save()}>
                  {saving ? 'Saving…' : creating ? 'Create skill' : 'Save changes'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
