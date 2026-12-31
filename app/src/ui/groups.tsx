import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { AgentId, Attachment, Group, Message, ModelStamp, Project, PullRequest, Task, Thread } from '../shared/types';
import { STATUS_LABEL, agentLabel, defaultModel, modelName, pickEffort } from '../shared/types';
import { RunningStrip } from './app-sent';
import { modelWords, type ModelPick } from '../shared/model-words';
import { ALL_ID, ALL_NAME, mentionsIn } from '../shared/groups';
import { filledNext, membersOf, replyPrs, stepMessage, threadCost, threadLayout, threadNext, threadStatus, threadTasks, threadUnread, usingComputer } from '../shared/groups';
import { groupLiveSummary } from '../shared/active-chats';
import { livePlan, shimmerTitle } from '../shared/task-meta';
import { groupAppList } from '../shared/apps';
import { lastWords } from '../shared/side';
import { prOfTask } from '../shared/pr-status';
import { checklistCount, tapKey } from '../shared/next-steps';
import type { Tap } from './tap';
import { lastOfYours, staleStep } from './offers';
import { costLabel } from '../shared/token-use';
import { replyText, chooseQuestion } from '../shared/reply-text';
import { APP_AVATAR, accessoryOf, avatarOf, defaultAccessoryOf, suggestAvatar } from '../shared/avatars';
import type { Ctx } from './App';
import { api } from './api';
import { useEscape } from './escape';
import { Avatar, StillFaces, ProjectAvatar } from './avatar';
import { appMessages, taskMessages, threadMsgs } from './msg-index';
import { isPendingId, sendShown, usePendingSends, withPending } from './pending-send';
import { forgetIn, onForgetProfile, scoped } from './active-remote';

/** A group's unread replies, reading each thread's own messages instead of scanning them all per thread. */
export const unreadIn = (g: Group, threads: Thread[], messages: Message[]) =>
  threads.filter((th) => th.groupId === g.id).reduce((n, th) => n + threadUnread(th, threadMsgs(messages, th.id)), 0);
import { AppStepLine, Chip, Composer, Icon, PrDot, PrWords, StatusIcon, Text, dayBefore, stampLabel, useOutside, type Mentionable } from './ui';
import { ComputerCard, CountPills, LiveChip, PanelComputer, ProgressRing, RepliesLine, SplitGutter, countsOf, needsHead, panelStyle, useComputerExpiry, usePanelWidth } from './threads';
import { sendAnswer, threadQuestionKey, usePendingAnswer } from './pending-answer';
import { JumpDown, LiveReply, QuestionBody, UserMessage, lastSentId, useLiveBubble, useScrollbarWidth, useShownFrom, useStickToBottom } from './views';
import { WorkPill } from './working';
import { jobOf } from '../shared/job-look';
import { onMenu, openMenu, type MenuItem } from './menu';
import { wheelToChat } from './frame';
import { AppIcon, ArtifactCard, ArtifactsPill, GroupAppsPill } from './artifact';
import { ArtifactWindow, closeArtifact, closeOnLeave, dockedOf, openArtifact, useOpenArtifact } from './artifact-window';
import { MadeImage, SentFiles } from './attach';
import { FormCard } from './forms';
import { ChecklistCard, NextCard } from './task-cards';
import { playedAll } from './travel';
import { PrsListPill, groupOpenPrs, hasChanges, prLabel } from './task-prs';
import { PrWorkspaceHost, openPrWorkspace } from './pr-workspace';
import { D, Glide, reduced, usePresence } from './motion';
import { Num } from './num';
import { BIG_FACE, RowEnd, RowWords, SIDE_FACE, rowTip, rowWhen } from './side-list';
import { choiceState } from './reply-format';
import { AgentMark, modelsOf, useAgents } from './agents';
import { ModelMenu } from './views';
import { ProjectSettings } from './details';
import { effortLabel } from './ui';
import { keys, drag } from './platform';

/*
 * A group works like a team chat: your posts are the chat, each one starts a thread, and a thread opens in a panel on
 * the right. The bots' tasks stay hidden: what they make (pages, images, forms, pull requests, next steps) and the
 * computer they use all show in the thread, so you never leave it.
 */

/**
 * How a group looks wherever a bot would show its avatar: its first faces overlapping side by side on a diagonal. No
 * square behind them. One bot: its face.
 */
export function GroupFace({ ctx, group, size = 36 }: { ctx: Pick<Ctx, 'snap'>; group: Group; size?: number }) {
  const bots = membersOf(group, ctx.snap.projects).slice(0, 3);
  if (bots.length <= 1) return <span className="gface" style={{ width: size, height: size }} aria-hidden="true">{bots[0] && <Avatar id={avatarOf(bots[0])} accessory={accessoryOf(bots[0])} size={size} />}</span>;
  const one = Math.round(size * (bots.length === 2 ? 0.72 : 0.66));
  // Two: top right and bottom left. Three: top right, middle left, bottom centre. The front face is drawn last.
  const spots = bots.length === 2
    ? [{ right: 0, top: 0 }, { left: 0, bottom: 0 }]
    : [{ right: 0, top: 0 }, { left: 0, top: Math.round(size * 0.16) }, { left: Math.round(size * 0.2), bottom: 0 }];
  return (
    <span className="gface" style={{ width: size, height: size }} aria-hidden="true">
      {bots.map((b, i) => (
        <span key={b.id} className="gface-one" style={spots[i]}>
          <Avatar id={avatarOf(b)} accessory={accessoryOf(b)} size={one} />
        </span>
      ))}
    </span>
  );
}

/** A group in the sidebar: one line like every other row. Its tip says who does what. */
export function GroupRow({ ctx, group, open, big, onOpen, onMenu, onPin }: { ctx: Ctx; group: Group; open: boolean; /** Classic's big row, with its last words. */ big?: boolean; /** Its chat, or straight to one of its threads. */ onOpen: (threadId?: string) => void; onMenu: () => MenuItem[]; onPin: () => void }) {
  const { snap } = ctx;
  const threads = (snap.threads || []).filter((th) => th.groupId === group.id);
  const fresh = open ? 0 : unreadIn(group, threads, snap.messages);
  const live = groupLiveSummary(group, snap);
  const working = live.workingCount > 0;
  const needs = live.needsCount > 0;
  const asks = threads.find((th) => threadStatus(th, snap.tasks) === 'needs');
  // Not what it is doing right now: that changes every few seconds, and a list that keeps moving is hard to leave alone.
  const says = asks ? asks.question?.text || asks.title : lastWords(group.lastLine);
  const name = <span className="prow-name">{group.name}</span>;
  return (
    <div className="pgroup">
      <button
        className={'prow' + (big ? ' big' : '') + (fresh || needs || group.unread ? ' has-new' : '')}
        data-press
        data-list-item
        aria-current={open ? 'page' : undefined}
        onClick={() => onOpen()}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(e.clientX, e.clientY, [...(fresh || needs || group.unread ? rowWhen(group.lastActivity) : []), ...onMenu()], e.currentTarget);
        }}
        data-group={group.name}
        data-tip={rowTip(big ? says : working ? live.liveLine : replyText(group.lastLine))}
        data-tip-cut={big ? '' : undefined}
        data-tip-pos="right"
        data-needs={needs ? group.name : undefined}
      >
        <span className="prow-av">
          <GroupFace ctx={ctx} group={group} size={big ? BIG_FACE : SIDE_FACE} />
        </span>
        {big ? <RowWords name={name} says={says} /> : name}
        <RowEnd at={group.lastActivity} pinned={!!group.pinnedAt} onPin={onPin} needs={needs} onNeeds={asks && { title: asks.title || group.name, go: () => onOpen(asks.id) }} fresh={fresh} marked={!!group.unread} />
      </button>
    </div>
  );
}

function Faces({ bots, size = 20 }: { bots: Project[]; size?: number }) {
  if (!bots.length) return null;
  return (
    <span className="faces" aria-hidden="true">
      {bots.slice(0, 5).map((b) => (
        <Avatar key={b.id} id={avatarOf(b)} accessory={accessoryOf(b)} size={size} />
      ))}
    </span>
  );
}

/** The pull requests of a thread's bots, open ones first. Closed ones are left out. */
function threadPrs(ctx: Ctx, tasks: Task[]): PullRequest[] {
  const prs = ctx.snap.prs.filter((r) => r.state !== 'closed' && tasks.some((t) => prOfTask(r, t.id)));
  const rank = (r: PullRequest) => (r.state === 'merged' ? 1 : 0);
  return prs.sort((a, b) => rank(a) - rank(b) || (a.number || 0) - (b.number || 0));
}

/** The group's bots for the message box's "@" list: name, what they're up to, face, and the model your message would run on. */
function mentionables(ctx: Ctx, members: Project[], tasks: Task[] = []): Mentionable[] {
  const bots = members.map((b) => {
    const busy = ctx.snap.tasks.some((t) => t.projectId === b.id && t.threadId && t.status === 'working');
    return { id: b.id, name: b.name, busy, line: busy ? 'Working' : replyText(b.job || '').split(/(?<=[.!?])\s/)[0] || 'Idle', face: <Avatar id={avatarOf(b)} accessory={accessoryOf(b)} size={26} />, model: <ModelTag stamp={botModel(b, tasks)} /> };
  });
  // "@all" first, once there's more than one bot to wake.
  if (bots.length < 2) return bots;
  return [{ id: ALL_ID, name: ALL_NAME, line: `Wakes all ${bots.length} crew in the group`, face: <span className="mention-all" aria-hidden="true">@</span> }, ...bots];
}

