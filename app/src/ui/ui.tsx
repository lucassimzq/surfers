import { FLOATS_CLOSE, closeFloats } from './backdrop';
import Markdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { answerFor, choiceText, matchChoice, picksText, plainReply, replyBubbles, replyMarks, type Choice, type ChoiceState } from './reply-format';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { D, EASE, reduced } from './motion';
import { Num } from './num';
import { boxMotion, type BoxMotion } from './box-motion';
import { liftFrom } from './lift';
import { useMark, type MarkName } from './mark-motion';
import { confirmFirst, copyText, copyToast, onLinkMenu, onMenu, openMenu, openMenuUnder, quoteInReply, toastError, type MenuItem } from './menu';
import { PendingFiles, attachFiles, releaseFile, attachPastedText, getDraft, useDropTarget, inlineSnippet, setDraft, useDraft } from './attach';
import { keepPreview } from './sent-previews';
import { RichBox, type MentionKey, type MentionQuery, type MentionTag, type RichBoxHandle } from './editor';
import { mentionMarks } from './mention-marks';
import { taskNames, type Named } from './task-names';
import { lastSent, rememberSent } from './last-sent';
import { getActiveRemote, scoped } from './active-remote';
import { cmd, keys } from './platform';
import { POP, holdKeyboard } from './pops';
import { useEscape } from './escape';
import { cancel as cancelTalk, knownNames, left, sendFrom, talkIn, touched, useTalk, type TalkBox } from './talk';
import { CancelTalk, MicButton, TalkBar, TalkButtons, TalkNote } from './talk-bar';
import { fit } from '../shared/said';
import { mentionsIn } from '../shared/groups';
import { REACTIONS } from '../shared/reactions';
import { api } from './api';
import { EmojiBadge } from './reaction';
import type { Attachment, Effort, PullRequest, QueuedPrompt, Snapshot, Task, TaskStatus } from '../shared/types';
import { ALL_EFFORTS, EFFORTS, STATUS_LABEL, agentLabel, resetLabel } from '../shared/types';
import { docUrlTransform, isAnchorLink, isFileLink, isMailtoLink, isWebLink, markdownUrlTransform, shortLink } from '../shared/links';
import { colourCode } from './review-colour';
import { prStatus, prTone, type PrTone } from '../shared/pr-status';
import { prRef } from '../shared/pr-link';
import { PrLink } from './pr-link';
import { LUCIDE } from './lucide';
import { TapLand, Undo, fillStyle, pressTap, useHeld, type Tap } from './tap';
import { usePendingList } from './pending-send';
import { SHOW_IN_FINDER } from './platform';
import { endLook, pausedUntil } from '../shared/task-meta';
import { MARK_LABEL, markOf, type Mark } from '../shared/task-sections';

const PATHS: Record<string, ReactNode> = {
  search: <><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5L14 14" /></>,
  screen: <><rect x="2" y="2.5" width="12" height="8.5" rx="1.5" /><path d="M6 13.5h4M8 11v2.5" /></>,
  laptop: <><rect x="3" y="3" width="10" height="7" rx="1" /><path d="M1.5 12.5h13" /></>,
  phone: <><rect x="4.5" y="1.5" width="7" height="13" rx="1.8" /><path d="M7.2 12.3h1.6" /></>,
  plus: <path d="M8 3v10M3 8h10" />,
  minus: <path d="M3.5 8h9" />,
  more: <><circle cx="3.5" cy="8" r=".9" fill="currentColor" /><circle cx="8" cy="8" r=".9" fill="currentColor" /><circle cx="12.5" cy="8" r=".9" fill="currentColor" /></>,
  layers: <><path d="M8 2.5l5.5 3L8 8.5l-5.5-3z" /><path d="M2.5 8.2L8 11.2l5.5-3" /><path d="M2.5 10.9L8 13.9l5.5-3" /></>,
  image: <><rect x="2" y="2.5" width="12" height="11" rx="1.5" /><circle cx="6" cy="6.2" r="1.2" /><path d="M2.5 12l3.5-3.5 2.5 2.5 2-2 3 3" /></>,
  up: <path d="M8 13V3M4 7l4-4 4 4" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  check: <path d="M3 8.5l3.2 3L13 4.5" />,
  file: <><path d="M4 2h5l3 3v9H4z" /><path d="M9 2v3h3" /></>,
  page: <><rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M2 5.8h12" /><circle cx="4.1" cy="4.15" r=".35" fill="currentColor" /><circle cx="5.5" cy="4.15" r=".35" fill="currentColor" /></>,
  warn: <><path d="M8 2.2 1.6 13.5h12.8z" /><path d="M8 6.6v3.1M8 11.6v.1" /></>,
  edit: <path d="M3 13l1-3.5L10.5 3l2.5 2.5L6.5 12z" />,
  term: <path d="M3 4.5l3.5 3.5L3 11.5M8.5 12H13" />,
  code: <path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5" />,
  git: <><circle cx="5" cy="3.8" r="1.6" /><circle cx="5" cy="12.2" r="1.6" /><circle cx="11" cy="6" r="1.6" /><path d="M5 5.4v5.2M11 7.6c0 2.4-6 1.4-6 3" /></>,
  // Symmetric about the 8,8 centre (y 6.25–9.75), so the chevron sits exactly mid-height wherever it goes.
  chev: <path d="M4.5 6.25L8 9.75l3.5-3.5" />,
  back: <path d="M10 3.5L5.5 8l4.5 4.5" />,
  expand: <path d="M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9" />,
  collapse: <path d="M13 7H9V3M9 7l4.5-4.5M3 9h4v4M7 9l-4.5 4.5" />,
  fwd: <path d="M6 3.5L10.5 8 6 12.5" />,
  reload: <><path d="M13 8a5 5 0 1 1-1.5-3.5" /><path d="M13 2.5V5h-2.5" /></>,
  chat: <path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z" />,
  board: <><rect x="2" y="2.5" width="3.5" height="11" rx="1" /><rect x="6.25" y="2.5" width="3.5" height="7" rx="1" /><rect x="10.5" y="2.5" width="3.5" height="9" rx="1" /></>,
  apps: <><rect x="2" y="2" width="5" height="5" rx="1.4" /><rect x="9" y="2" width="5" height="5" rx="1.4" /><rect x="2" y="9" width="5" height="5" rx="1.4" /><rect x="9" y="9" width="5" height="5" rx="2.5" /></>,
  memory: <><path d="M3.5 2.5h7.5a1 1 0 0 1 1 1v10H4.5a1 1 0 0 1-1-1z" /><path d="M3.5 11.5a1 1 0 0 1 1-1H12M6 5.5h3.5" /></>,
  settings: <><path d="M12.86 8.60 L14.24 9.41 L13.41 11.41 L11.86 11.01 L11.01 11.86 L11.41 13.41 L9.41 14.24 L8.60 12.86 L7.40 12.86 L6.59 14.24 L4.59 13.41 L4.99 11.86 L4.14 11.01 L2.59 11.41 L1.76 9.41 L3.14 8.60 L3.14 7.40 L1.76 6.59 L2.59 4.59 L4.14 4.99 L4.99 4.14 L4.59 2.59 L6.59 1.76 L7.40 3.14 L8.60 3.14 L9.41 1.76 L11.41 2.59 L11.01 4.14 L11.86 4.99 L13.41 4.59 L14.24 6.59 L12.86 7.40z" /><circle cx="8" cy="8" r="2.1" /></>,
  person: <><circle cx="8" cy="5.5" r="2.5" /><path d="M3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4" /></>,
  plug: <path d="M6 2v3M10 2v3M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11v3" />,
  copy: <><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></>,
  quote: <path d="M3.5 8h3v3.5h-3zM3.5 8c0-2 .8-3.3 2.6-4M9.5 8h3v3.5h-3zM9.5 8c0-2 .8-3.3 2.6-4" />,
  flow: <><circle cx="4" cy="3.5" r="1.6" /><circle cx="4" cy="12.5" r="1.6" /><path d="M4 5.1v5.8M7.5 3.5h5.5M7.5 8h5.5M7.5 12.5h5.5" /></>,
  grip: <><circle cx="6" cy="4" r=".9" fill="currentColor" /><circle cx="10" cy="4" r=".9" fill="currentColor" /><circle cx="6" cy="8" r=".9" fill="currentColor" /><circle cx="10" cy="8" r=".9" fill="currentColor" /><circle cx="6" cy="12" r=".9" fill="currentColor" /><circle cx="10" cy="12" r=".9" fill="currentColor" /></>,
  camera: <><path d="M2.5 5.5h2.2l1.2-1.8h4.2l1.2 1.8h2.2v7h-11z" /><circle cx="8" cy="8.8" r="2.1" /></>,
  pr: <><circle cx="4" cy="3.5" r="1.6" /><circle cx="4" cy="12.5" r="1.6" /><circle cx="12" cy="12.5" r="1.6" /><path d="M4 5.1v5.8M12 10.9V6.5a2 2 0 0 0-2-2H7.5M9 3 7.5 4.5 9 6" /></>,
  'pr-closed': <><circle cx="4" cy="3.5" r="1.6" /><circle cx="4" cy="12.5" r="1.6" /><circle cx="12" cy="12.5" r="1.6" /><path d="M4 5.1v5.8M12 10.9V7.6M10.4 1.9l3.2 3.2M13.6 1.9l-3.2 3.2" /></>,
  'pr-draft': <><circle cx="4" cy="3.5" r="1.6" /><circle cx="4" cy="12.5" r="1.6" /><circle cx="12" cy="12.5" r="1.6" /><path d="M4 5.1v5.8M12 9.4V8.6M12 6V5.2M12 2.7V1.9" /></>,
  merged: <><circle cx="4" cy="3.5" r="1.6" /><circle cx="4" cy="12.5" r="1.6" /><circle cx="12" cy="8" r="1.6" /><path d="M4 5.1v5.8M4 5.5c0 2 2 2.5 6.4 2.5" /></>,
  link: <path d="M7 9a2.6 2.6 0 0 0 3.7 0l2-2A2.6 2.6 0 0 0 9 3.3l-.8.8M9 7a2.6 2.6 0 0 0-3.7 0l-2 2A2.6 2.6 0 0 0 7 12.7l.8-.8" />,
  note: <path d="M3.5 3.5h9v9h-9zM6 6.5h4M6 9.5h2.5" />,
  folder: <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.5 1.5h4.9A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />,
  stop: <rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" />,
  tick: <path d="M3.5 8.5l3 3 6-6.5" />,
  clip: <path d="M13 7.6 8.1 12.5a3.1 3.1 0 0 1-4.4-4.4l5.1-5.1a2 2 0 0 1 2.9 2.9l-5 5a.9.9 0 0 1-1.3-1.3l4.5-4.5" />,
  clock: <><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3.2l2.2 1.3" /></>,
  pip: <><rect x="2" y="2.5" width="12" height="11" rx="2" /><rect x="7.5" y="7" width="4.5" height="4" rx="1" fill="currentColor" stroke="none" /></>,
  dock: <><rect x="2" y="2.5" width="12" height="11" rx="2" /><path d="M9.5 2.5v11" /></>,
  down: <path d="M8 3.5v9M4 8.5l4 4 4-4" />,
  info: <><circle cx="8" cy="8" r="5.5" /><path d="M8 7.2v3.6" /><circle cx="8" cy="5.1" r=".7" fill="currentColor" stroke="none" /></>,
  video: <><rect x="2" y="4" width="8.5" height="8" rx="1.5" /><path d="M10.5 6.8l3.5-2v6.4l-3.5-2z" /></>,
  github: <path fill="currentColor" stroke="none" d="M8 .6A7.4 7.4 0 0 0 5.66 15c.37.07.5-.16.5-.35v-1.26c-2.06.45-2.5-.99-2.5-.99-.34-.86-.82-1.09-.82-1.09-.67-.46.05-.45.05-.45.75.05 1.14.77 1.14.77.66 1.13 1.74.81 2.17.62.07-.48.26-.81.47-1-1.65-.19-3.38-.82-3.38-3.67 0-.81.29-1.47.76-1.99-.08-.19-.33-.94.07-1.96 0 0 .62-.2 2.04.76a7.1 7.1 0 0 1 3.7 0c1.42-.96 2.04-.76 2.04-.76.4 1.02.15 1.77.07 1.96.48.52.76 1.18.76 1.99 0 2.86-1.74 3.48-3.4 3.66.27.23.51.68.51 1.38v2.05c0 .2.13.43.51.35A7.4 7.4 0 0 0 8 .6z" />,
  bitbucket: <path fill="currentColor" stroke="none" d="M2.2 2.5a.6.6 0 0 0-.6.7l1.6 9.8a.8.8 0 0 0 .8.65h7.95a.6.6 0 0 0 .6-.5l1.6-9.95a.6.6 0 0 0-.6-.7H2.2zm7.25 7.45H6.55l-.75-3.9h4.4l-.75 3.9z" />,
  wrap: <path d="M2.5 4h11M2.5 8h8.5a2 2 0 1 1 0 4H8.5M10 10.5 8.5 12 10 13.5M2.5 12h3" />,
};

