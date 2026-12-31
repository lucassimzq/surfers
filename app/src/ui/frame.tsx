import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type WheelEvent } from 'react';
import { flushSync } from 'react-dom';
import type { Project, Task } from '../shared/types';
import { accessoryOf, avatarOf } from '../shared/avatars';
import type { Ctx } from './App';
import { useEscape } from './escape';
import { Badge, Icon, NeedMark } from './ui';
import { ProjectAvatar } from './avatar';
import { chatShape } from '../shared/crew-chat';
import { D, SOFT, play, reduced } from './motion';
import { onMenu, type MenuItem } from './menu';
import { BackButton } from './views';
import { ProjectSettings, type DetailsPage } from './details';
import { Work } from './work';
import { LiveChip } from './threads';
import { drag, keys } from './platform';

/*
 * The window's frame (decisions.md, "Work beside the chat"): the header with the name in the middle of the chat, and the
 * column on the right. Sizes and grounds are CSS variables at the top of styles.css (--side-w, --panel-w, --top-h,
 * --divider, --ground).
 *
 * The column has two words on top, Work and Details (owner's pick, 2026-12-28, "B"). Work is a project's tasks
 * (work.tsx) and stays open beside its chat; Details is what you set once (details.tsx), for a crew member too, who has
 * no Work: their column opens only for Details, from the name.
 */

export type PanelTab = 'work' | 'details';

/** The column's words, in ⌥⌘1, ⌥⌘2 order. A crew with no repo has no tasks to list. */
export function panelTabs(project?: Pick<Project, 'folders'>): PanelTab[] {
  return project && chatShape(project) === 'plain' ? ['details'] : ['work', 'details'];
}

/** What the column shows. It is kept for the window, not per chat. */
export interface Column {
  /** A project's Work is out beside its chat, unless you put it away. */
  work: boolean;
  /** Details is open in it, at a page when one was asked for. */
  details: boolean;
  page?: DetailsPage;
  /** Goes up with each ask, so the same page can be asked for again. */
  n: number;
  /** On a narrow window the column has no room of its own: you opened it over the chat. */
  peek: boolean;
}

/** The chat beside the column is never narrower than this; with less room the column waits behind the word Work. */
export const CHAT_MIN_W = 480;
export const PANEL_W = 352;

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
 * The top of the chat. In the middle its name says where you are, with "· Memory" and so on in a view that took the
 * chat's place. A click opens or closes Details. On the left, back to the chat when you are somewhere else. On the
 * right, the word Work while the column isn't out.
 */
export function Head({ ctx, project, where, leadNew, panelOpen, onPill, onBack, menu, live, work }: {
  ctx: Ctx;
  project: Project;
  where?: string;
  leadNew: number;
  panelOpen: boolean;
  onPill: () => void;
  onBack?: () => void;
  menu: () => MenuItem[];
  live?: { bot: Project; onOpen: () => void };
  work?: ReactNode;
}) {
  return (
    <header className="head" data-tauri-drag-region={drag('deep')} onWheel={wheelToChat}>
      <div className="head-side">{onBack && <BackButton ctx={ctx} project={project} leadNew={leadNew} onBack={onBack} toChat />}</div>
      <button
        className="head-pill"
        aria-label={`${project.name}${where ? ', ' + where : ''}, crew member settings`}
        aria-expanded={panelOpen}
        aria-controls="side-panel"
        onClick={onPill}
        onContextMenu={onMenu(menu)}
      >
        <ProjectAvatar project={project} size={24} bump={`${avatarOf(project)}:${accessoryOf(project)}`} />
        <h1>{project.name}</h1>
        {where && <span className="head-at">{'· ' + where}</span>}
        <Icon name="chev" size={12} className="head-chev" />
      </button>
      <div className="head-side head-end">
        {live && <LiveChip bot={live.bot} onOpen={live.onOpen} />}
        {work}
      </div>
    </header>
  );
}

/** The word that brings the Work column back, at the top right of the chat while the column isn't out. */
export function WorkButton({ needs, fresh, onOpen }: { needs: boolean; fresh: number; onOpen: () => void }) {
  return (
    <button type="button" className="work-open" data-work-open aria-label={['Work', needs ? 'needs you' : '', fresh ? `${fresh} new` : ''].filter(Boolean).join(', ')} data-tip={`Show the tasks  ${keys('⌥⌘1')}`} onClick={onOpen}>
      Work
      {needs ? <NeedMark bare /> : fresh > 0 && <Badge n={fresh} />}
    </button>
  );
}

/**
 * The column on the right: full height, on the chat's own ground with a line between them. Opening, the chat makes room at
 * once and the column slides in over it; closing, it slides away and the chat takes the room back after. No width
 * animates, so a long chat lays out once each way (see .panel in styles.css). With no room for it (over) it slides in
 * over the chat instead, and a press outside puts it away.
 */