/** Names drawn as orange tags in a group's messages: its bots, and "all" or "everyone" when there's more than one. */
const tagNames = (members: Project[]) => [...members.map((b) => b.name), ...(members.length > 1 ? [ALL_NAME, 'everyone'] : [])];

/**
 * The model a bot is on in a thread: its latest task there, Resolved ones too (a message reopens that task on its
 * model, as Orchestrator.wakeBot does), else the bot's own (a new task starts on that).
 */
function botModel(b: Project, tasks: Task[]): ModelStamp {
  const t = tasks.filter((x) => x.projectId === b.id).pop();
  const o = t || b;
  return { agent: o.agent || 'claude', model: o.model || '', effort: o.effort };
}

const SHORT_EFFORT: Record<string, string> = { low: 'Low', medium: 'Med', high: 'High', xhigh: 'XHigh', max: 'Max', ultra: 'Ultra' };

/** Models you tapped by each bot's name in a message box, by draft, until you send. */
const tapStore = new Map<string, Record<string, ModelPick>>();
onForgetProfile((id) => forgetIn(tapStore, id));

/**
 * The model tags after each @mention in a group's message box: your words for a bot ("@Dev on Opus") win, then your
 * tap on its tag, then its own model. A click on a tag opens the model menu for that bot. takeTaps hands the taps for
 * the bots the message names to the post, and clears them.
 */
function useModelTags(ctx: Ctx, members: Project[], tasks: Task[], chatKey: string) {
  const draftKey = scoped(chatKey);
  const agents = useAgents();
  const [, bump] = useState(0);
  const sources = useMemo(() => (agents.view?.agents || []).filter((a) => a.ready).map((a) => ({ agent: a.id, models: a.models || [] })), [agents.view]);
  const taps = () => tapStore.get(draftKey) || {};
  const setTap = (botId: string, p: ModelPick | null) => {
    const next = { ...taps() };
    if (p) next[botId] = p;
    else delete next[botId];
    tapStore.set(draftKey, next);
    bump((n) => n + 1);
  };
  const label = (p: ModelPick) => {
    const list = modelsOf(agents.view, p.agent);
    const m = p.model ? list.find((x) => x.id === p.model) : defaultModel(list);
    const name = (p.model ? m?.label : undefined) || modelName(p.agent, p.model, list);
    const e = m?.efforts.length ? pickEffort(m, p.effort) : undefined;
    return name + (e ? ' · ' + SHORT_EFFORT[e] : '');
  };
  const defOf = (b: Project): ModelPick => botModel(b, tasks);
  // Words without an effort keep the bot's own effort on the same AI.
  const withEffort = (p: ModelPick, d: ModelPick): ModelPick => (p.effort || p.agent !== d.agent ? p : { ...p, effort: d.effort });
  const modelTags = {
    tags: (text: string) => {
      const words = modelWords(text, members, sources);
      const out: Record<string, { text: string; agent: AgentId; mark: 'default' | 'tap' | 'words'; hint?: string }> = {};
      for (const id of mentionsIn(text, members)) {
        const b = members.find((x) => x.id === id)!;
        const d = defOf(b);
        const w = words.picks[id] || words.all;
        const tap = taps()[id];
        if (w) out[id] = { text: label(withEffort(w, d)), agent: w.agent, mark: 'words', ...(tap ? { hint: `Your message says ${label(withEffort(w, d))}, so ${b.name} uses that instead of ${label(tap)}.` } : {}) };
        else if (tap) out[id] = { text: label(tap), agent: tap.agent, mark: 'tap' };
        else out[id] = { text: label(d), agent: d.agent, mark: 'default' };
      }
      return out;
    },
    spans: (text: string) => modelWords(text, members, sources).spans,
    menu: (botId: string, close: () => void) => {
      const b = members.find((x) => x.id === botId);
      if (!b) return null;
      const d = defOf(b);
      const tap = taps()[botId];
      const now = tap || d;
      return (
        <>
          <div>
            <b>{b.name} for this message</b>
            <p className="faint" style={{ margin: '2px 0 0', fontSize: 13 }}>A model you write in the message still wins.</p>
          </div>
          <ModelMenu
            ctx={ctx}
            agent={now.agent}
            model={now.model}
            effort={now.effort}
            def={{ label: `Its default: ${label(d)}`, on: !tap, onPick: () => (setTap(botId, null), close()) }}
            onPick={(a, id) => (setTap(botId, { agent: a, model: id, ...(a === now.agent && now.effort ? { effort: now.effort } : {}) }), close())}
            onEffort={(e) => setTap(botId, { ...now, effort: e })}
            onClose={close}
          />
        </>
      );
    },
  };
  const takeTaps = (text: string): Record<string, ModelPick> | undefined => {
    const ids = mentionsIn(text, members);
    const all = taps();
    const out = Object.fromEntries(Object.entries(all).filter(([id]) => ids.includes(id)));
    tapStore.delete(draftKey);
    bump((n) => n + 1);
    return Object.keys(out).length ? out : undefined;
  };
  return { modelTags, takeTaps };
}

/** "Opus 5.5" for a stamp: the AI's own name for it now, else the name it had when it ran. */
function useModelLabel(s: ModelStamp): string {
  const agents = useAgents();
  const list = modelsOf(agents.view, s.agent);
  return (s.model ? list.find((x) => x.id === s.model)?.label : undefined) || s.label || modelName(s.agent, s.model, list);
}

/** An AI's logo and a model's name, small. */
function ModelTag({ stamp }: { stamp: ModelStamp }) {
  const name = useModelLabel(stamp);
  return (
    <span className="model-tag">
      <AgentMark id={stamp.agent} />
      <span>{name}</span>
    </span>
  );
}

/** "Opus 5.5 → Gemini 4 Neon": where a bot moved to another model in the thread. */
function SwitchLine({ ctx, m }: { ctx: Ctx; m: Message }) {
  const sw = m.switched!;
  const b = ctx.snap.projects.find((p) => p.id === sw.botId);
  return (
    <div className="g-switch" role="note" aria-label={m.text}>
      <span>
        <b>{b?.name || 'A crew member'}</b>
        <ModelTag stamp={sw.from} />
        <span aria-hidden="true">→</span>
        <ModelTag stamp={sw.to} />
      </span>
    </div>
  );
}

const roughTokens = (n: number) => (n >= 1000 ? `about ${Math.round(n / 1000)}k tokens` : `about ${n} tokens`);

/**
 * The logo of the AI that wrote a reply, by the bot's name. Hover (or tap) says which model and effort; on the bot's
 * latest reply it also offers to change the model for this thread.
 */
function ReplyModel({ ctx, m, bot, task, latest, chat }: { ctx: Ctx; m: Message; bot: Project; task?: Task; latest: boolean; chat: Message[] }) {
  const by = m.by!;
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [changing, setChanging] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLSpanElement>(null);
  const leaveTimer = useRef<number | undefined>(undefined);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!pinned && !changing) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && (ref.current?.contains(t) || popRef.current?.contains(t))) return;
      setPinned(false);
      setChanging(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [pinned, changing]);
  // Closes this, not the thread behind it.
  useEscape(pinned || changing, () => {
    setPinned(false);
    setChanging(false);
  });
  const showPop = !changing && (hovered || pinned);
  const [pos, setPos] = useState<{ left: number; top: number; up: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!showPop) return setPos(null);
    const placePop = () => {
      const a = btnRef.current?.getBoundingClientRect();
      const p = popRef.current?.getBoundingClientRect();
      if (!a || !p) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const fitsBelow = a.bottom + 4 + p.height <= vh - 8;
      const fitsAbove = a.top - 4 - p.height >= 8;
      const up = !fitsBelow && fitsAbove;
      const top = Math.max(8, Math.min(up ? a.top - 4 - p.height : a.bottom + 4, vh - p.height - 8));
      const left = Math.max(8, Math.min(a.left - 4, vw - p.width - 8));
      setPos({ left: Math.round(left), top: Math.round(top), up });
    };
    placePop();
    const onScroll = () => setHovered(false);
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', placePop, { passive: true });
    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', placePop);
    };
  }, [showPop]);
  const enter = () => {
    clearTimeout(leaveTimer.current);
    setHovered(true);
  };
  const leave = () => {
    clearTimeout(leaveTimer.current);
    leaveTimer.current = window.setTimeout(() => setHovered(false), 120);
  };
  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  const name = useModelLabel(by);
  const now: ModelStamp | undefined = task && { agent: task.agent || 'claude', model: task.model || '', effort: task.effort };
  const nowName = useModelLabel(now || by);
  const moved = !!now && (now.agent !== by.agent || now.model !== (by.model || ''));
  const canChange = latest && !!task && task.status !== 'done';
  return (
    <span ref={ref} className={'g-model' + (pinned ? ' pinned' : '') + (changing ? ' changing' : '')} onMouseEnter={enter} onMouseLeave={leave}>
      <button
        ref={btnRef}
        type="button"
        className="g-model-btn"
        aria-label={`Written with ${name}. Details`}
        aria-expanded={pinned}
        onFocus={(e) => e.currentTarget.matches(':focus-visible') && setHovered(true)}
        onBlur={() => setHovered(false)}
        onClick={() => setPinned(!pinned)}
      >
        <AgentMark id={by.agent} />
      </button>
      {showPop &&
        createPortal(
          <span
            ref={popRef}
            className={'g-model-pop on' + (pos?.up ? ' up' : '')}
            role="tooltip"
            style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden' }}
            onMouseEnter={enter}
            onMouseLeave={leave}
          >
            <span className="g-model-name"><AgentMark id={by.agent} />{name}</span>
            <span className="g-model-sub">{agentLabel(by.agent)}{by.effort ? ` · ${effortLabel(by.effort)} effort` : ''} · wrote this reply</span>
            {moved && <span className="g-model-now">Now on {nowName}</span>}
            {canChange && (
              <button type="button" className="g-model-change" onClick={() => (setChanging(true), setPinned(false), setHovered(false))}>
                Change model for this thread
              </button>
            )}
          </span>,
          document.body,
        )}
      {changing && task && <ModelSheet ctx={ctx} bot={bot} task={task} chat={chat} onDone={() => setChanging(false)} />}
    </span>
  );
}