/**
 * One icon, by name: the app's own 16px drawings (PATHS), or a Lucide icon (lucide.ts, 24px grid) drawn at the same
 * weight. label: the icon stands alone for a word, so it is announced and shows the word as its hover tip.
 */
export function Icon({ name, size = 18, sw = 1.5, className, label }: { name: keyof typeof PATHS | string; size?: number; sw?: number; className?: string; label?: string }) {
  const a11y = label ? { role: 'img', 'aria-label': label, 'data-tip': label } : { 'aria-hidden': true as const };
  const lucide = LUCIDE[name];
  const grid = lucide !== undefined ? 24 : 16;
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => centreIcon(ref.current, name, grid), [name, grid]);
  const viewBox = CENTRED.get(name) || `0 0 ${grid} ${grid}`;
  if (lucide !== undefined) {
    // The same stroke on a 24 grid looks 1.5x thinner, so scale it up to match the hand-drawn set.
    return <svg ref={ref} {...a11y} className={className} width={size} height={size} viewBox={viewBox} fill="none" stroke="currentColor" strokeWidth={sw * 1.4} strokeLinecap="round" strokeLinejoin="round" style={{ flex: 'none' }} dangerouslySetInnerHTML={{ __html: lucide }} />;
  }
  return (
    <svg ref={ref} {...a11y} className={className} width={size} height={size} viewBox={viewBox} fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" style={{ flex: 'none' }}>
      {PATHS[name]}
    </svg>
  );
}

/**
 * Each icon's viewBox, moved so its drawing sits exactly in the middle of its square. Many glyphs aren't drawn about
 * the middle of their grid (Lucide's refresh arrows, chevrons, the search lens), which left them up to a pixel off in
 * round buttons. The drawing's own box (getBBox, without the stroke, which adds the same on every side) is measured the
 * first time an icon shows and kept for every later one, so new icons are centred too. test/icon-centre-e2e.mjs
 * checks the painted pixels of every icon on the main screens.
 */
const CENTRED = new Map<string, string>();
function centreIcon(svg: SVGSVGElement | null, name: string, grid: number) {
  if (!svg || typeof svg.getBBox !== 'function') return;
  let box = CENTRED.get(name);
  if (!box) {
    let b: DOMRect;
    try { b = svg.getBBox(); } catch { return; }
    if (!b.width && !b.height) return; // not laid out yet (display: none): try again next time it shows
    const r = (v: number) => Math.round(v * 1000) / 1000;
    box = `${r(b.x + b.width / 2 - grid / 2)} ${r(b.y + b.height / 2 - grid / 2)} ${grid} ${grid}`;
    CENTRED.set(name, box);
  }
  if (svg.getAttribute('viewBox') !== box) svg.setAttribute('viewBox', box);
}

/**
 * The one-click pin on a sidebar row (owner's pick 2026-12-15): it takes the time's place while the pointer is on the
 * row, and is filled on a pinned row. A span, because the row is itself a button; it is for the pointer only, and the
 * row's right-click menu keeps Pin to top / Unpin for the keyboard and for screen readers.
 */
export function RowPin({ pinned, onToggle }: { pinned: boolean; onToggle: () => void }) {
  return (
    <span
      className={'prow-pinbtn' + (pinned ? ' on' : '')}
      data-own-press=""
      aria-hidden="true"
      data-tip={pinned ? 'Unpin' : 'Pin to top'}
      onClick={(e) => {
        // The row under it must not open.
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
    >
      <Icon name="pin" size={14} />
    </span>
  );
}

/** A status pill. When the status changes, the pill resizes smoothly and the new word slides in. */
export function Chip({ status, compact, ended }: { status: TaskStatus; compact?: boolean; ended?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef<{ status: TaskStatus; width: number } | null>(null);
  const [moved, setMoved] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current!;
    const width = el.offsetWidth;
    const was = last.current;
    last.current = { status, width };
    if (!was || was.status === status) return;
    if (!moved) setMoved(true);
    if (!reduced() && Math.abs(was.width - width) > 1) el.animate([{ width: was.width + 'px' }, { width: width + 'px' }], { duration: D.d3, easing: EASE.out });
  }, [status]);
  // compact (thread status lines): Working and Resolved need no word, their icon and colour say it; the word moves to
  // the tip and label. Resolved shows how it ended (ended: the task's line). Needs you and Ready keep their words.
  if (compact && (status === 'working' || status === 'done')) {
    const end = status === 'done' ? endLook(ended) : null;
    const word = end ? end.word : STATUS_LABEL[status];
    return (
      <span ref={ref} className={'chip chip-ic ' + status} role="img" aria-label={word} data-tip={word}>
        {end ? <Icon name={end.icon} size={14} sw={1.6} className={'ic-' + end.icon} /> : <StatusIcon status={status} bare />}
      </span>
    );
  }
  return (
    <span ref={ref} className={'chip ' + status}>
      <StatusIcon status={status} bare />
      <span key={status} className={moved ? 'chip-word' : undefined}>{STATUS_LABEL[status]}</span>
    </span>
  );
}

// The marks' drawings, on an 18 grid around its middle (9, 9): eight places on one circle, each a dot or part of a line.
// The names on the parts (line, track, data-dot, disc, tick, bang) are what mark-motion.ts moves.
const spot = (i: number, r: number) => <circle key={i} data-dot={i} cx={9 + 7 * Math.cos((i * Math.PI) / 4)} cy={9 + 7 * Math.sin((i * Math.PI) / 4)} r={r} />;
const dotted = (r: number) => <g className="fill">{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => spot(i, r))}</g>;
const half = (r: number) => (
  <>
    <path className="line" d="M9 2a7 7 0 0 1 0 14" strokeWidth={r * 2} />
    <g className="fill">{[3, 4, 5].map((i) => spot(i, r))}</g>
  </>
);
const MARKS: Record<MarkName, JSX.Element> = {
  needs: half(1.05),
  waiting: half(0.95),
  failed: (
    <>
      <circle className="line" cx="9" cy="9" r="7" strokeWidth="2.1" />
      <g className="bang">
        <path d="M9 5.4v3.9" strokeWidth="1.7" />
        <circle className="fill" cx="9" cy="12.45" r="1" />
      </g>
    </>
  ),
  ready: dotted(1.05),
  idle: dotted(0.95),
  working: (
    <>
      <circle className="track" cx="9" cy="9" r="7" strokeWidth="1.8" />
      <path className="line turn" d="M9 2a7 7 0 0 1 7 7" strokeWidth="1.8" />
    </>
  ),
  paused: (
    <>
      <circle className="track" cx="9" cy="9" r="7" strokeWidth="1.8" />
      <path className="line" d="M9 2a7 7 0 0 1 7 7" strokeWidth="1.8" />
    </>
  ),
  resolved: (
    <>
      <circle className="fill disc" cx="9" cy="9" r="7.8" />
      <path className="tick" d="m5.9 9.15 2.15 2.15 4.05-4.6" strokeWidth="1.7" />
    </>
  ),
};
const MARK_OF: Record<TaskStatus, Mark> = { working: 'working', needs: 'needs', ready: 'ready', done: 'resolved' };

/**
 * A task's status as one small circle, the same everywhere (sidebar rows, the task's name pill, cards in the chat, the
 * palette; owner's pick, 2026-12-24). Needs you: half a line, half dots, in yellow. Ready: dots, in ink. Working: a
 * turning ring. Stopped with an error: a red ring with "!". Idle is the same drawing gone grey, Resolved a grey disc
 * with a check. When it changes in front of you, one mark turns into the next (mark-motion.ts). mark: what the task's
 * own times say (markOf), over its plain status. of: the task it belongs to, where the same place can show another one.
 * Its word is the label and the hover tip; bare: the word is already next to it.
 */
export function StatusIcon({ status, mark, bare, says, tip, of }: { status: TaskStatus; mark?: MarkName; bare?: boolean; says?: string; /** More to say when you point at it, after its word. */ tip?: string; of?: string }) {
  const m = mark || MARK_OF[status];
  const word = says || (m === 'paused' ? 'Working' : MARK_LABEL[m]);
  const { svg, was, moved } = useMark(m, of);
  return (
    <span className={`sicon ${status} mk-${m}${moved ? ' moved' : ''}`} {...(bare ? { 'aria-hidden': true } : { role: 'img', 'aria-label': word, 'data-tip': tip ? `${word} · ${tip}` : word })}>
      <svg ref={svg} className={was ? 'going' : undefined} viewBox="0 0 18 18" aria-hidden="true">
        {was && <g key={was} className="was">{MARKS[was]}</g>}
        <g key={m} className="now">{MARKS[m]}</g>
        {was && <path key="run" className={m === 'working' ? 'run turn' : 'run'} d="M9 2a7 7 0 1 1-.01 0" />}
      </svg>
    </span>
  );
}

/** Something here needs you: the same mark as on the task itself. */
export function NeedMark({ className, bare }: { className?: string; bare?: boolean }) {
  return (
    <span className={'need-mark' + (className ? ' ' + className : '')} {...(bare ? { 'aria-hidden': true } : { role: 'img', 'aria-label': 'Needs you' })}>
      <svg viewBox="0 0 18 18" aria-hidden="true">{MARKS.needs}</svg>
    </span>
  );
}

/** The three dots after "Working" that ripple while it runs. Decorative; a fixed box, so nothing around it moves. */
/** What the app itself is doing for a task right now (Task.appStep), with moving dots and shimmering words. */
export function AppStepLine({ step, who }: { step: string; who?: string }) {
  return (
    <span className="g-live-line app-step-line" role="status">
      <WorkDots />
      {who && <>{who}: </>}
      <span className="app-step">{step}…</span>
    </span>
  );
}

export function WorkDots() {
  return <span className="wdots" aria-hidden="true"><i /><i /><i /></span>;
}

export const effortLabel = (id: string) => ALL_EFFORTS.find((e) => e.id === id)?.label || id;

/**
 * One stop per effort the model offers (Claude five, some ChatGPT models six, Grok four). Drag, click a word, or use the arrow keys. Snaps with a short spring.
 * The track and thumb have large invisible hit areas, hovering the track previews where a click lands,
 * and the stop dots pop as the fill passes them.
 */
