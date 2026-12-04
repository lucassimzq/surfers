import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Message, Project, PullRequest, Task } from '../shared/types';
import { accessoryOf, avatarOf } from '../shared/avatars';
import { COMPUTER_LIVE_MS, usingComputer } from '../shared/groups';
import { prPillTone, prStatus } from '../shared/pr-status';
import { chatArtifacts } from '../shared/chat-artifacts';
import { replyText } from '../shared/reply-text';
import type { Ctx } from './App';
import { SandboxScreen, clearComputerHandoff, resolveComputer, useComputerHandoff, useComputers, useProjectComputer } from './computers';
import { Icon, clockTime, stampLabel, when } from './ui';
import { recall, remember } from './storage';
import { Avatar, CaptainAvatar } from './avatar';

/*
 * What bot chats and group chats share: a Slack-like feed where everyone posts from the left with a face and a name,
 * work (a task, or a group's thread) as a card with small count pills, and a panel on the right that opens it.
 */

/** A sender's face, name and time over the first of their messages in a row. */
export function FeedHead({ face, name, at, note }: { face: ReactNode; name: string; at?: number; note?: ReactNode }) {
  return (
    <div className="feed-head">
      <span className="feed-face">{face}</span>
      <b>{name}</b>
      {at ? <span className="faint" title={stampLabel(at)}>{clockTime(at)}</span> : null}
      {note}
    </div>
  );
}

/** You, the captain, in a feed. */
export function YouFace({ size = 28 }: { size?: number }) {
  return <CaptainAvatar size={size} />;
}

/** What the feeds call you: the captain of your crew of bots. */
export const YOU_NAME = 'Captain';

/** Who said a message in a feed: you, the bot, or nobody (a stamp, a system line). */
export type Sender = 'you' | string | null;

/** Whether an item needs a head: someone else spoke last, or it's been a while since this sender's head. */
export function needsHead(prev: { who: Sender; at: number } | null, who: Sender, at: number): boolean {
  if (!who) return false;
  return !prev || prev.who !== who || at - prev.at > 10 * 60_000;
}

export interface Counts {
  prs: PullRequest[];
  artifacts: number;
  images: number;
  done: number;
  total: number;
  /** Name of the computer a bot is on right now. */
  computer?: string;
  /** Someone waits on you: the question, for the tip. */
  asks?: string;
}