/** Changing a bot's model for one thread: the model menu, what goes along when it moves to another AI, and what that costs. */
function ModelSheet({ ctx, bot, task, chat, onDone }: { ctx: Ctx; bot: Project; task: Task; chat: Message[]; onDone: () => void }) {
  const agent = task.agent || 'claude';
  // The move waiting for the bot's next reply, if any: the open switch line.
  const line = [...chat].reverse().find((x) => x.switched?.taskId === task.id);
  const open = line && !chat.some((x) => x.at > line.at && x.role === 'assistant' && x.botId === bot.id) ? line.switched : undefined;
  const toName = useModelLabel(open?.to || { agent, model: task.model || '' });
  const fromName = useModelLabel(open?.from || { agent, model: task.model || '' });
  const otherAi = !!open && open.from.agent !== open.to.agent;
  const full = task.handover === 'full';
  const history = taskMessages(ctx.snap.messages, task.id).filter((x) => (x.role === 'user' || x.role === 'assistant')).reduce((n, x) => n + x.text.length, 0);
  const setHandover = (h: 'summary' | 'full') => void ctx.run(() => api('PATCH', `/api/tasks/${task.id}`, { handover: h }));
  let warn: { title: string; body: string } | null = null;
  if (open && !otherAi)
    warn = {
      title: 'Costs a bit more once',
      body: `Same AI, so ${bot.name} keeps everything it knows. Its next reply re-reads ${task.context ? roughTokens(task.context) : 'the whole conversation'} without the cache discount.`,
    };
  else if (open && full)
    warn = {
      title: 'Costs more on every reply',
      body: `${toName} starts fresh with the whole conversation, ${roughTokens(Math.round(history / 4))}. Every reply after that sends it again, so your ${agentLabel(open.to.agent)} limit runs down faster.`,
    };
  else if (open)
    warn = {
      title: `Starts fresh on ${agentLabel(open.to.agent)}`,
      body: `${toName} can't read ${fromName}'s memory. It gets a short handover: the brief, the Fixed and left list, changed files and recent messages. Tool output and older details are left out.`,
    };
  // Placed inside the thread panel (which clips): under the reply's logo, or above it when there's more room there,
  // moved left to fit, and with a shorter model menu when neither side has room for all of it.
  const sheet = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ up: boolean; left: number; top: number; menu?: number; max: number } | null>(null);
  const fit = () => {
    const el = sheet.current;
    const anchor = el?.parentElement?.getBoundingClientRect();
    const frame = el?.querySelector<HTMLElement>('.tm-frame');
    if (!el || !frame || !anchor) return;
    // Measured at the menu's full size, whatever it was cut to before.
    const cut = el.style.getPropertyValue('--tm-room');
    const max = el.style.maxHeight;
    el.style.setProperty('--tm-room', '999px');
    el.style.maxHeight = 'none';
    // Its laid out size: it grows in as it opens, so its box on screen is still smaller.
    const r = { width: el.offsetWidth, height: el.offsetHeight };
    const menuH = frame.offsetHeight;
    if (cut) el.style.setProperty('--tm-room', cut);
    else el.style.removeProperty('--tm-room');
    el.style.maxHeight = max;
    // The thread's scrolling list clips it (the message box sits under it), so that's the room it has.
    const edge = (el.closest('.scroll') || el.closest('.g-panel') || document.body).getBoundingClientRect();
    const below = edge.bottom - anchor.bottom - 16;
    const above = anchor.top - edge.top - 16;
    const up = r.height > below && above > below;
    const room = edge.height - 16;
    const menu = r.height > room ? Math.max(220, menuH - (r.height - room)) : undefined;
    const h = Math.min(r.height, room);
    // Kept inside the list: it may cover the reply's name when neither side has room.
    const top = Math.max(edge.top + 8, Math.min(up ? anchor.top - 4 - h : anchor.bottom + 4, edge.bottom - 8 - h)) - anchor.top;
    const left = Math.max(edge.left + 12, Math.min(anchor.left - 4, edge.right - 12 - r.width)) - anchor.left;
    setPlace({ up, left, top, menu, max: room });
  };
  // Again when what a move costs shows up under the menu, so the sheet never grows past the thread.
  useLayoutEffect(fit, [otherAi, warn?.title]);
  const style: React.CSSProperties = place ? { left: place.left, top: place.top, bottom: 'auto', maxHeight: place.max, overflowY: 'auto', ...(place.menu ? ({ '--tm-room': place.menu + 'px' } as React.CSSProperties) : {}) } : { visibility: 'hidden' };
  return (
    <div ref={sheet} className={'menu g-model-sheet' + (place?.up ? ' up' : '')} style={style} role="dialog" aria-label={`${bot.name}'s model in this thread`}>
      <div>
        <b>{bot.name} in this thread</b>
        <p className="faint">Only this thread. {bot.name}'s other work stays as it is.</p>
      </div>
      <ModelMenu
        ctx={ctx}
        agent={agent}
        model={task.model || ''}
        effort={task.effort}
        note="Applies from its next reply."
        onPick={(a, id) => void ctx.run(() => api('PATCH', `/api/tasks/${task.id}`, a === agent ? { model: id } : { agent: a, model: id }))}
        onEffort={(e) => void ctx.run(() => api('PATCH', `/api/tasks/${task.id}`, { effort: e }))}
        onClose={onDone}
      />
      {otherAi && (
        <div className="g-handover">
          <span>Hand over</span>
          <span className="seg" role="radiogroup" aria-label="Hand over">
            <button type="button" role="radio" aria-checked={!full} className={!full ? 'on' : ''} onClick={() => setHandover('summary')}>Summary</button>
            <button type="button" role="radio" aria-checked={full} className={full ? 'on' : ''} onClick={() => setHandover('full')}>Full history</button>
          </span>
        </div>
      )}
      {warn && (
        <div className="g-model-warn" role="status">
          <b>{warn.title}</b>
          {warn.body}
        </div>
      )}
      <button type="button" className="btn" onClick={onDone}>Done</button>
    </div>
  );
}

/** A bot of the thread on a computer right now: the first thread task that used its computer moments ago. */
function liveComputer(ctx: Ctx, tasks: Task[]): Project | undefined {
  for (const t of tasks) {
    if (!usingComputer(t)) continue;
    const b = ctx.snap.projects.find((p) => p.id === t.projectId);
    if (b?.computer) return b;
  }
  return undefined;
}

/**
 * A group works like a team chat: your posts are the chat, each one starts a thread, and a thread opens in a panel on
 * the right (with a shared resize gutter). Clicking the group name pill slides in Group Details on the right, where you
 * can configure crew inline, start a 1-on-1 DM, add/create crew, view Group Apps, or delete the group.
 */