export function EffortSlider({ value, onChange, id, stops }: { value: Effort; onChange: (e: Effort) => void; id?: string; stops?: Effort[] }) {
  const list = stops?.length ? ALL_EFFORTS.filter((e) => stops.includes(e.id)) : EFFORTS;
  const last = Math.max(1, list.length - 1);
  const step = 100 / last;
  const idx = Math.max(0, list.findIndex((e) => e.id === value));
  const [drag, setDrag] = useState<number | null>(null);
  const [peek, setPeek] = useState<number | null>(null);
  const track = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  const ticks = useRef<(HTMLSpanElement | null)[]>([]);
  const lastP = useRef(idx * step);
  const speed = useRef({ x: 0, t: 0 });
  const lastPeek = useRef(idx);
  if (peek !== null) lastPeek.current = peek;
  const p = drag ?? idx * step;
  const near = Math.round(p / step);
  const at = (x: number) => {
    const r = track.current!.getBoundingClientRect();
    return Math.max(0, Math.min(100, ((x - r.left) / r.width) * 100));
  };
  const set = (k: number) => onChange(list[Math.max(0, Math.min(last, k))].id);
  // Pop each stop dot the fill crosses. A jump (click, key) staggers them along the way; a drag pops them as you pass.
  useEffect(() => {
    const from = lastP.current;
    lastP.current = p;
    if (from === p || reduced()) return;
    const lo = Math.min(from, p), hi = Math.max(from, p);
    const inner = list.slice(1).map((_, n) => n + 1);
    const hit = inner.filter((k) => k * step > lo && k * step <= hi);
    if (from > p) hit.reverse();
    hit.forEach((k, n) => {
      const el = ticks.current[k - 1];
      el?.animate([{ transform: 'scale(1)' }, { transform: 'scale(2.2)', offset: 0.45 }, { transform: 'scale(1)' }], { duration: D.d3, easing: 'ease-out', delay: drag === null ? n * 50 : 0 });
    });
  }, [p]);
  return (
    <div className={'eff' + (drag !== null ? ' drag' : '')} style={{ ['--p' as string]: p }}>
      <div
        className="eff-track"
        ref={track}
        onPointerDown={(e) => {
          track.current!.setPointerCapture(e.pointerId);
          setPeek(null);
          speed.current = { x: e.clientX, t: performance.now() };
          setDrag(at(e.clientX));
          thumb.current?.focus();
        }}
        onPointerMove={(e) => {
          if (drag === null) {
            // Preview the stop a click would pick.
            const k = Math.round(at(e.clientX) / step);
            setPeek(k === idx || e.target === thumb.current ? null : k);
            return;
          }
          // Stretch the thumb a little in the direction of a fast drag.
          const now = performance.now();
          const v = Math.abs(e.clientX - speed.current.x) / Math.max(1, now - speed.current.t);
          speed.current = { x: e.clientX, t: now };
          thumb.current?.style.setProperty('--sq', (1 + Math.min(0.18, v * 0.08)).toFixed(3));
          setDrag(at(e.clientX));
        }}
        onPointerLeave={() => setPeek(null)}
        onPointerUp={(e) => {
          if (drag === null) return;
          thumb.current?.style.setProperty('--sq', '1');
          setDrag(null);
          set(Math.round(at(e.clientX) / step));
        }}
        onPointerCancel={() => (thumb.current?.style.setProperty('--sq', '1'), setDrag(null))}
      >
        <div className="eff-fill" />
        {list.slice(1).map((_, n) => (
          <span key={n + 1} ref={(el) => (ticks.current[n] = el)} className={'eff-tick' + ((n + 1) * step < p - 1 ? ' on' : '')} style={{ left: (n + 1) * step + '%' }} />
        ))}
        <span className={'eff-ghost' + (peek !== null ? ' show' : '')} style={{ left: (peek ?? lastPeek.current) * step + '%' }} />
        <div
          ref={thumb}
          id={id}
          className="eff-thumb"
          role="slider"
          tabIndex={0}
          aria-label="Effort"
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={idx}
          aria-valuetext={list[idx].label}
          onKeyDown={(e) => {
            const d = ({ ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 } as Record<string, number>)[e.key];
            if (d) set(idx + d);
            else if (e.key === 'Home') set(0);
            else if (e.key === 'End') set(last);
            else return;
            e.preventDefault();
          }}
        />
      </div>
      <div className="eff-labels">
        {list.map((e, k) => (
          <button type="button" key={e.id} data-l={e.label} className={'eff-lab' + (k === near ? ' on' : '') + (k === peek ? ' peek' : '')} style={{ left: k * step + '%' }} onClick={() => set(k)} tabIndex={-1}>
            {e.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A popover: closes on a press outside it, on Escape or when another one opens, and has the keyboard while it is open. */
export function useOutside(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const shut = useRef(onClose);
  shut.current = onClose;
  useEffect(() => {
    if (!open) return;
    const close = () => shut.current();
    const down = (e: MouseEvent) => {
      // A pull request link's card is drawn on the page itself (pr-link.tsx), so a click in one never counts as outside.
      if ((e.target as Element | null)?.closest?.('[data-floating]')) return;
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Close only this popover, not the pane or dialog behind it.
      e.stopPropagation();
      close();
    };
    // One floating thing at a time: opening this one closes the others, and a dialog coming up closes this one.
    closeFloats(ref.current);
    const pop = ref.current && (ref.current.matches(POP) ? ref.current : ref.current.querySelector<HTMLElement>(POP));
    const giveBack = pop ? holdKeyboard(pop) : undefined;
    const others = (e: Event) => {
      const from = (e as CustomEvent<Element | null>).detail;
      if (from && (from === ref.current || ref.current?.contains(from))) return;
      close();
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    window.addEventListener(FLOATS_CLOSE, others);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
      window.removeEventListener(FLOATS_CLOSE, others);
      giveBack?.();
    };
  }, [open]);
  return ref;
}

export function when(ts: number): string {
  const now = Date.now();
  if (sameDay(ts, now)) return timeOf(ts);
  if (sameDay(ts, yesterday(now))) return 'Yesterday';
  if (now - ts < 6 * 864e5) return weekdayOf(ts);
  return dayMonthOf(ts);
}

function yesterday(now: number): Date {
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  return y;
}

/** When exactly something was said: "Today 2:41 PM", "Yesterday 9:10 AM", "Tuesday 9:10 AM", "18 Nov, 9:10 AM". */
export function stampLabel(ts: number): string {
  const now = Date.now();
  const time = timeOf(ts);
  if (sameDay(ts, now)) return 'Today ' + time;
  if (sameDay(ts, yesterday(now))) return 'Yesterday ' + time;
  if (now - ts < 6 * 864e5) return weekdayOf(ts) + ' ' + time;
  return dayMonthOf(ts) + ', ' + time;
}

/** The day a message was written on, for the line between days: "Today", "Yesterday", "Tuesday", "18 Nov". */
export function dayLabel(ts: number): string {
  const now = Date.now();
  return sameDay(ts, now) ? 'Today' : when(ts);
}

/** Where a day's line goes: before the first message, and before the first one of each new day. */
export function dayBefore<T extends { at: number }>(msgs: T[], i: number): string {
  return i > 0 && sameDay(msgs[i].at, msgs[i - 1].at) ? '' : dayLabel(msgs[i].at);
}

import { boxOpened } from './box-focus';
import { dayMonthOf, isLongPaste, messageTime, sameDay, timeOf, weekdayOf } from '../shared/format';
import { isMac } from './platform';
export { messageTime };

/**
 * Markdown, GitHub style, so tables, headings, lists and links work.
 * Raw HTML is not rendered. With onLink, a link is a button that asks where to open it,
 * so the app never navigates or opens a window by itself.
 * `breaks` keeps single line breaks, for your own messages, which you wrote line by line.
 */
/** A job's status on its row, or a pause while its AI's plan has run out and it waits for the reset. */
export function JobMark({ t, usage, tip }: { t: Task; usage: Snapshot['usage']; tip?: string }) {
  const until = pausedUntil(t, usage);
  if (!until) return <StatusIcon of={t.id} status={t.status} mark={markOf(t, Date.now())} tip={tip} />;
  return <StatusIcon of={t.id} status={t.status} mark="paused" says={`Working · waits for ${agentLabel(t.agent)}, back at ${resetLabel(until)}`} />;
}

const shifts = new Map<string, number>();
/**
 * How far right to move a badge's words so that what is drawn, not the box round it, is in its middle: a 1 leans left
 * in its own box by almost half a pixel. Read from the drawn pixels, because WebKit's measureText only knows the box.
 */
function inkShift(words: string): number {
  const kept = shifts.get(words);
  if (kept !== undefined) return kept;
  const by = 8, w = 48 * by, h = 24 * by, from = 8;
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const c = canvas.getContext('2d', { willReadFrequently: true });
  if (!c) return 0;
  c.scale(by, by);
  c.font = `600 12px ${getComputedStyle(document.body).fontFamily}`;
  c.fillText(words, from, 16);
  const px = c.getImageData(0, 0, w, h).data;
  let left = w, right = 0;
  for (let i = 3; i < px.length; i += 4) {
    if (px[i] < 128) continue;
    const x = ((i - 3) / 4) % w;
    if (x < left) left = x;
    if (x >= right) right = x + 1;
  }
  // WebKit draws text on quarter pixels, rounding down: half of one more puts it on the nearest.
  const move = right ? c.measureText(words).width / 2 - ((left + right) / 2 / by - from) + 0.125 : 0;
  shifts.set(words, move);
  return move;
}

/**
 * The unread count, everywhere one shows: it pops in once, then its number rolls (Num). Neutral ink, because yellow only
 * means "needs you". 'New' is a chat you marked unread yourself. over: it sits on something else's corner.
 */
export function Badge({ n, over, className }: { n: number | 'New'; over?: boolean; className?: string }) {
  const words = typeof n === 'number' && n > 99 ? '99+' : String(n);
  return (
    <span className={'nb' + (over ? ' over' : '') + (className ? ' ' + className : '')} style={{ '--nx': `${inkShift(words).toFixed(3)}px` } as CSSProperties} aria-label={n === 'New' ? 'New' : `${n} new`}>
      <Num v={words} />
    </span>
  );
}

/** The dot beside a pull request: green ready to merge, amber checks running or waiting for review, red a failed check or conflicts, purple merged, grey otherwise (prTone). */
export function PrDot({ pr }: { pr: PullRequest }) {
  // The app is asking the host about it right now: a small spinner instead of the dot.
  if (pr.checking) return <i className="pr-spin" aria-hidden="true" />;
  return <i className={'pr-dot ' + prTone(pr)} aria-hidden="true" />;
}

/** A pull request's status words in its tone's colour (grey ones stay plain). */
export function PrWords({ pr }: { pr: PullRequest }) {
  if (pr.checking) return <span className="pr-w checking" role="status">Checking…</span>;
  return <span className={'pr-w ' + prTone(pr)}>{prStatus(pr)}</span>;
}

/** The PRs pill's icon in the pill's tone (prPillSays), with the merged icon once every one is merged. */
export function PrPillIcon({ tone }: { tone: PrTone }) {
  return <Icon name={tone === 'merged' ? 'merged' : 'pr'} size={14} className={'pr-ic-' + tone} />;
}

/** What a link shows: a short name for a PR or issue link written as a bare address, else what was written. */
function linkLabel(href: string, children: ReactNode): ReactNode {
  const written = typeof children === 'string' ? children : Array.isArray(children) && children.length === 1 && typeof children[0] === 'string' ? children[0] : null;
  return (written && written.replace(/\/+$/, '') === href.replace(/\/+$/, '') && shortLink(href)) || children;
}

type TextProps = {
  text: string;
  /** A group's bot names: "@Name" for one of them (and "@you") shows as an orange tag. */
  mentions?: string[];
  onLink?: (url: string, where: 'here' | 'external') => void;
  breaks?: boolean;
  /** An agent reply: answer line, list labels, warning boxes, "Not checked" marks (reply-format.ts). */
  reply?: boolean;
  /** A saved reply: each of its bubbles and choice cards gets its own buttons (MessageActions). These are for the whole reply. */
  actions?: ReplyActions;
  /** Where this reply's choice card stands (choiceState). Left out, the card shows but can't be tapped. */
  choice?: ChoiceState;
  /** What an option tapped on an open choice card sends, as if typed (tap.tsx). */
  onChoose?: (label: string) => Tap;
  /** A document (a Markdown artifact or file): coloured code blocks with a copy button, and pictures (data: ones too) that step aside when they can't load. */
  doc?: boolean;
  /** Tasks this reply names in full (tasksNamed): each name opens its task. Keep the list while it says the same. */
  names?: Named[];
  onTask?: (id: string) => void;
  /** A link with no scheme (another file next to this one, in the file viewer). */
  onRelative?: (href: string) => void;
  /** A local file or relative path link in a chat reply (view in app, open outside, or reveal in Finder). */
  onFile?: (href: string, action: 'view' | 'open' | 'reveal') => void;
};

/*
 * What Markdown draws bubbles, cards, links, code and tables with. These are made once, here, and read the Text they
 * are in through TextCtx. Made inside Text they would be new components on every render, so React would take every
 * bubble of every reply out of the page and build it again each time anything in the chat changed: the chat got
 * shorter for a moment, the browser moved it up to fit, and text you had selected was lost.
 */
const TextCtx = createContext<TextProps>({ text: '' });
type Tag<T extends keyof JSX.IntrinsicElements> = JSX.IntrinsicElements[T] & { node?: unknown };

const MD_PLAIN = [remarkGfm];
const MD_BREAKS = [remarkGfm, remarkBreaks];
const MD_REPLY = [remarkGfm, replyMarks, replyBubbles];

// A reply's bubble (replyBubbles), with its own buttons. Right-click has the same menu as its ….
function MdDiv({ node: _n, className, children, ...rest }: Tag<'div'>) {
  const { reply, text, actions } = useContext(TextCtx);
  if (!reply || typeof className !== 'string' || className.split(' ')[0] !== 'ab') return <div className={className} {...rest}>{children}</div>;
  const part = partOf(text, rest as Record<string, unknown>);
  // Your emoji sits on the reply's first bubble.
  const isFirst = !Number(rest['data-from' as keyof typeof rest] || 0);
  return (
    <div
      className={className}
      onContextMenu={(e) => {
        const el = e.currentTarget;
        onMenu(() => messageItems({ ...part, ...actions }, el))(e);
      }}
    >
      {children}
      {actions && <MessageActions {...part} {...actions} />}
      {actions?.react?.yours && isFirst && <EmojiBadge key={actions.react.yours} emoji={actions.react.yours} label={`You reacted with ${actions.react.yours}`} />}
    </div>
  );
}

/** The words of one bubble or card, cut from the reply's text (spanOf in reply-format.ts), and the whole reply when it has more. */
function partOf(text: string, rest: Record<string, unknown>): { text: string; whole?: string } {
  const [from, to] = [rest['data-from'], rest['data-to']];
  if (from === undefined || to === undefined || !(Number(rest['data-parts']) > 1)) return { text };
  return { text: text.slice(Number(from), Number(to)), whole: text };
}

function MdNav({ node: _n, className, ...rest }: Tag<'nav'>) {
  const { choice, onChoose, text, actions } = useContext(TextCtx);
  if (className === 'choose') {
    const r = rest as Record<string, unknown>;
    let choices: Choice[] = [];
    try { choices = JSON.parse(String(r['data-choices'] || '[]')); } catch { /* not ours */ }
    if (!choices.length) return null;
    let questions: string[] = [];
    try { questions = JSON.parse(String(r['data-questions'] || '[]')); } catch { /* not ours */ }
    return <ChoiceCard question={String(r['data-question'] || '')} choices={choices} state={choice} onChoose={onChoose} index={Number(r['data-index'] || 0)} questions={questions} actions={actions && <MessageActions {...partOf(text, r)} {...actions} />} />;
  }
  // A [!NEXT] block in an older reply: the app never checked its steps, so it isn't drawn (Message.next is).
  if (className === 'next') return null;
  return <nav className={className}>{rest.children}</nav>;
}

function MdLink({ href, children }: Tag<'a'>) {
  const { onRelative, onLink, onFile } = useContext(TextCtx);
  // Empty href (e.g. stripped unsafe scheme): never render <a href=""> which resolves to the app's own URL.
  if (!href) return <span>{children}</span>;
  // Same-page anchor: stay in-page, never open an external browser window.
  if (isAnchorLink(href)) return <a href={href}>{children}</a>;
  // A link to another file next to this one (the file viewer): no scheme, not just an anchor.
  if (onRelative && !/^[a-z][\w+.-]*:/i.test(href)) return <button type="button" className="lnk-btn" onClick={() => onRelative(href)}>{children}</button>;
  // A local file or relative path link (e.g. 002_member_presets.sql, src/foo.ts, file:///…).
  if (isFileLink(href)) {
    if (!onFile) return <span title={href}>{children}</span>;
    return (
      <button
        type="button"
        className="lnk-btn"
        title={href}
        onClick={() => onFile(href, 'view')}
        onContextMenu={onMenu(() => [
          { label: 'View', run: () => onFile(href, 'view') },
          { label: 'Open in another app', run: () => onFile(href, 'open') },
          { label: SHOW_IN_FINDER, run: () => onFile(href, 'reveal') },
          '-',
          { label: 'Copy path', run: () => void copyToast(href, 'Path copied') },
        ])}
      >
        {children}
      </button>
    );
  }
  if (isMailtoLink(href)) return <a href={href}>{children}</a>;
  if (isWebLink(href)) {
    const label = linkLabel(href, children);
    const ref = prRef(href);
    if (ref) return <PrLink href={href} to={ref} onLink={onLink}>{label}</PrLink>;
    if (onLink) return <WebLink href={href} onLink={onLink}>{label}</WebLink>;
    return <a href={href} target="_blank" rel="noreferrer noopener">{label}</a>;
  }
  return <span>{children}</span>;
}

/** The code inside a rendered code block, as written: no fence, no language tag, no trailing newline. */
export const codeOf = (pre: HTMLElement | null) => (pre?.textContent || '').replace(/\n$/, '');

function MdPre({ children, node }: Tag<'pre'>) {
  const { reply, doc } = useContext(TextCtx);
  if (doc) return <DocPre node={node}>{children}</DocPre>;
  const ref = useRef<HTMLPreElement>(null);
  const pre = (
    <pre
      ref={ref}
      onContextMenu={(e) => {
        const code = codeOf(e.currentTarget);
        onMenu(() => [{ label: 'Copy code', run: () => void copyToast(code, 'Code copied') }])(e);
      }}
    >
      {children}
    </pre>
  );
  if (!reply) return pre;
  return (
    <div className="code-box">
      {pre}
      <CopyCode get={() => codeOf(ref.current)} />
    </div>
  );
}

/** The fenced block's language ("ts" from ```ts) and its text, from the Markdown tree. */
function fenceOf(node: unknown): { lang: string; text: string } {
  const code = (node as { children?: unknown[] } | undefined)?.children?.[0] as { tagName?: string; properties?: { className?: unknown }; children?: { value?: string }[] } | undefined;
  const cls = Array.isArray(code?.properties?.className) ? (code!.properties!.className as string[]) : [];
  const lang = cls.find((c) => c.startsWith('language-'))?.slice(9) || '';
  const text = (code?.children || []).map((c) => c.value || '').join('').replace(/\n$/, '');
  return { lang, text };
}

/** A document's code block: coloured like the file viewer when its language is known, with the copy button. */
function DocPre({ node, children }: Tag<'pre'>) {
  const ref = useRef<HTMLPreElement>(null);
  const { lang, text } = useMemo(() => fenceOf(node), [node]);
  const [lines, setLines] = useState<(string | null)[] | null>(null);
  useEffect(() => {
    setLines(null);
    if (!lang || !text) return;
    let live = true;
    void colourCode(lang, text).then((h) => live && setLines(h));
    return () => {
      live = false;
    };
  }, [lang, text]);
  return (
    <div className="code-box">
      <pre
        ref={ref}
        data-lang={lang || undefined}
        onContextMenu={(e) => onMenu(() => [{ label: 'Copy code', run: () => void copyToast(codeOf(e.currentTarget), 'Code copied') }])(e)}
      >
        {lines ? (
          // Our own spans with fixed sx-* classes (shared/syntax.ts toLines), every bit of text escaped.
          <code dangerouslySetInnerHTML={{ __html: lines.map((l, i) => l ?? (text.split('\n')[i] || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)).join('\n') }} />
        ) : (
          children
        )}
      </pre>
      <CopyCode get={() => codeOf(ref.current)} />
    </div>
  );
}

/** Whether this is drawn inside a link already, so a picture's own link doesn't go in another one. */
const InLink = createContext(false);
function MdA(props: Tag<'a'>) {
  const { onTask } = useContext(TextCtx);
  const task = (props as Record<string, unknown>)['data-open-task'];
  if (typeof task === 'string') return <button type="button" className="lnk-btn" data-open-task={task} onClick={() => onTask?.(task)}>{props.children}</button>;
  return <InLink.Provider value><MdLink {...props} /></InLink.Provider>;
}

/**
 * A document's picture: lazy, and when it can't load (a path next to a file the app doesn't have), its words instead.
 * One on another site is a link, as in replies on the iPhone: nothing is fetched from there before you ask.
 */
function MdImg({ src, alt, title }: Tag<'img'>) {
  const { doc } = useContext(TextCtx);
  const inLink = useContext(InLink);
  const [broken, setBroken] = useState(false);
  if (src && isWebLink(src)) return inLink ? <span>{alt || 'Picture'}</span> : <MdLink href={src}>{alt || 'Picture'}</MdLink>;
  if (!src || broken) return alt ? <span className="md-img-miss">{alt}</span> : null;
  return <img src={src} alt={alt || ''} title={title} loading={doc ? 'lazy' : undefined} draggable={false} onError={() => setBroken(true)} />;
}

/** A small copy button in a reply's code block: shows on hover or keyboard focus, then "Copied" with a check for a moment. */
function CopyCode({ get }: { get: () => string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      className={'code-copy' + (copied ? ' ok' : '')}
      aria-label={copied ? 'Copied' : 'Copy code'}
      data-tip={copied ? undefined : 'Copy code'}
      onClick={() => void copyText(get()).then(setCopied)}
    >
      <Icon name={copied ? 'check' : 'copy'} size={14} sw={copied ? 1.8 : 1.5} />
      <span role="status">{copied ? 'Copied' : ''}</span>
    </button>
  );
}

function MdTable({ children }: Tag<'table'>) {
  return (
    <div className="md-table">
      <table>{children}</table>
    </div>
  );
}

const MD_PARTS = { div: MdDiv, nav: MdNav, a: MdA, pre: MdPre, table: MdTable, img: MdImg };

/** One remark plugin list per set of group names, kept, so the same names don't parse every message again. */
const MD_MENTIONS = new Map<string, unknown[]>();
function withMentions(base: unknown[], names: string[]): unknown[] {
  const key = (base === MD_REPLY ? 'r' : base === MD_BREAKS ? 'b' : 'p') + '\n' + names.join('\n');
  let list = MD_MENTIONS.get(key);
  if (!list) MD_MENTIONS.set(key, (list = [...base, mentionMarks(names)]));
  return list;
}

export function Text(props: TextProps) {
  const { text, breaks, reply, mentions, doc, names: tasks } = props;
  const names = mentions?.join('\n') || '';
  // Re-parse Markdown only when the text or its mode changes; interactive props (links, choices, PR dots) flow via TextCtx.
  const body = useMemo(() => {
    const base = breaks ? MD_BREAKS : reply ? MD_REPLY : MD_PLAIN;
    return (
      <Markdown remarkPlugins={[...(mentions ? withMentions(base, mentions) : base), ...(tasks ? [taskNames(tasks)] : [])] as typeof base} components={MD_PARTS} urlTransform={doc ? docUrlTransform : markdownUrlTransform}>
        {text}
      </Markdown>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, breaks, reply, names, doc, tasks]);
  // A reply with several choice cards: the picks so far, one per card, until you send them together.
  const [picks, setPicks] = useState<{ text: string; by: (string | undefined)[] }>({ text, by: [] });
  const by = picks.text === text ? picks.by : [];
  const picksCtx = useMemo(() => ({ by, set: (i: number, pick: string | undefined) => setPicks((p) => { const next = p.text === text ? [...p.by] : []; next[i] = pick; return { text, by: next }; }) }), [by, text]);
  return (
    <TextCtx.Provider value={props}>
      <PicksCtx.Provider value={picksCtx}>{body}</PicksCtx.Provider>
    </TextCtx.Provider>
  );
}

/** The picks made so far on a reply with several choice cards (by card index), and how to change one. */
const PicksCtx = createContext<{ by: (string | undefined)[]; set: (index: number, pick: string | undefined) => void }>({ by: [], set: () => {} });

/**
 * Options the agent offered (`> [!CHOOSE]`), as buttons under the reply.
 * One card: tapping an option sends it as your message, as if typed.
 * Several cards: each card takes its own pick (tap again to change it, or tap it twice to clear it), and a Send
 * button under the last card sends every pick in one message (picksText), so no card locks another.
 * Once you've said anything after the reply, the option you sent keeps a check and the rest dim.
 */
function ChoiceCard({ question, choices, state, onChoose, index, questions, actions }: { question: string; choices: Choice[]; state?: ChoiceState; onChoose?: (label: string) => Tap; index: number; questions: string[]; actions?: ReactNode }) {
  const { by, set } = useContext(PicksCtx);
  const open = state?.kind === 'open' && !!onChoose;
  const many = questions.length > 1;
  const sent = state?.kind === 'answered' ? matchChoice(choices, answerFor(questions, index, state.answer)) : -1;
  const held = open && many ? matchChoice(choices, by[index] || '') : -1;
  const picked = sent >= 0 ? sent : held;
  const last = index === questions.length - 1;
  const count = questions.reduce((n, _, i) => n + (by[i] ? 1 : 0), 0);
  // The option waiting out its two seconds, or on its way, by its text: it stays bright and the others dim.
  const offered = open ? onChoose!('') : undefined;
  const wait = useHeld(offered?.chat || '');
  const waits = wait && wait.tap.key === offered?.key ? wait : undefined;
  const sending = usePendingList().find((p) => offered && p.chat === offered.chat && p.key === offered.key);
  const going = !!sending;
  const tap = (c: Choice, i: number) => {
    if (!onChoose) return;
    if (!many) return pressTap(onChoose(choiceText(c)));
    set(index, i === held ? undefined : choiceText(c));
  };
  return (
    <>
      <nav className={'choose choose-lite' + (open ? ' open' : '') + (going ? ' going' : '')} aria-label={question}>
        <div className="choose-q">{open && !(many && held >= 0) && <NeedMark />}<span>{question}</span></div>
        {choices.map((c, i) => {
          const key = c.key || String.fromCharCode(65 + i);
          const isHeld = !many && waits?.tap.label === choiceText(c);
          return (
            <div key={i} className="choice-row">
            <button type="button" className={'choice' + (i === picked || sending?.label === choiceText(c) ? ' picked' : '') + (isHeld ? ' tap-held' : '')} disabled={!open || going} data-tap={open && !many ? onChoose!('').key + '\n' + choiceText(c) : undefined} aria-pressed={open && many ? i === held : undefined} onClick={() => tap(c, i)}>
              <span className="choice-key" aria-hidden="true">{key}</span>
              <span className="choice-body">
                <span className="choice-top">
                  <span className="choice-name">{c.name}</span>
                  {c.recommended && <span className="choice-rec">Recommended</span>}
                  {i === picked && <span className="choice-ok" aria-label={sent >= 0 ? 'Sent' : 'Picked'}><Icon name="check" size={14} sw={1.9} /></span>}
                </span>
                {c.line && <span className="choice-line">{c.line}</span>}
              </span>
              {isHeld && <span className="tap-fill tone" aria-hidden="true" style={fillStyle(waits!.at)} />}
            </button>
            {isHeld && <Undo chat={waits!.tap.chat} at={waits!.at} className="small in-choice" />}
            </div>
          );
        })}
        {/* A card that can't be answered any more says why, so greyed options don't look broken. */}
        {state && state.kind !== 'open' && sent < 0 && (
          <div className="choose-note">{state.kind === 'answered' ? 'You replied instead' : 'Passed over: a newer question took its place'}</div>
        )}
        {actions}
      </nav>
      {open && many && last && count > 0 && (
        <div className="choose-send">
          <span className="choose-count">{count === questions.length ? `All ${count} picked` : `${count} of ${questions.length} picked`}</span>
          <button type="button" className="choose-go" disabled={going} onClick={() => onChoose && pressTap(onChoose(picksText(questions, by)), true)}>
            {going ? 'Sending…' : count === 1 ? 'Send answer' : 'Send answers'}
          </button>
        </div>
      )}
    </>
  );
}

/** A web link in a chat: a click opens your browser (owner's pick, 2026-12-23). The sandbox is on right-click. */
export function WebLink({ href, onLink, children }: { href: string; onLink: (url: string, where: 'here' | 'external') => void; children: ReactNode }) {
  let host = href;
  try {
    host = new URL(href).host;
  } catch {
    /* keep it */
  }
  return (
    <button
      type="button"
      className="lnk-btn"
      title={href}
      onClick={() => onLink(href, 'external')}
      onContextMenu={onLinkMenu(() => [
        { head: host },
        { label: 'Open in browser', run: () => onLink(href, 'external') },
        { label: 'Open in the sandbox', run: () => onLink(href, 'here') },
        '-',
        { label: 'Copy link', run: () => void copyToast(href, 'Link copied') },
      ])}
    >
      {children}
    </button>
  );
}

/**
 * The message box. "+" attaches files; you can also paste files or drop them anywhere on the chat.
 * The draft (text and files) belongs to one chat, named by draftKey, so it stays there when you switch.
 */
export type ScheduleChoice = { kind: 'scheduled' | 'after_task' | 'paused'; runAt?: number; afterTaskId?: string };

/** Someone the message box offers when you type "@": a group's bot. */
export interface Mentionable {
  id: string;
  name: string;
  /** One quiet line under the name, like "Working" or what it does. */
  line?: string;
  face?: ReactNode;
  /** Shows a small blue working dot. */
  busy?: boolean;
  /** The model it's on, by the AI's logo: on the right of its row, and under the box once your message names it. */
  model?: ReactNode;
}

/** Bots whose name, or a word in it, starts with what was typed after the @. */
export function mentionMatches(list: Mentionable[], query: string): Mentionable[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter((b) => {
    const n = b.name.toLowerCase();
    return n.startsWith(q) || n.split(/[\s_-]+/).some((w) => w.startsWith(q));
  });
}

/** The list over the message box while you type "@na": ↑↓ move, Enter or Tab picks, Esc closes; a click picks too. */
function MentionList({ list, hi, query, left, onPick, onHover }: { list: Mentionable[]; hi: number; query: string; left: number; onPick: (b: Mentionable) => void; onHover: (i: number) => void }) {
  const q = query.trim().toLowerCase();
  const mark = (name: string) => {
    if (!q) return name;
    const i = name.toLowerCase().startsWith(q) ? 0 : name.toLowerCase().search(new RegExp('(?<=[\\s_-])' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    if (i < 0) return name;
    return <>{name.slice(0, i)}<mark>{name.slice(i, i + q.length)}</mark>{name.slice(i + q.length)}</>;
  };
  return (
    <div className="mention-pop" role="listbox" aria-label="Mention crew" style={{ left }}>
      <div className="mention-head">Mention crew</div>
      {list.map((b, i) => (
        <div
          key={b.id}
          role="option"
          aria-selected={i === hi}
          className={'mention-opt' + (i === hi ? ' hi' : '')}
          onMouseDown={(e) => (e.preventDefault(), onPick(b))}
          onMouseEnter={() => onHover(i)}
        >
          {b.face}
          <span className="mention-t">
            <b>{mark(b.name)}</b>
            {b.line && <span>{b.line}</span>}
          </span>
          {b.model && <span className="mention-model">{b.model}</span>}
          {b.busy ? <span className="mention-busy" aria-label="Working" /> : i === hi && !b.model ? <kbd>{isMac ? '↵' : 'Enter'}</kbd> : null}
        </div>
      ))}
    </div>
  );
}

/** Less room than this beside the buttons and the text goes over them, however short it is. */
const COMFORTABLE = 160;

/** The least room one draft has had beside the buttons, in a box this wide. */
interface Room { chat: string; row: number; least: number }

/** How wide the buttons beside the text want to be: with the model's whole name, also where it is cut short now. */
function buttonsWidth(slot: HTMLElement | null): number {
  if (!slot) return 26;
  const chip = slot.querySelector<HTMLElement>('.model-chip');
  const name = chip?.querySelector<HTMLElement>('.model-chip-t');
  const cut = chip && name ? Math.min(name.scrollWidth - name.clientWidth, (parseFloat(getComputedStyle(chip).maxWidth) || Infinity) - chip.offsetWidth) : 0;
  return Math.max(26, slot.offsetWidth + Math.max(0, cut));
}

/**
 * Decides whether the text has the whole width with the buttons in a row under it, or sits on one line beside them.
 * It goes by the room the buttons really leave: too little for comfort, or less than the text needs, and the text goes
 * over them. That room only shrinks while you write one draft (`room`), and going back takes some to spare, so the box
 * never flips back and forth as you type, nor moves your words because the agent finished.
 */
function measureComposerExpand(
  rowEl: HTMLElement | null,
  inputSlotEl: HTMLElement | null,
  rightSlotEl: HTMLElement | null,
  hasPlus: boolean,
  text: string,
  hasFiles: boolean,
  currentlyExpanded: boolean,
  chat: string,
  room: Room,
): boolean {
  const rowW = rowEl?.clientWidth || 0;
  // No room for the model and the microphone both (a wide sidebar and a thread open): ⌘D still listens.
  rowEl?.toggleAttribute('data-tight', rowW > 0 && rowW < 260);
  if ((!text && !hasFiles) || room.chat !== chat || room.row !== rowW) Object.assign(room, { chat, row: rowW, least: Infinity });
  if (rowW > 0) room.least = Math.min(room.least, rowW - (hasPlus ? 34 : 0) - buttonsWidth(rightSlotEl) - 16);
  if (text.includes('\n')) return true;
  const rich = inputSlotEl?.querySelector<HTMLElement>('.rich');
  if (!rowEl || !rich) return !!text && currentlyExpanded;
  // Multi-block documents or non-paragraph blocks (lists, quotes, code blocks) always expand.
  if (rich.children.length > 1) return true;
  const first = rich.firstElementChild as HTMLElement | null;
  if (!first) return false;
  if (first.tagName !== 'P') return true;
  // Explicit hard breaks (Shift+Enter) expand; ignore ProseMirror's empty-line trailing break.
  for (const br of Array.from(first.querySelectorAll('br'))) {
    if (!br.classList.contains('ProseMirror-trailingBreak')) return true;
  }
  if (!text && !hasFiles) return false;
  if (rowW <= 0) return currentlyExpanded;
  if (room.least < COMFORTABLE) return true;
  if (!text) return false;
  const lineH = parseFloat(getComputedStyle(rich).lineHeight) || 20;
  if (first.getBoundingClientRect().height > lineH * 1.45) return true;
  // Measure actual inline content width (including bold, code, @mentions and model tag buttons).
  const range = document.createRange();
  range.selectNodeContents(first);
  const contentW = range.getBoundingClientRect().width;
  if (contentW <= 0) return currentlyExpanded;
  // Expand right before text would wrap in the inline slot; collapse back once comfortably below it.
  return contentW >= room.least - (currentlyExpanded ? 26 : 8);
}

export interface NextControls {
  /** Quiet inline model chip shown left of Send (AI mark + model + effort). */
  chip: ReactNode;
  /** Accessible label describing the current model choice. */
  label: string;
  /** Optional plan usage warning/limit tone for the model chip. */
  usageTone?: 'warning' | 'limited';
  /** Optional hover tooltip for the model chip (e.g. live plan usage summary). */
  tip?: string;
  /** The model menu, opening directly above the model chip. */
  menu: (close: () => void) => ReactNode;
  /** Quiet strip shown above the message box only when this AI hits its plan limit. */
  limit?: (onSwitch: () => void) => ReactNode;
}

export function Composer({
  placeholder,
  onSend,
  onLater,
  live,
  onSchedule,
  openTasks,
  disabled,
  draftKey: chatKey,
  projectId,
  next,
  busy,
  onStop,
  mentions,
  modelTags,
}: {
  placeholder: string;
  /** Resolve to false (or throw) when sending failed, to get the draft back. */
  onSend: (text: string, attachments: Attachment[]) => Promise<unknown> | void;
  /** "After this", beside Send while something runs: the message waits until all of it is done. */
  onLater?: (text: string, attachments: Attachment[]) => Promise<unknown> | void;
  /** This AI takes a message while it works, so Send always sends now. The others read it after their turn. */
  live?: boolean;
  /** Optional "Run later" handler: at a time, after another task, or saved paused. */
  onSchedule?: (text: string, attachments: Attachment[], choice: ScheduleChoice) => Promise<unknown> | void;
  /** Open tasks in this project for "After a task finishes". */
  openTasks?: { id: string; title: string }[];
  disabled?: boolean;
  draftKey: string;
  /** Where attached files go. Without it, the composer takes text only. */
  projectId?: string;
  /** The model and plan for the next message, kept in the + menu so the box stays one line (see NextControls). */
  next?: NextControls;
  /** Agent is currently running: empty box offers a round Stop button. */
  busy?: boolean;
  onStop?: () => void;
  /** A group's bots: typing "@" offers them, and their names show as orange tags. */
  mentions?: Mentionable[];
  /**
   * The model each @mentioned bot will run on, as a small button after its name: what the text says (tags, by bot id,
   * with a hint when your words override a tap), the menu a click opens, and the model words to mark.
   */
  modelTags?: {
    tags: (text: string) => Record<string, MentionTag & { hint?: string }>;
    menu: (botId: string, close: () => void) => ReactNode;
    spans: (text: string) => { from: number; to: number }[];
  };
}) {
  // The profile this box was opened in: a send that fails after you switched gives the draft back to its own box.
  const [profile] = useState(getActiveRemote);
  const draftKey = scoped(chatKey, profile);
  const { text, files } = useDraft(draftKey);
  const [mq, setMq] = useState<MentionQuery | null>(null);
  const [mhi, setMhi] = useState(0);
  const mlist = mq && mentions ? mentionMatches(mentions, mq.query) : [];
  const mstate = useRef({ mlist, mhi });
  mstate.current = { mlist, mhi };
  const pickMention = (b: Mentionable) => ref.current?.pickMention(b.name);
  // Who your message goes to, and on which model: a hint of what this prompt will run on.
  const named = mentions?.length && !modelTags ? mentionsIn(text, mentions).map((id) => mentions.find((b) => b.id === id)!).filter((b) => b.model) : [];
  const tagsById = useMemo(() => (modelTags && mentions?.length ? modelTags.tags(text) : {}), [modelTags, mentions, text]);
  const tagsByName = useMemo(() => {
    const out: Record<string, MentionTag> = {};
    for (const b of mentions || []) if (tagsById[b.id]) out[b.name.toLowerCase()] = { text: tagsById[b.id].text, agent: tagsById[b.id].agent, mark: tagsById[b.id].mark };
    return out;
  }, [tagsById, mentions]);
  const hints = Object.values(tagsById).map((t) => t.hint).filter(Boolean);
  // The model menu of the tag you clicked, over the box at the tag.
  const [tagOpen, setTagOpen] = useState<{ botId: string; left: number } | null>(null);
  const tagRef = useOutside(!!tagOpen, () => setTagOpen(null));
  const onMentionKey = (k: MentionKey) => {
    const { mlist: l, mhi: h } = mstate.current;
    if (!l.length) return false;
    if (k === 'Escape') setMq(null);
    else if (k === 'ArrowDown') setMhi((h + 1) % l.length);
    else if (k === 'ArrowUp') setMhi((h - 1 + l.length) % l.length);
    else pickMention(l[Math.min(h, l.length - 1)]);
    return true;
  };
  // Talk instead of type (talk.ts). What it does belongs to this draft, also once the box shows another.
  const talk = useTalk();
  const talking = talk.key === draftKey && talk.phase !== 'off' ? talk.phase : null;
  const tb = useMemo(() => ({ key: draftKey } as TalkBox), [draftKey]);
  const here = useRef(tb);
  here.current = tb;
  const saidText = useRef(new Map<number, string>());
  const setText = (f: string | ((t: string) => string)) => setDraft(draftKey, (d) => ({ ...d, text: typeof f === 'function' ? f(d.text) : f }));
  const ref = useRef<RichBoxHandle>(null);
  const box = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const inputSlotRef = useRef<HTMLDivElement>(null);
  const sendSlotRef = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const innerRef = useRef<HTMLDivElement>(null);
  const motion = useRef<BoxMotion | null>(null);
  // The chat the box was last laid out for, the layout it was just switched to, and whether to be there at once.
  const laidOut = useRef<{ key: string; expanded: boolean | null; snap: boolean }>({ key: '', expanded: null, snap: true });
  // The + menu: Attach files and Run later (when scheduling is available). Model lives in its own inline chip beside Send.
  const [plusAt, setPlusAt] = useState<null | 'main' | 'later'>(null);
  const closePlus = useCallback(() => setPlusAt(null), []);
  const [modelOpen, setModelOpen] = useState(false);
  const closeModel = useCallback(() => setModelOpen(false), []);
  const [customTime, setCustomTime] = useState('');
  const plusRef = useOutside(!!plusAt, closePlus);
  const modelRef = useOutside(modelOpen, closeModel);
  const hasMenu = !!onSchedule;
  const hasPlus = !!(hasMenu || projectId);
  const canAttach = !!projectId && !disabled;
  const menuRef = useRef(false);
  menuRef.current = !!plusAt || modelOpen || !!tagOpen || (!!mq && mlist.length > 0);
  const room = useRef<Room>({ chat: '', row: 0, least: Infinity });
  const isExpanded = () => !!talking || measureComposerExpand(rowRef.current, inputSlotRef.current, sendSlotRef.current, hasPlus, text, files.length > 0, expanded, draftKey, room.current);
  // After anything that can change the box's size, before the paint: pick the layout, then move to it (box-motion.ts).
  // Another chat's draft, the first draw and Reduce motion are there at once.
  const under = [...hints, ...named.map((b) => b.id + b.model)].join('\n');
  useLayoutEffect(() => {
    if (!box.current || !innerRef.current) return;
    motion.current ??= boxMotion(box.current, innerRef.current, () => menuRef.current);
    const l = laidOut.current;
    if (l.key !== draftKey) l.snap = true;
    l.key = draftKey;
    const next = l.expanded === expanded ? expanded : isExpanded();
    l.expanded = null;
    if (next !== expanded) {
      l.expanded = next; // drawn again right away, still before the paint
      return setExpanded(next);
    }
    motion.current.sync(!l.snap && !reduced());
    l.snap = false;
  }, [draftKey, text, files, expanded, tagsByName, next?.label, hasPlus, under, talking, talk.can]);
  // The box changed size without a draw: an empty line in the text, or (at once) the window or a panel changing its
  // width, the editor or a font arriving.
  const reshape = useRef((_animate: boolean) => {});
  reshape.current = (animate) => {
    if (!motion.current || motion.current.current()) return;
    const next = isExpanded();
    if (next === expanded) return motion.current.sync(animate && !reduced());
    if (!animate) laidOut.current.snap = true;
    laidOut.current.expanded = next;
    setExpanded(next);
  };
  // The buttons changed width by themselves (the agent started or finished, another model): their room is the text's.
  const rebutton = useRef(() => {});
  rebutton.current = () => {
    if (!motion.current?.current()) return reshape.current(false);
    const next = isExpanded();
    if (next === expanded) return;
    laidOut.current.expanded = next;
    setExpanded(next);
  };
  useEffect(() => {
    reshape.current(false); // the editor is made after the first draw
    const el = innerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => reshape.current(false));
    ro.observe(el);
    const buttons = new ResizeObserver(() => rebutton.current());
    if (sendSlotRef.current) buttons.observe(sendSlotRef.current);
    return () => (ro.disconnect(), buttons.disconnect(), motion.current?.stop());
  }, []);
  const attach = (list: File[]) => {
    if (!canAttach || !list.length) return;
    attachFiles(draftKey, projectId!, list);
    ref.current?.focusEnd();
  };
  // Opening this chat puts the keyboard here, unless something else should keep it (box-focus.ts).
  useEffect(() => (box.current ? boxOpened(box.current, () => ref.current?.focusEnd()) : undefined), [draftKey]);
  // "Quote" on a message in the same chat or task drops it in here, ready for your reply.
  useEffect(() => {
    const onQuote = (e: Event) => {
      const { text: q, from } = (e as CustomEvent<{ text: string; from: Element }>).detail;
      const mine = box.current?.closest('.col');
      if (!mine || !mine.contains(from) || disabled) return;
      const quoted = q.trim().split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
      setText((t) => (t.trim() ? t.replace(/\s*$/, '\n\n') : '') + quoted);
      requestAnimationFrame(() => ref.current?.focusEnd());
    };
    // "Something else…" on a choice card in this chat: type your own answer.
    const onFocus = (e: Event) => {
      const { from } = (e as CustomEvent<{ from: Element }>).detail;
      const mine = box.current?.closest('.col');
      if (mine && mine.contains(from) && !disabled) requestAnimationFrame(() => ref.current?.focusEnd());
    };
    window.addEventListener('surfers-quote', onQuote);
    window.addEventListener('surfers-focus-box', onFocus);
    return () => {
      window.removeEventListener('surfers-quote', onQuote);
      window.removeEventListener('surfers-focus-box', onFocus);
    };
  }, [disabled, draftKey]);
  // Files dropped on this chat, or anywhere in the window while this was the box you used last, attach here (guardDrops).
  const attachRef = useRef(attach);
  attachRef.current = attach;
  const onDropped = useCallback((list: File[]) => attachRef.current(list), []);
  useDropTarget(box, canAttach, onDropped, setDropping);
  const uploading = files.some((f) => f.state === 'uploading');
  const ready = files.filter((f) => f.state === 'ready');
  const canSend = !disabled && !uploading && (!!text.trim() || ready.length > 0);
  const send = async (withoutFailed = false, later = false) => {
    // As it stands now: the last words you said may have come in since this was drawn.
    const before = getDraft(draftKey);
    const { files } = before;
    const t = before.text.trim();
    const ready = files.filter((f) => f.state === 'ready');
    if (disabled || files.some((f) => f.state === 'uploading') || (!t && !ready.length)) return;
    // A file that didn't attach would be left out without a word: ask first.
    const failed = files.filter((f) => f.state === 'failed');
    if (failed.length && !withoutFailed) {
      const one = failed.length === 1;
      return confirmFirst({
        title: one ? '1 file didn’t attach' : `${failed.length} files didn’t attach`,
        body: (
          <>
            {failed.map((f) => <span key={f.key} style={{ display: 'block' }}><b>{f.name}</b>: {f.error || 'Could not attach'}</span>)}
            <span style={{ display: 'block', marginTop: 8 }}>Send the message without {one ? 'it' : 'them'}, or cancel and attach {one ? 'it' : 'them'} again.</span>
          </>
        ),
        action: one ? 'Send without it' : 'Send without them',
        calm: true,
        run: async () => void send(true, later),
      });
    }
    if (t) rememberSent(draftKey, t);
    liftFrom(t && here.current === tb ? box.current : null);
    setDraft(draftKey, () => ({ text: '', files: [] }));
    // The bubble of what you send draws your pictures from their local copies, there from its first frame.
    for (const f of ready) if (f.preview && f.att) keepPreview(f.att.id, f.preview);
    try {
      if ((await (later && onLater ? onLater : onSend)(t, ready.map((f) => f.att!))) === false) return setDraft(draftKey, (d) => (d.text || d.files.length ? d : before));
      for (const f of before.files) releaseFile(f);
    } catch (e) {
      setDraft(draftKey, () => before);
      throw e;
    }
  };
  const editor = () => (here.current === tb ? ref.current?.said : undefined);
  /** The words of one press, in a draft that isn't on screen any more. */
  const swapSaid = (id: number, words: string) => {
    const was = saidText.current.get(id);
    const d = getDraft(draftKey).text;
    const i = was ? d.lastIndexOf(was) : -1;
    if (!was || i < 0) return;
    const now = fit(d.slice(0, i), words, d.slice(i + was.length), knownNames());
    saidText.current.set(id, now);
    setText(d.slice(0, i) + now + d.slice(i + was.length));
  };
  const keepSaid = (id: number, words: string | null | undefined) => void (words != null && saidText.current.set(id, words));
  Object.assign(tb, {
    el: () => (here.current === tb ? box.current : null),
    begin: (id) => editor()?.begin(id),
    write: (id, words, sure) => keepSaid(id, editor()?.write(id, words, sure, knownNames())),
    finish: (id, words) => (editor() ? keepSaid(id, editor()!.finish(id, words, knownNames())) : swapSaid(id, words)),
    better: (id, words, atOnce) => (editor() ? editor()!.better(id, words, knownNames(), atOnce) : swapSaid(id, words)),
    cancel: (origin, edited) => {
      const was = getDraft(draftKey).text;
      if (edited) editor()?.remove();
      else editor()?.forget(), setText(origin);
      if (was === getDraft(draftKey).text) return null;
      requestAnimationFrame(() => here.current === tb && ref.current?.focusEnd());
      return was;
    },
    forget: () => editor()?.forget(),
    text: () => getDraft(draftKey).text,
    put: setText,
    send: () => void send(),
  } satisfies Omit<TalkBox, 'key'>);
  // A box without a + (a note) has no room for the controls, so ⌘D leaves it alone.
  useLayoutEffect(() => (hasPlus ? talkIn(tb) : undefined), [tb, hasPlus]);
  useLayoutEffect(() => () => (left(tb), ref.current?.said.forget()), [tb]);
  useEscape(!!talking, () => cancelTalk());
  const pickFiles = () => picker.current?.click();
  // ⌘U attaches, from this box or anywhere in its column while the box has the keyboard.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!cmd(e) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'u' || !canAttach) return;
      if (!box.current?.contains(document.activeElement)) return;
      e.preventDefault();
      picker.current?.click();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [canAttach]);
  const fileInput = projectId && (
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        onChange={(e) => {
          attach(Array.from(e.target.files || []));
          e.target.value = '';
        }}
      />
  );
  const input = (
    <RichBox
      ref={ref}
      id={'c-' + draftKey}
      value={text}
      placeholder={placeholder}
      disabled={disabled}
      onEmptyUp={() => {
        // ↑ in an empty box brings your last message here back, to fix a typo or send it again.
        const last = lastSent(draftKey);
        if (!last || files.length) return false;
        setText(last);
        requestAnimationFrame(() => ref.current?.focusEnd());
        return true;
      }}
      onChange={setText}
      onReshape={() => reshape.current(true)}
      onSend={() => sendFrom(tb)}
      hint={talking ? { opening: 'Starting…', on: 'Listening…', paused: 'Paused' }[talking] : undefined}
      onTouched={() => touched(tb)}
      mentionNames={mentions?.map((b) => b.name)}
      onMention={mentions ? (q) => (setMq(q), q?.query !== mq?.query && setMhi(0)) : undefined}
      onMentionKey={onMentionKey}
      mentionTags={modelTags ? tagsByName : undefined}
      onTag={(name, el) => {
        const b = mentions?.find((x) => x.name === name);
        if (!b) return;
        const r = el.getBoundingClientRect();
        const box0 = box.current?.getBoundingClientRect();
        const left = Math.max(0, Math.min(r.left - (box0?.left || 0) - 8, (box.current?.clientWidth || 320) - 320));
        setTagOpen((o) => (o?.botId === b.id ? null : { botId: b.id, left }));
      }}
      onPasteFiles={(list) => {
        // Files on the clipboard (a screenshot, a file copied in Finder) are attached; text pastes as usual.
        if (!canAttach) return false;
        attach(list);
        return true;
      }}
      onPasteText={(pasted) => {
        // Long pasted text (crash logs, stack traces, big outputs) becomes a .txt snippet chip so the chat stays clean.
        if (!canAttach || !isLongPaste(pasted)) return false;
        attachPastedText(draftKey, projectId!, pasted);
        return true;
      }}
    />
  );
  const schedule = async (choice: ScheduleChoice) => {
    if (!canSend || !onSchedule) return;
    setPlusAt(null);
    const before = getDraft(draftKey);
    const t = text.trim();
    setDraft(draftKey, () => ({ text: '', files: [] }));
    try {
      if ((await onSchedule(t, ready.map((f) => f.att!), choice)) === false) return setDraft(draftKey, (d) => (d.text || d.files.length ? d : before));
      for (const f of before.files) releaseFile(f);
    } catch (e) {
      setDraft(draftKey, () => before);
      throw e;
    }
  };
  const tomorrowNine = () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return d.getTime();
  };
  const laterPage = onSchedule && (
    <>
      <button data-pop-row type="button" className="later-row" onClick={() => void schedule({ kind: 'scheduled', runAt: Date.now() + 30 * 60_000 })}>
        <span>In 30 minutes</span><small>{resetLabel(Date.now() + 30 * 60_000)}</small>
      </button>
      <button data-pop-row type="button" className="later-row" onClick={() => void schedule({ kind: 'scheduled', runAt: Date.now() + 60 * 60_000 })}>
        <span>In 1 hour</span><small>{resetLabel(Date.now() + 60 * 60_000)}</small>
      </button>
      <button data-pop-row type="button" className="later-row" onClick={() => void schedule({ kind: 'scheduled', runAt: tomorrowNine() })}>
        <span>Tomorrow morning</span><small>9:00 AM</small>
      </button>
      <form
        className="later-custom"
        onSubmit={(e) => {
          e.preventDefault();
          const ms = Date.parse(customTime);
          if (Number.isFinite(ms) && ms > Date.now()) void schedule({ kind: 'scheduled', runAt: ms });
        }}
      >
        <input type="datetime-local" value={customTime} onChange={(e) => setCustomTime(e.target.value)} aria-label="Pick date and time" />
        <button type="submit" className="qtray-act strong" disabled={!customTime}>Set</button>
      </form>
      {openTasks && openTasks.length > 0 && (
        <>
          <div className="later-sep">After a task finishes</div>
          {openTasks.slice(0, 5).map((t) => (
            <button data-pop-row key={t.id} type="button" className="later-row" onClick={() => void schedule({ kind: 'after_task', afterTaskId: t.id })}>
              <span>After “{t.title}”</span>
            </button>
          ))}
        </>
      )}
      <div className="later-sep" />
      <button data-pop-row type="button" className="later-row" onClick={() => void schedule({ kind: 'paused' })}>
        <span>Save for later (paused)</span>
      </button>
    </>
  );
  const back = (label: string) => (
    <button type="button" className="plus-back" onClick={() => setPlusAt('main')} aria-label={`Back from ${label}`}>
      <Icon name="back" size={14} sw={1.8} /><span>{label}</span>
    </button>
  );
  // Without a menu (group chats, notes) the + attaches at once, as before.
  const plus = !hasMenu ? (
    projectId && (
      <>
        <button type="button" className="attach" aria-label="Attach files" data-tip="Attach files" disabled={!canAttach} onClick={pickFiles}>
          <Icon name="plus" size={16} sw={1.7} />
        </button>
        {fileInput}
      </>
    )
  ) : (
    <div className="plus-wrap" ref={plusRef}>
      <button
        type="button"
        className={'attach plus-btn' + (plusAt ? ' open' : '')}
        aria-label="Attach and run later"
        aria-haspopup="dialog"
        aria-expanded={!!plusAt}
        data-plus
        data-tip={plusAt ? undefined : 'Attach and run later'}
        disabled={disabled}
        onClick={() => (setModelOpen(false), setPlusAt((at) => (at ? null : 'main')))}
      >
        <Icon name="plus" size={16} sw={1.7} />
      </button>
      {fileInput}
      {plusAt === 'main' && (
        <div className="plus-pop" data-pop role="dialog" aria-label="Attach and run later">
          {projectId && (
            <button data-pop-row type="button" className="plus-row" disabled={!canAttach} onClick={() => (closePlus(), pickFiles())} data-plus-attach>
              <Icon name="clip" size={16} sw={1.5} /><span className="plus-name">Attach files</span><small>{keys('⌘U')}</small>
            </button>
          )}
          <button data-pop-row type="button" className="plus-row" disabled={!canSend} onClick={() => setPlusAt('later')} data-plus-later>
            <Icon name="clock" size={16} sw={1.5} /><span className="plus-name">Run later</span>
            {canSend ? <Icon name="fwd" size={13} /> : <small>Type a message first</small>}
          </button>
        </div>
      )}
      {plusAt === 'later' && laterPage && (
        <div className="plus-pop later-page" data-pop role="dialog" aria-label="Run later">
          {back('Run later')}
          {laterPage}
        </div>
      )}
    </div>
  );
  const modelControl = next && (
    <div className="composer-model" ref={modelRef}>
      <button
        type="button"
        className={'model-chip' + (modelOpen ? ' open' : '') + (next.usageTone === 'warning' ? ' tone-close' : next.usageTone === 'limited' ? ' tone-limit' : '')}
        aria-label={next.label}
        aria-haspopup="dialog"
        aria-expanded={modelOpen}
        data-composer-model
        data-tip={modelOpen ? undefined : next.tip || 'Change model and effort'}
        disabled={disabled}
        onClick={() => (setPlusAt(null), setModelOpen((o) => !o))}
      >
        {next.chip}
        <Icon name="chev" size={12} className="model-chip-chev" />
      </button>
      {modelOpen && (
        <div className="menu tm-menu model-pop" data-pop role="dialog" aria-label="Agent and model">
          {next.menu(closeModel)}
        </div>
      )}
    </div>
  );
  const showStop = !!busy && !!onStop && !disabled && !uploading && !talking && !text.trim() && ready.length === 0;
  // The arrow and Stop take each other's place with a small pop, only when one follows the other in front of you.
  const face = useRef({ chat: draftKey, stop: showStop, turned: false });
  if (face.current.chat !== draftKey) face.current = { chat: draftKey, stop: showStop, turned: false };
  else if (face.current.stop !== showStop) face.current = { chat: draftKey, stop: showStop, turned: true };
  const turned = face.current.turned ? ' turned' : '';
  const sendButton = showStop ? (
    <button type="button" className={'send is-stop' + turned} aria-label="Stop" data-tip="Stop" onClick={onStop}>
      {/* 10px square in the 26px button: rect 4–12 of 16 at size 20 lands on whole pixels, 8px clear on every side. */}
      <Icon name="stop" size={20} />
    </button>
  ) : (
    <>
      {/* Still running while you type: Stop stays in reach, quieter, beside Send (as on the iPhone). */}
      {!!busy && !!onStop && !disabled && !talking && (
        <button type="button" className="send is-stop quiet" aria-label="Stop" data-tip="Stop" onClick={onStop}>
          <Icon name="stop" size={20} />
        </button>
      )}
      {onLater && canSend && !talking && (
        <button type="button" className="btn small quiet send-later" data-tip="Send when the work is done" onClick={() => void send(false, true)}>After this</button>
      )}
      <button className={'send' + turned} aria-label={busy && !live ? 'Queue next' : 'Send'} aria-busy={talk.sending === draftKey || undefined} disabled={!canSend} data-tip={uploading ? 'Attaching…' : busy && !live && canSend ? 'Queue for next turn' : `Send  ${keys('↩')}`} onClick={() => sendFrom(tb)}>
        <Icon name="up" size={16} sw={1.9} />
      </button>
    </>
  );
  // Clicking anywhere on the composer card (padding, empty toolbar gap, around the field) focuses the editor.
  // Clicks directly inside .rich keep ProseMirror's own caret/selection handling; buttons and popups stay interactive.
  const focusComposer = (e: React.MouseEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (!target || target.closest('.rich')) return;
    if (target.closest('button, a, input, textarea, select, [role="button"], [role="dialog"], [role="menu"], [role="listbox"], .pend-item, .plus-pop, .model-pop, .tm-menu, .mention-list, .usage-card, .mtag-pop')) return;
    e.preventDefault();
    ref.current?.focusEnd();
  };
  return (
    <>
      {next?.limit?.(() => (setPlusAt(null), setModelOpen(true)))}
      {talk.note?.key === draftKey && <TalkNote note={talk.note} box={tb} />}
      <div
        ref={box}
        className={'composer' + (expanded ? ' is-expanded' : '') + (files.length ? ' has-files' : '') + (dropping ? ' dropping' : '') + (disabled ? ' disabled' : '')}
        onMouseDown={focusComposer}
      >
        {dropping && <div className="drop-hint" aria-hidden="true">Drop files to attach</div>}
        {mq && mlist.length > 0 && (
          <MentionList
            list={mlist}
            hi={Math.min(mhi, mlist.length - 1)}
            query={mq.query}
            left={Math.max(0, Math.min(mq.left - (box.current?.getBoundingClientRect().left || 0) - 12, (box.current?.clientWidth || 320) - 300))}
            onPick={pickMention}
            onHover={setMhi}
          />
        )}
        <div ref={innerRef} className="composer-in">
          <PendingFiles
            draftKey={draftKey}
            files={files}
            onInline={(fileKey) => {
              const raw = inlineSnippet(draftKey, fileKey);
              if (!raw) return;
              setText((t) => (t ? t + '\n' : '') + raw);
              requestAnimationFrame(() => ref.current?.focusEnd());
            }}
          />
          <div ref={rowRef} className={'composer-row' + (hasPlus ? '' : ' no-plus')}>
            {plus && <div className="composer-plus">{talking ? <CancelTalk /> : plus}</div>}
            <div ref={inputSlotRef} className="composer-input">{input}</div>
            <div ref={sendSlotRef} className="composer-send">
              {talking ? <TalkButtons box={tb} phase={talking} /> : modelControl}
              {!talking && talk.can && hasPlus && <MicButton box={tb} disabled={disabled} />}
              {sendButton}
            </div>
            {talking && <TalkBar phase={talking} />}
          </div>
          {hints.length > 0 && (
            <div className="composer-to" aria-live="polite">
              {hints.map((h) => <span key={h}>{h}</span>)}
            </div>
          )}
          {named.length > 0 && (
            <div className="composer-to" aria-live="polite">
              {named.map((b, i) => (
                <span key={b.id}>
                  {i ? ', ' : 'Goes to '}
                  <b>{b.name}</b> on {b.model}
                </span>
              ))}
            </div>
          )}
        </div>
        {tagOpen && modelTags && (
          <div ref={tagRef} className="menu tm-menu mtag-pop" data-pop role="dialog" aria-label={`${mentions?.find((b) => b.id === tagOpen.botId)?.name || 'Crew member'}'s model`} style={{ left: tagOpen.left }}>
            {modelTags.menu(tagOpen.botId, () => setTagOpen(null))}
          </div>
        )}
      </div>
    </>
  );
}

/** Reply in thread (your message) or Move to a thread (a bot's reply) in a bot's chat. */
export interface ThreadAction { label: string; run: () => void }

/** What a reply's buttons know about the whole reply. */
export interface ReplyActions {
  /** The saved reply, so you can put an emoji on it. */
  react?: { id: string; yours?: string };
  at?: number; onInspect?: () => void; thread?: ThreadAction }

/** The … menu: over the line, this bubble; under it, the whole message. */
function messageItems({ text, whole, at, onInspect, thread, react }: ReplyActions & { text: string; whole?: string }, el: Element): MenuItem[] {
  const all: MenuItem[] = [
    ...(whole !== undefined ? [{ label: 'Copy whole reply', run: () => void copyToast(plainReply(whole), 'Reply copied') }] : []),
    ...(thread ? [{ label: thread.label, run: thread.run }] : []),
    ...(onInspect ? [{ label: 'Inspect requests', run: onInspect }] : []),
  ];
  return [
    ...(react ? [{ react: react.yours && !REACTIONS.includes(react.yours) ? [react.yours, ...REACTIONS.slice(1)] : REACTIONS, on: react.yours, pick: (emoji: string) => void api('POST', `/api/messages/${react.id}/react`, { emoji }).catch(() => toastError('Couldn’t save your reaction')) }] : []),
    ...(at !== undefined ? [{ head: stampLabel(at) }] : []),
    { label: 'Copy', run: () => void copyToast(plainReply(text)) },
    { label: 'Quote in reply', run: () => quoteInReply(plainReply(text), el) },
    ...(all.length ? ['-' as const, ...all] : []),
  ];
}

/**
 * Copy, Quote and … beside one bubble, for that bubble only (owner's pick, 2026-12-25): left of yours (`mine`), right of
 * a reply's, straight after its edge and level with its last line, in room that is always kept (--lane in styles.css), so
 * nothing moves when they show. A reply cut into several bubbles has a set on each, and `whole` for Copy whole reply in ….
 * Where the chat is narrow … is the only button, so it has Copy and Quote too.
 * Not Tab stops: Shift+Tab in the message box goes to them, and the arrow keys move between them (message-keys.ts).
 */
export function MessageActions({ text, whole, at, mine, onInspect, thread, react }: ReplyActions & { text: string; whole?: string; mine?: boolean }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);
  const more = (el: HTMLElement) => {
    const items = messageItems({ text, whole, at, onInspect, thread, react }, el);
    if (mine) return openMenuUnder(el, items);
    const r = el.getBoundingClientRect();
    openMenu(r.left, r.bottom + 6, items, el);
  };
  return (
    <span className={'mact' + (mine ? ' mine' : '')}>
      <span className="mact-row" role="group" aria-label="Message actions">
        <button type="button" tabIndex={-1} aria-label={copied ? 'Copied' : 'Copy'} data-tip={copied ? 'Copied' : 'Copy'} className={'mact-wide' + (copied ? ' ok' : '')} onClick={() => void copyText(plainReply(text)).then(setCopied)}>
          <Icon name={copied ? 'check' : 'copy'} size={16} sw={copied ? 1.8 : 1.5} />
        </button>
        <button type="button" tabIndex={-1} aria-label="Quote in reply" data-tip="Quote in reply" className="mact-wide" onClick={(e) => quoteInReply(plainReply(text), e.currentTarget)}>
          <Icon name="quote" size={16} />
        </button>
        <button type="button" tabIndex={-1} aria-label="Message menu" data-tip="More" aria-haspopup="menu" aria-expanded="false" onClick={(e) => more(e.currentTarget)}>
          <Icon name="more" size={16} />
        </button>
      </span>
    </span>
  );
}

/**
 * Messages that wait: yours for "After this", and with an AI that can't read while it works (reader), all of them.
 * Paused after Stop or a restart. Hidden when empty so idle chats stay clean.
 */
export function QueueTray({
  items,
  tasks,
  busy,
  reader,
  onSendNow,
  onEdit,
  onCancel,
  onResume,
}: {
  items: QueuedPrompt[];
  tasks?: { id: string; title: string }[];
  busy?: boolean;
  /** The AI's name when it can't read a message while it works: the tray says that is why. */
  reader?: string;
  onSendNow: (id: string) => void;
  onEdit: (id: string, text: string) => Promise<void>;
  onCancel: (id: string) => void;
  onResume?: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  if (!items.length) return null;
  const paused = items.some((q) => q.paused || q.kind === 'paused');
  const nextCount = items.filter((q) => q.kind === 'next' && !q.paused).length;
  const scheduledCount = items.filter((q) => q.kind === 'scheduled' || q.kind === 'after_task').length;
  const header = paused
    ? `Paused · ${items.length} queued`
    : nextCount > 0 && scheduledCount > 0
    ? `${nextCount} queued · ${scheduledCount} scheduled`
    : scheduledCount > 0
    ? (scheduledCount === 1 ? 'Scheduled' : `${scheduledCount} scheduled`)
    : reader
    ? `${reader} reads ${items.length === 1 ? 'this' : 'these'} after its turn`
    : 'After this';
  const tagOf = (q: QueuedPrompt): string => {
    if (q.kind === 'scheduled' && q.runAt) return `At ${resetLabel(q.runAt)}`;
    if (q.kind === 'after_task' && q.afterTaskId) {
      const t = tasks?.find((x) => x.id === q.afterTaskId);
      return `After ${t ? t.title : 'task'}`;
    }
    if (q.paused || q.kind === 'paused') return 'Paused';
    return '';
  };
  const save = async (id: string) => {
    const t = draft.trim();
    if (!t) return;
    await onEdit(id, t);
    setEditing(null);
  };
  return (
    <div className="qtray" role="region" aria-label="Queued messages">
      <div className="qtray-head">
        <span className="qtray-title">{header}</span>
        {paused && onResume && (
          <button type="button" className="qtray-act" onClick={onResume}>
            Resume queue
          </button>
        )}
      </div>
      {items.map((q) => {
        const tag = tagOf(q);
        return (
          <div key={q.id} className="qitem">
            <TapLand k={q.idempotencyKey} />
            <span className="qitem-ic" title={tag || 'Not read yet'}>
              <Icon name="clock" size={13} />
            </span>
            {editing === q.id ? (
              <form
                className="qitem-edit"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save(q.id);
                }}
              >
                <input
                  value={draft}
                  autoFocus
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setEditing(null);
                    }
                  }}
                />
                <button type="submit" className="qtray-act strong" disabled={!draft.trim()}>Save</button>
                <button type="button" className="qtray-act" onClick={() => setEditing(null)}>Cancel</button>
              </form>
            ) : (
              <>
                <span className="qitem-text" title={q.text}>{q.text || (q.attachments?.map((a) => a.name).join(', ') ?? '')}</span>
                {tag && <span className="qitem-tag">{tag}</span>}
                <span className="qitem-acts">
                  <button
                    type="button"
                    className="qtray-act strong"
                    data-tip={busy && reader ? `Stop ${reader}’s work and send now` : busy ? 'Send now, the work goes on' : 'Run now'}
                    onClick={() => onSendNow(q.id)}
                  >
                    {q.kind === 'scheduled' || q.kind === 'after_task' ? 'Run now' : 'Send now'}
                  </button>
                  <button
                    type="button"
                    className="qtray-ic"
                    aria-label="Edit queued message"
                    data-tip="Edit"
                    onClick={() => {
                      setEditing(q.id);
                      setDraft(q.text);
                    }}
                  >
                    <Icon name="edit" size={13} />
                  </button>
                  <button
                    type="button"
                    className="qtray-ic"
                    aria-label="Remove queued message"
                    data-tip="Remove"
                    onClick={() => onCancel(q.id)}
                  >
                    <Icon name="close" size={13} />
                  </button>
                </span>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
