import { useEffect, useRef, useState, type WheelEvent } from 'react';
import { flushSync } from 'react-dom';
import type { Project, Task } from '../shared/types';
import { STATUS_LABEL } from '../shared/types';
import { accessoryOf, avatarOf } from '../shared/avatars';
import { memoryUnseen } from '../shared/memory';
import { api } from './api';
import type { Ctx } from './App';
import { useEscape } from './escape';
import { Icon, JobMark } from './ui';
import { ProjectAvatar } from './avatar';
import { chatShape } from '../shared/crew-chat';
import { D, reduced } from './motion';
import { onMenu, openMenu, type MenuItem } from './menu';
import { BackButton, resolveTask } from './views';
import { PanelId, ProjectSettings, setupLine } from './details';
import { ComputerPane } from './pane';
import { LiveChip } from './threads';
import { drag, keys } from './platform';

/*
 * The window's frame (decisions.md, "Cleaner Mac layout"): the header with the name pill in the middle of the sheet,
 * and the side panel on the right. Sizes and grounds are CSS variables at the top of styles.css (--side-w, --panel-w,
 * --top-h, --top-r, --divider, --ground).
 *
 * The side panel is one page (owner's pick, 2026-12-21, "R1"): a one-line header, the crew's computer and its
 * routines on top (what you watch while it works), and Setup under it as one folded row (what it does, agent,
 * folders, memory, usage, advanced, delete: things set once). There is no Board here: the Projects list in the
 * sidebar lists each project's jobs by status.
 */

/** Where the panel opens: at the computer with Setup folded, or with Setup open (⌘I, "Crew member settings…"). */
export type PanelTab = 'computer' | 'details';

/** The panel's two places, in ⌥⌘1, ⌥⌘2 order. */
export function panelTabs(_project?: Pick<Project, 'folders'>): PanelTab[] {
  return ['computer', 'details'];
}

/** The shape a stored or asked-for place takes now: the old Board tab opens the page at the top. */
export const panelPlace = (t: string | null | undefined): PanelTab => (t === 'details' ? 'details' : 'computer');

/**
 * The chat scrolls up under the header (see .main > .col > .chatbody > .scroll in styles.css), but the header sits on
 * top and would swallow the wheel there; pass it on so scrolling over the pill moves the messages, as anywhere else.
 */
export function wheelToChat(e: WheelEvent<HTMLElement>) {
  if (e.ctrlKey) return;
  const scroll = e.currentTarget.parentElement?.querySelector<HTMLElement>(':scope > .col > .chatbody > .scroll');
  if (scroll) scroll.scrollTop += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
}

/**
 * The top of the sheet. In the middle a pill says where you are: the avatar and name in a chat, the task's name
 * and status in a task, "· Memory" and so on in a view that took the chat's place. A click opens or closes the
 * side panel at Details. On the left, back to the lead or the chat when you are somewhere else. On the right, in a
 * task, a ⋯ menu with Mark as resolved.
 */