export function GroupMain({
  ctx,
  group,
  threadId,
  panelOpen,
  onTogglePanel,
  onClosePanel,
  onThread,
  onDirectMessage,
  onDeleteGroup,
  onDeleteCrew,
  onMemoryFile,
  menu,
}: {
  ctx: Ctx;
  group: Group;
  threadId: string | null;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onClosePanel: () => void;
  onThread: (id: string | null) => void;
  onDirectMessage: (p: Project) => void;
  onDeleteGroup: () => void;
  onDeleteCrew: (p: Project) => void;
  onMemoryFile: (p: Project, fileId: string) => void;
  menu: () => MenuItem[];
}) {
  const threads = (ctx.snap.threads || []).filter((x) => x.groupId === group.id);
  const th = threadId ? threads.find((x) => x.id === threadId) : undefined;
  const members = membersOf(group, ctx.snap.projects);
  // What the panel shows: the thread, or the computer one of its bots uses (that bot's id).
  const [view, setView] = useState<{ thread: string; computer: string } | null>(null);
  const computerOf = view && view.thread === th?.id ? view.computer : '';
  const docked = dockedOf(useOpenArtifact());
  const thTasks = th ? threadTasks(th, ctx.snap.tasks) : [];
  // Opening an artifact in split mode promotes the thread to the left pane so you can read and reply beside it.
  const promoted = !!th && !!docked && (thTasks.some((t) => docked.chat === 'task:' + t.id) || docked.chat.startsWith('thread-app:' + th.id + ':') || docked.chat === 'thread-prs:' + th.id);
  useLayoutEffect(() => void (promoted || playedAll(document.querySelector('.main'))), [promoted]);
  const [panelShown] = usePresence(panelOpen, D.d3);
  useEffect(() => {
    if (promoted) setView(null);
  }, [promoted]);
  // Opening a group marks it read (while its main feed is visible); an open thread marks its replies read.
  const groupNew = unreadIn(group, threads, ctx.snap.messages);
  const threadNew = th ? threadUnread(th, threadMsgs(ctx.snap.messages, th.id)) : 0;
  useEffect(() => {
    if (!groupNew || promoted || document.visibilityState !== 'visible') return;
    void api('POST', `/api/groups/${group.id}/seen`).catch(() => {});
  }, [groupNew, promoted, group.id]);
  // Opening the group clears your own "Mark as unread".
  useEffect(() => {
    if (group.unread) void api('POST', `/api/groups/${group.id}/seen`).catch(() => {});
  }, [group.id]);
  useEffect(() => {
    if (!th || !threadNew || document.visibilityState !== 'visible') return;
    void api('POST', `/api/threads/${th.id}/seen`).catch(() => {});
  }, [threadNew, th]);
  // An artifact from one thread doesn't stay open over another.
  useEffect(() => closeOnLeave(closeArtifact), [th?.id]);
  const tick = useComputerExpiry(ctx.snap.tasks.filter((t) => t.threadId && threads.some((x) => x.id === t.threadId)));
  // Some crew member of the group on a computer for a thread that isn't done: the header's live chip opens it.
  const live = useMemo(() => {
    for (const x of [...threads].sort((a, b) => b.lastActivity - a.lastActivity)) {
      const b = liveComputer(ctx, threadTasks(x, ctx.snap.tasks));
      if (b) return { th: x, bot: b };
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, threads, tick]);
  const openComputer = (tid: string, botId: string) => {
    closeArtifact();
    onClosePanel();
    onThread(tid);
    setView({ thread: tid, computer: botId });
  };
  return (
    <>
      <main className={'main' + (promoted ? ' g-main-away' : '')} aria-hidden={promoted || undefined}>
        <GroupHead
          ctx={ctx}
          group={group}
          panelOpen={panelOpen}
          onPill={onTogglePanel}
          menu={menu}
          live={live ? { bot: live.bot, onOpen: () => openComputer(live.th.id, live.bot.id) } : undefined}
        />
        <section className="col" aria-label="Group">
          <Feed
            ctx={ctx}
            group={group}
            members={members}
            threads={threads}
            open={th?.id || null}
            onThread={(id) => (setView(null), onClosePanel(), onThread(id === th?.id ? null : id))}
          />
        </section>
      </main>
      {th && (
        <ThreadPanel
          key={th.id}
          ctx={ctx}
          group={group}
          thread={th}
          members={members}
          computer={computerOf}
          promoted={promoted}
          onComputer={(botId) => (botId && closeArtifact(), setView(botId ? { thread: th.id, computer: botId } : null))}
          onClose={() => (closeArtifact(), onThread(null))}
        />
      )}
      <div id="artifact-split-slot" className="aw-split-slot" />
      <GroupSidePanel
        ctx={ctx}
        group={group}
        members={members}
        open={panelOpen}
        shown={panelOpen || panelShown}
        onClose={onClosePanel}
        onDirectMessage={onDirectMessage}
        onDeleteGroup={onDeleteGroup}
        onDeleteCrew={onDeleteCrew}
        onMemoryFile={onMemoryFile}
      />
    </>
  );
}

function GroupHead({
  ctx,
  group,
  panelOpen,
  onPill,
  menu,
  live,
}: {
  ctx: Ctx;
  group: Group;
  panelOpen: boolean;
  onPill: () => void;
  menu: () => MenuItem[];
  live?: { bot: Project; onOpen: () => void };
}) {
  return (
    <header className="head" data-tauri-drag-region={drag('deep')} onWheel={wheelToChat}>
      <div className="head-side" />
      <button
        className="head-pill"
        aria-label={`${group.name}, group details`}
        aria-expanded={panelOpen}
        aria-controls="group-side-panel"
        onClick={onPill}
        onContextMenu={onMenu(menu)}
      >
        <GroupFace ctx={ctx} group={group} size={26} />
        <h1>{group.name}</h1>
        <span className="head-at">· {group.members.length} crew</span>
        <Icon name="chev" size={12} className="head-chev" />
      </button>
      <div className="head-side head-end">
        {live && <LiveChip bot={live.bot} onOpen={live.onOpen} />}
      </div>
    </header>
  );
}

/**
 * Right-hand Group Details side panel (matching Crew SidePanel):
 * Rename group, edit about, inspect/configure any crew member inline (without leaving the group),
 * jump to a 1-on-1 Direct Message, add existing or newly created crew, view Group Apps, or delete the group.
 */
function GroupSidePanel({
  ctx,
  group,
  members,
  open,
  shown,
  onClose,
  onDirectMessage,
  onDeleteGroup,
  onDeleteCrew,
  onMemoryFile,
}: {
  ctx: Ctx;
  group: Group;
  members: Project[];
  open: boolean;
  shown: boolean;
  onClose: () => void;
  onDirectMessage: (p: Project) => void;
  onDeleteGroup: () => void;
  onDeleteCrew: (p: Project) => void;
  onMemoryFile: (p: Project, fileId: string) => void;
}) {
  const [slid, setSlid] = useState(open);
  useEffect(() => {
    if (!open) return setSlid(false);
    let next = 0;
    const first = requestAnimationFrame(() => (next = requestAnimationFrame(() => setSlid(true))));
    return () => (cancelAnimationFrame(first), cancelAnimationFrame(next));
  }, [open]);

  const [room, setRoom] = useState(open);
  useEffect(() => {
    let frame = 0;
    const set = (on: boolean) => (frame = requestAnimationFrame(() => flushSync(() => setRoom(on))));
    const t = open ? (set(true), 0) : window.setTimeout(() => set(false), (reduced() ? 100 : D.d2) + 20);
    return () => (clearTimeout(t), cancelAnimationFrame(frame));
  }, [open]);

  const [inspectBotId, setInspectBotId] = useState<string | null>(null);
  const [addingCrew, setAddingCrew] = useState(false);
  const [creatingNew, setCreatingNew] = useState(false);
  const [newName, setNewName] = useState('');
  const [newJob, setNewJob] = useState('');
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(group.name);
  const [aboutDraft, setAboutDraft] = useState(group.about || '');
  const undoName = useRef(false);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setInspectBotId(null);
    setAddingCrew(false);
    setCreatingNew(false);
    setEditingName(false);
    setNameDraft(group.name);
    setAboutDraft(group.about || '');
  }, [group.id]);

  useEffect(() => {
    if (!editingName) setNameDraft(group.name);
  }, [group.name, editingName]);

  useEffect(() => {
    setAboutDraft(group.about || '');
  }, [group.about]);

  const inspectBot = inspectBotId ? ctx.snap.projects.find((p) => p.id === inspectBotId) : undefined;
  useEffect(() => {
    if (inspectBotId && !inspectBot) setInspectBotId(null);
  }, [inspectBotId, inspectBot]);

  useEscape(open, (e) => {
    const el = panelRef.current;
    if (!el) return false;
    const field = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('input, textarea, select, [contenteditable="true"]');
    if (field) {
      field.blur();
      return true;
    }
    if (inspectBot) {
      setInspectBotId(null);
      return true;
    }
    if (addingCrew) {
      setAddingCrew(false);
      setCreatingNew(false);
      return true;
    }
    onClose();
    return true;
  });

  const saveName = () => {
    setEditingName(false);
    const v = nameDraft.trim();
    if (undoName.current || !v || v === group.name) {
      undoName.current = false;
      setNameDraft(group.name);
      return;
    }
    void ctx.run(() => api('PATCH', `/api/groups/${group.id}`, { name: v }));
  };

  const saveAbout = () => {
    const v = aboutDraft.trim();
    if (v === (group.about || '')) return;
    void ctx.run(() => api('PATCH', `/api/groups/${group.id}`, { about: v }));
  };

  const addExisting = (id: string) => {
    if (group.members.includes(id)) return;
    void ctx.run(() => api('PATCH', `/api/groups/${group.id}`, { members: [...group.members, id] }));
  };

  const removeMember = (id: string) => {
    if (group.members.length <= 1) return;
    void ctx.run(() => api('PATCH', `/api/groups/${group.id}`, { members: group.members.filter((x) => x !== id) }));
  };

  const createAndAdd = async () => {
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
      await api('PATCH', `/api/groups/${group.id}`, { members: [...group.members, created.id] });
      setNewName('');
      setNewJob('');
      setCreatingNew(false);
      setAddingCrew(false);
    });
    setCreatingBusy(false);
  };

  const available = open || room ? ctx.snap.projects.filter((p) => !group.members.includes(p.id)) : [];
  const appGroups = open || room ? groupAppList(appMessages(ctx.snap.messages), group.id, members.map((b) => b.id)) : { own: [], crew: [] };
  const apps = [
    ...appGroups.own.map((a) => ({ a, who: group.name })),
    ...appGroups.crew.flatMap(({ botId, apps: list }) =>
      list.map((a) => ({ a, who: members.find((b) => b.id === botId)?.name || 'Crew' })),
    ),
  ];
  const newAvatar = suggestAvatar(newName + ' ' + newJob);

  return (
    <aside
      ref={panelRef}
      id="group-side-panel"
      className={'panel g-side-panel' + (open ? ' open' : '') + (room ? ' room' : '') + (open && slid ? ' in' : '')}
      aria-label={inspectBot ? `${inspectBot.name} settings` : 'Group details'}
      aria-hidden={!open}
      {...(!open ? { inert: '' } : {})}
    >
      <div className="panel-in">
        <div className="panel-top" data-tauri-drag-region={drag('deep')}>
          {inspectBot ? (
            <button type="button" className="gp-back" onClick={() => setInspectBotId(null)}>
              <Icon name="back" size={14} />
              <span>{group.name}</span>
            </button>
          ) : (
            <span className="gp-top-lbl">Group details</span>
          )}
          <span style={{ flex: 1 }} />
          <button className="iconbtn" aria-label="Close panel" data-tip="Close  Esc" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>

        {shown && (inspectBot ? (
          <div className="panel-body" key={inspectBot.id}>
            <div className="pn-who-top">
              <ProjectAvatar project={inspectBot} size={40} />
              <h2 className="pn-name">{inspectBot.name}</h2>
            </div>
            <div className="gp-dm-bar">
              <button
                type="button"
                className="btn small quiet"
                onClick={() => (onClose(), onDirectMessage(inspectBot))}
              >
                <Icon name="chat" size={14} />
                Direct message {inspectBot.name}
              </button>
            </div>
            <ProjectSettings
              ctx={ctx}
              project={inspectBot}
              onClose={() => setInspectBotId(null)}
              onDelete={() => onDeleteCrew(inspectBot)}
              onMemoryFile={(id) => (onClose(), onMemoryFile(inspectBot, id))}
            />
          </div>
        ) : (
          <div className="panel-body gp-body" key={group.id}>
            <div className="gp-id">
              <div className="pn-who-top">
              <GroupFace ctx={ctx} group={group} size={40} />
              {editingName ? (
                <input
                  className="pn-name-input"
                  aria-label="Group name"
                  autoFocus
                  value={nameDraft}
                  size={Math.max(4, nameDraft.length + 1)}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setNameDraft(e.target.value)}
                  data-ends-on-press
                  onBlur={saveName}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                    else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      undoName.current = true;
                      e.currentTarget.blur();
                    }
                  }}
                />
              ) : (
                <h2 className="pn-name">
                  <button type="button" aria-label={`${group.name}, rename group`} onClick={() => setEditingName(true)}>
                    {group.name}
                  </button>
                </h2>
              )}
              </div>
              <input
                className="gp-about-input"
                aria-label="What this group is for"
                placeholder="Add a short description…"
                value={aboutDraft}
                onChange={(e) => setAboutDraft(e.target.value)}
                data-ends-on-press
                onBlur={saveAbout}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setAboutDraft(group.about || '');
                    e.currentTarget.blur();
                  }
                }}
              />
            </div>

            <div className="gp-sec">
              <div className="gcap">
                <span>Crew ({members.length})</span>
              </div>
              <div className="group">
                {members.map((b) => (
                  <div
                    key={b.id}
                    className="grow gp-crew-row"
                    onContextMenu={onMenu(() => [
                      { label: 'Settings', run: () => setInspectBotId(b.id) },
                      { label: 'Direct message', run: () => (onClose(), onDirectMessage(b)) },
                      ...(group.members.length > 1
                        ? ['-' as const, { label: 'Remove from group', danger: true, run: () => removeMember(b.id) }]
                        : []),
                    ])}
                  >
                    <button
                      type="button"
                      className="gp-crew-main"
                      onClick={() => setInspectBotId(b.id)}
                      aria-label={`${b.name}, open settings`}
                    >
                      <Avatar id={avatarOf(b)} accessory={accessoryOf(b)} size={SIDE_FACE} />
                      <span className="frow-name">
                        <b>{b.name}</b>
                        <span>{b.job || agentLabel(b.agent || 'claude')}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="iconbtn gp-dm-btn"
                      aria-label={`Direct message ${b.name}`}
                      data-tip="Direct message"
                      onClick={() => (onClose(), onDirectMessage(b))}
                    >
                      <Icon name="chat" size={14} />
                    </button>
                    <button
                      type="button"
                      className="iconbtn gp-go-btn"
                      aria-label={`${b.name} settings`}
                      data-tip="Settings"
                      onClick={() => setInspectBotId(b.id)}
                    >
                      <Icon name="fwd" size={14} />
                    </button>
                  </div>
                ))}

                {addingCrew ? (
                  <div className="grow gp-add-box">
                    {available.length > 0 && (
                      <div className="gp-add-list">
                        {available.map((b) => (
                          <button
                            key={b.id}
                            type="button"
                            className="gp-add-pick"
                            onClick={() => (addExisting(b.id), setAddingCrew(false))}
                          >
                            <Avatar id={avatarOf(b)} accessory={accessoryOf(b)} size={24} />
                            <span className="frow-name"><b>{b.name}</b><span>{b.job || agentLabel(b.agent || 'claude')}</span></span>
                            <Icon name="plus" size={14} />
                          </button>
                        ))}
                      </div>
                    )}
                    {creatingNew || available.length === 0 ? (
                      <div className="ng-inline-new">
                        <div className="ng-inline-top">
                          <Avatar id={newAvatar} accessory={defaultAccessoryOf(newAvatar)} size={26} />
                          <input
                            autoFocus
                            placeholder="New crew member name"
                            aria-label="New crew member name"
                            value={newName}
                            onChange={(e) => setNewName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void createAndAdd();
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
                              void createAndAdd();
                            }
                          }}
                        />
                        <div className="ng-inline-foot">
                          <button type="button" className="btn small quiet" onClick={() => (setCreatingNew(false), setAddingCrew(false))}>Cancel</button>
                          <button type="button" className="btn small" disabled={!newName.trim() || creatingBusy} onClick={() => void createAndAdd()}>
                            {creatingBusy ? 'Adding…' : 'Create & add'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="row" style={{ justifyContent: 'space-between', paddingTop: 4 }}>
                        <button type="button" className="linkbtn" onClick={() => setCreatingNew(true)}>
                          <Icon name="plus" size={14} />
                          Create new crew member
                        </button>
                        <button type="button" className="btn small quiet" onClick={() => setAddingCrew(false)}>Done</button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="grow">
                    <button type="button" className="gp-add" onClick={() => setAddingCrew(true)} data-gp-add-crew>
                      <Icon name="plus" size={16} />
                      Add crew
                    </button>
                  </div>
                )}
              </div>
            </div>

            {apps.length > 0 && (
              <div className="gp-sec">
                <div className="gcap"><span>Apps ({apps.length})</span></div>
                <div className="group">
                  {apps.map(({ a, who }) => (
                    <button
                      key={a.m.id}
                      type="button"
                      className="grow gp-app-row"
                      onClick={() => openArtifact(a.m)}
                    >
                      <AppIcon title={a.m.text} icon={a.icon} size={24} />
                      <span className="frow-name"><b>{a.m.text}</b><span>{who}</span></span>
                      <Icon name="fwd" size={14} className="faint" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* The same quiet row as Delete crew member… in Details. */}
            <button type="button" className="ps-delete" onClick={onDeleteGroup} data-gp-delete>
              Delete group…
            </button>
          </div>
        ))}
      </div>
    </aside>
  );
}