export function SidePanel(props: {
  ctx: Ctx;
  project: Project;
  open: boolean;
  /** Keep drawing the content while the column closes, so it doesn't go blank mid-slide. */
  shown: boolean;
  /** An artifact or the changes stand in its place: it is back by itself once they close. */
  away: boolean;
  over: boolean;
  tab: PanelTab;
  /** The Details page asked for from elsewhere (the Computer pill, a take over). */
  page?: DetailsPage;
  asked: number;
  tasks: Task[];
  newIn: (t: Task) => number;
  onTab: (t: PanelTab) => void;
  /** Puts Work away. */
  onHide: () => void;
  /** Esc in Details, or over the chat: back to what was there before. */
  onLeave: () => void;
  onMemoryFile: (id: string) => void;
  memoryCurrent?: string;
  onSkill?: (id: string) => void;
  skillCurrent?: string;
  onLargeComputer: () => void;
  onDelete: () => void;
}) {
  const { ctx, project, open, shown, away, over, tab } = props;
  // The slide starts two frames after the chat made room, once its one new layout is on screen; started at once, the
  // browser was busy with that layout and showed the slide already most of the way in.
  const [slid, setSlid] = useState(open);
  useEffect(() => {
    if (!open) return setSlid(false);
    let next = 0;
    const first = requestAnimationFrame(() => (next = requestAnimationFrame(() => setSlid(true))));
    return () => (cancelAnimationFrame(first), cancelAnimationFrame(next));
  }, [open]);
  // The room for the column changes inside a frame, so the chat's new layout, its keeping your place (its ResizeObserver)
  // and the paint all happen in that one frame, and nothing in between sees the chat moved. Closing, the column keeps
  // its room until it has slid away; the chat then takes it back in one layout.
  const takes = open && !over;
  const [room, setRoom] = useState(takes);
  useEffect(() => {
    let frame = 0;
    const set = (on: boolean) => (frame = requestAnimationFrame(() => flushSync(() => setRoom(on))));
    const t = takes ? (set(true), 0) : window.setTimeout(() => set(false), over ? 0 : (reduced() ? 100 : D.d2) + 20);
    return () => (clearTimeout(t), cancelAnimationFrame(frame));
  }, [takes, over]);
  // The sandbox's live screen only starts loading once the slide is over, and stays while the column slides away.
  const [settled, setSettled] = useState(open);
  useEffect(() => {
    if (!open) return;
    if (!slid) return setSettled(false);
    const t = window.setTimeout(() => setSettled(true), reduced() ? 0 : D.d3);
    return () => clearTimeout(t);
  }, [open, slid]);
  const panelRef = useRef<HTMLElement>(null);
  const details = tab === 'details';
  // Esc leaves Details wherever focus is (overlays over it handle Esc first), and puts away a column that lies over the
  // chat. The Work column beside it is part of the window: Esc leaves it be. In a field, the first Esc leaves the field.
  useEscape(open && !away && (details || over), (e) => {
    const el = panelRef.current;
    if (!el) return false;
    const field = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('input, textarea, select, [contenteditable="true"]');
    if (field) {
      if (el.contains(field)) el.querySelector<HTMLElement>('.panel-tabs [aria-selected="true"]')?.focus();
      else field.blur();
      return true;
    }
    props.onLeave();
    return true;
  });
  // Focus moves into Details when it opens from the name (or from nowhere), so the keyboard and Esc reach it.
  // Opened with ⌘I while typing, focus stays in the message box.
  useEffect(() => {
    if (!open || !slid || !details) return;
    const a = document.activeElement;
    if (a && a !== document.body && !a.closest('.head-pill, .task-pill')) return;
    panelRef.current?.querySelector<HTMLElement>('.panel-tabs [aria-selected="true"]')?.focus({ preventScroll: true });
  }, [open, slid, details]);
  const tabs = panelTabs(project);
  const live = open && !away;
  // From one word to the other, what is under them comes from the side of the word you pressed.
  const tabWas = useRef({ tab, live });
  useLayoutEffect(() => {
    const was = tabWas.current;
    tabWas.current = { tab, live };
    const body = panelRef.current?.querySelector('.panel-body');
    if (!body || !live || !was.live || was.tab === tab || reduced()) return;
    play(body, [{ opacity: 0, transform: `translateX(${tab === 'details' ? 24 : -24}px)` }, { opacity: 1, transform: 'none' }], { duration: 240, easing: SOFT });
  }, [tab, live]);
  return (
    <>
      {live && over && <div className="panel-out" onClick={props.onLeave} aria-hidden="true" />}
      <aside
        ref={panelRef}
        id="side-panel"
        className={'panel' + (open ? ' open' : '') + (room ? ' room' : '') + (open && slid ? ' in' : '') + (over ? ' over' : '') + (away ? ' away' : '')}
        aria-label={details ? 'Details' : 'Work'}
        aria-hidden={!live}
        // Closed, nothing inside can be tabbed to or read out.
        {...(!live ? { inert: '' } : {})}
      >
        <div className="panel-in">
          <div className="panel-top" data-tauri-drag-region={drag('deep')}>
            <div className="panel-tabs" role="tablist" aria-label="Beside the chat">
              {tabs.map((t, i) => (
                <button key={t} type="button" role="tab" aria-selected={t === tab} data-panel-tab={t} data-tip={keys('⌥⌘' + (i + 1))} onClick={() => props.onTab(t)}>
                  {t === 'work' ? 'Work' : 'Details'}
                </button>
              ))}
            </div>
            <button className="iconbtn panel-hide" aria-label="Close panel" data-tip={details || over ? 'Close  Esc' : 'Hide the tasks'} onClick={details || over ? props.onLeave : props.onHide}>
              <Icon name="close" size={16} />
            </button>
          </div>
          {shown && !away && (
            <div className="panel-body" id="pn-body" key={tab} role="tabpanel" aria-label={details ? 'Details' : 'Work'}>
              {details ? (
                <ProjectSettings
                  ctx={ctx}
                  project={project}
                  settled={settled}
                  want={props.page}
                  asked={props.asked}
                  onLargeComputer={props.onLargeComputer}
                  onClose={props.onLeave}
                  onDelete={props.onDelete}
                  memoryCurrent={props.memoryCurrent}
                  onMemoryFile={props.onMemoryFile}
                  skillCurrent={props.skillCurrent}
                  onSkill={props.onSkill}
                />
              ) : (
                <Work ctx={ctx} project={project} tasks={props.tasks} newIn={props.newIn} />
              )}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