export function Head({ ctx, project, task, where, leadNew, panelOpen, onPill, onBack, menu, live }: {
  ctx: Ctx;
  project: Project;
  task?: Task | null;
  where?: string;
  leadNew: number;
  panelOpen: boolean;
  onPill: () => void;
  onBack?: () => void;
  menu: () => MenuItem[];
  live?: { bot: Project; onOpen: () => void };
}) {
  const at = task ? STATUS_LABEL[task.status] : where;
  return (
    <header className="head" data-tauri-drag-region={drag('deep')} onWheel={wheelToChat}>
      <div className="head-side">{onBack && <BackButton ctx={ctx} project={project} leadNew={leadNew} onBack={onBack} toChat={!task} />}</div>
      <button
        className={'head-pill' + (task ? ' is-task' : '')}
        aria-label={`${task ? task.title : project.name}${at ? ', ' + at : ''}, crew member settings`}
        aria-expanded={panelOpen}
        aria-controls="side-panel"
        onClick={onPill}
        onContextMenu={onMenu(menu)}
      >
        {!task && <ProjectAvatar project={project} size={26} bump={`${avatarOf(project)}:${accessoryOf(project)}`} />}
        {task ? <h2>{task.title}</h2> : <h1>{project.name}</h1>}
        {task ? <JobMark t={task} usage={ctx.snap.usage} /> : at && <span className="head-at">{'· ' + at}</span>}
        {!task && <Icon name="chev" size={12} className="head-chev" />}
      </button>
      <div className="head-side head-end">
        {live && <LiveChip bot={live.bot} onOpen={live.onOpen} />}
        {/* One item for now. Hidden on a Resolved task, where the menu would have nothing to offer. */}
        {task && task.status !== 'done' && (
          <button
            className="iconbtn"
            aria-label="More"
            aria-haspopup="menu"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const items: MenuItem[] = [];
              if (task.busy || task.status === 'working') {
                items.push({ label: 'Stop task', run: () => void ctx.run(() => api('POST', `/api/tasks/${task.id}/stop`)) });
              }
              items.push({ label: 'Mark as resolved', run: () => resolveTask(ctx, task) });
              openMenu(r.right - 220, r.bottom + 6, items, e.currentTarget);
            }}
          >
            <Icon name="more" size={16} />
          </button>
        )}
      </div>
    </header>
  );
}

/**
 * The side panel: full height on the right, on the sidebar's ground. The sheet makes room at once and the panel
 * slides in over the ground; closing, it slides away and the sheet takes the room back after. No width animates,
 * so a long chat lays out once each way (see .panel in styles.css).
 * Esc closes it while focus is inside.
 */