/** Your posts, oldest first like a chat, newest at the bottom; each shows how its thread is doing. */
function Feed({ ctx, group, members, threads, open, onThread }: { ctx: Ctx; group: Group; members: Project[]; threads: Thread[]; open: string | null; onThread: (id: string) => void }) {
  const list = [...threads].sort((a, b) => a.createdAt - b.createdAt);
  const draftKey = 'group:' + group.id;
  const names = tagNames(members);
  // Kept at the newest post like the lead chat: when the group opens, when you post, and when the thread panel opening
  // makes the feed narrower (posts wrap taller, so the end moves down; the feed follows it instead of the top staying).
  // Your post on its way shows at once, until the thread it starts is in the state (pending-send.ts).
  const posting = usePendingSends(draftKey, ctx.snap).pending;
  const { box, away, jumpToBottom } = useStickToBottom(group.id, posting.length ? posting[posting.length - 1].id : list.length ? list[list.length - 1].id : '');
  useScrollbarWidth(box);
  // A long feed draws its newest posts, and earlier ones as you scroll up, like a long chat (views.tsx).
  const from = useShownFrom(group.id, list.map((th) => th.id), box);
  const { modelTags, takeTaps } = useModelTags(ctx, members, [], draftKey);
  return (
    <div className="chatbody">
      <div ref={box} className="scroll">
        <div className="chatcol g-feed">
          <StillFaces>
          {!list.length && (
            <div className="starters g-empty" data-starters>
              <div className="g-empty-faces"><Faces bots={members} size={40} /></div>
              <p className="muted">
                Post what you need. The right crew members answer in a thread, or all of them when it is for everyone. Type @ to ask someone directly.
              </p>
            </div>
          )}
          {list.slice(from).flatMap((th, j) => {
            const i = from + j;
            const stamp = dayBefore(list.map((x) => ({ at: x.createdAt })), i);
            return [stamp ? <div key={'at-' + th.id} className="stamp">{stamp}</div> : null, <Post key={th.id} ctx={ctx} th={th} names={names} open={open === th.id} onOpen={() => onThread(th.id)} />];
          })}
          {posting.map((p) => (
            <div key={p.id} className="g-post pending" data-msg={p.id}>
              <div className="g-post-body">
                {p.attachments?.length ? <SentFiles projectId={group.id} files={p.attachments} /> : null}
                {p.text ? <div className="bubble g-post-text"><Text text={p.text} breaks mentions={names} /></div> : null}
              </div>
            </div>
          ))}
          </StillFaces>
        </div>
      </div>
      <div className="dock">
        <JumpDown show={away} onClick={jumpToBottom} />
        <Composer
          placeholder={`Message ${group.name}. Type @ to mention crew.`}
          draftKey={draftKey}
          projectId={group.id}
          mentions={mentionables(ctx, members)}
          modelTags={modelTags}
          onSend={(text, attachments) => sendShown(ctx.snap, draftKey, text, attachments, () => ctx.run(() => api<Thread>('POST', `/api/groups/${group.id}/messages`, { text, attachments, models: takeTaps(text) })))}
        />
      </div>
    </div>
  );
}