/** What a set of tasks made, for its pills. */
export function countsOf(tasks: Task[], messages: Message[], prs: PullRequest[]): Counts {
  const ids = new Set(tasks.map((t) => t.id));
  const mine = messages.filter((m) => m.taskId && ids.has(m.taskId));
  const list = tasks.flatMap((t) => t.checklist || []);
  return {
    prs,
    artifacts: chatArtifacts(mine.filter((m) => m.role === 'artifact')).length,
    images: mine.filter((m) => m.role === 'image').length,
    done: list.filter((x) => x.done).length,
    total: list.length,
  };
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** "2 pull requests · 1 ready, 1 merged" */
function prTip(prs: PullRequest[]): string {
  const by = new Map<string, number>();
  for (const r of prs) by.set(prStatus(r), (by.get(prStatus(r)) || 0) + 1);
  return `${plural(prs.length, 'pull request')} · ${[...by].map(([w, n]) => `${n} ${w.toLowerCase()}`).join(', ')}`;
}

/**
 * Small pills under a task or thread, like reactions in a team chat: a question waiting on you, pull requests,
 * artifacts, images, progress and a live computer. Each says more on hover; a click opens the work (or the computer
 * screen directly for the live computer pill).
 */
export function CountPills({ c, onOpen, onComputer }: { c: Counts; onOpen: () => void; onComputer?: () => void }) {
  const items: { key: string; tip: string; cls?: string; body: ReactNode; onClick?: () => void }[] = [];
  if (c.asks) items.push({ key: 'ask', cls: 'ask', tip: c.asks, body: <><Icon name="circle-help" size={13} />Asks you</> });
  if (c.prs.length) {
    const tone = prPillTone(c.prs);
    items.push({ key: 'pr', tip: prTip(c.prs), body: <><Icon name={tone === 'merged' ? 'merged' : 'pr'} size={13} className={tone ? 'pr-ic-' + tone : undefined} />{c.prs.length}</> });
  }
  if (c.artifacts) items.push({ key: 'art', cls: 'art', tip: plural(c.artifacts, 'artifact'), body: <><Icon name="page" size={13} />{c.artifacts}</> });
  if (c.images) items.push({ key: 'img', cls: 'img', tip: plural(c.images, 'image'), body: <><Icon name="image" size={13} />{c.images}</> });
  if (c.total) items.push({ key: 'done', cls: c.done === c.total ? 'done' : '', tip: c.done === c.total ? 'All done' : `Progress ${c.done} of ${c.total}`, body: <><ProgressRing done={c.done} total={c.total} />{c.done}/{c.total}</> });
  if (c.computer) items.push({ key: 'pc', tip: `On ${c.computer} now · watch`, body: <><span className="g-livedot" aria-hidden="true" /><Icon name="monitor" size={13} /></>, onClick: onComputer });
  if (!items.length) return null;
  return (
    <span className="cpills">
      {items.map((x) => (
        <button
          key={x.key}
          type="button"
          className={'cpill' + (x.cls ? ' ' + x.cls : '')}
          data-tip={x.tip}
          data-cpill={x.key}
          aria-label={x.tip}
          onClick={(e) => (e.stopPropagation(), (x.onClick || onOpen)())}
        >
          {x.body}
        </button>
      ))}
    </span>
  );
}

/** How far a checklist is, as a small ring that fills (decorative: the pill's label says the numbers). */
export function ProgressRing({ done, total, size = 13 }: { done: number; total: number; size?: number }) {
  const r = 6;
  const len = 2 * Math.PI * r;
  return (
    <svg className="pring" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeOpacity=".22" strokeWidth="2" />
      {done > 0 && <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray={`${(len * done) / Math.max(total, 1)} ${len}`} transform="rotate(-90 8 8)" />}
    </svg>
  );
}

/** A speech bubble with the reply count and when the last one came, under a card, opening it. Words in the tip. */
export function RepliesLine({ faces, replies, lastAt, fresh, open, onOpen }: { faces?: ReactNode; replies: number; lastAt: number; fresh?: number; open?: boolean; onOpen: () => void }) {
  return (
    <button
      className="g-replies"
      onClick={onOpen}
      aria-expanded={open}
      aria-label={`${plural(replies, 'reply', 'replies')}${fresh ? `, ${fresh} new` : ''}${lastAt > 0 ? `, last ${when(lastAt)}` : ''}, open`}
      data-tip={replies ? `${plural(replies, 'reply', 'replies')}${lastAt > 0 ? ` · last ${when(lastAt)}` : ''}` : undefined}
    >
      {faces}
      {replies ? <><Icon name="message-square" size={14} className="g-replies-ic" /><b>{replies}</b></> : <b>Open</b>}
      {/* "3 new", not a bare 3: it sat next to the reply count and read as the same number twice. */}
      {fresh ? <span className="nb">{fresh} new</span> : null}
      {lastAt > 0 && <span className="faint">{when(lastAt)}</span>}
      <Icon name="fwd" size={14} className="g-replies-chev" />
    </button>
  );
}

// ---------- the panel on the right ----------

const WIDTH_KEY = 'surfers-thread-w';
const MIN_W = 340;
/** Room the chat on the left keeps, with the sidebar. */
const KEEP = 260 + 420;

const clampW = (w: number) => Math.round(Math.max(MIN_W, Math.min(w, window.innerWidth - KEEP)));

/** The thread panel's width, the same for every chat, kept on this Mac. null: the default width from the CSS. */
export function usePanelWidth(): [number | null, (w: number | null) => void] {
  const [w, setW] = useState<number | null>(() => {
    const v = Number(recall(WIDTH_KEY));
    return v > 0 ? v : null;
  });
  const set = useCallback((n: number | null) => {
    setW(n);
    remember(WIDTH_KEY, n ? String(n) : null);
  }, []);
  return [w, set];
}

/** The style that gives a panel its width, kept inside the window as it gets smaller. */
export function panelStyle(w: number | null): React.CSSProperties | undefined {
  return w ? ({ '--pw': clampW(w) + 'px' } as React.CSSProperties) : undefined;
}

/**
 * Shared resize gutter sitting in the gap between the left chat sheet and the right panel (mirroring `.aw-gutter`).
 * Drag to resize, double-click for the default width, or use ←/→ from the keyboard.
 */
export function SplitGutter({ panelRef, width, onWidth }: { panelRef: React.RefObject<HTMLElement | null>; width: number | null; onWidth: (w: number | null) => void }) {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const panel = panelRef.current;
    panel?.classList.toggle('dragging', dragging);
    document.body.classList.toggle('col-resizing', dragging);
    return () => {
      panel?.classList.remove('dragging');
      document.body.classList.remove('col-resizing');
    };
  }, [dragging, panelRef]);
  const start = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const panel = panelRef.current;
    if (!panel) return;
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = panel.getBoundingClientRect().width;
    setDragging(true);
    let last = w0;
    const move = (ev: PointerEvent) => {
      last = clampW(w0 + (x0 - ev.clientX));
      panel.style.setProperty('--pw', last + 'px');
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDragging(false);
      onWidth(last);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const now = () => panelRef.current?.getBoundingClientRect().width || width || MIN_W;
  return (
    <div
      className={'split-gutter' + (dragging ? ' dragging' : '')}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panels. Drag, or use the arrow keys"
      aria-valuenow={Math.round(now())}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={start}
      onDoubleClick={() => onWidth(null)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        onWidth(clampW(now() + (e.key === 'ArrowLeft' ? 40 : -40)));
      }}
    />
  );
}