export function SidePanel(props: {
  ctx: Ctx;
  project: Project;
  open: boolean;
  /** Keep drawing the content while the panel closes, so it doesn't go blank mid-slide. */
  shown: boolean;
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  onClose: () => void;
  onMemoryFile: (id: string) => void;
  memoryCurrent?: string;
  onSkill?: (id: string) => void;
  skillCurrent?: string;
  onLargeComputer: () => void;
  onDelete: () => void;
}) {
  const { ctx, project, open, shown } = props;
  // The slide starts two frames after the sheet made room, once the chat's one new layout is on screen; started at
  // once, the browser was busy with that layout and showed the slide already most of the way in.
  const [slid, setSlid] = useState(open);
  useEffect(() => {
    if (!open) return setSlid(false);
    let next = 0;
    const first = requestAnimationFrame(() => (next = requestAnimationFrame(() => setSlid(true))));
    return () => (cancelAnimationFrame(first), cancelAnimationFrame(next));
  }, [open]);
  // The room for the panel changes inside a frame, so the chat's new layout, its keeping your place (its ResizeObserver)
  // and the paint all happen in that one frame, and nothing in between sees the chat moved. Closing, the panel keeps
  // its room until it has slid away; the chat then takes it back in one layout.
  const [room, setRoom] = useState(open);
  useEffect(() => {
    let frame = 0;
    const set = (on: boolean) => (frame = requestAnimationFrame(() => flushSync(() => setRoom(on))));
    const t = open ? (set(true), 0) : window.setTimeout(() => set(false), (reduced() ? 100 : D.d2) + 20);
    return () => (clearTimeout(t), cancelAnimationFrame(frame));
  }, [open]);
  // The sandbox's live screen only starts loading once the slide is over, and stays while the panel slides away.
  const [settled, setSettled] = useState(open);
  useEffect(() => {
    if (!open) return;
    if (!slid) return setSettled(false);
    const t = window.setTimeout(() => setSettled(true), reduced() ? 0 : D.d3);
    return () => clearTimeout(t);
  }, [open, slid]);
  const panelRef = useRef<HTMLElement>(null);
  // Esc closes the panel wherever focus is (overlays over it handle Esc first). In a field, the first Esc leaves the
  // field (onto the open tab, or out of the message box); the next one closes the panel.
  useEscape(open, (e) => {
    const el = panelRef.current;
    if (!el) return false;
    const field = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('input, textarea, select, [contenteditable="true"]');
    if (field) {
      if (el.contains(field)) el.querySelector<HTMLElement>('.pn-setup-btn')?.focus();
      else field.blur();
      return true;
    }
    props.onClose();
    return true;
  });
  // Focus moves into the panel when it opens from the pill (or from nowhere), so the keyboard and Esc reach it.
  // Opened with ⌘I while typing, focus stays in the message box.
  useEffect(() => {
    if (!open || !slid) return;
    const a = document.activeElement;
    if (a && a !== document.body && !a.closest('.head-pill')) return;
    panelRef.current?.querySelector<HTMLElement>('.pn-setup-btn')?.focus({ preventScroll: true });
  }, [open, slid]);
  const setupOpen = panelPlace(props.tab) === 'details';
  // A Setup page (Memory, Usage, What it does…) takes the whole panel under the header, with its own Back.
  const [page, setPage] = useState(false);
  useEffect(() => setPage(false), [project.id]);
  // Opened at Setup (⌘I, a settings item), the fold scrolls into view under the computer.
  const setupRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && slid && setupOpen) setupRef.current?.scrollIntoView({ block: 'nearest' });
  }, [open, slid, setupOpen]);
  const inGroups = (ctx.snap.groups || []).filter((g) => g.members.includes(project.id)).length;
  const kind = chatShape(project) === 'work' ? 'Project' : 'Crew member';
  const n = project.folders.length;
  const line = [kind, n ? `${n} folder${n === 1 ? '' : 's'}` : '', inGroups ? `in ${inGroups} group${inGroups === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  const fresh = memoryUnseen(ctx.snap, project.id);
  return (
    <aside
      ref={panelRef}
      id="side-panel"
      className={'panel' + (open ? ' open' : '') + (room ? ' room' : '') + (open && slid ? ' in' : '')}
      aria-label="Details"
      aria-hidden={!open}
      // Closed, nothing inside can be tabbed to or read out.
      {...(!open ? { inert: '' } : {})}
    >
      <div className="panel-in">
        <div className="panel-top" data-tauri-drag-region={drag('deep')}>
          <button className="iconbtn" aria-label="Close panel" data-tip="Close  Esc" onClick={props.onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>
        {shown && (
          <>
            <PanelId ctx={ctx} project={project} line={line} />
            <div className={'panel-body' + (page ? ' is-page' : '')} id="pn-body" key={project.id}>
              {!page && (
                <section className="pn-sec" aria-label="Computer" data-computer-button="">
                  {settled ? <ComputerPane ctx={ctx} project={project} onLarge={props.onLargeComputer} onClose={props.onClose} /> : <div className="pn-computer" />}
                </section>
              )}
              <div ref={setupRef} className={'pn-setup' + (setupOpen ? ' open' : '')}>
                {!page && (
                  <button
                    type="button"
                    className="grow pn-setup-btn"
                    aria-expanded={setupOpen}
                    aria-controls="pn-setup-body"
                    data-tip={`Setup  ${keys('⌘I')}`}
                    onClick={() => props.onTab(setupOpen ? 'computer' : 'details')}
                  >
                    <span className="lbl">Setup</span>
                    <span className="ps-val">
                      {fresh && <span className="mem-new">New</span>}
                      <span>{setupLine(ctx, project)}</span>
                    </span>
                    <Icon name="chev" size={14} className={'ps-adv-chev' + (setupOpen ? ' open' : '')} />
                  </button>
                )}
                {setupOpen && (
                  <div id="pn-setup-body" className="pn-setup-body">
                    <ProjectSettings
                      ctx={ctx}
                      project={project}
                      onDelete={props.onDelete}
                      memoryCurrent={props.memoryCurrent}
                      onMemoryFile={props.onMemoryFile}
                      skillCurrent={props.skillCurrent}
                      onSkill={props.onSkill}
                      onPage={setPage}
                    />
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