/** One post: what you wrote, the thread's status, and a "5 replies" line that opens it. */
function Post({ ctx, th, names, open, onOpen }: { ctx: Ctx; th: Thread; names: string[]; open: boolean; onOpen: () => void }) {
  const status = threadStatus(th, ctx.snap.tasks);
  const msgs = threadMsgs(ctx.snap.messages, th.id);
  const first = msgs.find((m) => m.role === 'user');
  const replies = msgs.filter((m) => m.role === 'assistant').length;
  const tasks = threadTasks(th, ctx.snap.tasks);
  const fresh = threadUnread(th, msgs);
  const said = msgs.filter((m) => m.role === 'assistant');
  const lastReply = said[said.length - 1];
  const lastAt = lastReply?.at || 0;
  const asking = tasks.find((t) => t.status === 'needs');
  // No preview card (owner's pick, 2026-11-26): a filled status pill and the count pills, then the replies line.
  // The one line kept is a bot's question while it waits on you, since that's the only time a preview helps.
  const question = status === 'needs' ? replyText(asking?.question?.text || th.question?.text || '') : '';
  const counts = countsOf(tasks, tasks.flatMap((t) => taskMessages(ctx.snap.messages, t.id)), threadPrs(ctx, tasks));
  return (
    <div className={'g-post' + (open ? ' open' : '')} data-thread={th.title}>
      <div className="g-post-body">
        {first?.attachments?.length ? <SentFiles projectId={first.projectId} files={first.attachments} /> : null}
        <div className="bubble g-post-text" title={stampLabel(th.createdAt)}><Text text={first ? first.text : th.title} breaks mentions={names} /></div>
        <div className={'g-post-thread' + (open ? ' open' : '')}>
          <div className="g-post-stat" onClick={onOpen}>
            <span className="g-stat"><Chip status={status} compact /></span>
            {question && <span className="g-post-ask" title={question}>{question}</span>}
            <CountPills c={counts} working={status === 'working'} onOpen={onOpen} />
          </div>
          <RepliesLine replies={replies} lastAt={lastAt} fresh={fresh} open={open} onOpen={onOpen} />
        </div>
      </div>
    </div>
  );
}

/** The open thread: on the right beside the main chat (with a shared resize gutter), or promoted to the left when an artifact opens beside it. */
function ThreadPanel({ ctx, group, thread: th, members, computer, promoted, onComputer, onClose }: {
  ctx: Ctx;
  group: Group;
  thread: Thread;
  members: Project[];
  computer: string;
  promoted?: boolean;
  onComputer: (botId: string) => void;
  onClose: () => void;
}) {
  const status = threadStatus(th, ctx.snap.tasks);
  const cost = threadCost(th, ctx.snap.tasks);
  const [width, setWidth] = usePanelWidth();
  const panelRef = useRef<HTMLElement>(null);
  const tasks = threadTasks(th, ctx.snap.tasks);
  const bot = computer ? ctx.snap.projects.find((p) => p.id === computer) : undefined;
  useEscape(!!bot, () => {
    onComputer('');
    return true;
  });
  return (
    <>
      {!promoted && <SplitGutter panelRef={panelRef} width={width} onWidth={setWidth} />}
      <aside ref={panelRef} className={'g-panel' + (promoted ? ' g-promoted' : '')} style={promoted ? undefined : panelStyle(width)} aria-label={'Thread: ' + th.title}>
        <header className="g-phead" data-pane="" data-tauri-drag-region={drag('deep')}>
          {bot ? (
            <button className="iconbtn" aria-label="Back to the thread" data-tip="Back to the thread" onClick={() => onComputer('')}>
              <Icon name="back" size={16} />
            </button>
          ) : promoted ? (
            <button className="g-back" aria-label={`Back to ${group.name}`} data-tip={`Back to ${group.name}  ${keys('⌘[')}`} onClick={onClose}>
              <Icon name="back" size={16} />
              <span>{group.name}</span>
            </button>
          ) : null}
          <span className="g-ptitle">
            <b>{bot ? bot.name + "'s computer" : th.title}</b>
            <span className="g-pmeta">
              <StatusIcon of={th.id} status={status} />
              {STATUS_LABEL[status]}
              {th.steps > 0 && <span title="Crew steps before it asks you"> · {th.steps} of {th.stepLimit} steps</span>}
              {cost > 0 && <span title="What this thread cost so far"> · {costLabel(cost)}</span>}
            </span>
          </span>
          {status !== 'done' && (
            <button
              className="iconbtn"
              aria-label="More"
              aria-haspopup="menu"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                const items: MenuItem[] = [];
                if (status === 'working') items.push({ label: 'Stop this thread', run: () => void ctx.run(() => api('POST', `/api/threads/${th.id}/stop`)) });
                items.push({ label: 'Mark as resolved', run: () => void ctx.run(() => api('POST', `/api/threads/${th.id}/resolve`)) });
                openMenu(r.right - 220, r.bottom + 6, items, e.currentTarget);
              }}
            >
              <Icon name="more" size={16} />
            </button>
          )}
          {!promoted && (
            <button className="iconbtn" aria-label="Close thread" data-tip="Close  Esc" onClick={onClose}>
              <Icon name="close" size={16} />
            </button>
          )}
        </header>
        {bot ? (
          <PanelComputer ctx={ctx} bot={bot} tasks={tasks} others={tasks.map((t) => t.projectId).filter((id, i, a) => a.indexOf(id) === i)} onBot={onComputer} />
        ) : (
          <ThreadView ctx={ctx} group={group} thread={th} members={members} onComputer={onComputer} />
        )}
      </aside>
    </>
  );
}