// ---------- computer in chat and panel (shared by bot chats and group threads) ----------

/** Renders again when a bot's "using the computer" runs out, so the live dots and "Using …" go away by themselves. */
export function useComputerExpiry(tasks: Task[]): number {
  const [tick, setTick] = useState(0);
  const next = Math.min(...tasks.filter((t) => usingComputer(t)).map((t) => t.computerAt! + COMPUTER_LIVE_MS));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const id = window.setTimeout(() => setTick((n) => n + 1), Math.max(0, next - Date.now()) + 50);
    return () => clearTimeout(id);
  }, [next]);
  return tick;
}

/** "● Linux 1" in a chat or group header while a bot works on a computer. A click shows it in the right panel. */
export function LiveChip({ bot, onOpen }: { bot: Project; onOpen: () => void }) {
  const v = useComputers();
  const name = bot.computer ? resolveComputer(v, bot.computer).name : 'Computer';
  return (
    <button className="g-livechip" onClick={onOpen} data-tip={`${bot.name} is using ${name}`} aria-label={`${bot.name} is using ${name}. Watch`}>
      <span className="g-livedot" aria-hidden="true" />
      <Icon name="screen" size={14} />
      {name}
    </button>
  );
}

/** "Using Linux 1" under a working bot's live line, while it is on its computer. A click shows the screen in the panel. */
export function ComputerCard({ bot, onOpen }: { bot: Project; onOpen: () => void }) {
  const computer = useProjectComputer(bot);
  if (!computer) return null;
  return (
    <button className="g-ccard" onClick={onOpen}>
      <span className="g-ccard-ic"><Icon name="screen" size={18} /></span>
      <span className="g-ccard-t">
        <b><span className="g-livedot" aria-hidden="true" />Using {computer.name}</b>
        <span className="faint">Watch or take control</span>
      </span>
      <Icon name="fwd" size={14} />
    </button>
  );
}

/** One bot's computer, watched inside the right panel: Take control lets your clicks through. Tabs when several bots have one. */
export function PanelComputer({ ctx, bot, tasks, others, onBot, onLarge }: {
  ctx: Ctx;
  bot: Project;
  tasks: Task[];
  others?: string[];
  onBot?: (id: string) => void;
  onLarge?: () => void;
}) {
  const computer = useProjectComputer(bot);
  const rawHandoff = useComputerHandoff();
  const handoff = rawHandoff && rawHandoff.projectId === bot.id && tasks.some((t) => t.id === rawHandoff.taskId && t.status === 'needs' && t.question?.id === rawHandoff.questionId) ? rawHandoff : null;
  const [driving, setDriving] = useState(false);
  const running = computer?.sandbox?.state === 'running';
  useEffect(() => {
    if (handoff && running) setDriving(true);
    else if (!running) setDriving(false);
  }, [computer?.key, running, handoff?.questionId]);
  useEffect(() => {
    if (rawHandoff && rawHandoff.projectId === bot.id && !handoff) clearComputerHandoff();
  }, [rawHandoff, handoff, bot.id]);
  const withComputers = (others || []).map((id) => ctx.snap.projects.find((p) => p.id === id)).filter((p): p is Project => !!p?.computer);
  const task = tasks.find((t) => t.projectId === bot.id && usingComputer(t));
  const activeDrive = driving || !!handoff;
  return (
    <div className="g-computer">
      {withComputers.length > 1 && onBot && (
        <div className="g-ctabs" role="tablist">
          {withComputers.map((b) => (
            <button key={b.id} role="tab" aria-selected={b.id === bot.id} onClick={() => onBot(b.id)}>
              <Avatar id={avatarOf(b)} accessory={accessoryOf(b)} size={18} />
              {b.name}
            </button>
          ))}
        </div>
      )}
      {computer ? (
        <>
          <div className="g-cwho">
            <Avatar id={avatarOf(bot)} accessory={accessoryOf(bot)} size={20} />
            <span>{task ? <><b>{bot.name}</b> is using <b>{computer.name}</b>: {replyText(task.line || 'Working')}</> : <><b>{computer.name}</b> · {bot.name} isn't using it right now</>}</span>
          </div>
          <SandboxScreen
            ctx={ctx}
            project={bot}
            picked={computer}
            corner={null}
            watch={!activeDrive}
            driving={activeDrive}
            handoff={handoff}
            onHandoffDone={() => setDriving(false)}
          />
          {((running && !handoff) || onLarge) && (
            <div className="pn-acts">
              {running && !handoff && (
                <button className="btn small quiet" aria-pressed={driving} onClick={() => setDriving((d) => !d)}>
                  {driving ? 'Hand back' : 'Take control'}
                </button>
              )}
              {onLarge && <button className="btn small quiet" onClick={onLarge}>Open large</button>}
            </div>
          )}
        </>
      ) : (
        <p className="muted g-cnone">{bot.name} has no computer.</p>
      )}
    </div>
  );
}
