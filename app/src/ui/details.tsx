import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Folder, Project, Snapshot } from '../shared/types';
import { COMMAND_MODES, DEFAULT_COMMANDS, agentLabel } from '../shared/types';
import { accessoryOf, avatarOf } from '../shared/avatars';
import { AvatarGrid, ProjectAvatar } from './avatar';
import type { Ctx } from './App';
import { api, type ApiError } from './api';
import { useEscape } from './escape';
import { Icon, useOutside } from './ui';
import { confirmFirst, onMenu, withUndo } from './menu';
import { SavedMark, useSaved } from './saved-mark';
import { usePresence } from './motion';
import { ComputerPicker, useProjectComputer } from './computers';
import { ComputerPane } from './pane';
import { ProjectRoutinesPage } from './routines';
import { ProjectCopySettings } from './copy-ui';
import { CommitAsPage, commitAsLabel, useCommitAs } from './commit-as';
import { ModelPicker } from './views';
import { usageLabel } from '../shared/token-use';
import { UsagePage, usageOf } from './token-usage';
import { lazyScreen } from './lazy-screen';
import { memoryTree, memoryUnseen } from '../shared/memory';
import { snapNow } from './snap-now';
import { skillsOf, skillsUnseen } from '../shared/skills';
import { RepoAttachPicker } from './dialogs';
import { openPrWorkspace } from './pr-workspace';
import { PrDot, PrWords } from './ui';
import { prLabel, projectOpenPrs } from './task-prs';
import { SHOW_IN_FINDER, MAC, shortHome, homeExample } from './platform';

// Settings, Memory and Skills are in their own files (lazy-screen.tsx, M16); these pages reuse parts of them.
const ProjectMcp = lazyScreen(() => import('./settings').then((m) => m.ProjectMcp));
const MemoryList = lazyScreen(() => import('./memory').then((m) => m.MemoryList));
const SkillsList = lazyScreen(() => import('./skills').then((m) => m.SkillsList));

/*
 * Details, beside Work in the column on the right (frame.tsx): one plain list of what you set once, a row each, with no
 * boxes (owner's pick 2026-12-28, "B"). A row opens its page in the column; what is rarely touched is on More settings.
 */

const patchProject = (ctx: Ctx, id: string, b: object) => ctx.run(() => api('PATCH', `/api/projects/${id}`, b));

/** Its name and its face. */
function NamePage({ ctx, project }: { ctx: Ctx; project: Project }) {
  return (
    <div className="pn-who">
      <div className="pn-who-top">
        <ProjectAvatar project={project} size={40} bump={`${avatarOf(project)}:${accessoryOf(project)}`} />
        <NameField ctx={ctx} project={project} />
      </div>
      <AvatarGrid value={avatarOf(project)} size={36} labels={false} cols={6} onPick={(avatar) => void patchProject(ctx, project.id, { avatar })} />
    </div>
  );
}