/** One thread: your messages, the group's plan, the bots' replies with what they made, and what waits on you. */
function ThreadView({ ctx, group, thread: th, members, onComputer }: { ctx: Ctx; group: Group; thread: Thread; members: Project[]; onComputer: (botId: string) => void }) {
  const tasks = threadTasks(th, ctx.snap.tasks);
  const threadSending = usePendingAnswer(th.question ? threadQuestionKey(th.id, th.question.text) : undefined);
  const lay = useMemo(() => threadLayout(th, ctx.snap.messages, ctx.snap.tasks), [th, ctx.snap.messages, ctx.snap.tasks]);
  const next = threadNext(th, ctx.snap.messages, ctx.snap.tasks);
  const prs = threadPrs(ctx, tasks);
  const names = tagNames(members);
  const asking = tasks.filter((t) => t.status === 'needs' && t.question && t.question.kind !== 'form');
  // Working, or the turn is over and the app is still at work for it (saving, checking its pull request).
  const working = tasks.filter((t) => t.status === 'working' || t.appStep);
  const status = threadStatus(th, ctx.snap.tasks);
  const msgs = withPending(lay.items, usePendingSends('thread:' + th.id, ctx.snap).pending, group.id, { groupId: group.id, threadId: th.id });
  // What the group is writing in this thread, word by word (M06), until the thread shows the message it became.
  const writing = useLiveBubble('thread:' + th.id, msgs);
  // What is made while you look comes in from behind frost; the rest is there already.
  const opened = useRef({ id: th.id, at: Date.now() });
  if (opened.current.id !== th.id) opened.current = { id: th.id, at: Date.now() };
  // Held at the latest reply while you're there (new replies, the panel resizing), your place kept when you read up.
  const { box, away, jumpToBottom } = useStickToBottom(th.id, lastSentId(msgs));
  // A long thread draws its newest messages, and earlier ones as you scroll up, like a long chat (views.tsx).
  const shownFrom = useShownFrom(th.id, msgs.map((m) => m.id), box);
  useScrollbarWidth(box);
  const bot = (id?: string) => (id ? ctx.snap.projects.find((p) => p.id === id) : undefined);
  const send = (text: string, attachments?: Attachment[], models?: Record<string, ModelPick>) => ctx.run(() => api('POST', `/api/threads/${th.id}/messages`, { text, attachments, models }));
  const lastMine = lastOfYours(threadMsgs(ctx.snap.messages, th.id));
  // Something offered in the thread, tapped: it goes to the crew member that offered it, tagged.
  const offer = (key: string, b?: Project) => (label: string): Tap => {
    const text = b ? stepMessage(b.name, label) : label;
    return { chat: 'thread:' + th.id, key, label, text, run: () => api('POST', `/api/threads/${th.id}/messages`, { text, idempotencyKey: key }) };
  };
  const { modelTags, takeTaps } = useModelTags(ctx, members, tasks, 'thread:' + th.id);
  // The last thing each bot said in the thread, which its pull requests go under.
  const lastOf = new Map<string, string>();
  for (const m of msgs) if (m.role === 'assistant' && m.botId) lastOf.set(m.botId, m.id);
  const madeBy = (list: Message[] | undefined) =>
    list?.map((x) =>
      x.role === 'artifact' ? <ArtifactCard key={x.id} m={x} version={lay.version.get(x.id)} updated={lay.older.has(x.id)} fresh={x.at > opened.current.at} />
      : x.role === 'image' ? <MadeImage key={x.id} m={x} run={ctx.run} />
      : x.role === 'form' && x.form ? <FormCard key={x.id} ctx={ctx} m={x} closed={ctx.snap.tasks.find((t) => t.id === x.taskId)?.status === 'done'} />
      : null,
    );
  const filled = filledNext(next, msgs);
  const nextFor = (n: (typeof next)[number]) => {
    const b = bot(n.task.projectId);
    return <NextCard key={'next-' + n.task.id} steps={n.task.nextSteps!} quiet={n.task.id !== filled} tap={(label) => ({ ...offer(tapKey.step(n.task.id, lastMine, label), b)(label), stale: () => staleStep(n.task.id, label) })} />;
  };
  const prRows = (botId: string, replyId = '') => {
    const mine = replyPrs(prs.filter((r) => tasks.some((t) => t.projectId === botId && prOfTask(r, t.id))), msgs, replyId);
    if (!mine.length) return null;
    return (
      <div className="g-prs">
        {mine.map((r) => (
          <button key={r.id} className="g-pr" title={r.title || r.url} onClick={() => openPrWorkspace('thread-prs:' + th.id, r.id)}>
            <Icon name={r.state === 'merged' ? 'merged' : 'pr'} size={15} />
            <b>{prLabel(r)}</b>
            <span className="g-pr-t">{r.title}</span>
            <span className="g-pr-st"><PrDot pr={r} /><PrWords pr={r} /></span>
          </button>
        ))}
      </div>
    );
  };
  const item = (m: Message, showHead: boolean) => {
    if (m.role === 'user') {
      return (
        <UserMessage
          key={m.id}
          m={m}
          className={isPendingId(m.id) ? ' pending' : ''}
          mentions={names}
          names={(id) => bot(id)?.name || 'Crew'}
          onLink={(u, w) => ctx.openLink(members[0]?.id || '', u, w)}
        />
      );
    }
    if (m.role === 'system') return m.switched ? <SwitchLine key={m.id} ctx={ctx} m={m} /> : <p key={m.id} className="sys sys-mid">{m.text}</p>;
    if (m.role === 'card' && !m.cardTaskId) return <PlanCard key={m.id} ctx={ctx} group={group} th={th} />;
    if (m.role !== 'assistant') return null;
    const b = bot(m.botId);
    const n = next.find((x) => x.replyId === m.id);
    // A bot's [!CHOOSE] card stays open until you answer or that same bot sends a newer card; other bots talking in the
    // thread don't close it. A pick goes to that bot, like a Next step.
    let choice = chooseQuestion(m.text) !== null ? choiceState(msgs.filter((x) => x.role === 'user' || x.botId === m.botId), m.id) : undefined;
    if (choice?.kind === 'answered' && b && choice.answer.startsWith('@' + b.name + ' ')) choice = { kind: 'answered', answer: choice.answer.slice(b.name.length + 2) };
    const choose = offer(tapKey.pick(m.id), b);
    return (
      <div key={m.id} className={'g-msg' + (showHead ? '' : ' grouped')} data-msg={m.id}>
        <span className="g-who">{showHead ? (b ? <Avatar id={avatarOf(b)} accessory={accessoryOf(b)} size={28} /> : <GroupFace ctx={ctx} group={group} size={28} />) : null}</span>
        <div className="g-body">
          {showHead && (
            <div className="g-name">
              {b ? b.name : group.name}
              {b && m.by && <ReplyModel ctx={ctx} m={m} bot={b} task={tasks.filter((t) => t.projectId === b.id).pop()} latest={lastOf.get(b.id) === m.id} chat={msgs} />}
            </div>
          )}
          <div className="reply g-reply">
            <Text text={m.text} reply mentions={names} choice={choice} onChoose={choose} onLink={(u, w) => ctx.openLink(b?.id || members[0]?.id || '', u, w)} onFile={(href, action) => ctx.openFile({ projectId: b?.id || members[0]?.id, taskId: b ? tasks.filter((t) => t.projectId === b.id).pop()?.id : undefined, groupId: group.id, href, action })} actions={{ react: { id: m.id, yours: m.yours }, at: m.at }} />
          </div>
          {madeBy(lay.under.get(m.id))}
          {b && lastOf.get(b.id) === m.id && prRows(b.id, m.id)}
          {n && nextFor(n)}
        </div>
      </div>
    );
  };
  let prevBot: { who: string; at: number } | null = null;
  return (
    <div className="chatbody g-thread-body">
      <div ref={box} className="scroll">
        <div className="chatcol g-threadcol">
          <StillFaces>
          {msgs.slice(shownFrom).flatMap((m, j) => {
            const i = shownFrom + j;
            const stamp = dayBefore(msgs, i);
            if (stamp) prevBot = null;
            let showHead = true;
            if (m.role === 'assistant') {
              const who = m.botId || '__group__';
              showHead = needsHead(prevBot, who, m.at);
              const hasTail = !!(lay.under.get(m.id)?.length || (m.botId && lastOf.get(m.botId) === m.id && prRows(m.botId, m.id)) || next.some((x) => x.replyId === m.id));
              prevBot = hasTail ? null : { who, at: showHead ? m.at : prevBot?.at ?? m.at };
            } else {
              prevBot = null;
            }
            return [stamp ? <div key={'at-' + m.id} className="stamp">{stamp}</div> : null, item(m, showHead)];
          })}
          {lay.tail.map(({ botId, msgs: made }) => {
            const b = bot(botId);
            return (
              <div key={'made-' + botId} className="g-msg">
                <span className="g-who">{b && <Avatar id={avatarOf(b)} accessory={accessoryOf(b)} size={28} />}</span>
                <div className="g-body">
                  <div className="g-name">{b?.name || 'A crew member'}</div>
                  {madeBy(made)}
                  {!lastOf.has(botId) && prRows(botId)}
                </div>
              </div>
            );
          })}
          {next.filter((n) => !n.replyId).map(nextFor)}
          {asking.map((t) => (
            <AskCard key={t.id} ctx={ctx} task={t} onComputer={() => onComputer(t.projectId)} />
          ))}
          {th.question && (
            <div className="g-msg">
              <span className="g-who"><GroupFace ctx={ctx} group={group} size={28} /></span>
              <div className="g-body">
                <div className="g-name">{group.name}</div>
                <div className="g-needs" role="group" aria-label="The group asks">
                  <b>{th.question.text}</b>
                  <span className="answers">
                    {th.question.options.map((o, i) => (
                      <button
                        key={o}
                        className={'btn' + (i ? ' quiet' : '')}
                        disabled={threadSending !== undefined}
                        aria-busy={threadSending === o || undefined}
                        data-sending={threadSending === o || undefined}
                        onClick={() => void sendAnswer(threadQuestionKey(th.id, th.question!.text), o, () => api('POST', `/api/threads/${th.id}/answer`, { answer: o }), (e) => ctx.run(() => Promise.reject(e)))}
                      >
                        {o}
                      </button>
                    ))}
                  </span>
                </div>
              </div>
            </div>
          )}
          {writing.on && (
            <div className="g-msg">
              <span className="g-who"><GroupFace ctx={ctx} group={group} size={28} /></span>
              <div className="g-body">
                <div className="g-name">{group.name}</div>
                <LiveReply chatKey={'thread:' + th.id} mentions={names} className=" g-reply" />
              </div>
            </div>
          )}
          {th.coordBusy && !writing.on && (
            <div className="g-msg g-live" role="status">
              <span className="g-who"><GroupFace ctx={ctx} group={group} size={28} /></span>
              <div className="g-body"><WorkPill words="Picking who answers" cat={APP_AVATAR} /></div>
            </div>
          )}
          {working.map((t) => {
            const b = bot(t.projectId);
            const plan = livePlan(ctx.snap.messages, t.id);
            const lastStep = t.steps[t.steps.length - 1];
            const doing = plan.phase || shimmerTitle(lastStep || replyText(t.line || 'Working'));
            return (
              <div key={'w-' + t.id} className="g-msg g-live" role="status">
                <span className="g-who">{b && <Avatar id={avatarOf(b)} accessory={accessoryOf(b)} size={28} />}</span>
                <div className="g-body">
                  {t.appStep ? <AppStepLine who={b?.name || 'A crew member'} step={t.appStep} /> : <WorkPill words={(b?.name ? `${b.name} · ` : '') + doing} cat={b ? avatarOf(b) : APP_AVATAR} job={jobOf(doing, lastStep)} />}
                  {b?.computer && usingComputer(t) && <ComputerCard bot={b} onOpen={() => onComputer(b.id)} />}
                </div>
              </div>
            );
          })}
          </StillFaces>
        </div>
      </div>
      <div className="dock">
        <JumpDown show={away} onClick={jumpToBottom} />
        <ThreadPills ctx={ctx} group={group} members={members} th={th} tasks={tasks} prs={prs} onComputer={onComputer} />
        <RunningStrip jobs={(ctx.snap.jobs || []).filter((j) => j.status === 'running' && tasks.some((t) => t.id === j.taskId)).map((j) => ({ ...j, who: bot(j.projectId)?.name }))} onStop={(id) => void ctx.run(() => api('POST', `/api/jobs/${id}/stop`))} />
        <Composer
          placeholder="Reply in this thread. Type @ to mention crew."
          draftKey={'thread:' + th.id}
          projectId={group.id}
          mentions={mentionables(ctx, members, tasks)}
          modelTags={modelTags}
          busy={status === 'working'}
          onStop={() => void ctx.run(() => api('POST', `/api/threads/${th.id}/stop`))}
          onSend={(text, attachments) => sendShown(ctx.snap, 'thread:' + th.id, text, attachments, () => send(text, attachments, takeTaps(text)))}
        />
      </div>
      {/* Pins and notes on an artifact go back to the bot that made it, in this thread. */}
      {tasks.map((t) => {
        const b = bot(t.projectId);
        return (
          <ArtifactWindow
            key={t.id}
            chat={'task:' + t.id}
            msgs={taskMessages(ctx.snap.messages, t.id).filter((m) => m.role === 'artifact' || m.role === 'assistant')}
            snap={ctx.snap}
            onSend={(text) => send(b ? stepMessage(b.name, text) : text)}
            onLink={(u, w) => ctx.openLink(t.projectId, u, w)}
          />
        );
      })}
      {/* The thread's PRs pill: this thread's own; + in the viewer adds the group's others. */}
      <PrWorkspaceHost
        ctx={ctx}
        chat={'thread-prs:' + th.id}
        prs={prs}
        allPrs={groupOpenPrs(ctx.snap, group.members)}
        group="this group"
        tasks={tasks}
        ask={(taskId, prId, what, text) => ({ ...offer(tapKey.pr(prId, what, lastMine), bot(ctx.snap.tasks.find((t) => t.id === taskId)?.projectId))(text), label: what })}
      />
      {/* Apps opened from the thread's Apps pill: notes go to the bot that made the App, in this thread. */}
      {members.map((b) => (
        <ArtifactWindow
          key={'apps-' + b.id}
          chat={appChat(th.id, b.id)}
          msgs={[]}
          snap={ctx.snap}
          onSend={(text) => send(stepMessage(b.name, text))}
          onLink={(u, w) => ctx.openLink(b.id, u, w)}
        />
      ))}
    </div>
  );
}