/** The name as plain text that turns into a field on click. Enter or leaving saves, Esc undoes, an empty name goes back. */
function NameField({ ctx, project }: { ctx: Ctx; project: Project }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(project.name);
  const undo = useRef(false);
  const saved = useSaved();
  useEffect(() => setName(project.name), [project.id, project.name]);
  const kind = 'crew member';
  if (!editing)
    return (
      <h2 className="pn-name">
        <button type="button" aria-label={`${project.name}, rename the ${kind}`} onClick={() => setEditing(true)}>{project.name}</button>
        <SavedMark state={saved.state} />
      </h2>
    );
  const done = () => {
    const v = name.trim();
    if (undo.current || !v || v === project.name) return void ((undo.current = false), setName(project.name), saved.clear(), setEditing(false));
    // A name that didn't save stays in the field, marked, instead of going back to the old one without a word.
    void saved.save(() => patchProject(ctx, project.id, { name: v })).then((ok) => ok && setEditing(false));
  };
  return (
    <input
      className={'pn-name-input' + (saved.state === 'failed' ? ' not-saved' : '')}
      aria-label={`Name of the ${kind}`}
      aria-invalid={saved.state === 'failed' || undefined}
      data-tip={saved.state === 'failed' ? 'Not saved. Press Return to try again, Esc to undo' : undefined}
      autoFocus
      value={name}
      size={Math.max(4, name.length + 1)}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setName(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') {
          // Handled here, so the panel doesn't take it as "leave the field" or "close".
          e.preventDefault();
          e.stopPropagation();
          undo.current = true;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export type DetailsPage = 'name' | 'job' | 'folders' | 'prs' | 'memory' | 'routines' | 'computer' | 'usage' | 'more' | 'mcp' | 'allow' | 'copies' | 'commit' | 'images' | 'skills';
const PAGE_TITLE: Record<DetailsPage, string> = {
  name: 'Name and face',
  job: 'What it does',
  folders: 'Folders',
  prs: 'Pull requests',
  memory: 'Memory',
  routines: 'Routines',
  computer: 'Computer',
  usage: 'Usage',
  more: 'More settings',
  mcp: 'Apps',
  allow: 'Always allowed',
  copies: 'Where tasks work',
  commit: 'Commits as',
  images: 'Images',
  skills: 'Skills',
};
/** The pages behind More settings go back there; the rest go back to the list. */
const UNDER_MORE = new Set<DetailsPage>(['name', 'mcp', 'allow', 'copies', 'commit', 'images', 'skills']);

function skillsLabel(ctx: Ctx, project: Project): string {
  const tree = skillsOf(ctx.snap, project.id);
  const n = tree.crew.length + tree.shared.length;
  return n ? `${n} skill${n === 1 ? '' : 's'}` : 'None yet';
}

/** How much the project's Memory holds, for its row: files, else older notes, else nothing yet. */
function memoryLabel(ctx: Ctx, project: Project): string {
  const tree = memoryTree(ctx.snap, project.id);
  const files = tree.project.length + tree.shared.length;
  if (files) return `${files} file${files === 1 ? '' : 's'}`;
  if (tree.unsorted.length) return `${tree.unsorted.length} note${tree.unsorted.length === 1 ? '' : 's'}`;
  return 'Nothing yet';
}

/** What its computer is called, for its row. */
function useComputerLabel(project: Project): string {
  const c = useProjectComputer(project);
  return c ? c.name : 'None';
}

/** A project's or crew member's settings: one list, then a page for each row. */
export function ProjectSettings({
  ctx,
  project,
  settled = true,
  want,
  asked = 0,
  onLargeComputer,
  onClose,
  onDelete,
  memoryCurrent,
  onMemoryFile,
  skillCurrent,
  onSkill,
}: {
  ctx: Ctx;
  project: Project;
  /** The column has stopped sliding, so a live screen may load. */
  settled?: boolean;
  /** The page to open at; asked goes up when it is asked for again. */
  want?: DetailsPage;
  asked?: number;
  onLargeComputer?: () => void;
  onClose: () => void;
  onDelete: () => void;
  memoryCurrent?: string;
  onMemoryFile: (id: string) => void;
  skillCurrent?: string;
  onSkill?: (id: string) => void;
}) {
  const [page, setPage] = useState<DetailsPage | null>(want ?? null);
  const firstAsk = useRef(asked);
  useEffect(() => {
    if (firstAsk.current === asked) return;
    firstAsk.current = asked;
    setPage(want ?? null);
  }, [asked]);
  const [commitAs] = useCommitAs(project);
  const computer = useComputerLabel(project);
  // The task open in the chat, when it is one of this project's: Usage is about it. Else about the lead or the bot.
  const use = usageOf(project, ctx.snap.tasks.find((t) => t.id === ctx.taskId && t.projectId === project.id));
  const activePage = page && !(page === 'usage' && !use) ? page : null;
  const back = activePage && UNDER_MORE.has(activePage) ? 'more' : null;
  // Esc steps back wherever focus is: the clicked row is gone once its page opens, so focus is often on the page
  // itself. A field outside the column (the message box) is left to the column's own Esc, which leaves it first.
  useEscape(!!activePage, (e) => {
    const panel = document.getElementById('side-panel');
    if (!panel) return false;
    const field = (e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]');
    if (field && !panel.contains(field)) return false;
    if (field) {
      panel.querySelector<HTMLElement>('.ps-back')?.focus();
      return true;
    }
    setPage(back);
    return true;
  });
  // Focus follows the page: onto its back button when it opens (the row that was clicked unmounts), back onto that
  // row when it closes, so the keyboard and Esc keep working without a click.
  const shownPage = useRef<DetailsPage | null>(null);
  useEffect(() => {
    const was = shownPage.current;
    shownPage.current = activePage;
    if (was === activePage) return;
    const panel = document.getElementById('side-panel');
    const lost = !document.activeElement || document.activeElement === document.body || !!panel?.contains(document.activeElement);
    if (!panel || !lost) return;
    const row = was && panel.querySelector<HTMLElement>(`[data-ps-more="${was}"]`);
    (row || panel.querySelector<HTMLElement>('.ps-back, .ps-row'))?.focus({ preventScroll: true });
  }, [activePage]);
  const agent = project.agent || 'claude';
  const moved = !!project.leadSessionId && (project.leadSessionAgent || 'claude') !== agent;
  const mode = project.commands || DEFAULT_COMMANDS;
  const mcpOn = (ctx.snap.mcpServers || []).filter((s) => (project.mcp || []).includes(s.id)).length;
  const rules = (project.allowCommands || []).length;
  const repos = project.folders.some((f) => f.isGit);
  const openPrs = projectOpenPrs(ctx.snap, project.id).length;
  const routines = (ctx.snap.routines || []).filter((r) => r.projectId === project.id);
  const routinesOn = routines.filter((r) => r.enabled).length;
  const row = (id: DetailsPage, label: string, value: ReactNode, fresh = false) => (
    <button type="button" className="grow ps-row" onClick={() => setPage(id)} data-ps-more={id}>
      <span className="lbl">{label}</span>
      <span className="ps-val">
        {fresh && <span className="mem-new">New</span>}
        <span>{value}</span>
      </span>
      <Icon name="fwd" size={14} />
    </button>
  );
  if (!activePage)
    return (
      <div className="ps-list" data-ps-page="list">
        {row('job', 'What it does', project.job?.trim() || 'Not written yet')}
        <ModelPicker
          ctx={ctx}
          agent={agent}
          model={project.model}
          effort={project.effort}
          path={`/api/projects/${project.id}`}
          note={moved ? `The next message starts on ${agentLabel(agent)}, with the conversation so far.` : 'For the chat and new tasks. Running tasks keep theirs.'}
        />
        {row('folders', 'Folders', !project.folders.length ? 'None' : project.folders.length === 1 ? project.folders[0].name : `${project.folders.length} folders`)}
        {repos && row('prs', 'Pull requests', openPrs ? `${openPrs} open` : 'None open')}
        {row('memory', 'Memory', memoryLabel(ctx, project), memoryUnseen(ctx.snap, project.id))}
        {row('routines', 'Routines', !routines.length ? 'None' : routinesOn === routines.length ? String(routines.length) : `${routinesOn} of ${routines.length} on`)}
        {row('computer', 'Computer', computer)}
        {use ? row('usage', 'Usage', usageLabel(use.tokens)) : (
          <div className="grow ps-row still">
            <span className="lbl">Usage</span>
            <span className="ps-val"><span>Nothing yet</span></span>
          </div>
        )}
        {row('more', 'More settings', '', skillsUnseen(ctx.snap, project.id))}
      </div>
    );
  return (
    <div className="ps-sub" data-ps-page={activePage}>
      <button type="button" className="ps-back" onClick={() => setPage(back)}>
        <Icon name="back" size={16} />
        <span>{PAGE_TITLE[activePage]}</span>
      </button>
      {activePage === 'more' && (
        <>
          <div className="ps-list">
            {row('name', 'Name and face', project.name)}
            <CommandsPicker ctx={ctx} project={project} />
            {mode !== 'all' && row('allow', 'Always allowed', rules ? `${rules} command${rules === 1 ? '' : 's'}` : 'None yet')}
            {row('skills', 'Skills', skillsLabel(ctx, project), skillsUnseen(ctx.snap, project.id))}
            {row('mcp', 'Apps', mcpOn ? `${mcpOn} on` : 'None on')}
            {repos && row('copies', 'Where tasks work', project.workIn === 'folder' ? 'Same folder' : 'A copy per task')}
            {repos && row('commit', 'Commits as', commitAsLabel(commitAs))}
            {ctx.acc.images && row('images', 'Images', project.images ? 'On' : 'Off')}
          </div>
          <button type="button" className="ps-delete" onClick={onDelete}>{repos ? 'Delete project…' : 'Delete crew member…'}</button>
        </>
      )}
      {activePage === 'name' && <NamePage ctx={ctx} project={project} />}
      {activePage === 'job' && <BotJob ctx={ctx} project={project} />}
      {activePage === 'folders' && <FoldersPage ctx={ctx} project={project} />}
      {activePage === 'prs' && <PrsPage ctx={ctx} project={project} />}
      {activePage === 'memory' && <MemoryList ctx={ctx} project={project} current={memoryCurrent} onOpen={onMemoryFile} />}
      {activePage === 'routines' && <ProjectRoutinesPage ctx={ctx} project={project} />}
      {activePage === 'computer' && (
        <div className="pn-pc" data-computer-button="">
          <div className="grow ps-row ps-sandbox still">
            <span className="lbl">Uses</span>
            <ComputerPicker ctx={ctx} project={project} />
          </div>
          {settled ? <ComputerPane ctx={ctx} project={project} onLarge={onLargeComputer} onClose={onClose} /> : <div className="pn-computer" />}
        </div>
      )}
      {activePage === 'usage' && use && <UsagePage use={use} />}
      {activePage === 'mcp' && <ProjectMcp ctx={ctx} project={project} bare />}
      {activePage === 'allow' && <AllowedCommands ctx={ctx} project={project} />}
      {activePage === 'copies' && <ProjectCopySettings ctx={ctx} project={project} />}
      {activePage === 'commit' && <CommitAsPage ctx={ctx} project={project} />}
      {activePage === 'images' && <ProjectImages ctx={ctx} project={project} />}
      {activePage === 'skills' && <SkillsList ctx={ctx} project={project} current={skillCurrent} onOpen={(id) => onSkill?.(id)} />}
    </div>
  );
}

/** How tasks run shell commands: a row whose menu lists the four modes with what each means. */
function CommandsPicker({ ctx, project }: { ctx: Ctx; project: Project }) {
  const mode = project.commands || DEFAULT_COMMANDS;
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, () => setOpen(false));
  const [shown, closing] = usePresence(open, 100);
  const [at, setAt] = useState<React.CSSProperties>({});
  return (
    <div ref={ref} className="ps-cell" data-project-commands>
      <button
        className="grow ps-row"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ position: 'fixed', top: r.bottom + 6, right: window.innerWidth - r.right, width: Math.min(320, r.width) });
          setOpen(!open);
        }}
      >
        <span className="lbl">Commands</span>
        <span className="ps-val">{COMMAND_MODES.find((m) => m.id === mode)!.label}</span>
        <Icon name="chev" size={14} />
      </button>
      {shown && (
        <div className={'menu cm-menu' + (closing ? ' closing' : '')} role="menu" aria-label="Run commands" style={at}>
          {COMMAND_MODES.map((m) => (
            <button
              key={m.id}
              role="menuitemradio"
              aria-checked={mode === m.id}
              className="poprow ps-mode"
              onClick={() => (setOpen(false), mode !== m.id && void patchProject(ctx, project.id, { commands: m.id }))}
            >
              <span className="t"><b>{m.label}</b><span>{m.note}</span></span>
              {mode === m.id && <Icon name="check" size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The project as the window has it now, for an Undo that runs after other changes. */
async function freshProject(id: string): Promise<Project | undefined> {
  const now = snapNow();
  return now ? now.projects.find((p) => p.id === id) : (await api<Snapshot>('GET', '/api/state')).projects.find((p) => p.id === id);
}

/** Puts `item` back at `at`, unless it's already there again. */
const putBack = <T,>(list: T[], item: T, at: number, same: (a: T) => boolean) => (list.some(same) ? list : [...list.slice(0, at), item, ...list.slice(at)]);

type InUseTask = { id: string; title: string; only: boolean };

/**
 * A repo that open tasks still use: removing it anyway closes the tasks that had only it, and the others go on without
 * it. Their copies' work is saved on their branches first, so nothing is lost; the agents are told what changed.
 */
function removeAnyway(project: Project, f: Folder, rest: string[], tasks: InUseTask[]) {
  const closing = tasks.filter((t) => t.only);
  const going = tasks.filter((t) => !t.only);
  // The dialog puts the body in a <p>, so this is spans laid out as lines.
  const list = (ts: InUseTask[], what: string) =>
    ts.length > 0 && (
      <span className="ra-group">
        <span className="ra-what">{what}</span>
        {ts.slice(0, 5).map((t) => <span key={t.id} className="ra-task">{t.title}</span>)}
        {ts.length > 5 && <span className="ra-task faint">and {ts.length - 5} more</span>}
      </span>
    );
  confirmFirst({
    title: `Remove ${f.name} anyway?`,
    body: (
      <span data-remove-anyway>
        {tasks.length === 1 ? `An open task uses it. Its work in ${f.name} is saved on its branch first, so nothing is lost.` : `${tasks.length} open tasks use it. Their work in ${f.name} is saved on their branches first, so nothing is lost.`}
        {list(closing, closing.length === 1 ? 'This one has nothing else, so it closes:' : 'These have nothing else, so they close:')}
        {list(going, going.length === 1 ? 'This one goes on with its other folders, and its agent is told:' : 'These go on with their other folders, and their agents are told:')}
      </span>
    ),
    action: 'Remove anyway',
    done: `Removed ${f.name} from ${project.name}`,
    run: () => api('PATCH', `/api/projects/${project.id}`, { folders: rest, removeAnyway: true }),
  });
}

/** The project's folders as chips. "+ Add" picks one; a chip's × (on hover) or right-click menu takes it out, with Undo. */
function FolderChips({ ctx, project }: { ctx: Ctx; project: Project }) {
  const [typing, setTyping] = useState(false);
  const [path, setPath] = useState('');
  const folders = project.folders;
  const save = (list: string[]) => patchProject(ctx, project.id, { folders: list });
  const add = async (f: Folder) => {
    if (!folders.some((x) => x.path === f.path)) await save([...folders.map((x) => x.path), f.path]);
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
    if (await ctx.run(async () => add(await api<Folder>('POST', '/api/folders/describe', { path })))) {
      setPath('');
      setTyping(false);
    }
  };
  // Nothing is lost, so it goes at once with Undo. Open tasks using it ask first (Remove anyway).
  const remove = async (f: Folder) => {
    const at = folders.indexOf(f);
    const rest = folders.filter((x) => x.path !== f.path).map((x) => x.path);
    let inUse: InUseTask[] | undefined;
    const ok = await ctx.run(async () => {
      try {
        await api('PATCH', `/api/projects/${project.id}`, { folders: rest });
      } catch (e) {
        if ((e as ApiError).body?.code !== 'folder_in_use') throw e;
        inUse = (e as ApiError).body.tasks;
      }
    });
    if (inUse) return removeAnyway(project, f, rest, inUse);
    if (!ok) return;
    withUndo(`Removed ${f.name} from ${project.name}`, {
      undo: () =>
        ctx.run(async () => {
          const now = ((await freshProject(project.id))?.folders || []).map((x) => x.path);
          await api('PATCH', `/api/projects/${project.id}`, { folders: putBack(now, f.path, at, (x) => x === f.path) });
        }),
    });
  };
  return (
    <div className="ps-chips" data-project-folders>
      {folders.map((f) => (
        <span
          key={f.path}
          className="ps-chip"
          title={shortHome(f.path)}
          onContextMenu={onMenu(() => [
            { label: SHOW_IN_FINDER, run: () => void ctx.run(() => api('POST', `/api/projects/${project.id}/show`, { folder: f.path })) },
            '-',
            ...(f.isGit
              ? []
              : [
                  f.canChange
                    ? { label: 'Make read only', run: () => void patchProject(ctx, project.id, { canChange: { [f.path]: false } }) }
                    : { label: 'Let it change files', run: () => void patchProject(ctx, project.id, { canChange: { [f.path]: true } }) },
                ]),
            '-',
            { label: 'Remove from crew member', run: () => void remove(f) },
          ])}
        >
          <Icon name="folder" size={14} sw={1.4} />
          <span className="ps-chip-name">{f.name}</span>
          {!f.isGit && <span className="ps-chip-tag">{f.canChange ? 'can change' : 'read only'}</span>}
          <button className="ps-chip-x" aria-label={'Remove ' + f.name} onClick={() => void remove(f)}><Icon name="close" size={11} sw={1.8} /></button>
        </span>
      ))}
      {typing ? (
        <span className="ps-chip ps-chip-field">
          <label className="sr" htmlFor="fp">Folder path</label>
          <input id="fp" className="mono" autoFocus placeholder={homeExample('code/my-repo')} value={path} onChange={(e) => setPath(e.target.value)} onBlur={() => !path.trim() && setTyping(false)} onKeyDown={(e) => (e.key === 'Enter' ? void submit() : e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setTyping(false)))} />
        </span>
      ) : (
        <button className="ps-chip ps-chip-add" onClick={() => void pick()}><Icon name="plus" size={13} />Add</button>
      )}
    </div>
  );
}

/** A bot's job, on its own page: what it should do for you. Saves when you leave the field. */
function BotJob({ ctx, project }: { ctx: Ctx; project: Project }) {
  const [job, setJob] = useState(project.job || '');
  const saved = useSaved();
  useEffect(() => setJob(project.job || ''), [project.id, project.job]);
  const save = () => job.trim() !== (project.job || '') && void saved.save(() => patchProject(ctx, project.id, { job }));
  return (
    <>
      <div className="group">
        <div className="grow" style={{ alignItems: 'flex-start', paddingBlock: 12 }}>
          <label className="sr" htmlFor="ps-job">Its job</label>
          <textarea id="ps-job" rows={6} autoFocus placeholder="What should this crew member do for you?" value={job} aria-invalid={saved.state === 'failed' || undefined} onChange={(e) => setJob(e.target.value)} onBlur={save} />
        </div>
      </div>
      <p className="saved-line"><SavedMark state={saved.state} onRetry={save} /></p>
    </>
  );
}

/** Commands tasks run without asking, because you always allowed them. */
function AllowedCommands({ ctx, project }: { ctx: Ctx; project: Project }) {
  const rules = project.allowCommands || [];
  const [rule, setRule] = useState('');
  const patch = (b: object) => patchProject(ctx, project.id, b);
  // Nothing is lost, so it goes at once with Undo.
  const removeRule = async (r: string) => {
    const at = rules.indexOf(r);
    if (!(await patch({ allowCommands: rules.filter((x) => x !== r) }))) return;
    withUndo(`Removed “${r.length > 40 ? r.slice(0, 39) + '…' : r}” from always allowed`, {
      undo: () =>
        ctx.run(async () => {
          const now = (await freshProject(project.id))?.allowCommands || [];
          await api('PATCH', `/api/projects/${project.id}`, { allowCommands: putBack(now, r, at, (x) => x === r) });
        }),
    });
  };
  const add = async () => {
    if (rule.trim() && (await patch({ allowCommands: [...rules, rule] }))) setRule('');
  };
  return (
    <div data-project-allowed>
      <div className="group">
        {rules.map((r) => (
          <div key={r} className="grow">
            <span className="mono" style={{ flex: 1, overflowWrap: 'anywhere' }}>{r}</span>
            <button className="x" aria-label={'Stop always allowing ' + r} data-tip="Remove" onClick={() => void removeRule(r)}><Icon name="close" size={12} /></button>
          </div>
        ))}
        <div className="grow">
          <label className="sr" htmlFor="ac-rule">Command to always allow</label>
          <input id="ac-rule" className="mono" placeholder="Add, like npm test" value={rule} onChange={(e) => setRule(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void add()} />
          {rule.trim() && <button className="btn small" onClick={() => void add()}>Add</button>}
        </div>
      </div>
      <p className="muted set-note">{rules.length ? 'A command runs on its own when it starts with one of these, like npm test --watch.' : 'Pick “Always allow” on a command card, or add one here.'}</p>
    </div>
  );
}

/** Whether its agents can make images, and who draws them. With no image maker set up, turning it on opens Settings > AI. */
function ProjectImages({ ctx, project }: { ctx: Ctx; project: Project }) {
  const { makers, default: def } = ctx.acc.imageMakers;
  const ready = makers.filter((m) => m.ready);
  const on = !!project.images;
  const fallback = makers.find((m) => m.id === def && m.ready) || ready[0];
  const chosen = project.madeBy ? makers.find((m) => m.id === project.madeBy) : undefined;
  const sub = !ready.length ? 'Set up an image maker first' : on ? '' : chosen ? (chosen.ready ? chosen.name : `${chosen.name} isn't ready`) : fallback ? `${fallback.name}, your Default` : '';
  const patch = (b: object) => patchProject(ctx, project.id, b);
  const toggle = (v: boolean) => {
    if (v && !ready.length) return ctx.openSettings('models');
    void patch({ images: v });
  };
  return (
    <div data-project-images>
      <div className="group">
        <label className="grow" style={{ cursor: 'pointer' }}>
          <span className="frow-name"><b>Make images</b><span>{sub}</span></span>
          <input type="checkbox" className="cm-switch" aria-label="Make images" checked={on} onChange={(e) => toggle(e.target.checked)} />
        </label>
        {on && ready.length > 0 && (
          <div className="grow">
            <label className="lbl" htmlFor="ps-madeby">Made by</label>
            <span style={{ flex: 1 }} />
            <span className="selectwrap">
              <select id="ps-madeby" className="select" value={project.madeBy || ''} onChange={(e) => void patch({ madeBy: e.target.value || null })} data-made-by>
                <option value="">Default{fallback ? ` (${fallback.name})` : ''}</option>
                {makers.filter((m) => m.ready || m.id === project.madeBy).map((m) => (
                  <option key={m.id} value={m.id} disabled={!m.ready}>{m.name}{m.kind === 'local' ? ` · this ${MAC}` : ''}{m.ready ? '' : ' (not ready)'}</option>
                ))}
              </select>
              <Icon name="chev" size={14} />
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/** Its folders, and a way to add or clone a repo. */
function FoldersPage({ ctx, project }: { ctx: Ctx; project: Project }) {
  const [cloning, setCloning] = useState(false);
  return (
    <>
      <FolderChips ctx={ctx} project={project} />
      <button type="button" className="linkbtn inline ps-clone" aria-expanded={cloning} onClick={() => setCloning((v) => !v)}>{cloning ? 'Done' : 'Clone a repo'}</button>
      {cloning && <RepoAttachPicker ctx={ctx} folders={project.folders} onChange={async (next) => void (await patchProject(ctx, project.id, { folders: next.map((f) => f.path) }))} />}
    </>
  );
}

/** Every pull request of the project that isn't merged. A press opens it beside the chat. */
function PrsPage({ ctx, project }: { ctx: Ctx; project: Project }) {
  const prs = projectOpenPrs(ctx.snap, project.id);
  if (!prs.length) return <p className="muted set-note">No open pull requests. New ones show here once a task opens one.</p>;
  return (
    <div className="ps-list">
      {prs.map((r) => (
        <button key={r.id} type="button" className="grow ps-row ps-pr" onClick={() => openPrWorkspace('lead:' + project.id, r.id)}>
          <span className="frow-name">
            <b>{r.title || prLabel(r)}</b>
            <span className="prrow-st"><PrDot pr={r} /><PrWords pr={r} /><span className="faint">· {prLabel(r)}</span></span>
          </span>
          <Icon name="fwd" size={14} />
        </button>
      ))}
    </div>
  );
}