/** Where an App opened from a thread's Apps pill shows: one window per crew member, so notes reach its maker. */
const appChat = (threadId: string, botId: string) => `thread-app:${threadId}:${botId}`;

/** Over the thread's message box: its artifacts, pull requests, the computer and every bot's progress. */
function ThreadPills({ ctx, group, members, th, tasks, prs, onComputer }: { ctx: Ctx; group: Group; members: Project[]; th: Thread; tasks: Task[]; prs: PullRequest[]; onComputer: (botId: string) => void }) {
  const [open, setOpen] = useState<'' | 'artifacts' | 'progress' | 'apps'>('');
  const ref = useOutside(!!open, () => setOpen(''));
  const arts = tasks.flatMap((t) => taskMessages(ctx.snap.messages, t.id)).filter((m) => m.role === 'artifact').sort((a, b) => a.at - b.at);
  const hasApps = appMessages(ctx.snap.messages).some((m) => !m.groupId && (m.artifact!.groupId === group.id || (!m.artifact!.groupId && group.members.includes(m.projectId))));
  const withList = tasks.filter((t) => t.checklist?.length);
  const live = liveComputer(ctx, tasks);
  const withComputer = tasks.map((t) => ctx.snap.projects.find((p) => p.id === t.projectId)).find((p) => p?.computer);
  const computerBot = live || withComputer;
  const changed = hasChanges(tasks);
  const toggle = (k: typeof open) => setOpen(open === k ? '' : k);
  if (!arts.length && !prs.length && !changed && !withList.length && !computerBot && !hasApps) return null;
  return (
    <div className="pills" ref={ref} key={th.id}>
      <GroupAppsPill
        messages={ctx.snap.messages}
        groupId={group.id}
        members={members}
        chatOf={(m) => appChat(th.id, m.projectId)}
        open={open === 'apps'}
        onToggle={() => toggle('apps')}
        onClose={() => setOpen('')}
      />
      <ArtifactsPill msgs={arts} open={open === 'artifacts'} onToggle={() => toggle('artifacts')} onClose={() => setOpen('')} />
      <PrsListPill prs={prs} chat={'thread-prs:' + th.id} changes={changed} />
      {computerBot && (
        <button className="pill pill-ic" data-computer-pill onClick={() => onComputer(computerBot.id)} aria-label={live ? 'Computer, in use now' : 'Computer'} data-tip={live ? 'Computer · in use now' : 'Computer'}>
          {live && <span className="g-livedot" aria-hidden="true" />}
          <Icon name="monitor" size={14} />
          <span className="pill-word">Computer</span>
        </button>
      )}
      {withList.length > 0 && <ProgressPill ctx={ctx} tasks={withList} open={open === 'progress'} onToggle={() => toggle('progress')} />}
    </div>
  );
}

/** "Progress 3 of 5": every bot's Fixed and left list in one place. */
function ProgressPill({ ctx, tasks, open, onToggle }: { ctx: Ctx; tasks: Task[]; open: boolean; onToggle: () => void }) {
  const [shown, closing] = usePresence(open, 100);
  const all = tasks.flatMap((t) => t.checklist || []);
  return (
    <>
      <button className="pill" aria-haspopup="dialog" aria-expanded={open} onClick={onToggle} aria-label={`Progress, ${all.filter((x) => x.done).length} of ${all.length} done`} data-tip="Progress">
        <ProgressRing done={all.filter((x) => x.done).length} total={all.length} size={14} />
        <b><Num v={`${all.filter((x) => x.done).length}/${all.length}`} /></b>
        <span className="pill-word">steps</span>
      </button>
      {shown && (
        <Glide items=".g-progress-bot" data-pop="" className={'pop' + (closing ? ' closing' : '')} role="group" aria-label="Progress">
          <div className="prlist-head"><span>Progress</span></div>
          {tasks.map((t) => {
            const b = ctx.snap.projects.find((p) => p.id === t.projectId);
            return (
              <div key={t.id} className="g-progress-bot">
                <div className="g-progress-name">{b && <Avatar id={avatarOf(b)} accessory={accessoryOf(b)} size={18} />}<b>{b?.name || 'A crew member'}</b><span className="faint">{checklistCount(t)}</span></div>
                <ChecklistCard task={t} />
              </div>
            );
          })}
        </Glide>
      )}
    </>
  );
}

/** A bot's question in the thread, under its face, answered right here. */
function AskCard({ ctx, task, onComputer }: { ctx: Ctx; task: Task; onComputer?: () => void }) {
  const b = ctx.snap.projects.find((p) => p.id === task.projectId);
  return (
    <div className="g-msg" data-ask={task.id}>
      <span className="g-who">{b && <Avatar id={avatarOf(b)} accessory={accessoryOf(b)} size={28} />}</span>
      <div className="g-body">
        <div className="g-name">{b?.name || 'A crew member'} <span className="faint">asks you</span></div>
        <div className="g-needs">
          <QuestionBody ctx={ctx} task={task} onComputer={onComputer} />
        </div>
      </div>
    </div>
  );
}

/** The group's plan: one line per step with its owner's face and how far it got. */
function PlanCard({ ctx, group, th }: { ctx: Ctx; group: Group; th: Thread }) {
  const plan = th.plan || [];
  return (
    <div className="g-msg">
      <span className="g-who"><GroupFace ctx={ctx} group={group} size={28} /></span>
      <div className="g-body">
        <div className="g-name">{group.name}</div>
        <div className="card g-plan">
          <div className="g-plan-head"><b>Plan</b><span className="faint"> · one owner per step</span></div>
          {plan.map((i) => {
            const b = ctx.snap.projects.find((p) => p.id === i.botId);
            const t = i.taskId ? ctx.snap.tasks.find((x) => x.id === i.taskId) : undefined;
            const st = t ? t.status : i.state === 'done' ? 'done' : undefined;
            const waits = i.state === 'todo' && i.after?.length ? 'after ' + i.after.map((id) => ctx.snap.projects.find((p) => p.id === plan.find((x) => x.id === id)?.botId)?.name || 'another step').join(', ') : '';
            return (
              <div key={i.id} className="g-plan-item">
                {b && <Avatar id={avatarOf(b)} accessory={accessoryOf(b)} size={24} />}
                <span className="g-plan-t">
                  {i.text}
                  <small>{b?.name || 'A crew member'}{waits ? ' · ' + waits : t?.status === 'needs' ? ' · waiting on you' : t?.status === 'working' && t.line ? ' · ' + replyText(t.line) : ''}</small>
                </span>
                {st ? <StatusIcon status={st} /> : <span className="g-todo" aria-label="Not started" />}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
