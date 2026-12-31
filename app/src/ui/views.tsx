import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { appMessages, perList } from './per-list';
import type { AgentId, AgentsView, AgentView, BackgroundJob, Effort, Message, Project, RunHealth, Task } from '../shared/types';
import { serversNamed } from '../shared/app-accounts';
import { AGENTS, AGENT_IDS, ALL_EFFORTS, DEFAULT_COMMANDS, STATUS_LABEL, agentLabel, defaultModel, menuModels, modelName, pickEffort } from '../shared/types';
import { AppAvatar, Avatar, ProjectAvatar, StillFaces } from './avatar';
import { accountLine, needsNewKey } from '../shared/ai-account';
import { leadMessages, taskMessages } from './msg-index';
import { isPendingId, sendShown, usePendingSends, withPending } from './pending-send';
import { useLift } from './lift';
import { WorkMark } from './work-mark';
import { GrownReply, WorkPill, useGrow } from './working';
import { accessoryOf, avatarOf } from '../shared/avatars';
import type { Ctx } from './App';
import { UpdateStrip } from './update-card';
import { LimitStrip, ModelUsageRing, PickerUsageCard, chipUsageInfo, menuUsage, usageTone, useNow } from './usage';
import { api } from './api';
import { AppStepLine, Badge, Composer, type NextControls, Icon, MessageActions, type ThreadAction, QueueTray, JobMark, Text, effortLabel, dayBefore, useOutside } from './ui';
import { AgentMark, connectAgent, defaultEntry, modelsOf, refreshModels, signInAgain, signInWord, useAgents } from './agents';
import { switchTo } from './palette';
import { confirmFirst, copyToast, onMenu, openMenu, toast, type MenuItem } from './menu';
import { MOVE_MS, MOVE_S, left, reduced, usePresence } from './motion';
import { Num } from './num';
import { RunBlock, Under, runShowsAtEnd, runsUnder } from './runs';
import { AppLine, RunningStrip, ScheduledLine, WaitLine } from './app-sent';
import { jobLayout, steers, yoursToSee } from '../shared/app-sent';
import { leadUnread } from '../shared/unread';
import { MadeImage, SentFiles } from './attach';
import { TaskReport, reviewsInThread } from './task-report';
import { FormCard } from './forms';
import { AppsPill, ArtifactCard, ArtifactsPill, MakingCard } from './artifact';
import { useMaking } from './making';
import { botApps } from '../shared/apps';
import { RoutineChatCard } from './routines';
import { ArtifactWindow, closeArtifactFor, closeOnLeave } from './artifact-window';
import { hasChanges, prLabel, projectDirectPrs, projectOpenPrs, taskPrs } from './task-prs';
import { PrWorkspaceHost, openPrWorkspace, usePrWorkspaceOpen } from './pr-workspace';
import { prStatus } from '../shared/pr-status';
import { NotesTray, mergeable } from './job';
import { ChecklistCard, IdeaRow, NextCard } from './task-cards';
import { TapButton, TapLand, TapStatus, type Tap } from './tap';
import { lastOfYours, mergeTap, prTap, staleStep } from './offers';
import { nextCardPlace, stepAction, takesSteps, tapKey } from '../shared/next-steps';
import { LIVE_AGENTS } from '../shared/live';
import { pausedUntil, shimmerTitle, taskMeta } from '../shared/task-meta';
import { TaskSteps } from './workflows';
import { choiceState } from './reply-format';
import { sameDay as onSameDay, timeOf, weekdayOf } from '../shared/format';
import { replyText, chooseQuestion } from '../shared/reply-text';
import { waitAlts, waitCopy } from '../shared/handoff-wait';
import { artifactLayout } from '../shared/chat-artifacts';
import { progressLayout } from '../shared/progress';
import { ComputerCard, PanelComputer, useComputerExpiry } from './threads';
import { computerKey, startComputerHandoff, useComputers } from './computers';
import { askedBy, botThreads, placeOf, sentKey } from '../shared/bot-threads';
import { chatShape, crewChat, hushed, isRunCard, plainExtras, plainSaid, plainSteps, tasksNamed, withExtras } from '../shared/crew-chat';
import { LooseWork, NewsReply, PlainRows, RunDigest, RunMessage, TaskBranch, WorkLine } from './crew-chat';
import { usingComputer } from '../shared/groups';
import { useEscape } from './escape';
import { sendAnswer, usePendingAnswer } from './pending-answer';
import { CrewTalkCard, crewMentionables } from './crew-talk';
import { countDraw } from './scoped-ctx';
import type { Named } from './task-names';
import { placeOfChat, rowOf, takePlace, watchPlace } from './chat-place';
import { dropLive, splitMarkdownBlocks, tidyPartial, useLive, useLiveMeta, useLiveNote, useThrottled, type LiveMeta } from './live-text';
import { showOutside } from '../shared/outside';
import { LaterLine, Reactions } from './reaction';
import { keys, SHOW_IN_FINDER, MAC, TERMINAL, shortHome, homeExample, drag, isMac } from './platform';

/** What puts your emoji on a saved reply. */
const reactOf = (m: Message) => ({ id: m.id, yours: m.yours });

/** Inspect, for a reply that ended a recorded turn, in builds with developer mode. */
function inspectOf(ctx: Ctx, m: Message): (() => void) | undefined {
  const rec = m.rec;
  return ctx.acc.devTools && rec ? () => ctx.openInspector(m.projectId, rec) : undefined;
}

// ---------- lead chat ----------

/** A plain crew chat's messages: its own chat, with what its work made (pages, images, forms) put in by time. */
function plainChat(snap: Ctx['snap'], projectId: string, own: Message[]): Message[] {
  const extras = perList(snap.messages, 'plain-extras:' + projectId, () => plainExtras(snap.tasks.filter((t) => t.projectId === projectId), (id) => taskMessages(snap.messages, id)));
  if (!extras.length) return own;
  // The same list back while nothing in it changed, so the chat's own lists (its tail, what it hides) stay put.
  const key = extras.map((m) => m.id).join(' ');
  const was = plainKept.get(own);
  if (was && was.key === key && was.extras.every((m, i) => m === extras[i])) return was.out;
  const out = withExtras(own, extras);
  plainKept.set(own, { key, extras, out });
  return out;
}
const plainKept = new WeakMap<Message[], { key: string; extras: Message[]; out: Message[] }>();
/** The tasks whose artifacts show in a plain chat, each once. */
const madeBy = (chat: Message[]): string[] => perList(chat, 'made-by', () => [...new Set(chat.filter((m) => m.role === 'artifact' && m.taskId).map((m) => m.taskId!))]);

// Memoised, with the window's stable Ctx: opening the side panel or a dialog doesn't render every message again.
/** Leaf wrapper so streaming live-note tokens (first 160 chars) re-render only the active RunBlock, never the whole Chat/TaskPane. */
function LiveRunBlock({ chatKey, fallback, fixed, ...props }: { chatKey: string; fallback?: string; fixed?: string } & Omit<Parameters<typeof RunBlock>[0], 'liveNote'>) {
  const note = useLiveNote(chatKey);
  const liveNote = fixed !== undefined ? fixed : note ? noteLine(note) : fallback;
  return <RunBlock {...props} liveNote={liveNote} />;
}

/** Leaf wrapper so streaming live-note tokens re-render only the Activity row, never the whole Chat/TaskPane. */
function LiveActivity({
  chatKey,
  liveOn,
  prefixLabel,
  fallbackNote,
  fallbackLabel,
  ...props
}: {
  chatKey: string;
  liveOn: boolean;
  prefixLabel?: string;
  fallbackNote?: string;
  fallbackLabel: string;
} & Omit<Parameters<typeof Activity>[0], 'label' | 'note' | 'growing'>) {
  const note = useLiveNote(chatKey);
  const label = prefixLabel ?? (note ? noteLine(note) : fallbackNote ?? fallbackLabel);
  return <Activity {...props} label={label} note={(!!fallbackNote || !!note) && !liveOn} growing={!!note && !liveOn} />;
}

/** The tasks a reply names in full, kept per message, so the same list comes back until a task is added or renamed. */
const namedBy = new WeakMap<Message, { titles: string; named: Named[] | undefined }>();
let titlesOf: { of: Task[]; titles: string } = { of: [], titles: '' };
function namedIn(m: Message, tasks: Task[]): Named[] | undefined {
  if (titlesOf.of !== tasks) titlesOf = { of: tasks, titles: tasks.map((t) => t.id + t.title).join('\n') };
  const was = namedBy.get(m);
  if (was?.titles === titlesOf.titles) return was.named;
  const found = tasksNamed(m.text, tasks);
  const named = !found.length ? undefined : JSON.stringify(found) === JSON.stringify(was?.named) ? was!.named : found;
  namedBy.set(m, { titles: titlesOf.titles, named });
  return named;
}

export const Chat = memo(function Chat({ ctx, project, newSince }: { ctx: Ctx; project: Project; newSince?: number }) {
  countDraw('chat:' + project.id);
  // Your messages on their way show at the end at once (pending-send.ts).
  const chatKey = 'lead:' + project.id;
  const sending = usePendingSends(chatKey, ctx.snap);
  // A turn that only started tasks keeps its reply (the crew answering you, with the work's rows in it), but not its
  // "Worked for …" row or notes (Message.quiet, shared/crew-chat.ts).
  // One crew, two chat shapes (shared/crew-chat.ts): with no repo the chat is plain. Its work is a quiet line in the
  // reply, what the work says and makes shows right here, and there is no task to open.
  const plain = chatShape(project) === 'plain';
  const agent = project.agent || 'claude';
  const takesNow = LIVE_AGENTS.has(agent);
  // A plain chat has no task to open, so what its work runs shows here too.
  const running = (ctx.snap.jobs || []).filter((j) => j.projectId === project.id && j.status === 'running' && (!j.taskId || (plain && !ctx.snap.tasks.find((t) => t.id === j.taskId)?.threadId)));
  const own = leadMessages(ctx.snap.messages, project.id);
  const lead = plain ? plainChat(ctx.snap, project.id, own) : own;
  const loud = perList(lead, 'loud', () => (lead.some(hushed) ? lead.filter((m) => !hushed(m)) : lead));
  // A long chat works on its newest part only, and on more as you scroll up (useTail).
  const tail = useTail(chatKey, loud, newSince);
  const all = withPending(tail.msgs, sending.pending, project.id);
  // Progress notes never enter the list: they fold into their turn's run, and the running turn's newest is the live line.
  const prog = progressLayout(all, !!project.leadBusy);
  const msgs = prog.hidden.size ? all.filter((m) => !prog.hidden.has(m.id)) : all;
  // The reply being written (M06), until the chat draws the message it became.
  const live = useLiveBubble(chatKey, msgs);
  // The page being made, until its finished card can take its place.
  const making = useMaking(chatKey, msgs);
  // The "N new" line sits above the first reply you hadn't seen when you opened the chat.
  // Once you write back, you have read them, so the line goes.
  const firstNewAt = newSince === undefined ? -1 : msgs.findIndex((m) => m.role === 'assistant' && !m.progress && m.at > newSince);
  const firstNew = firstNewAt < 0 || msgs.slice(firstNewAt).some((m) => m.role === 'user') ? '' : msgs[firstNewAt].id;
  // The line goes above that reply's steps too, which come just before it.
  let lineAt = firstNewAt;
  while (firstNew && lineAt > 0 && msgs[lineAt - 1].role === 'run') lineAt--;
  const lineBefore = firstNew ? msgs[lineAt].id : '';
  const newCount = firstNew ? leadUnread({ ...project, seenAt: newSince }, msgs) : 0;
  const { box, away, jumpToBottom } = useStickToBottom(project.id, lastSentId(msgs), firstNew, !!project.leadBusy);
  useScrollbarWidth(box);
  // Messages already there when the chat opens don't animate; new ones settle in.
  const seen = useRef<{ pid: string; ids: Set<string> } | null>(null);
  if (!seen.current || seen.current.pid !== project.id) seen.current = { pid: project.id, ids: new Set(msgs.map((m) => m.id)) };
  // The saved copy of a message you just sent takes the sending one's place without settling in again.
  if (sending.landed) for (const m of msgs) if (m.role === 'user' && !isPendingId(m.id)) seen.current.ids.add(m.id);
  // A reply that was written live takes its bubble's place without settling in again.
  if (live.replacedBy && !live.note) seen.current.ids.add(live.replacedBy);
  const fresh = (id: string) => (seen.current!.ids.has(id) ? '' : ' fresh');
  const lastReply = lastReplyId(msgs);
  // Continue shows on a cut-off note only while nothing was said after it.
  const resumeId = msgs.length && msgs[msgs.length - 1].resume ? msgs[msgs.length - 1].id : '';
  // Artifacts show at the end of the turn that made them; the stored order stays as it happened.
  const artMsgs = withEarlier(tail.before, msgs);
  const arts = layoutAfter(tail.before, artMsgs);
  // A long chat draws its newest part, and earlier items as you scroll up.
  const from = useShownFrom(project.id, arts.order.map((m) => m.id), box, lineBefore, tail);
  // Like a group: work the bot started hangs under the message of yours that asked for it, as a thread.
  const mineTasks = ctx.snap.tasks.filter((t) => t.projectId === project.id);
  const threads = botThreads(msgs, mineTasks);
  // A project's chat is only talk; a plain crew's work is quiet lines in its reply (crew-chat.ts).
  const crew = crewChat(msgs, mineTasks, threads, plain ? 'plain' : 'work');
  const sentOf = (userId: string) => (t: Task) => threads.sent.get(sentKey(userId, t.id));
  // What your last message started. While the crew still answers it stands at the end, right under the reply being
  // written, which is where it stays once the reply lands.
  const lastYours = plain ? undefined : [...msgs].reverse().find((m) => m.role === 'user')?.id;
  const lastWork = (lastYours && threads.under.get(lastYours)) || [];
  const trailing = lastYours && project.leadBusy ? crew.loose.get(lastYours) : undefined;
  const namesIn = (m: Message) => (plain ? undefined : namedIn(m, mineTasks));
  // The last reply of each turn says how long it took, under it while you point at it.
  const ranFor = runsUnder(msgs);
  const saysTook = new Set([...ranFor.values()].map((m) => m.id));
  const newsLatest = new Map<string, string>();
  for (const m of msgs) if ((m.news?.kind === 'done' || m.news?.kind === 'said') && m.fromTask) newsLatest.set(m.fromTask.id, m.id);
  const startThread = (id: string) => void ctx.run(async () => ctx.openTask((await api<Task>('POST', `/api/messages/${id}/thread`)).id));
  const threadAction = (m: Message) => {
    // A plain chat has no threads to move a talk into.
    if (plain) return undefined;
    const from = askedBy(msgs, m.id);
    if (!from || threads.under.has(from.id)) return undefined;
    return { label: m.role === 'user' ? 'Reply in thread' : 'Move to a thread', run: () => startThread(m.id) };
  };
  const lastSaidAt = [...own].reverse().find((m) => m.role === 'user')?.at ?? 0;
  // Your @tags of the other bots show orange, as in a group.
  const crewNames = ctx.snap.projects.filter((p) => p.id !== project.id).map((p) => p.name);
  // Offers waiting in the queue above the box: they stand there, so not under the reply too, until you take one out.
  const queuedKeys = (ctx.snap.queued || []).flatMap((q) => (q.projectId === project.id && !q.taskId && q.idempotencyKey ? [q.idempotencyKey] : []));
  const offer = (key: string, words?: string) => (label: string): Tap => ({ chat: chatKey, key, label, text: words || label, run: () => api('POST', `/api/projects/${project.id}/messages`, { text: words || label, idempotencyKey: key }) });
  const msgItem = (m: Message) => {
    if (m.role === 'user') {
      const loose = trailing && m.id === lastYours ? undefined : crew.loose.get(m.id);
      const you = <UserMessage key={m.id} m={m} agent={agent} className={fresh(m.id) + (isPendingId(m.id) ? ' pending' : '')} onLink={(u, w) => ctx.openLink(m.projectId, u, w)} thread={isPendingId(m.id) ? undefined : threadAction(m)} mentions={crewNames} />;
      return loose ? [you, <LooseWork key={'work-' + m.id} ctx={ctx} tasks={loose} asking={crew.asking} sent={sentOf(m.id)} fresh={!!fresh(m.id)} plain={plain} />] : you;
    }
    if (m.role === 'system' && m.blocked) return <BlockCard key={m.id} ctx={ctx} project={project} m={m} className={fresh(m.id)} />;
    if (m.role === 'system' && m.app) return <AppLine key={m.id} m={m} className={fresh(m.id)} />;
    if (m.role === 'system') return <SystemLine key={m.id} m={m} className={fresh(m.id)} resume={m.resume && m.id === resumeId && !project.leadBusy ? { ...offer(tapKey.resume(m.id), 'Continue where you left off.')('Continue') } : undefined} />;
    if (m.role === 'run') return m.run ? (m.run.live ? <LiveRunBlock key={m.id} cat={avatarOf(project)} chatKey={chatKey} run={m.run} fallback={prog.live ? noteLine(prog.live.text) : undefined} replying={live.on} fresh={!!fresh(m.id)} notes={prog.notes.get(m.id)} /> : <RunBlock key={m.id} id={m.id} run={m.run} fresh={!!fresh(m.id)} notes={prog.notes.get(m.id)} under={saysTook.has(m.id)} />) : null;
    if (m.role === 'routine') return <RoutineChatCard key={m.id} ctx={ctx} m={m} />;
    if (m.role === 'memory') return m.memory ? <MemoryLine key={m.id} ctx={ctx} m={m} fresh={!!fresh(m.id)} /> : null;
    if (m.role === 'data') return m.dataChange ? <DataLine key={m.id} ctx={ctx} m={m} fresh={!!fresh(m.id)} /> : null;
    if (m.role === 'image') return <MadeImage key={m.id} m={m} run={ctx.run} className={fresh(m.id)} />;
    if (m.role === 'artifact') return arts.hidden.has(m.id) ? null : <ArtifactCard key={m.id} m={m} version={arts.version.get(m.id)} updated={arts.older.has(m.id)} fresh={!!fresh(m.id)} waits={making.waits === m.id} onReady={making.ready} />;
    if (m.role === 'form') return m.form ? <div key={m.id} className={fresh(m.id).trim()}><FormCard ctx={ctx} m={m} /></div> : null;
    if (m.role === 'access') return m.access ? <AccessCard key={m.id} ctx={ctx} project={project} m={m} className={fresh(m.id)} /> : null;
    if (m.role === 'talk') return m.talk ? <CrewTalkCard key={m.id} ctx={ctx} m={m} className={fresh(m.id)} /> : null;
    if (m.role === 'card') {
      if (threads.hidden.has(m.id)) return null;
      const t = ctx.snap.tasks.find((x) => x.id === m.cardTaskId);
      // A routine run speaks as the crew; a quiet one folds into the day's digest.
      if (isRunCard(m, t)) {
        if (crew.folded.has(m.id)) return crew.digest.has(m.id) ? <RunDigest key={m.id} ctx={ctx} runs={crew.digest.get(m.id)!} fresh={!!fresh(m.id)} plain={plain} /> : null;
        return <RunMessage key={m.id} ctx={ctx} t={t!} fresh={!!fresh(m.id)} plain={plain} />;
      }
      // Older Macs put a card here for a group thread's task too: that work shows in the thread only.
      if (!t || t.threadId) return null;
      const tip = tipFor(ctx, t);
      // Always a pair, so the line isn't rebuilt when its tip comes or goes.
      return [<TaskBranch key={m.id} ctx={ctx} tasks={[t]} sent={() => m.cardSent} fresh={!!fresh(m.id)} />, tip ? <Tip key={'tip-' + m.id} ctx={ctx} id={tip} task={t} /> : null];
    }
    const pick = offer(tapKey.pick(m.id));
    const idea = (label: string) => offer(tapKey.idea(m.id, label))(label);
    // In a plain chat, what the work said reads as any other reply of the crew: its words in full, its choice card,
    // and the work's next steps under its latest word. What you tap goes in the chat, as if you had typed it.
    if (plain && plainSaid(m)) {
      const t = ctx.snap.tasks.find((x) => x.id === m.fromTask!.id);
      const steps = t && takesSteps(t) && newsLatest.get(t.id) === m.id && m.id === lastReply ? plainSteps(t.nextSteps) : [];
      return (
        <div key={m.id} className={'reply said' + fresh(m.id)} data-msg={m.id} data-said>
          <Text text={m.text} reply choice={choiceOf(msgs, m)} onChoose={pick} onLink={(u, w) => ctx.openLink(m.projectId, u, w)} onFile={(href, action) => ctx.openFile({ projectId: m.projectId, taskId: m.fromTask!.id, href, action })} actions={{ react: reactOf(m), at: m.at, onInspect: inspectOf(ctx, m) }} />
          {steps.length > 0 && <IdeaRow steps={steps} tap={idea} queued={queuedKeys} />}
          <Under at={m.at} />
        </div>
      );
    }
    // A project's tasks report in the Work column, not here.
    if (crew.newsFolded.has(m.id)) return null;
    if (m.news && m.fromTask) return <NewsReply key={m.id} ctx={ctx} m={m} live={crew.asking.get(m.fromTask.id) === m.id} fresh={!!fresh(m.id)} onLink={(u, w) => ctx.openLink(m.projectId, u, w)} />;
    const work = crew.rows.get(m.id);
    return <GrownReply key={m.id} fresh={!!fresh(m.id)} className={'reply' + fresh(m.id)} data-msg={m.id}>{m.fromTask && <FromTask ctx={ctx} m={m} />}<Text text={m.text} reply names={namesIn(m)} onTask={ctx.openTask} choice={choiceOf(msgs, m)} onChoose={pick} onLink={(u, w) => ctx.openLink(m.projectId, u, w)} onFile={(href, action) => ctx.openFile({ projectId: m.projectId, taskId: m.fromTask?.id, href, action })} actions={{ react: reactOf(m), at: m.at, onInspect: inspectOf(ctx, m), thread: threadAction(m) }} />{work && !plain && <TaskBranch ctx={ctx} tasks={work} sent={sentOf(crew.hosts.get(m.id)!)} joined />}{m.id === lastReply && m.next && <IdeaRow steps={m.next} tap={idea} queued={queuedKeys} />}{work && plain && <PlainRows ctx={ctx} tasks={work} asking={crew.asking} />}<Under at={m.at} run={ranFor.get(m.id)} /></GrownReply>;
  };
  // What each row shows besides its message, so it draws again only when one of these changed (Same).
  // A task's PRs count whole (a PR keeps its object while unchanged): its pill shows checks and conflicts, not a count.
  const tasksOf = (list: Task[] | undefined) => (list?.length ? [...list.flatMap((t) => { const tm = taskMessages(ctx.snap.messages, t.id); const prs = taskPrs(ctx.snap, t.id); return [t, tm.length, tm[tm.length - 1], prs.length, ...prs]; })] : []);
  // Everyone's face and name (crew talk cards).
  const crewFaces = JSON.stringify(ctx.snap.projects.map((p) => [p.id, p.name, p.avatar, p.face]));
  const depsOf = (m: Message): unknown[] => {
    const base = [m, fresh(m.id), ctx.taskId, ctx.acc, plain];
    const asks = (list: Task[] | undefined) => (list || []).map((t) => crew.asking.get(t.id));
    if (m.role === 'user') return [...base, agent, !!trailing && m.id === lastYours, !!threadAction(m), crewNames.join('\n'), ...tasksOf(crew.loose.get(m.id)), ...asks(crew.loose.get(m.id)), ...(crew.loose.get(m.id) || []).map((t) => threads.sent.get(sentKey(m.id, t.id)))];
    if (m.role === 'card') {
      const t = ctx.snap.tasks.find((x) => x.id === m.cardTaskId);
      const day = crew.digest.get(m.id);
      return [...base, threads.hidden.has(m.id), t ? tipFor(ctx, t) : '', crew.folded.has(m.id), ...tasksOf(day || (t ? [t] : [])), t?.routineId ? (ctx.snap.routines || []).find((r) => r.id === t.routineId)?.name : ''];
    }
    if (m.role === 'routine') return [...base, (ctx.snap.routines || []).find((r) => r.id === m.routine?.routineId)];
    if (m.role === 'memory') return [...base, ctx.snap.notes.some((n) => n.id === m.memory?.noteId)];
    if (m.role === 'access') return [...base, project, ctx.snap.mcpServers];
    if (m.role === 'talk') return [...base, project, crewFaces];
    if (m.role === 'run') {
      const n = prog.notes.get(m.id);
      return [...base, n?.length, n?.[n.length - 1], m.run?.live ? prog.live?.id : '', m.run?.live ? prog.live?.text : '', !!m.run?.live && live.on, saysTook.has(m.id)];
    }
    if (m.role === 'artifact') return [...base, arts.hidden.has(m.id), arts.version.get(m.id), arts.older.has(m.id), making.waits === m.id];
    if (m.role === 'assistant') {
      const work = crew.rows.get(m.id);
      const branch = plain || !work ? [] : work.flatMap((t) => [t, pausedUntil(t, ctx.snap.usage), threads.sent.get(sentKey(crew.hosts.get(m.id)!, t.id))]);
      const about = m.fromTask ? ctx.snap.tasks.find((x) => x.id === m.fromTask!.id) : undefined;
      const news = m.news && m.fromTask ? [crew.asking.get(m.fromTask.id) === m.id, newsLatest.get(m.fromTask.id) === m.id, crew.newsFolded.has(m.id), ...tasksOf(about ? [about] : [])] : [];
      return [...base, m.id === lastReply, m.id === lastReply ? queuedKeys.join('\n') : '', JSON.stringify(choiceOf(msgs, m) ?? null), !!threadAction(m), about ?? null, ranFor.get(m.id), namesIn(m), ...branch, ...(plain ? [...tasksOf(work), ...asks(work)] : []), ...news];
    }
    // System lines read the crew member only for Continue; the cards that show it (blocked, access) take it whole.
    if (m.role === 'system' && !m.blocked) return [...base, m.id === resumeId && !project.leadBusy];
    return [...base, project, m.id === resumeId];
  };
  // The working line under the chat. When a live RunBlock is already at the end of the chat, it displays
  // the single shimmer line (including any live progress note) itself, so Activity only appears before the
  // first step or when a slow/retrying/stalled health banner needs to show.
  const special = !!project.leadHealth && project.leadHealth.phase !== 'active';
  // A task card hanging under your message isn't drawn here, so the live run above it still ends the chat.
  // Nor is a card whose task is gone or lives in a group thread (msgItem draws nothing for those).
  const unshown = new Set(threads.hidden);
  for (const m of msgs) if (m.role === 'card') { const t = ctx.snap.tasks.find((x) => x.id === m.cardTaskId); if (!t || t.threadId) unshown.add(m.id); }
  const runAtEnd = runShowsAtEnd(msgs, unshown);
  const working = project.leadBusy && (!runAtEnd || special) && (!live.on || special);
  return (
    <div className="chatbody">
      <div ref={box} className="scroll">
        <div className="chatcol feed crew-chat">
          <StillFaces>
          {msgs.length === 0 && <Starters ctx={ctx} project={project} />}
          {/* One flat keyed list, so an artifact moving to the end of its turn keeps its state (an open viewer stays open). */}
          {(() => {
            // A day's line over something that draws nothing (a project's news, a quiet run in a digest) moves
            // down to the next thing that draws, unless that one has its own.
            let carry = '';
            return arts.order.slice(from).flatMap((m, j) => {
              const i = from + j;
              const line = m.id === lineBefore ? <div key={'new-' + m.id} className="newline" role="separator">{newCount} new</div> : null;
              const item = msgItem(m);
              const own = dayBefore(arts.order, i);
              if (!item) return ((carry = own || carry), [line]);
              const stamp = own || carry;
              carry = '';
              return [stamp ? <div key={'at-' + m.id} className="stamp">{stamp}</div> : null, line, <Same key={m.id} id={m.id} deps={depsOf(m)}>{item}</Same>];
            }).flat();
          })()}
          {live.on && <LiveReply chatKey={chatKey} />}
          {making.page && <MakingCard key={'making-' + making.page.n} page={making.page} />}
          {trailing && <TaskBranch ctx={ctx} tasks={trailing} sent={sentOf(lastYours!)} joined={live.on} />}
          {working && (
            <LiveActivity
              chatKey={chatKey}
              liveOn={live.on}
              prefixLabel={liveLabel(live, prog.live)}
              fallbackNote={prog.live ? noteLine(prog.live.text) : undefined}
              fallbackLabel={project.leadStep || 'Thinking'}
              project={project}
              agent={project.agent || 'claude'}
              health={project.leadHealth}
              onRetry={() => void ctx.run(() => api('POST', `/api/projects/${project.id}/retry`))}
              onSwitch={(a) => void switchTo(ctx, project, a)}
            />
          )}
          {!plain && !project.leadBusy && <WorkLine ctx={ctx} tasks={lastWork.length ? mineTasks.filter((t) => !lastWork.includes(t)) : mineTasks} since={lastSaidAt} />}
          </StillFaces>
        </div>
      </div>
      <div className="dock">
        <JumpDown show={away} onClick={jumpToBottom} />
        <Pills ctx={ctx} project={project} msgs={artMsgs} />
        <QueueTray
          items={(ctx.snap.queued || []).filter((q) => q.projectId === project.id && !q.taskId && yoursToSee(q))}
          tasks={ctx.snap.tasks.filter((x) => x.projectId === project.id)}
          busy={project.leadBusy}
          reader={takesNow ? undefined : agentLabel(agent)}
          onSendNow={(id) => void ctx.run(() => api('POST', `/api/queued/${id}/send-now`))}
          onEdit={async (id, text) => { await ctx.run(() => api('PATCH', `/api/queued/${id}`, { text })); }}
          onCancel={(id) => void ctx.run(() => api('DELETE', `/api/queued/${id}`)).then((ok) => ok && toast('Removed from queue'))}
          onResume={() => void ctx.run(() => api('POST', `/api/projects/${project.id}/queue/resume`))}
        />
        <RunningStrip jobs={running} onStop={(id) => void ctx.run(() => api('POST', `/api/jobs/${id}/stop`))} />
        <Composer
          placeholder={project.leadBusy && !takesNow ? 'Type a follow-up (queues next)' : 'Message ' + project.name}
          draftKey={'lead:' + project.id}
          projectId={project.id}
          mentions={crewMentionables(ctx, project.id)}
          busy={project.leadBusy}
          live={takesNow}
          onLater={(project.leadBusy ? takesNow : running.length > 0) ? (text, attachments) => ctx.run(() => api('POST', `/api/projects/${project.id}/messages`, { text, attachments, mode: 'after' })) : undefined}
          openTasks={ctx.snap.tasks.filter((x) => x.projectId === project.id && x.status !== 'done' && x.status !== 'ready')}
          onStop={() => void ctx.run(() => api('POST', `/api/projects/${project.id}/stop`))}
          next={leadNext(ctx, project)}
          onSend={(text, attachments) => {
            const go = () => ctx.run(() => api('POST', `/api/projects/${project.id}/messages`, { text, attachments }));
            // An AI that can't read while it works has it wait over the box instead, so nothing shows in the chat yet.
            return project.leadBusy && !takesNow ? go() : sendShown(ctx.snap, chatKey, text, attachments, go);
          }}
          onSchedule={(text, attachments, choice) => ctx.run(() => api('POST', `/api/projects/${project.id}/queued`, { text, attachments, ...choice }))}
        />
      </div>
      <ArtifactWindow chat={'lead:' + project.id} msgs={artMsgs} snap={ctx.snap} onSend={(text) => ctx.run(() => api('POST', `/api/projects/${project.id}/messages`, { text }))} onLink={(u, w) => ctx.openLink(project.id, u, w)} />
      {/* A plain chat shows what its work made: each task's pages open from here, and notes on them go in this chat. */}
      {plain && madeBy(lead).filter((id) => id !== ctx.taskId).map((id) => (
        <ArtifactWindow key={id} chat={'task:' + id} msgs={taskMessages(ctx.snap.messages, id).filter((m) => m.role === 'artifact' || m.role === 'assistant')} snap={ctx.snap} onSend={(text) => ctx.run(() => api('POST', `/api/projects/${project.id}/messages`, { text }))} onLink={(u, w) => ctx.openLink(project.id, u, w)} />
      ))}
      {/* A project's pull requests, from Details; + in the viewer adds the others. */}
      <PrWorkspaceHost
        ctx={ctx}
        chat={'lead:' + project.id}
        prs={projectDirectPrs(ctx.snap, project.id)}
        allPrs={projectOpenPrs(ctx.snap, project.id)}
        tasks={[]}
        ask={(taskId, prId, what, text) => prTap({ id: taskId }, prId, what, text, 'Sent to the crew')}
      />
    </div>
  );
});

/** What a new chat offers: one line on what this is, and a few asks to start with. */
function Starters({ ctx, project }: { ctx: Ctx; project: Project }) {
  const asks = project.job ? ['Start on your job', 'What do you need from me first?', 'What can you do?'] : ['Here is what I need help with', 'What can you do?'];
  const send = (text: string) => void ctx.run(() => api('POST', `/api/projects/${project.id}/messages`, { text }));
  return (
    <div className="starters" data-starters>
      <p className="muted">
        {project.job
          ? `${project.name}'s job: ${project.job.replace(/\.$/, '')}. Tell it what you need; it asks for any folders or apps it needs.`
          : `Tell ${project.name} what you need. It works out the rest and asks for any folders or apps it needs.`}
      </p>
      <div className="starter-chips">
        {asks.map((a) => (
          <button key={a} className="starter" onClick={() => send(a)}>{a}</button>
        ))}
      </div>
    </div>
  );
}

/**
 * Your message couldn't go to the project's AI: it isn't connected, or it hit its usage limit. Offers the AIs
 * you have connected first, then connecting (or waiting for) this one. The message sends by itself once one can take it.
 */
function BlockCard({ ctx, project, m, className }: { ctx: Ctx; project: Project; m: Message; className: string }) {
  const { view } = useAgents();
  const b = m.blocked!;
  if (b.why === 'signin') {
    const alt = (view?.agents || []).find((a) => a.ready && !a.expired && a.id !== b.agent);
    return (
      <SignInCard
        ctx={ctx}
        agent={b.agent}
        className={className}
        what="message"
        onRetry={() => api('POST', `/api/projects/${project.id}/retry`)}
        alt={alt && { id: alt.id, label: `Run on ${agentLabel(alt.id)} instead`, run: () => switchTo(ctx, project, alt.id) }}
      />
    );
  }
  const name = agentLabel(b.agent);
  // Requests tasks passed on wait with it: their AI goes first, since it's clearly working.
  const reqs = b.requests || [];
  const prefer = ctx.snap.tasks.find((t) => t.id === reqs[0]?.taskId)?.agent;
  const ready = (view?.agents || []).filter((a) => a.ready && a.id !== b.agent);
  const others = prefer ? [...ready.filter((a) => a.id === prefer), ...ready.filter((a) => a.id !== prefer)] : ready;
  const onlyReqs = reqs.length > 0 && !leadMessages(ctx.snap.messages, project.id).some((x) => x.role === 'user' && x.waiting);
  const saved = onlyReqs ? (reqs.length === 1 ? `The request from "${reqs[0].title}" is saved` : `${reqs.length} requests from tasks are saved`) : 'Your message is saved';
  const it = onlyReqs ? (reqs.length === 1 ? 'it' : 'them') : 'it';
  // Its program is still downloading (Claude Code, Codex): the message goes out by itself when that's done.
  const getting = b.why === 'off' ? view?.agents.find((a) => a.id === b.agent && a.waiting === 'install') : undefined;
  // Its program is too old: Update is on the card above your name and in the strip over the message box.
  const tooOld = b.why === 'error' && !!b.update;
  const alt = others[0];
  const resets = b.resetAt ? timeOf(b.resetAt) : '';
  const sameDay = b.resetAt && onSameDay(b.resetAt, Date.now());
  return (
    <div className={'block-card' + (getting ? ' getting' : '') + className} role="status" data-blocked={b.why}>
      <b><span className="dot" aria-hidden="true" />{getting ? `${name} is getting ready` : tooOld ? `${name} needs an update` : b.why === 'off' ? `${name} isn't connected` : b.why === 'error' ? `${name} stopped` : `${name} hit its usage limit`}</b>
      <p>
        {getting
          ? `${getting.line}. ${saved} and sends by itself when it's done.`
          : b.why === 'off'
          ? `This crew member runs on ${name}, which isn't set up on this ${MAC}. ${saved} and sends as soon as an AI is ready.`
          : tooOld
          ? `This version stopped working. ${saved} and sends by itself after the update.`
          : b.why === 'error'
          ? `${b.error || 'Something went wrong.'} ${saved}. Try again or run ${it} on another AI.`
          : `${resets ? `Your ${name} limit resets at ${resets}${sameDay ? '' : ' on ' + weekdayOf(b.resetAt!)}. ` : ''}${saved}${resets ? ' and sends then by itself' : ''}, or run ${it} on another AI now.`}
      </p>
      <div className="block-acts">
        {b.why === 'error' && !tooOld && (
          <button className="btn small" onClick={() => void ctx.run(() => api('POST', `/api/projects/${project.id}/retry`))}>Try again</button>
        )}
        {alt && (
          <button className={'btn small' + (b.why === 'error' ? ' quiet' : '')} onClick={() => switchTo(ctx, project, alt.id)} data-run-instead={alt.id}>
            <AgentMark id={alt.id} />Run on {agentLabel(alt.id)} instead
          </button>
        )}
        {others.slice(1).map((a) => (
          <button key={a.id} className="btn small quiet" onClick={() => switchTo(ctx, project, a.id)}>{agentLabel(a.id)}</button>
        ))}
        {getting || b.why === 'error' ? null : b.why === 'off' ? (
          <button className={'btn small' + (alt ? ' quiet' : '')} onClick={() => connectAgent(b.agent)}>Connect {name}</button>
        ) : (
          <>
            <button className="btn small quiet" onClick={() => void ctx.run(() => api('POST', `/api/projects/${project.id}/retry`))}>Try again now</button>
            {view?.agents.find((a) => a.id === b.agent)?.canKey && !view?.agents.find((a) => a.id === b.agent)?.key && (
              <button className="btn small quiet" onClick={() => connectAgent(b.agent, 'key')}>Use an API key</button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** Where an AI's sign-in is in its sign-in-again: expired, its sign-in open and waiting for you, or back in. */
export function signInStage(a: AgentView | undefined): 'expired' | 'signing' | 'back' {
  if (a?.waiting === 'sign-in') return 'signing';
  if (!a || a.expired || !a.ready) return 'expired';
  return 'back';
}

/** Where the AI's own sign-in opens, in words. */
const signInWhere = (id: AgentId) => (id === 'claude' ? `Claude Code's sign-in is open in ${TERMINAL}` : id === 'grok' ? `Grok Build's sign-in is open in ${TERMINAL}` : 'Its sign-in is open in your browser');

/**
 * An AI's sign-in expired (or it refused its API key): says so plainly, with Sign in right here, into the AI's own
 * sign-in. While that waits it says where to finish; once it's back it offers Try again (lead and bot chats) or
 * Continue (tasks): nothing goes again by itself (the owner's pick, 2026-12-08). The same card on the iPhone.
 */
export function SignInCard({ ctx, agent, what, onRetry, alt, className = '', inline }: {
  ctx: Pick<Ctx, 'run'>;
  agent: AgentId;
  /** A waiting message (lead or bot chat) or a stopped task. */
  what: 'message' | 'task';
  onRetry: () => Promise<unknown>;
  alt?: { id: AgentId; label: string; run: () => unknown };
  className?: string;
  /** Inside a task's question block: no yellow card of its own. */
  inline?: boolean;
}) {
  const { view, setView } = useAgents();
  const a = view?.agents.find((x) => x.id === agent);
  const stage = signInStage(a);
  const name = agentLabel(agent);
  const key = needsNewKey(agent, a?.expired);
  const [busy, setBusy] = useState(false);
  const go = (fn: () => Promise<unknown>) => (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (busy) return;
    setBusy(true);
    void ctx.run(fn).finally(() => setBusy(false));
  };
  const cancel = go(async () => setView(await api<AgentsView>('DELETE', `/api/agents/${agent}/sign-in`)));
  const title = stage === 'signing' ? `Finish signing in to ${name}` : stage === 'back' ? `You're signed in to ${name} again` : key ? `${name} didn't accept your API key` : `Your ${name} sign-in expired`;
  const retryWord = what === 'task' ? 'Continue' : 'Try again';
  const body =
    stage === 'signing'
      ? `${signInWhere(agent)}. This updates by itself when you're done.`
      : stage === 'back'
      ? `${a?.account ? `As ${accountLine(a.account)}. ` : ''}${what === 'task' ? 'Continue the task from where it stopped?' : 'Send your message again?'}`
      : what === 'task'
      ? `This task stopped partway. ${key ? 'Update the key' : 'Sign in again'}, then continue it from here.`
      : `${key ? '' : `${name} asks you to sign in again every so often. `}Your message is saved. ${key ? 'Update the key' : 'Sign in'}, then send it again from here.`;
  const Wrap = inline ? 'span' : 'div';
  return (
    <Wrap className={(inline ? 'signin-q' : 'block-card signin-card') + (stage !== 'expired' ? ' ' + stage : '') + className} role="status" data-blocked="signin" data-sign-in-stage={stage}>
      <b>{stage === 'expired' ? <Icon name="key-round" size={16} className="signin-i" /> : <span className="dot" aria-hidden="true" />}{title}</b>
      <span className="signin-p">{body}</span>
      <span className="block-acts">
        {stage === 'expired' && (
          <button className="btn small" disabled={busy} aria-busy={busy || undefined} data-sign-in-again={agent} onClick={go(() => signInAgain(agent))}>
            {signInWord(a, agent)}
          </button>
        )}
        {stage === 'back' && (
          <button className="btn small" disabled={busy} aria-busy={busy || undefined} data-sign-in-retry onClick={go(onRetry)}>{retryWord}</button>
        )}
        {stage === 'signing' && (
          <>
            <button className="btn small quiet" disabled={busy} onClick={cancel}>Cancel</button>
            {/* Signed in, but its program can't tell (Claude Code can still say "signed in" on a stale sign-in). */}
            <button className="btn small quiet" disabled={busy} data-sign-in-retry onClick={go(onRetry)}>I've signed in · {retryWord}</button>
          </>
        )}
        {stage === 'expired' && alt && (
          <button className="btn small quiet" onClick={(e) => (e.stopPropagation(), void alt.run())} data-run-instead={alt.id}>
            <AgentMark id={alt.id} />{alt.label}
          </button>
        )}
      </span>
    </Wrap>
  );
}

/** Which one-time tip goes under this card, if any: the first finished task, or the first command question. */
function tipFor(ctx: Ctx, t: Task): string | null {
  const seen = ctx.snap.settings?.tipsSeen || [];
  const first = (pred: (x: Task) => boolean) => ctx.snap.tasks.filter(pred).sort((a, b) => a.createdAt - b.createdAt)[0]?.id === t.id;
  if (t.status === 'ready' && !seen.includes('first-task') && first((x) => x.status === 'ready')) return 'first-task';
  if (t.status === 'needs' && t.question?.kind === 'permission' && !seen.includes('first-ask') && first((x) => x.status === 'needs' && x.question?.kind === 'permission')) return 'first-ask';
  return null;
}

/** A one-time tip under a card. Got it hides it for good, on the phone too. */
function Tip({ ctx, id, task }: { ctx: Ctx; id: string; task: Task }) {
  const project = ctx.snap.projects.find((p) => p.id === task.projectId);
  const seen = () => void ctx.run(() => api('POST', '/api/tips', { id }));
  return (
    <div className="tip-card" role="note" data-tip-id={id}>
      <AppAvatar size={36} />
      <div>
        {id === 'first-task' ? (
          reviewsInThread(task) ? (
            // Nothing to merge: no Review to point at. Same words on iPhone.
            <p><b>Your first task finished.</b> Open shows what it made. Write to it to add more; it picks up where it left off.</p>
          ) : (
            <p><b>Your first task is ready.</b> It worked on its own copy, so your files haven't changed. Open it and tap a next step, or just say what to do. It's Resolved by itself once merged.</p>
          )
        ) : (
          (project?.commands || DEFAULT_COMMANDS) === 'all' ? (
            <p><b>Agents ask only before commands that can't be undone,</b> like a force push. Everything else runs on its own. You can change this in {project?.name || 'the crew member'}'s settings.</p>
          ) : (
            <p><b>Agents ask before commands that change things.</b> This works the same whichever AI runs {project?.name || 'the crew member'}. Always allow skips this question next time.</p>
          )
        )}
        <div className="tip-acts">
          {id === 'first-task' && <button className="btn small" onClick={() => (seen(), ctx.openTask(task.id))}>Open</button>}
          <button className="btn small quiet" onClick={seen}>Got it</button>
        </div>
      </div>
    </div>
  );
}


/** A cut-off note ("The app was closed before this finished.") with Continue, or any other line from the app. */
function SystemLine({ m, className, resume }: { m: Message; className: string; resume?: Tap }) {
  if (!resume) return <p className={'sys' + className}>{m.text}</p>;
  return (
    <p className={'sys sys-resume' + className}>
      {m.text}
      <span className="tap-row"><TapButton tap={resume} className="btn small">Continue</TapButton></span>
    </p>
  );
}

/**
 * A task chat's line about a request it passed to the lead: "Passed to the lead: …", then what the lead did.
 * "The lead started …" opens that task, "The lead replied" the lead chat.
 */
function HandoffLine({ ctx, m }: { ctx: Ctx; m: Message }) {
  const h = m.handoff!;
  if (h.wait) return <HandoffWait ctx={ctx} m={m} />;
  const go = h.kind === 'started' && h.taskId ? () => ctx.openTask(h.taskId!) : h.kind === 'replied' ? () => ctx.openTask(null) : undefined;
  if (!go) return <p className="sys sys-handoff" title={m.text}>{m.text}</p>;
  return (
    <p className="sys sys-handoff">
      <button className="sys-link" onClick={go}>{m.text}<Icon name="fwd" size={12} sw={1.8} /></button>
    </p>
  );
}

/**
 * The request a task passed on waits: the lead's AI is out of usage (or signed out, or not connected). Says until when,
 * offers to run the lead on another AI now (the task's own first), and goes by itself otherwise. Same card on the iPhone.
 */
function HandoffWait({ ctx, m }: { ctx: Ctx; m: Message }) {
  const { view } = useAgents();
  const b = m.handoff!.wait!;
  const lead = ctx.snap.projects.find((p) => p.id === m.projectId);
  const task = ctx.snap.tasks.find((t) => t.id === m.taskId);
  const ready = (view?.agents || []).filter((a) => a.ready && !a.expired).map((a) => a.id);
  const alts = waitAlts(b.agent, ready, ctx.snap.usage, task?.agent);
  const name = lead?.name || 'Your crew member';
  const { title, body } = waitCopy(name, b, alts[0]);
  return (
    <div className="block-card handoff-wait" role="status" data-blocked={b.why}>
      <b><span className="dot" aria-hidden="true" />{title}</b>
      <p>{body}</p>
      <div className="block-acts">
        {lead && alts[0] && (
          <button className="btn small" onClick={() => switchTo(ctx, lead, alts[0])} data-run-instead={alts[0]}>
            <AgentMark id={alts[0]} />Run {name} on {agentLabel(alts[0])}
          </button>
        )}
        <button className={'btn small' + (alts[0] ? ' quiet' : '')} onClick={() => ctx.openTask(null)}>Open {name}</button>
      </div>
    </div>
  );
}

/** A small quiet tag on a lead reply that answers a request a task passed on. Opens that task. */
function FromTask({ ctx, m }: { ctx: Ctx; m: Message }) {
  const t = ctx.snap.tasks.find((x) => x.id === m.fromTask!.id);
  const label = 'From ' + (t?.title || m.fromTask!.title);
  return t ? <button className="from-task" onClick={() => ctx.openTask(t.id)}>{label}</button> : <span className="from-task">{label}</span>;
}

/** Formats elapsed ms cleanly for slow/stalled status lines: "48s", "2m 15s". */
function waitDuration(ms: number): string {
  const s = Math.max(1, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ''}`;
}

/** An agent at work: one clean human line that shimmers, plus live retry/slow/stalled health. */
function Activity({
  project,
  label,
  note,
  growing,
  health,
  agent,
  onRetry,
  onSwitch,
}: {
  project: Project;
  label: string;
  note?: boolean;
  /** The label is words being written (M06): it grows in place instead of settling in again with each word. */
  growing?: boolean;
  health?: RunHealth;
  agent?: AgentId;
  onRetry?: () => void;
  onSwitch?: (a: AgentId) => void;
}) {
  const { view } = useAgents();
  const [now, setNow] = useState(() => Date.now());
  const special = !!health && health.phase !== 'active';
  useEffect(() => {
    if (!special) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [special]);
  const ai = agentLabel(agent || project.agent || 'claude');
  const alt = onSwitch ? (view?.agents || []).find((a) => a.ready && a.id !== (agent || project.agent || 'claude')) : undefined;
  let shown = note ? label : shimmerTitle(label);
  if (health?.phase === 'retrying') {
    const left = health.retryAt ? Math.max(1, Math.ceil((health.retryAt - now) / 1000)) : undefined;
    const count = health.attempt && health.maxAttempts ? ` (${health.attempt} of ${health.maxAttempts})` : '';
    shown = `${ai} is busy · retrying${left ? ` in ${left}s` : ''}${count}`;
  } else if (health?.phase === 'slow') {
    shown = `Waiting on ${ai} · ${waitDuration(now - (health.lastEventAt || health.since))}`;
  } else if (health?.phase === 'stalled') {
    shown = `No response from ${ai} for ${waitDuration(now - (health.lastEventAt || health.since))}`;
  }
  const verb = note ? 'think' : /^Search/.test(shown) ? 'search' : /^(Brows|Read|Switch)/.test(shown) ? 'browse' : 'think';
  return (
    <div className={'activity is-' + verb + (special ? ' is-health' : '')} role="status" aria-live="polite" title={note ? label : project.name}>
      {special && <WorkMark job={health!.phase === 'stalled' ? 'rest' : 'think'} cat={avatarOf(project)} />}
      {special ? <span className="activity-label is-health" key={health!.phase}>{shown}</span> : <WorkPill words={shown} cat={avatarOf(project)} job={note ? 'think' : undefined} />}
      {health?.phase === 'stalled' && (onRetry || alt) && (
        <span className="health-acts">
          {onRetry && <button type="button" className="qtray-act strong" onClick={onRetry}>Retry</button>}
          {alt && onSwitch && <button type="button" className="qtray-act" onClick={() => onSwitch(alt.id)}>Switch to {agentLabel(alt.id)}</button>}
        </span>
      )}
    </div>
  );
}

/** A progress note as the live line: its words on one line, without the full stop the line's … replaces. */
function noteLine(text: string): string {
  return replyText(text).replace(/[\s.…:;,]+$/, '') || 'Working';
}

/** Whether the trackpad has the scroll area stretched past its end or its top (WebKit's rubber band). */
export const sprung = (el: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>): boolean =>
  el.scrollTop < -0.5 || el.scrollTop > Math.max(0, el.scrollHeight - el.clientHeight) + 1;

/**
 * Keeps a chat pinned to its newest line, the way chat apps do:
 * - opening a chat jumps to the end, or to the "N new" line when the unread part is taller than the view;
 * - sending a message always ends at the very end and never moves the chat up: from the end it glides down over
 *   just what was added, from further up it glides down from where you were reading;
 * - anything that grows the chat (replies, steps, images loading, a taller composer) keeps the end in view,
 *   but only while you are at the end. Scroll up to read and it stays where you put it.
 * The message box sits below the scroll area (not inside it), so a taller message box shrinks the scroll area,
 * which the ResizeObserver on it sees, and the end stays in view.
 * While pinned, three things hold the end: a check after every render (before it paints), the ResizeObserver
 * (images, folding steps), and the scroll event. Any scroll you didn't make while pinned, such as the browser
 * clamping the position when the chat shrinks for a moment and grows back in the same frame (which the
 * ResizeObserver never reports), is put back at the end.
 * While you read further up, the same three keep your place instead: the first row in view stays the same distance
 * from the top while task cards, steps, images or new messages change around it. The browser's own scroll anchoring
 * is off (.scroll in styles.css): it would move the chat as well, and older WebKit, which the Mac app runs in, lacks it.
 * Only your own scrolling pins or unpins. A "N new" line that shows up while you read doesn't move you.
 * The glide is worked out from the end of the chat on every frame (so far left to go, less each frame), not from
 * where the chat happens to stand: if the browser moves the chat meanwhile, the next frame puts it right, and the
 * end only ever gets closer.
 */
export function useStickToBottom(key: string, sent: string, newLine = '', busy = false) {
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  // While a turn runs, the end getting shorter (a long text folding into the working line when a tool call follows)
  // must not pull the chat down: room takes its place, and what is written next fills it.
  const busyRef = useRef(busy);
  busyRef.current = busy;
  // How tall the messages were without that room, and the room, when this frame began: several draws in one frame
  // (the reply landing and the turn ending) count as one change.
  const natural = useRef<{ n: number; room: number } | null>(null);
  const seen = useRef<{ n: number; room: number } | null>(null);
  const framed = useRef(false);
  // A follow put off while you were scrolling, to run once that is over.
  const later = useRef(0);
  // Where the chat stood at its last scroll event, to tell scrolling down from up.
  const scrolled = useRef(0);
  // Whether your last scrolling was the wheel going down, toward the end.
  const towardEnd = useRef(false);
  const [away, setAway] = useState(false);
  const syncAway = (el: HTMLElement | null) => {
    if (!el || pinned.current) return setAway(false);
    const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
    setAway((was) => (was ? gap > 120 : gap > 240));
  };
  // The glide to the end after you send: how far there was to go and when it started.
  const glide = useRef<{ from: number; t0: number } | null>(null);
  const touched = useRef(0);
  // Holding the pointer down in the chat (dragging the scroll bar, selecting text) is you, however long it lasts.
  const held = useRef(false);
  // Where the chat was last put while pinned (the end, or partway through a glide), so a new glide starts from there
  // even if the browser has moved the chat since.
  const stood = useRef(0);
  // The row you are reading (the first that starts in view, or inside the one that fills it) and where it sat.
  const anchor = useRef<Anchor[]>([]);
  // Room added under the messages when the end gets shorter just below what you read (steps folding), so the browser
  // doesn't pull what you read down with it. It goes again as soon as it isn't needed.
  const room = useRef(0);
  const pad = useRef(0);
  const setRoom = (px: number) => {
    const col = box.current?.firstElementChild as HTMLElement | null | undefined;
    px = Math.max(0, px);
    if (!col || Math.abs(px - room.current) < 0.5) return;
    if (!room.current) pad.current = parseFloat(getComputedStyle(col).paddingBottom) || 0;
    room.current = px;
    col.style.paddingBottom = px ? `${pad.current + px}px` : '';
  };
  // Only the room you can't see yet goes, so nothing moves.
  const trimRoom = (el: HTMLElement) => room.current && setRoom(room.current - Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop));
  const pin = (on: boolean) => {
    pinned.current = on;
    if (on) (anchor.current = []), setRoom(0), setAway(false), (natural.current = seen.current = null);
  };
  // Where the chat stood after it last took or put back your place, to tell the browser clamping it from a script
  // scrolling it on purpose.
  const last = useRef({ top: 0, span: 0 });
  const note = (el: HTMLElement) => (last.current = { top: el.scrollTop, span: el.scrollHeight - el.clientHeight });
  const mark = () => {
    const el = box.current;
    anchor.current = el && !pinned.current ? anchorsIn(el) : [];
    if (el) note(el);
  };
  // Puts the row you were reading back where it was.
  const hold = () => {
    const el = box.current;
    if (!el || !el.clientHeight || sprung(el)) return;
    if (el.scrollHeight - room.current <= el.clientHeight + 1) return pin(true); // everything fits: you are at the end
    const a = [...anchor.current].reverse().find((x) => x.el.isConnected);
    if (!a) return mark();
    let d = offsetIn(el, a.el) - a.y;
    // Your own scrolling that the chat hasn't heard of yet (its scroll event comes a frame later) is not a change to
    // undo: only what moved besides it is put back. Earlier rows drawn as you scroll up (useShownFrom) land here.
    if (held.current || performance.now() - touched.current < 800) d += el.scrollTop - last.current.top;
    const short = d - (el.scrollHeight - el.clientHeight - el.scrollTop);
    if (short > 0.5) setRoom(room.current + short);
    if (Math.abs(d) >= 0.5) el.scrollTop += d;
    trimRoom(el);
    note(el);
  };
  // While pinned: at the end, or as far from it as the glide still has to go.
  const follow = () => {
    const el = box.current;
    if (!el || !el.clientHeight) return;
    // You are scrolling right now (a wheel or a held scroll bar whose scroll event hasn't come yet): growth below,
    // such as a live reply, must not put the chat back at the end before onScroll hears that you moved away.
    // Once that moment has passed, it looks again: still pinned (you scrolled to the end, or not at all), it follows.
    if (!glide.current && (held.current || (performance.now() - touched.current < 300 && !towardEnd.current))) {
      if (!later.current) later.current = window.setTimeout(() => ((later.current = 0), pinned.current && follow()), Math.max(20, 320 - (performance.now() - touched.current)));
      return;
    }
    // The trackpad has pulled the chat past its end (or its top) and WebKit is springing it back: writing a position now
    // cuts the spring off, so the chat jumped to the end and back several times a second. Its scroll events keep
    // coming until it rests, and each looks here again; the timer is for a rest that sends none.
    if (!glide.current && sprung(el)) {
      if (!later.current) later.current = window.setTimeout(() => ((later.current = 0), pinned.current && follow()), 200);
      return;
    }
    const n = el.scrollHeight - room.current;
    if (!framed.current) {
      natural.current = seen.current;
      framed.current = true;
      requestAnimationFrame(() => (framed.current = false));
    }
    const was = natural.current;
    if (was) {
      const d = n - was.n;
      // Shorter by itself while a turn runs: room keeps the end where it was. Taller: the room goes first.
      if (!glide.current && d < -0.5 && busyRef.current && -d < el.clientHeight / 2) setRoom(was.room - d);
      else setRoom(d > 0 ? was.room - d : was.room);
    }
    seen.current = { n, room: room.current };
    const max = el.scrollHeight - el.clientHeight;
    const g = glide.current;
    const ms = g ? performance.now() - g.t0 : MOVE_MS;
    const rest = ms >= MOVE_MS ? 0 : left(ms, MOVE_S);
    if (!rest) glide.current = null;
    let top = rest ? max - g!.from * rest : max;
    // The end came closer by itself (the chat got shorter): the glide goes on from here, not back up.
    if (g && rest && el.scrollTop > top) (top = Math.min(el.scrollTop, max)), (g.from = (max - top) / rest);
    if (Math.abs(el.scrollTop - top) > (g ? 0.5 : 1)) el.scrollTop = top;
    stood.current = top;
  };
  const frame = () => {
    if (!glide.current) return;
    follow();
    requestAnimationFrame(frame);
  };
  /** To the end: at once, or gliding down over the last `from` pixels. */
  const toEnd = (from = 0) => {
    const gliding = !!glide.current;
    glide.current = from > 1 && !reduced() ? { from, t0: performance.now() } : null;
    follow();
    if (glide.current && !gliding) requestAnimationFrame(frame);
  };
  // Open: to the end, or to the "N new" line. Again when a "N new" line shows up later (you come back to the window),
  // but only while you are at the end.
  const opened = useRef('');
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (opened.current === key && (!pinned.current || !newLine)) return;
    opened.current = key;
    // Its profile is back on screen (chat-place.tsx): where you were reading, not the end.
    const back = takePlace(key);
    const row = back?.msg ? rowOf(el, back.msg) : null;
    if (back && row) {
      pin(false);
      el.scrollTop += offsetIn(el, row) - back.y;
      mark();
      return syncAway(el);
    }
    const line = el.querySelector<HTMLElement>('.newline');
    const top = line ? el.scrollTop + line.getBoundingClientRect().top - el.getBoundingClientRect().top - 24 : Infinity;
    pin(top >= el.scrollHeight - el.clientHeight);
    if (pinned.current) toEnd();
    else el.scrollTop = top;
    mark();
  }, [key, newLine]);
  // For when its profile leaves the screen: the message at the top of the view, or none while at the end.
  useLayoutEffect(
    () =>
      watchPlace(key, () => {
        const el = box.current;
        if (!el || !el.clientHeight) return null;
        if (pinned.current) return { y: 0 };
        const top = el.getBoundingClientRect().top;
        for (const row of el.querySelectorAll<HTMLElement>('[data-msg]')) {
          const r = row.getBoundingClientRect();
          if (r.height > 0 && r.bottom > top + 1) return { msg: row.dataset.msg, y: r.top - top };
        }
        return { y: 0 };
      }),
    [key],
  );
  // Your own message: always to the end, and never up.
  const lastSent = useRef({ key, sent });
  useLayoutEffect(() => {
    const el = box.current;
    const was = lastSent.current;
    lastSent.current = { key, sent };
    // Another chat has another newest message of yours: that is opening it, not sending.
    if (was.key !== key || was.sent === sent || !sent || !el) return;
    const max = el.scrollHeight - el.clientHeight;
    // From the end: only over what was added since. From further up: from the row you were reading, put back first.
    let from = Math.max(0, max - stood.current);
    if (!pinned.current) hold(), (from = Infinity);
    // Sending is newer than your last scroll, so what moves the chat from here on isn't you.
    touched.current = 0;
    held.current = false;
    pin(true);
    toEnd(Math.min(from, max - el.scrollTop));
  }, [key, sent]);
  // After every render of the chat: new messages, steps changing, a run finishing. Runs before paint, so no jump shows.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!pinned.current) hold();
    else follow();
  });
  useEffect(() => {
    const el = box.current;
    const col = el?.firstElementChild;
    if (!el || !col) return;
    // Only your own scrolling unpins: the wheel, a trackpad, the scroll bar, or scroll keys outside a text box
    // (Tab too, which scrolls the button it moves to into view).
    // Content growing, a glide in progress, or typing in the composer never does.
    const touch = () => {
      touched.current = performance.now();
      glide.current = null;
      towardEnd.current = false;
    };
    // The wheel down goes toward the end: following the end meanwhile is what you asked for.
    const onWheel = (e: WheelEvent) => {
      touch();
      towardEnd.current = e.deltaY > 0;
    };
    const onPointer = (e: PointerEvent) => {
      held.current = true;
      if (e.target === el) touch();
    };
    const onUp = () => (held.current = false);
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('textarea, input, [contenteditable="true"]')) return;
      if (['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' ', 'Tab'].includes(e.key)) touch();
    };
    const onScroll = () => {
      const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (glide.current) return;
      const down = el.scrollTop > scrolled.current + 0.5;
      scrolled.current = el.scrollTop;
      if (held.current || performance.now() - touched.current < 800) {
        // You scrolled: back at the end pins it, anywhere else is your new place.
        // Already pinned at the end: the room under it stays, so nothing moves. Pinned and scrolling down is still
        // to the end, even if the chat grew meanwhile (follow waits while you scroll, then catches up).
        // The wheel going down while the chat moved up is not you (rows above it changed): back to the end.
        if (pinned.current && (down || towardEnd.current)) follow();
        else if (!(gap < 32 && pinned.current)) pin(gap < 32);
        mark();
        if (!pinned.current) trimRoom(el);
        if (pinned.current) stood.current = el.scrollTop;
        syncAway(el);
      } else if (pinned.current) {
        // Pinned, and the chat moved without you: put it back at the end.
        follow();
      } else if (Math.abs(el.scrollTop - last.current.top) < 1 || el.scrollHeight - el.clientHeight < last.current.span - 0.5) {
        // Moved without you while you read further up: our own correction, or the browser clamping the position
        // because the chat got shorter. Back to the row you were reading.
        hold();
        syncAway(el);
      } else {
        // Something on the page scrolled the chat on purpose: that is your new place.
        mark();
        syncAway(el);
      }
    };
    const onUnpin = () => {
      glide.current = null;
      pin(false);
      mark();
      syncAway(el);
    };
    const ro = new ResizeObserver(() => {
      if (!el.clientHeight) return;
      if (pinned.current) follow();
      else hold(), syncAway(el);
    });
    ro.observe(col);
    ro.observe(el);
    const opts = { passive: true } as const;
    // A live bubble grew (it draws without the chat, so the chat's own after-render check doesn't run): the same check.
    const onGrew = () => (pinned.current ? follow() : (hold(), syncAway(el)));
    // Something new takes its place at the end (the working pill, the reply that grows out of it): what is above it
    // makes room on the same spring. Never while you scroll, and never up.
    const onGlide = () => {
      if (!pinned.current || held.current || performance.now() - touched.current < 800 || sprung(el)) return;
      const more = el.scrollHeight - el.clientHeight - stood.current;
      if (more > 1 && more < el.clientHeight) toEnd(more);
    };
    el.addEventListener('surfers-glide', onGlide);
    el.addEventListener('surfers-grew', onGrew);
    el.addEventListener('surfers-unpin', onUnpin);
    el.addEventListener('scroll', onScroll, opts);
    el.addEventListener('wheel', onWheel, opts);
    el.addEventListener('touchmove', touch, opts);
    el.addEventListener('pointerdown', onPointer, opts);
    el.addEventListener('keydown', onKey, opts);
    window.addEventListener('pointerup', onUp, opts);
    window.addEventListener('pointercancel', onUp, opts);
    return () => {
      ro.disconnect();
      clearTimeout(later.current);
      later.current = 0;
      el.removeEventListener('surfers-unpin', onUnpin);
      el.removeEventListener('surfers-grew', onGrew);
      el.removeEventListener('surfers-glide', onGlide);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchmove', touch);
      el.removeEventListener('pointerdown', onPointer);
      el.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    // Again for another chat in the same place, so a scroll area that wasn't there at first still gets these.
  }, [key]);
  const jumpToBottom = () => {
    const el = box.current;
    if (!el) return;
    const gap = Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop);
    touched.current = 0;
    held.current = false;
    pin(true);
    toEnd(Math.min(gap, 900));
  };
  return { box, away, jumpToBottom };
}

/** How many items a long chat draws when it opens, and how many more each time you near the top. */
const FIRST_ITEMS = 80;
const MORE_ITEMS = 60;

/** How many of its newest messages a long chat works on when it opens, and how many more each time you reach their top. */
const TAIL_FIRST = 1000;
const TAIL_MORE = 1000;
/**
 * Find (⌘F) looks through what is drawn, so the chat draws back to the earliest message with the words, among this
 * many of its newest at most. Each row takes about 2.5 ms to draw: drawing the whole chat for every search, as it
 * used to, took 11 s at 10,000 messages and never ended at 100,000. ⌘K finds older ones.
 */
const TAIL_FIND = 3000;
/** A message as Find's words could match it: everything it says, without Markdown's marks. */
const findText = (m: Message) => JSON.stringify(m).toLowerCase().replace(/[*_`~#>|\\]/g, '');
const NO_MESSAGES: Message[] = [];

/** The part of a chat the window works on: see useTail. */
export interface Tail {
  /** The messages from `start` on (the whole chat while it is short). */
  msgs: Message[];
  /** The artifacts shown before `start`: their versions still count, and the Artifacts pill still lists them. */
  before: Message[];
  start: number;
  /** One more part, earlier. */
  more: () => void;
  /** Re-trims an expanded tail back to the newest part when the owner settles back at the bottom. */
  trim: () => void;
  /** At least from this message on. */
  reach: (id: string) => void;
  /**
   * The start of the turn of the earliest message with these words, among the newest TAIL_FIND, to draw from; the
   * part grows to hold it. Undefined when none has them.
   */
  findBack: (words: string) => string | undefined;
}

/**
 * The newest part of a chat, for everything the chat works out on each redraw (which notes fold, where artifacts
 * go, which task hangs under which message, each row's place). Those read the whole chat, so a redraw cost time
 * with the length of the history: nothing at 1,000 messages, a third of a second at 100,000, on every reply, every
 * part drawn while scrolling and every message sent. Now a chat of any length costs what a 1,000-message chat does.
 * The part starts at a message of yours (the start of a turn), so a turn is never cut in two, and holds every reply
 * you haven't seen (`since`). It stays where it started while the chat is open (replies arriving never move it); it
 * grows when you scroll to its top, when you jump to an earlier message, and for Find.
 */
export function useTail(key: string, all: Message[], since?: number): Tail {
  const [, redraw] = useState(0);
  const at = useRef({ key: '', first: '', hint: 0, head: '' });
  // The start of the turn message i is in (your message), looking back a little way at most.
  const turnStart = (list: Message[], i: number) => {
    let n = 0;
    while (i > 0 && list[i]?.role !== 'user' && n++ < 400) i--;
    return Math.max(0, i);
  };
  // Opened, or earlier messages arrived in front of a chat shown whole (the window draws from a small first copy of
  // the state, then gets everything): the part is worked out afresh.
  const head = all[0]?.id || '';
  if (at.current.key !== key || (!at.current.first && all.length > TAIL_FIRST && head !== at.current.head)) {
    let start = all.length > TAIL_FIRST ? turnStart(all, all.length - TAIL_FIRST) : 0;
    if (since !== undefined && start > 0) {
      let i = all.length;
      while (i > 0 && all[i - 1].at > since) i--;
      if (i < start) start = turnStart(all, Math.max(0, i - 10));
    }
    // Back on screen with its profile, at a message from before that part.
    const back = start > 0 ? placeOfChat(key.slice(key.indexOf(':') + 1))?.msg : undefined;
    const backAt = back ? placeOf(all, back) : -1;
    if (backAt >= 0 && backAt < start + 20) start = turnStart(all, Math.max(0, backAt - 20));
    at.current = { key, first: start > 0 ? all[start].id : '', hint: start, head };
  }
  const cur = at.current;
  let start = 0;
  if (cur.first) {
    // Messages are added at the end, so the first one is where it was; when it isn't, it is looked up.
    start = all[cur.hint]?.id === cur.first ? cur.hint : placeOf(all, cur.first);
    // It went away (deleted): about the same place.
    if (start < 0) start = turnStart(all, Math.min(cur.hint, Math.max(0, all.length - 1)));
    cur.hint = start;
    cur.first = start > 0 ? all[start].id : '';
  }
  const live = useRef({ all, start });
  live.current = { all, start };
  const move = (to: number) => {
    const { all, start } = live.current;
    const next = turnStart(all, Math.max(0, to));
    if (next >= start) return;
    at.current = { key: at.current.key, first: next > 0 ? all[next].id : '', hint: next, head: all[0]?.id || '' };
    redraw((n) => n + 1);
  };
  const msgs = useMemo(() => (start > 0 ? all.slice(start) : all), [all, start]);
  const before = useMemo(() => {
    if (start <= 0) return NO_MESSAGES;
    const places = perList(all, 'artifactPlaces', () => all.flatMap((m, i) => (m.role === 'artifact' ? [i] : [])));
    return places.filter((i) => i < start).map((i) => all[i]);
  }, [all, start]);
  return {
    msgs,
    before,
    start,
    more: () => move(live.current.start - TAIL_MORE),
    trim: () => {
      const { all, start } = live.current;
      if (all.length - start <= TAIL_FIRST * 1.5) return;
      const next = turnStart(all, Math.max(0, all.length - TAIL_FIRST));
      if (next <= start) return;
      at.current = { key: at.current.key, first: next > 0 ? all[next].id : '', hint: next, head: all[0]?.id || '' };
      redraw((n) => n + 1);
    },
    reach: (id) => {
      const i = placeOf(live.current.all, id);
      if (i >= 0) move(i - 20);
    },
    findBack: (words) => {
      const { all } = live.current;
      const q = words.toLowerCase().replace(/[*_`~#>|\\]/g, '').trim();
      if (!q) return undefined;
      for (let i = Math.max(0, all.length - TAIL_FIND); i < all.length; i++) {
        if (!findText(all[i]).includes(q)) continue;
        const from = turnStart(all, i);
        move(from);
        return all[from].id;
      }
      return undefined;
    },
  };
}

/** A chat's part with the earlier artifacts in front, for what counts versions or lists artifacts. */
const withEarlier = (before: Message[], msgs: Message[]) => (before.length ? [...before, ...msgs] : msgs);

/** The artifact layout of a chat's part: versions count the earlier artifacts too, which are not shown. */
function layoutAfter(before: Message[], artMsgs: Message[]) {
  const layout = artifactLayout(artMsgs);
  if (!before.length) return layout;
  const early = new Set(before);
  return { ...layout, order: layout.order.filter((m) => !early.has(m)) };
}

/**
 * A long chat draws only its newest items (sweep M03): it opens at the end, so the rest waits until you scroll up,
 * when earlier ones are added before you reach the top (useStickToBottom keeps the row you read where it is).
 * `need` is an item that must be drawn (the "N new" line). Find (⌘F) and jumps (⌘K) ask for more with a
 * "surfers-reveal" event: { root } for the whole chat, { id } for one message. What was drawn stays drawn.
 * Returns the index of the first item to draw.
 */
export function useShownFrom(key: string, ids: string[], box: React.RefObject<HTMLDivElement>, need = '', tail?: Tail): number {
  const tailNow = useRef(tail);
  tailNow.current = tail;
  // The first item drawn, kept by id: replies arriving at the end never push the oldest drawn rows out. Until you
  // scroll up, the newest FIRST_ITEMS (first is ''); if that item goes away, as many from the end as were drawn.
  const [s, setS] = useState(() => {
    // Back on screen with its profile, scrolled up: from a little above the message you were reading.
    const back = placeOfChat(key)?.msg;
    const at = back ? ids.indexOf(back) - 10 : ids.length;
    return { key, first: at < ids.length - FIRST_ITEMS && ids.includes(back!) ? ids[Math.max(0, at)] : '', tail: FIRST_ITEMS };
  });
  const mine = s.key === key ? s : { key, first: '', tail: FIRST_ITEMS };
  const total = ids.length;
  const firstAt = mine.first ? ids.indexOf(mine.first) : -1;
  let from = firstAt >= 0 ? firstAt : Math.max(0, total - mine.tail);
  const needAt = need ? ids.indexOf(need) : -1;
  if (needAt >= 0 && needAt < from) from = Math.max(0, needAt - 10);
  const live = useRef({ key, from, total, ids, need });
  live.current = { key, from, total, ids, need };
  // Draws at least the newest n items (as they are now) from now on.
  const grow = (n: number) => {
    const { key: k, ids, total, from: was } = live.current;
    const at = Math.max(0, total - n);
    if (at < was) setS({ key: k, first: ids[at], tail: total - at });
  };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const TRIM_OVER = FIRST_ITEMS * 3;
    const TRIM_IDLE_MS = 1500;
    let trimTimer = 0;
    const clearTrim = () => {
      if (trimTimer) {
        window.clearTimeout(trimTimer);
        trimTimer = 0;
      }
    };
    const atBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    const onScroll = () => {
      clearTrim();
      const { from, total } = live.current;
      if (el.scrollTop < el.clientHeight * 1.5) {
        if (from > 0) grow(total - from + MORE_ITEMS);
        // Everything the chat works on is drawn: it takes on an earlier part (useTail).
        else if (tailNow.current?.start) tailNow.current.more();
        return;
      }
      // Settled back at the very bottom after scrolling far up: release offscreen older DOM nodes cleanly.
      if (atBottom() && total - from > TRIM_OVER) {
        trimTimer = window.setTimeout(() => {
          trimTimer = 0;
          const now = live.current;
          if (!atBottom() || now.total - now.from <= TRIM_OVER || now.need) return;
          if (document.querySelector('.findbar') || window.getSelection()?.toString()) return;
          setS({ key: now.key, first: '', tail: FIRST_ITEMS });
          tailNow.current?.trim();
          requestAnimationFrame(() => {
            el.scrollTop = el.scrollHeight;
          });
        }, TRIM_IDLE_MS);
      }
    };
    const onReveal = (e: Event) => {
      const d = (e as CustomEvent<{ root?: Element; id?: string; query?: string; more?: boolean }>).detail || {};
      const { total, ids } = live.current;
      // Draws from this message on; one from before the part the chat works on is taken on first (useTail).
      const drawFrom = (id: string) => {
        const at = ids.indexOf(id);
        if (at >= 0) return grow(total - at + 10);
        if (!tailNow.current?.start) return;
        tailNow.current.reach(id);
        window.setTimeout(() => {
          const now = live.current;
          const i = now.ids.indexOf(id);
          if (i >= 0) grow(now.total - i + 10);
        });
      };
      if (d.root && (d.root === el || el.contains(d.root) || d.root.contains(el))) {
        // Find looks through what is drawn. A feed without parts draws everything; a chat draws back to the first
        // message with the words, when Find has some (opening the bar draws nothing).
        if (!tailNow.current) return grow(total);
        const first = d.query ? tailNow.current.findBack(d.query) : undefined;
        if (!first) return;
        const at = ids.indexOf(first);
        if (at < 0 || at < live.current.from) d.more = true;
        drawFrom(first);
      } else if (d.id) drawFrom(d.id);
    };
    // A press on the scroll area itself is the scroll bar: the whole chat first, so a drag runs through it like any
    // long page instead of drawing another part every few pixels.
    const onPress = (e: PointerEvent) => {
      if (e.target === el && live.current.from > 0) grow(live.current.total);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('pointerdown', onPress, { passive: true });
    window.addEventListener('surfers-reveal', onReveal);
    return () => {
      clearTrim();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('pointerdown', onPress);
      window.removeEventListener('surfers-reveal', onReveal);
    };
  }, [key]);
  // Too short to scroll up yet: draw more until it is.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || el.scrollHeight >= el.clientHeight * 2) return;
    if (from > 0) grow(total - from + MORE_ITEMS);
    else if (tail?.start) tail.more();
  });
  return from;
}

/**
 * One row of a feed that draws again only when something it shows changed: `deps`, compared one by one. Its
 * children are made on every render (cheap); while deps stay the same, React keeps what it drew last time.
 * With unchanged messages keeping their identity between updates, a new reply redraws one row, not the chat.
 */
/**
 * A chat's live bubble (M06): on while words are being written, and after the block is saved until the chat shows
 * the message it became (then it goes, so the message takes its place). Draws the chat again only when the bubble
 * comes, goes or is saved, not with every word.
 */
export function useLiveBubble(key: string, msgs: Message[]): LiveMeta {
  const meta = useLiveMeta(key);
  const id = meta.replacedBy;
  let shown = false;
  if (id) for (let i = msgs.length - 1; i >= 0 && !shown; i--) shown = msgs[i].id === id;
  // Before the paint, so its words never show twice: in the message and still in the working line.
  useLayoutEffect(() => {
    if (shown && id) dropLive(key, id);
  }, [shown, id, key]);
  return shown ? { on: false, replacedBy: id, note: meta.note } : meta;
}

/** The working line under a live bubble: what it is doing, never the words the bubble already shows. */
function liveLabel(live: LiveMeta, note: Message | undefined): string | undefined {
  if (!live.on) return undefined;
  return note && note.id !== live.replacedBy ? noteLine(note.text) : 'Writing reply';
}

/** A completed bubble chunk of a streaming reply: parsed once and never re-parsed while later chunks stream in. */
const FrozenLiveBlock = memo(
  function FrozenLiveBlock({ text, mentions }: { text: string; mentions?: string[] }) {
    return <Text text={text} reply mentions={mentions} />;
  },
  (a, b) => a.text === b.text && (a.mentions?.join('\n') || '') === (b.mentions?.join('\n') || ''),
);

/** The words being written (M06), drawn from the live store alone: only this bubble draws again as they come. */
export function LiveReply({ chatKey, mentions, className = '' }: { chatKey: string; mentions?: string[]; className?: string }) {
  const e = useLive(chatKey);
  // Parsed again at most ten times a second, however fast the words come.
  const throttled = useThrottled(e?.text || '', 100);
  // The saved block's whole text at once: it is what the message that takes its place shows.
  const text = e?.replacedBy ? e.text : throttled;
  const ref = useRef<HTMLDivElement>(null);
  // Before paint: the chat keeps its end in view (or your place) as the bubble grows (useStickToBottom).
  useLayoutEffect(() => void ref.current?.closest('.scroll')?.dispatchEvent(new Event('surfers-grew')), [text]);
  useGrow(ref, !!e && !!text.trim());
  if (!e || !text.trim()) return null;
  if (e.replacedBy) {
    return <div ref={ref} className={'reply live-reply' + className} data-live={chatKey} aria-live="off"><Text text={text} reply mentions={mentions} /></div>;
  }
  const { frozen, tail } = splitMarkdownBlocks(text);
  return (
    <div ref={ref} className={'reply live-reply' + className} data-live={chatKey} aria-live="off">
      {frozen.map((chunk, i) => <FrozenLiveBlock key={i} text={chunk} mentions={mentions} />)}
      {tail.trim() ? <Text text={tidyPartial(tail)} reply mentions={mentions} /> : null}
    </div>
  );
}

const Same = memo(function Same({ id, children }: { id: string; deps: unknown[]; children: ReactNode }) {
  countDraw('row:' + id);
  return <>{children}</>;
}, (a, b) => a.deps.length === b.deps.length && a.deps.every((x, i) => Object.is(x, b.deps[i])));

/** Floating round button centred above the dock when scrolled up; clicking glides back to the latest message. */
export function JumpDown({ show, onClick }: { show: boolean; onClick: () => void }) {
  const [shown, closing] = usePresence(show, 140);
  if (!shown) return null;
  return (
    <button
      type="button"
      className={'jump-down' + (closing ? ' closing' : '')}
      aria-label="Jump to latest message"
      data-tip="Jump to latest"
      onClick={onClick}
    >
      <Icon name="down" size={16} sw={2} />
    </button>
  );
}

type Anchor = { el: Element; y: number };


/** How far an element's top sits below the top of the scroll area's view. */
const offsetIn = (box: HTMLElement, el: Element) => el.getBoundingClientRect().top - box.getBoundingClientRect().top;

/**
 * What you are reading: the first message row that starts in view. When one row fills the whole view (a long reply),
 * the first thing that starts in view inside it, a few levels down, with the row itself as a fallback for when that
 * part is replaced. A row cut off at the top doesn't count: if it grows, what you read below it would move.
 */
function anchorsIn(box: HTMLElement): Anchor[] {
  const { top, bottom } = box.getBoundingClientRect();
  const out: Anchor[] = [];
  let rows = box.firstElementChild?.children;
  for (let depth = 0; rows && depth < 4; depth++) {
    const shown = [...rows].filter((r) => r.getBoundingClientRect().height > 0 && !/absolute|fixed/.test(getComputedStyle(r).position));
    const starts = shown.find((r) => r.getBoundingClientRect().top >= top - 0.5);
    if (starts && starts.getBoundingClientRect().top < bottom) {
      out.push({ el: starts, y: offsetIn(box, starts) });
      break;
    }
    const covers = shown.find((r) => r.getBoundingClientRect().bottom > top + 1);
    if (!covers) break;
    out.push({ el: covers, y: offsetIn(box, covers) });
    rows = covers.children;
  }
  return out;
}

/**
 * Puts the scroll area's scrollbar width on the chat as --sbw, so the message box lines up with the messages
 * when the scrollbar takes room. 0 with overlay scrollbars. Watches the messages too, because the scrollbar
 * appears when they first overflow, which doesn't resize the scroll area itself.
 */
export function useScrollbarWidth(box: { current: HTMLDivElement | null }) {
  useEffect(() => {
    const el = box.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    const set = () => host.style.setProperty('--sbw', `${el.offsetWidth - el.clientWidth}px`);
    const ro = new ResizeObserver(set);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    set();
    return () => ro.disconnect();
  }, [box]);
}

/** The agent's reply, when it is the last thing said in the chat. Only it shows a next step. */
function lastReplyId(msgs: Message[]): string {
  const last = [...msgs].reverse().find((m) => steers(m) || (m.role === 'assistant' && !m.progress));
  return last?.role === 'assistant' ? last.id : '';
}

/** Where a reply's choice card stands, for replies that have one. */
const choiceOf = (msgs: Message[], m: Message) => (chooseQuestion(m.text) !== null ? choiceState(msgs, m.id) : undefined);

/** The id of the newest message you sent, so the chat can follow your own messages. */
export function lastSentId(msgs: Message[]): string {
  // How many messages of yours, not the newest one's id: the saved copy taking the place of the one on its way
  // (pending-send.ts) is the same send, and must not take the chat back to the end after you scrolled up.
  let n = 0;
  for (const m of msgs) if (m.role === 'user') n++;
  return n ? 'sent:' + n : '';
}

/**
 * A task in a chat, like a thread in a team chat: its title and status, what it's doing or asks, small count pills
 * for what it made, and a replies line. A click opens it in the chat's place.
 */
/** The tag on a task the lead sent a message to rather than started (Message.cardSent). */
/** You wrote to the task after it finished. Its report belongs to that finish, so it doesn't follow the newer answer down. */
const answeredSince = (t: Task, msgs: Message[]) => !!t.readyAt && msgs.some((m) => steers(m) && m.at > t.readyAt!);

export function QuestionBody({ ctx, task, onComputer }: { ctx: Ctx; task: Task; onComputer?: () => void }) {
  const { view } = useAgents();
  const q = task.question!;
  const sending = usePendingAnswer(q.id);
  // Shows as sending at once and stays that way until the question is gone; only a failed send gives the buttons back.
  const answer = (a: string) => sendAnswer(q.id, a, () => api('POST', `/api/tasks/${task.id}/answer`, { questionId: q.id, answer: a }), (e) => ctx.run(() => Promise.reject(e)));
  const sendingProps = (a: string) => ({ disabled: sending !== undefined, 'aria-busy': sending === a || undefined, 'data-sending': sending === a || undefined });
  const currentAgent = task.agent || 'claude';
  const alt = q.kind === 'error' ? (view?.agents || []).find((a) => a.ready && a.id !== currentAgent) : undefined;
  const continueOn = (a: AgentId) =>
    ctx.run(async () => {
      await api('PATCH', `/api/tasks/${task.id}`, { agent: a });
      await api('POST', `/api/tasks/${task.id}/retry`);
    });
  if (q.kind === 'error' && q.signIn) {
    const other = (view?.agents || []).find((a) => a.ready && !a.expired && a.id !== currentAgent);
    return (
      <SignInCard
        ctx={ctx}
        agent={q.signIn}
        what="task"
        inline
        onRetry={() => api('POST', `/api/tasks/${task.id}/answer`, { questionId: q.id, answer: q.options[0] || 'Continue' })}
        alt={other && { id: other.id, label: `Continue on ${agentLabel(other.id)} instead`, run: () => continueOn(other.id) }}
      />
    );
  }
  if (q.kind === 'form') {
    return (
      <span className="row">
        <span className="card-line" style={{ flex: 1 }}>{replyText(q.text)}</span>
        <button className="btn small" onClick={(e) => (e.stopPropagation(), ctx.openTask(task.id))}>Answer</button>
      </span>
    );
  }
  if (q.kind === 'computer') {
    const takeOver = (e: React.MouseEvent) => {
      e.stopPropagation();
      startComputerHandoff({ projectId: task.projectId, taskId: task.id, questionId: q.id, site: q.computer?.site, reason: q.detail });
      if (onComputer) onComputer();
      else ctx.openBrowser();
    };
    return (
      <>
        <b style={{ overflowWrap: 'anywhere' }}>{q.text}</b>
        {q.detail && <span className="muted" style={{ overflowWrap: 'anywhere' }}>{q.detail}</span>}
        <span className="answers">
          <button className="btn small" data-take-over onClick={takeOver}>
            {q.computer?.site ? 'Take over to sign in' : 'Take over'}
          </button>
          <button className="btn small quiet" {...sendingProps('Done — hand back')} onClick={(e) => (e.stopPropagation(), void answer('Done — hand back'))}>Done, hand back</button>
          <button className="btn small quiet" {...sendingProps('Skip for now')} onClick={(e) => (e.stopPropagation(), void answer('Skip for now'))}>Skip for now</button>
        </span>
      </>
    );
  }
  return (
    <>
      <span style={{ overflowWrap: 'anywhere' }}>{q.text}</span>
      {q.detail && <span className="cmd">{q.detail}</span>}
      {(q.options.length > 0 || alt) && (
        <span className="answers">
          {q.options.map((o, i) => (
            <button
              key={o}
              // A choice between answers has no favourite; allowing, continuing and trying again do.
              className={'btn small' + (q.kind === 'question' && !q.step ? ' quiet' : i > 0 ? ' quiet' : '')}
              {...sendingProps(o)}
              onClick={(e) => (e.stopPropagation(), void answer(o))}
            >
              {o}
            </button>
          ))}
          {alt && (
            <button
              className="btn small quiet"
              disabled={sending !== undefined}
              onClick={(e) => (e.stopPropagation(), void continueOn(alt.id))}
            >
              <AgentMark id={alt.id} />Continue on {agentLabel(alt.id)} instead
            </button>
          )}
        </span>
      )}
    </>
  );
}

/** A finished job's result as an icon: passed green check, stopped grey stop, failed red x. */
const JOB_END_ICON: Record<string, string> = { done: 'circle-check', stopped: 'circle-stop', failed: 'circle-x' };

/** What a task's background jobs ended with. While one runs, the strip over the message box shows that instead. */
function JobsPill({ jobs, open, onToggle }: { jobs: BackgroundJob[]; open: boolean; onToggle: () => void }) {
  const last = jobs[jobs.length - 1];
  const label = jobs.length === 1 ? last.label : `${jobs.length} jobs`;
  const ended = last.status === 'done' ? 'Passed' : last.status === 'stopped' ? 'Stopped' : 'Failed';
  return (
    <>
      <button className="pill" aria-haspopup="dialog" aria-expanded={open} onClick={onToggle} aria-label={`${label}, ${ended}`}>
        <Icon name="terminal" size={14} />
        <span className="pill-job-label">{label}</span>
        <Icon name={JOB_END_ICON[last.status] || 'circle-x'} size={14} className={'pill-job-end ' + last.status} label={ended} />
      </button>
      {open && (
        <div className="pop jobs-pop" data-pop role="group" aria-label="Background jobs">
          {jobs.map((j) => (
            <div key={j.id} className="job-row">
              <div className="job-top">
                <span className="job-title"><Icon name={j.status === 'done' ? 'check' : 'close'} size={13} /><b>{j.label}</b></span>
                <span className="job-meta">{`${j.status} · ${waitDuration((j.endedAt || j.startedAt) - j.startedAt)}`}</span>
              </div>
              <div className="job-cmd">{j.command}</div>
              {j.tail && <pre className="job-tail">{j.tail}</pre>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** The task's pills over its message box: its background jobs, computer, and the artifacts it showed. Its changes are a
 * button at the end of its talk (NextCard). */
function TaskPills({ ctx, task, msgs, onComputer }: { ctx: Ctx; task: Task; msgs: Message[]; onComputer?: () => void }) {
  const [open, setOpen] = useState<'' | 'jobs' | 'artifacts' | 'apps'>('');
  const ref = useOutside(!!open, () => setOpen(''));
  const jobs = (ctx.snap.jobs || []).filter((j) => j.taskId === task.id);
  const hasJobs = jobs.length > 0 && !jobs.some((j) => j.status === 'running');
  const project = ctx.snap.projects.find((p) => p.id === task.projectId);
  useComputerExpiry([task]);
  const hasComputer = !!(project?.computer && onComputer);
  const livePc = hasComputer && usingComputer(task);
  // A group thread's task shows the thread's pills instead; Apps belong to the bot's own chats.
  const hasApps = !task.threadId && botApps(appMessages(ctx.snap.messages), task.projectId).length > 0;
  if (!hasJobs && !hasApps && !hasComputer && !msgs.some((m) => m.role === 'artifact')) return null;
  return (
    <div className="pills" ref={ref}>
      {hasJobs && <JobsPill jobs={jobs} open={open === 'jobs'} onToggle={() => setOpen(open === 'jobs' ? '' : 'jobs')} />}
      {hasComputer && (
        <button className="pill pill-ic" data-computer-pill onClick={onComputer} aria-label={livePc ? 'Computer, in use now' : 'Computer'} data-tip={livePc ? 'Computer · in use now' : 'Computer'}>
          {livePc && <span className="g-livedot" aria-hidden="true" />}
          <Icon name="monitor" size={14} />
          <span className="pill-word">Computer</span>
        </button>
      )}
      {hasApps && <AppsPill messages={ctx.snap.messages} projectId={task.projectId} chat={'task:' + task.id} open={open === 'apps'} onToggle={() => setOpen(open === 'apps' ? '' : 'apps')} onClose={() => setOpen('')} />}
      <ArtifactsPill msgs={msgs} open={open === 'artifacts'} onToggle={() => setOpen(open === 'artifacts' ? '' : 'artifacts')} onClose={() => setOpen('')} />
    </div>
  );
}

function Pills({ ctx, project, msgs }: { ctx: Ctx; project: Project; msgs: Message[] }) {
  // No Tasks pill (owner, 2026-12-19): the work is the cards in this chat, and the crew's sidebar line counts it.
  const [open, setOpen] = useState<'' | 'artifacts' | 'apps'>('');
  const ref = useOutside(!!open, () => setOpen(''));
  // A bot's work for a group thread shows in that thread only.
  const going = ctx.snap.tasks.filter((t) => t.projectId === project.id && t.status !== 'done' && !t.threadId);
  useComputerExpiry(going);
  const livePc = !!project.computer && going.some((t) => usingComputer(t));
  return (
    <div className="pills" ref={ref}>
      {project.computer && (
        <button className="pill pill-ic" data-computer-pill onClick={() => ctx.openBrowser()} aria-label={livePc ? 'Computer, in use now' : 'Computer'} data-tip={livePc ? 'Computer · in use now' : 'Computer'}>
          {livePc && <span className="g-livedot" aria-hidden="true" />}
          <Icon name="monitor" size={14} />
          <span className="pill-word">Computer</span>
        </button>
      )}
      <AppsPill messages={ctx.snap.messages} projectId={project.id} chat={'lead:' + project.id} open={open === 'apps'} onToggle={() => setOpen(open === 'apps' ? '' : 'apps')} onClose={() => setOpen('')} />
      <ArtifactsPill msgs={msgs} open={open === 'artifacts'} onToggle={() => setOpen(open === 'artifacts' ? '' : 'artifacts')} onClose={() => setOpen('')} />
    </div>
  );
}

/** Your message: attached files above the bubble, then the text. The time is in the … menu beside it. */
export function UserMessage({ m, className = '', names, onLink, thread, mentions, agent, children }: { m: Message; className?: string; /** In a group: who reacted, by id. */ names?: (botId: string) => string; /** The AI it went to, when it may be read mid-work. */ agent?: AgentId; onLink: (url: string, where: 'here' | 'external') => void; thread?: ThreadAction; mentions?: string[]; children?: ReactNode }) {
  const files = m.attachments?.length ? <SentFiles projectId={m.projectId} files={m.attachments} /> : null;
  const words = useRef<HTMLDivElement>(null);
  useLift(words, m.text, isPendingId(m.id));
  // What you typed is markdown (the box formats it as you go), so it shows formatted here too.
  const bubble = m.text ? <div ref={words} className="bubble"><Text text={m.text} breaks mentions={mentions} onLink={onLink} /><MessageActions text={m.text} at={m.at} thread={thread} mine /><Reactions m={m} names={names} /></div> : null;
  const meta = m.waiting ? <span className="waiting-line" role="status">Waiting to send</span> : null;
  return <div className={'user-msg' + className} data-msg={m.id}>{files}{bubble}<ScheduledLine m={m} />{agent && <WaitLine m={m} agent={agent} />}<LaterLine m={m} />{meta}<TapStatus m={m} />{children}<TapLand k={m.idempotencyKey} />{!isPendingId(m.id) && <Under at={m.at} />}</div>;
}

// ---------- task ----------

/**
 * Top left of the header: back to the lead (from a task) or to the chat (from Memory, Board or the large
 * sandbox). The project's avatar carries the lead's unread count; the name is left out because the sidebar already
 * highlights the project. Hover shows the lead's last reply.
 */
export function BackButton({ ctx, project, leadNew, onBack, toChat }: { ctx: Ctx; project: Project; leadNew: number; onBack: () => void; toChat?: boolean }) {
  let last = '';
  const chat = leadMessages(ctx.snap.messages, project.id);
  for (let i = chat.length - 1; i >= 0; i--) {
    const m = chat[i];
    if (m.role === 'assistant' && !m.progress && m.text.trim()) {
      last = m.text.trim();
      break;
    }
  }
  const peek = last ? replyText(last) : '';
  const name = toChat ? 'chat' : project.name;
  return (
    <button className="task-back" aria-label={`Back to ${name}${leadNew ? `, ${leadNew} new` : ''}`} onClick={onBack}>
      <Icon name="back" size={16} />
      <span className="task-back-av">
        <ProjectAvatar project={project} size={24} />
        {leadNew > 0 && <Badge n={leadNew} over />}
      </span>
      <span className="task-peek" role="tooltip">
        <small>{project.name}{leadNew ? ` · ${leadNew} new` : ''} · {keys('⌘[')} to go back</small>
        {peek && <span>{peek.length > 240 ? peek.slice(0, 240).trimEnd() + '…' : peek}</span>}
      </span>
    </button>
  );
}

/** An open task takes the lead's place in the sheet; its back button and title live in the header (frame.tsx). */
export const TaskPane = memo(function TaskPane({ ctx, taskId, onComputer }: { ctx: Ctx; taskId: string; onComputer?: () => void }) {
  countDraw('task:' + taskId);
  const t = ctx.snap.tasks.find((x) => x.id === taskId);
  useComputerExpiry(t ? [t] : []);
  // A long task works on its newest part only, and on more as you scroll up (useTail).
  const tail = useTail('task:' + taskId, taskMessages(ctx.snap.messages, taskId));
  const all = withPending(tail.msgs, usePendingSends('task:' + taskId, ctx.snap).pending, t?.projectId || '', { taskId });
  // Progress notes fold away, as in the lead chat. While it waits on you, what it wrote shows as it is.
  const prog = progressLayout(all, !!t?.busy && !t.question);
  // A background job's report goes in the activity row of the turn it started, not in the list.
  const reports = jobLayout(all);
  const msgs = prog.hidden.size || reports.hidden.size ? all.filter((m) => !prog.hidden.has(m.id) && !reports.hidden.has(m.id)) : all;
  // The reply being written (M06), until the chat draws the message it became.
  const writing = useLiveBubble('task:' + taskId, msgs);
  const making = useMaking('task:' + taskId, msgs);
  const lastReply = lastReplyId(msgs);
  const beside = usePrWorkspaceOpen('task:' + taskId);
  const { box, away, jumpToBottom } = useStickToBottom(taskId, lastSentId(msgs), '', !!t?.busy);
  useScrollbarWidth(box);
  const hasRuns = msgs.some((m) => m.role === 'run');
  // Only what is said while you look comes in with a movement; a reply you saw being written is there already.
  const opened = useRef({ id: taskId, at: Date.now(), written: new Set<string>() });
  if (opened.current.id !== taskId) opened.current = { id: taskId, at: Date.now(), written: new Set() };
  if (writing.replacedBy && !writing.note) opened.current.written.add(writing.replacedBy);
  const fresh = (m: Message) => m.at > opened.current.at && !opened.current.written.has(m.id);
  const artMsgs = withEarlier(tail.before, msgs);
  const arts = layoutAfter(tail.before, artMsgs);
  // A long task draws its newest part, and earlier items as you scroll up.
  const from = useShownFrom(taskId, arts.order.map((m) => m.id), box, '', tail);
  if (!t) return null;
  const project = ctx.snap.projects.find((x) => x.id === t.projectId);
  const prs = taskPrs(ctx.snap, t.id);
  const lastMine = lastOfYours(taskMessages(ctx.snap.messages, t.id));
  const offer = (key: string) => (label: string): Tap => ({ chat: 'task:' + t.id, key, label, text: label, run: () => api('POST', `/api/tasks/${t.id}/messages`, { text: label, idempotencyKey: key }), stale: () => staleStep(t.id, label) });
  const step = (label: string) => offer(tapKey.step(t.id, lastMine, label))(label);
  const next = nextCardPlace(t, msgs);
  // What it changed, one press away whatever the task is doing; while the changes stand beside this chat they have the
  // only Merge.
  const pr = prs.find((x) => x.state === 'open') || prs[0];
  const changes = prs.length || hasChanges([t]) ? { open: () => openPrWorkspace('task:' + t.id), tip: pr ? `${prLabel(pr)} · ${prStatus(pr)}` : 'Not in a pull request yet' } : undefined;
  const steps = (next && t.nextSteps) || [];
  const toMerge = takesSteps(t) && t.status !== 'done' && !steps.some((x) => stepAction(x.label) === 'merge') ? mergeable(prs) : undefined;
  const nextCard = <NextCard steps={steps} tap={step} changes={changes} beside={beside} merge={toMerge && { tap: mergeTap(t, toMerge), tip: 'Asks the crew to merge ' + prLabel(toMerge) }} />;
  // Handoff and crew-talk rows show other crew members' names and faces, not what they are doing.
  const crewKey = JSON.stringify(ctx.snap.projects.map((p) => [p.id, p.name, p.avatar, p.face]));
  const ranFor = runsUnder(msgs);
  const saysTook = new Set([...ranFor.values()].map((m) => m.id));
  // What each row shows besides its message, so it draws again only when one of these changed (Same).
  const depsOf = (m: Message): unknown[] => {
    const n = prog.notes.get(m.id);
    return [m, making.waits === m.id, arts.hidden.has(m.id), arts.older.has(m.id), arts.version.get(m.id), ranFor.get(m.id), saysTook.has(m.id), m.id === ends?.id, ...(reports.jobs.get(m.id) || []), m.id === lastReply, next?.replyId === m.id ? JSON.stringify([next, t.nextSteps, changes?.tip, beside, toMerge?.id]) : '', t.status, t.threadId, m.role === 'user' ? agent : '', m.role === 'user' ? crewKey : '', n?.length, n?.[n.length - 1], m.role === 'run' && m.run?.live ? t.appStep : '', m.role === 'run' && m.run?.live ? prog.live?.id : '', m.role === 'run' && m.run?.live ? prog.live?.text : '', m.role === 'run' && !!m.run?.live && writing.on, arts.hidden.has(m.id), arts.version.get(m.id), arts.older.has(m.id), m.role === 'assistant' ? JSON.stringify(choiceOf(msgs, m) ?? null) : '', ctx.acc, m.handoff || m.talk ? crewKey : null];
  };
  const withStamp = (m: Message, stamp: string, item: React.ReactNode) => [
    stamp ? <div key={'at-' + m.id} className="stamp">{stamp}</div> : null,
    item && <Same key={m.id} id={m.id} deps={depsOf(m)}>{item}</Same>,
  ];
  const taskHealthAlert = !!t.liveHealth && t.liveHealth.phase !== 'active';
  // One working line: while the live run ends the chat, the app's own step ("Wrapping up") shows as that run's
  // line, not as a second line under it.
  const runAtEnd = runShowsAtEnd(msgs);
  const stepInRun = runAtEnd && t.appStep ? t.appStep + '…' : undefined;
  const live = t.busy && !t.question && (!runAtEnd || taskHealthAlert) && project;
  const running = (ctx.snap.jobs || []).filter((j) => j.taskId === t.id && j.status === 'running');
  const agent = t.agent || 'claude';
  const takesNow = LIVE_AGENTS.has(agent);
  const works = t.busy || t.status === 'working';
  const report = reviewsInThread(t) && !answeredSince(t, msgs) && (t.status === 'ready' || t.status === 'done') && !!t.report;
  // The buttons in a row of their own at the end of the talk. Right under the last reply, that reply's time goes under
  // them, not behind them.
  const endRow = !next?.replyId && (steps.length > 0 || !!changes || !!toMerge);
  const lastItem = arts.order[arts.order.length - 1];
  const ends = endRow && lastItem?.role === 'assistant' && !t.question && !report && !writing.on && !live && !t.appStep ? lastItem : undefined;
  return (
    <section className="col task-focus" aria-label="Task">
      <div className="chatbody">
        <div ref={box} className="scroll">
          <div className="chatcol feed">
            <StillFaces>
            <BriefCard taskId={t.id} text={t.brief} from={project?.name} />
            {t.workflow && <TaskSteps ctx={ctx} task={t} />}
            <ChecklistCard task={t} />
            {t.steps.length > 0 && !hasRuns && (
              <div className="steps">
                {t.steps.map((s, i) => (
                  <span key={i} className="step"><Icon name="check" size={14} sw={1.8} />{s}</span>
                ))}
              </div>
            )}
            {arts.order.slice(from).flatMap((m, j) => withStamp(m, dayBefore(arts.order, from + j), m.role === 'run' ? (
                m.run ? (m.run.live ? <LiveRunBlock key={m.id} cat={project && avatarOf(project)} chatKey={'task:' + taskId} run={m.run} replying={writing.on} waiting={!!t.question} fixed={t.question ? 'Waiting for your answer' : stepInRun} fallback={prog.live ? noteLine(prog.live.text) : undefined} notes={prog.notes.get(m.id)} jobs={reports.jobs.get(m.id)} /> : <RunBlock key={m.id} id={m.id} run={m.run} notes={prog.notes.get(m.id)} jobs={reports.jobs.get(m.id)} under={saysTook.has(m.id)} />) : null
              ) : m.role === 'user' ? (
                <UserMessage key={m.id} m={m} agent={agent} className={isPendingId(m.id) ? ' pending' : ''} mentions={t.threadId ? undefined : ctx.snap.projects.filter((p) => p.id !== t.projectId).map((p) => p.name)} onLink={(u, w) => ctx.openLink(m.projectId, u, w)} />
              ) : m.role === 'system' ? (
                m.app ? <AppLine key={m.id} m={m} /> : m.handoff ? <HandoffLine key={m.id} ctx={ctx} m={m} /> : <p key={m.id} className={'sys' + (/^(Reopened|Picked up again)( · |$)/.test(m.text) ? ' sys-mid' : '')}>{m.text}</p>
              ) : m.role === 'memory' ? (
                m.memory ? <MemoryLine key={m.id} ctx={ctx} m={m} /> : null
              ) : m.role === 'data' ? (
                m.dataChange ? <DataLine key={m.id} ctx={ctx} m={m} /> : null
              ) : m.role === 'talk' ? (
                m.talk ? <CrewTalkCard key={m.id} ctx={ctx} m={m} /> : null
              ) : m.role === 'image' ? (
                <MadeImage key={m.id} m={m} run={ctx.run} />
              ) : m.role === 'artifact' ? (
                arts.hidden.has(m.id) ? null : <ArtifactCard key={m.id} m={m} version={arts.version.get(m.id)} updated={arts.older.has(m.id)} fresh={fresh(m)} waits={making.waits === m.id} onReady={making.ready} />
              ) : m.role === 'form' ? (
                m.form ? <FormCard key={m.id} ctx={ctx} m={m} closed={t.status === 'done'} /> : null
              ) : (
                // Writing to a Done task reopens it, so its last reply's buttons still work.
                <GrownReply key={m.id} fresh={fresh(m)} className={'reply' + (fresh(m) ? ' fresh' : '')} data-msg={m.id}><Text text={m.text} reply choice={choiceOf(msgs, m)} onChoose={offer(tapKey.pick(m.id))} onLink={(u, w) => ctx.openLink(m.projectId, u, w, true)} onFile={(href, action) => ctx.openFile({ projectId: m.projectId, taskId: t.id, href, action })} actions={{ react: reactOf(m), at: m.at, onInspect: inspectOf(ctx, m) }} />{next?.replyId === m.id && nextCard}{m.id !== ends?.id && <Under at={m.at} run={ranFor.get(m.id)} />}</GrownReply>
              )))}
            {t.question && t.question.kind !== 'form' && <div className="qblock"><QuestionBody ctx={ctx} task={t} onComputer={onComputer} /></div>}
            {report && <TaskReport ctx={ctx} task={t} />}
            {writing.on && <LiveReply chatKey={'task:' + t.id} />}
            {making.page && <MakingCard key={'making-' + making.page.n} page={making.page} />}
            {live && (!writing.on || (t.liveHealth && t.liveHealth.phase !== 'active')) && (
              <LiveActivity
                chatKey={'task:' + taskId}
                liveOn={writing.on}
                prefixLabel={t.appStep ? t.appStep + '…' : liveLabel(writing, prog.live)}
                fallbackNote={prog.live ? noteLine(prog.live.text) : undefined}
                fallbackLabel="Thinking"
                project={project}
                agent={t.agent || 'claude'}
                health={t.liveHealth}
                onRetry={() => void ctx.run(() => api('POST', `/api/tasks/${t.id}/retry`))}
                onSwitch={(a) => void ctx.run(async () => {
                  await api('PATCH', `/api/tasks/${t.id}`, { agent: a });
                  await api('POST', `/api/tasks/${t.id}/retry`);
                })}
              />
            )}
            {/* The turn is over but the app is still at work for it (saving, checking its pull request): say so. */}
            {t.appStep && !live && <div className="reply app-step-row"><AppStepLine step={t.appStep} /></div>}
            {/* No reply to hang it under (it works, asks, or has nothing to offer but its changes): the row ends the talk. */}
            {endRow && <div className="reply task-end">{nextCard}{ends && <Under at={ends.at} run={ranFor.get(ends.id)} />}</div>}
            {project?.computer && usingComputer(t) && onComputer && <ComputerCard bot={project} onOpen={onComputer} />}
            </StillFaces>
          </div>
        </div>
        <div className="dock">
          <JumpDown show={away} onClick={jumpToBottom} />
          <NotesTray ctx={ctx} t={t} />
          <TaskPills ctx={ctx} task={t} msgs={artMsgs} onComputer={onComputer} />
          <QueueTray
            items={(ctx.snap.queued || []).filter((q) => q.taskId === t.id && yoursToSee(q))}
            tasks={ctx.snap.tasks.filter((x) => x.projectId === t.projectId)}
            busy={works}
            reader={takesNow ? undefined : agentLabel(agent)}
            onSendNow={(id) => void ctx.run(() => api('POST', `/api/queued/${id}/send-now`))}
            onEdit={async (id, text) => { await ctx.run(() => api('PATCH', `/api/queued/${id}`, { text })); }}
            onCancel={(id) => void ctx.run(() => api('DELETE', `/api/queued/${id}`)).then((ok) => ok && toast('Removed from queue'))}
            onResume={() => void ctx.run(() => api('POST', `/api/tasks/${t.id}/queue/resume`))}
          />
          <RunningStrip jobs={running} onStop={(id) => void ctx.run(() => api('POST', `/api/jobs/${id}/stop`))} />
          <Composer
            placeholder={t.question?.kind === 'question' ? 'Or type another answer' : t.question?.kind === 'permission' ? 'Or tell it what to do instead' : t.question?.kind === 'form' ? 'Or type a message instead' : t.busy && !takesNow ? 'Type a follow-up (queues next)' : t.status === 'done' ? 'Add to this task. It picks up where it left off' : 'Message this task'}
            draftKey={'task:' + t.id}
            projectId={t.projectId}
            mentions={t.threadId ? undefined : crewMentionables(ctx, t.projectId)}
            busy={works}
            live={takesNow}
            onLater={works && !t.question && (takesNow || !t.busy) ? (text, attachments) => ctx.run(() => api('POST', `/api/tasks/${t.id}/messages`, { text, attachments, mode: 'after' })) : undefined}
            openTasks={ctx.snap.tasks.filter((x) => x.projectId === t.projectId && x.id !== t.id && x.status !== 'done' && x.status !== 'ready')}
            onStop={() => void ctx.run(() => api('POST', `/api/tasks/${t.id}/stop`))}
            next={taskNext(ctx, t)}
            onSend={(text, attachments) => {
              const go = () => ctx.run(() => api('POST', `/api/tasks/${t.id}/messages`, { text, attachments }));
              // An AI that can't read while it works has it wait over the box instead, so nothing shows in the chat yet.
              return works && !takesNow ? go() : sendShown(ctx.snap, 'task:' + t.id, text, attachments, go);
            }}
            onSchedule={(text, attachments, choice) => ctx.run(() => api('POST', `/api/tasks/${t.id}/queued`, { text, attachments, ...choice }))}
          />
        </div>
        <ArtifactWindow chat={'task:' + t.id} msgs={artMsgs} snap={ctx.snap} onSend={(text) => ctx.run(() => api('POST', `/api/tasks/${t.id}/messages`, { text }))} onLink={(u, w) => ctx.openLink(t.projectId, u, w, true)} />
        <PrWorkspaceHost
          ctx={ctx}
          chat={'task:' + t.id}
          prs={prs}
          allPrs={projectOpenPrs(ctx.snap, t.projectId)}
          tasks={[t]}
          ask={(taskId, prId, what, text) => prTap({ id: taskId }, prId, what, text, taskId === t.id ? undefined : 'Sent to the crew')}
        />
      </div>
    </section>
  );
});

/**
 * An open task. It takes its crew's chat's place (owner's pick 2026-12-07): the whole chat area, with Back to the
 * crew's chat in its header. What it made opens beside it, so you can read and reply while looking at it.
 */
export function TaskPanel({ ctx, stable, taskId, computer, panelOpen, onPill, onComputer, onLargeComputer, work, onClose }: {
  ctx: Ctx;
  stable: Ctx;
  taskId: string;
  computer?: boolean;
  /** The side panel (Details, Board, Computer) is open beside the task; the pill opens and closes it. */
  panelOpen?: boolean;
  onPill?: () => void;
  onComputer?: (on: boolean) => void;
  onLargeComputer?: () => void;
  /** The word Work, while the column beside it isn't out. */
  work?: ReactNode;
  onClose: () => void;
}) {
  const t = ctx.snap.tasks.find((x) => x.id === taskId);
  const project = t ? ctx.snap.projects.find((p) => p.id === t.projectId) : undefined;
  const showComputer = !!(computer && project);
  const onComputerRef = useRef(onComputer);
  onComputerRef.current = onComputer;
  const openTaskComputer = useCallback(() => {
    closeArtifactFor('task:' + taskId);
    onComputerRef.current?.(true);
  }, [taskId]);
  useEffect(() => closeOnLeave(() => closeArtifactFor('task:' + taskId)), [taskId]);
  useEscape(showComputer, () => {
    onComputer?.(false);
    return true;
  });
  if (!t) return null;
  const agent = t.agent || 'claude';
  return (
    <>
      <aside className="g-panel task-panel g-promoted" aria-label={'Task: ' + t.title}>
        {/* Like its crew's chat header: Back on the left, a centred pill that opens the side panel, More on the right. */}
        <header className="g-phead" data-pane="" data-tauri-drag-region={drag('deep')}>
        <div className="head-side">
        {showComputer ? (
          <button className="iconbtn" aria-label="Back to the task" data-tip="Back to the task" onClick={() => onComputer?.(false)}>
            <Icon name="back" size={16} />
          </button>
        ) : project ? (
          // A round back button: the Chat tab right under it already names the crew.
          <button className="g-back iconbtn" aria-label={`Back to ${project.name}`} data-tip={`Back to ${project.name}  ${keys('⌘[')}`} onClick={onClose}>
            <Icon name="back" size={16} />
          </button>
        ) : null}
        </div>
        <button
          className="g-ptitle task-pill"
          aria-label={showComputer ? project.name + "'s computer" : `${t.title}, ${STATUS_LABEL[t.status]}, ${agentLabel(agent)}, crew member settings`}
          aria-expanded={!!panelOpen}
          aria-controls="side-panel"
          onClick={onPill}
          onContextMenu={onMenu(() => taskMenu(ctx, t))}
        >
          {!showComputer && <span className="g-pmeta"><JobMark t={t} usage={ctx.snap.usage} /></span>}
          <b>{showComputer ? project.name + "'s computer" : t.title}</b>
        </button>
        <div className="head-side head-end">
        {t.status !== 'done' && (
          <button
            className="iconbtn"
            aria-label="More"
            aria-haspopup="menu"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const items: MenuItem[] = [];
              if (t.busy || t.status === 'working') items.push({ label: 'Stop task', run: () => void ctx.run(() => api('POST', `/api/tasks/${t.id}/stop`)) });
              items.push({ label: 'Mark as resolved', run: () => resolveTask(ctx, t) });
              openMenu(r.right - 220, r.bottom + 6, items, e.currentTarget);
            }}
          >
            <Icon name="more" size={16} />
          </button>
        )}
        {work}
        </div>
      </header>
      {showComputer ? (
        <PanelComputer ctx={ctx} bot={project} tasks={[t]} onLarge={onLargeComputer} />
      ) : (
        <TaskPane ctx={stable} taskId={t.id} onComputer={project?.computer ? openTaskComputer : undefined} />
      )}
      </aside>
    </>
  );
}

/**
 * What the crew member asked the job to do, folded to one line (owner's pick, 2026-12-22: it is long, and what the job
 * says is what you came for). A click opens it in full.
 */
function BriefCard({ taskId, text, from }: { taskId: string; text: string; from?: string }) {
  const head = from ? `Brief from ${from}` : 'Brief';
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [taskId]);
  if (!open) {
    return (
      <button className="brief folded" aria-expanded={false} aria-label={head + '. Show it'} onClick={() => setOpen(true)}>
        {head}
        <Icon name="fwd" size={14} sw={1.6} />
      </button>
    );
  }
  return (
    <div className="brief">
      <button className="brief-head" aria-expanded={true} aria-label="Fold the brief" onClick={() => setOpen(false)}>
        <small>{head}</small>
        <Icon name="chev" size={14} sw={1.6} />
      </button>
      <div className="brief-text">{showOutside(text)}</div>
    </div>
  );
}

/** The model a chat or task runs on: its name (with effort), whether its AI is connected, and how to change it. */
function useModelChoice(ctx: Ctx, agent: AgentId, model: string, effort: Effort, path: string) {
  const agents = useAgents();
  const list = modelsOf(agents.view, agent);
  const m = model ? list.find((x) => x.id === model) : defaultModel(list);
  const v = agents.view?.agents.find((x) => x.id === agent);
  const patch = (b: object) => ctx.run(() => api('PATCH', path, b));
  const pick = (a: AgentId, id: string) => void patch(a === agent ? { model: id, effort: pickEffort(list.find((x) => x.id === id), effort) } : { agent: a, model: id });
  const name = modelName(agent, model, list) + (m && m.efforts.length > 0 ? ` · ${effortLabel(effort)}` : '');
  return { name, off: !!v && !v.ready, patch, pick };
}

/**
 * Agent, model and effort, as the Agent row of the side panel's Details: the menu opens down under the row.
 * (In the message box the same menu sits one step into the + menu, see ModelStep.)
 */
export function ModelPicker({ ctx, agent, model, effort, path, note }: {
  ctx: Ctx;
  agent: AgentId;
  model: string;
  effort: Effort;
  /** Where the change is saved: the project (lead and bot chat) or the task. */
  path: string;
  note: string;
}) {
  const [open, setOpen] = useState(false);
  // Fixed to the window under the row, so the panel's scrolling doesn't clip the menu.
  const [at, setAt] = useState<React.CSSProperties | undefined>();
  const ref = useOutside(open, () => setOpen(false));
  const [shown, closing] = usePresence(open, 100);
  const { name, off, patch, pick } = useModelChoice(ctx, agent, model, effort, path);
  return (
    <div ref={ref} className="ps-cell">
      <button
        type="button"
        className="grow ps-row"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`AI: ${agentLabel(agent)}, ${name}. Change`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          // Under the row, or above it when a short window has more room there; the menu is never taller than its room.
          const below = window.innerHeight - r.bottom - 14;
          const up = below < MENU_FULL && r.top - 14 > below;
          setAt({
            position: 'fixed',
            ...(up ? { top: 'auto', bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
            right: window.innerWidth - r.right,
            left: 'auto',
            width: Math.min(380, r.width),
            ...({ '--tm-room': (up ? r.top - 14 : below) - 12 + 'px' } as React.CSSProperties),
          });
          setOpen(!open);
        }}
        data-model-picker={agent}
      >
        <span className="lbl">AI</span>
        <span className={'ps-val' + (off ? ' off' : '')}><span>{name}</span></span>
        <Icon name="chev" size={14} />
      </button>
      {shown && (
        <div className={'menu tm-menu' + (closing ? ' closing' : '')} data-pop role="dialog" aria-label="Agent and model" style={at}>
          <ModelMenu ctx={ctx} agent={agent} model={model} effort={effort} note={note} onPick={(a, id) => (pick(a, id), setOpen(false))} onEffort={(e) => void patch({ effort: e })} onClose={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

/** The model's name inside the message box, and nothing else until its plan runs short: then a small ring says so. */
function ModelChip({ ctx, agent, model, effort, path }: { ctx: Ctx; agent: AgentId; model: string; effort: Effort; path: string }) {
  const { name, off } = useModelChoice(ctx, agent, model, effort, path);
  return (
    <>
      <span className={'model-chip-t' + (off ? ' off' : '')} data-model-picker={agent}>{name}</span>
      <ModelUsageRing ctx={ctx} agent={agent} />
    </>
  );
}

/** The model menu, opening directly above the inline model chip. Picking a model closes it, as any menu; the effort goes along with a model, so picking that doesn't. */
function ModelStep({ ctx, agent, model, effort, path, note, onClose }: { ctx: Ctx; agent: AgentId; model: string; effort: Effort; path: string; note: string; onClose: () => void }) {
  const { patch, pick } = useModelChoice(ctx, agent, model, effort, path);
  return <ModelMenu ctx={ctx} agent={agent} model={model} effort={effort} note={note} onPick={(a, id) => (pick(a, id), onClose())} onEffort={(e) => void patch({ effort: e })} onClose={onClose} />;
}

/** The message box's inline model chip (beside Send) and quiet limit strip (only when this AI is at its limit). */
function nextControls(ctx: Ctx, agent: AgentId, model: string, effort: Effort, path: string, note: string): NextControls {
  const u = chipUsageInfo(ctx.snap.usage?.[agent], Date.now(), agent);
  return {
    chip: <ModelChip ctx={ctx} agent={agent} model={model} effort={effort} path={path} />,
    label: `Model (${agentLabel(agent)}): ${model || 'default'}, ${effort}`,
    usageTone: u && u.state !== 'ok' ? u.state : undefined,
    tip: u?.tip,
    menu: (close) => <ModelStep ctx={ctx} agent={agent} model={model} effort={effort} path={path} note={note} onClose={close} />,
    limit: (onSwitch) => (
      <>
        <UpdateStrip ctx={ctx} agent={agent} />
        <LimitStrip ctx={ctx} agent={agent} onSwitch={onSwitch} />
      </>
    ),
  };
}

/** Short effort names, so every level fits on one line of the picker's switch. */
const EFFORT_SHORT: Partial<Record<Effort, string>> = { medium: 'Med', xhigh: 'X-High' };

/** The picker's effort switch: one button per level the model offers. */
function EffortSeg({ value, stops, onChange }: { value: Effort; stops: Effort[]; onChange: (e: Effort) => void }) {
  const list = ALL_EFFORTS.filter((e) => stops.includes(e.id));
  return (
    <div className="tm-eff">
      <span>Effort</span>
      <div className="tm-seg" role="radiogroup" aria-label="Effort">
        {list.map((e) => (
          <button key={e.id} type="button" role="radio" aria-checked={e.id === value} aria-label={e.label} title={e.label} className={e.id === value ? 'on' : ''} onClick={() => onChange(e.id)}>
            {EFFORT_SHORT[e.id] || e.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The model menu at its tallest, with its padding (.tm-frame.tall in styles.css). */
const MENU_FULL = 432;
/** With this many logos the menu needs its taller size to show them all. */
const TALL_FROM = 8;

/**
 * The inside of every model menu: the connected AIs' logos down the left, the open one's models beside them, its plan
 * limits, and the effort of the model in use (owner's pick, 2026-12-27). Pressing a logo only shows that AI's models;
 * nothing changes until you press a model, so another AI's model is two presses away with no step back. The menu keeps
 * one size whatever is in it, so nothing moves under the pointer. AIs that aren't connected are left out (the current
 * one stays, offering Connect, so you can see why).
 * Arrow keys: up and down go through the models, left goes to the logos, where up and down show each AI.
 * Opening it asks each connected AI for its models when its list is over a minute old (cheap: each program answers
 * from its own cache), so a plan change shows up without waiting for the 5-minute check.
 */
export function ModelMenu({ ctx, agent, model, effort, note, onPick, onEffort, onClose, def }: {
  ctx: Pick<Ctx, 'openSettings'> & { snap?: Ctx['snap'] };
  agent: AgentId;
  model: string;
  effort?: Effort;
  note?: ReactNode;
  onPick: (a: AgentId, id: string) => void;
  onEffort: (e: Effort) => void;
  onClose: () => void;
  /** A "Use its default" row on top, for picks that can be cleared (the message box's tags). */
  def?: { label: string; on: boolean; onPick: () => void };
}) {
  const agents = useAgents();
  const now = useNow();
  const uid = useId();
  const [asking, setAsking] = useState(false);
  // The AI whose models show, which may not be the one in use.
  const [b, setB] = useState<AgentId>(agent);
  const viewOf = (a: AgentId) => agents.view?.agents.find((x) => x.id === a);
  const readyIds = AGENT_IDS.filter((a) => viewOf(a)?.ready);
  const pinged = useRef(new Set<AgentId>());
  useEffect(() => {
    for (const a of readyIds) {
      if (pinged.current.has(a)) continue;
      pinged.current.add(a);
      void api('POST', `/api/agents/${a}/models`, { soon: true }).catch(() => undefined);
    }
  }, [readyIds.join(',')]);
  // The menu itself takes the keyboard, so the arrows work at once with no ring until you use them. Closing gives the
  // keyboard back to where it was (the message box), unless it has already gone somewhere else.
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = frame.current;
    const before = document.activeElement as HTMLElement | null;
    el?.focus({ preventScroll: true });
    return () => {
      if (el?.contains(document.activeElement) && before !== document.body) before?.focus({ preventScroll: true });
    };
  }, []);
  const ask = (ids: AgentId[]) => {
    setAsking(true);
    void Promise.all(ids.map(refreshModels)).finally(() => setAsking(false));
  };
  const list = modelsOf(agents.view, agent);
  const m = model ? list.find((x) => x.id === model) : defaultModel(list);
  const inUse = (a: AgentId) => a === agent && !def?.on;
  const shownIds = AGENT_IDS.filter((a) => {
    const av = viewOf(a);
    // An AI whose sign-in expired stays, with Sign in beside it: it isn't "not connected".
    return !agents.view || !av || av.ready || !!av.expired || inUse(a) || a === b;
  });
  const more = AGENT_IDS.length > shownIds.length;
  const rail = shownIds.length > 1;
  const connect = () => (onClose(), ctx.openSettings('models'));
  const anyUsage = shownIds.some((a) => menuUsage(ctx.snap?.usage?.[a], now, a));
  const tipOf = (a: AgentId) => {
    const av = viewOf(a);
    const u = menuUsage(ctx.snap?.usage?.[a], now, a);
    const state = av?.expired && !av.waiting ? (av.expired === 'key' ? 'API key stopped working' : 'sign-in expired') : u?.words;
    return [agentLabel(a) + (inUse(a) ? ', in use' : ''), state].filter(Boolean).join(' · ');
  };

  const bv = viewOf(b);
  const bReady = !bv || bv.ready;
  const bHere = inUse(b);
  const allModels = menuModels(modelsOf(agents.view, b));
  // Long lists (OpenRouter's hundreds): a search box, your starred ones first, the rest as you type.
  const long = allModels.length > LONG_LIST;
  const [q, setQ] = useState('');
  const [stars, setStars] = useState<string[]>(() => starredModels(b));
  const show = (a: AgentId) => {
    if (a === b) return;
    setB(a);
    setQ('');
    setStars(starredModels(a));
  };
  const star = (id: string) => setStars(toggleStar(b, id));
  const ql = q.trim().toLowerCase();
  const matches = ql ? allModels.filter((x) => x.label.toLowerCase().includes(ql) || x.id.toLowerCase().includes(ql)) : allModels;
  const starred = long && !ql ? allModels.filter((x) => stars.includes(x.id)) : [];
  const unstarred = long && !ql ? matches.filter((x) => !stars.includes(x.id)) : matches;
  const bModels = [...starred, ...unstarred.slice(0, long ? SHOWN_OF_LONG : undefined)];
  const hiddenModels = unstarred.length - (bModels.length - starred.length);
  const bu = menuUsage(ctx.snap?.usage?.[b], now, b);
  const using = m?.label || modelName(agent, model, list);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: 0, ArrowRight: 0 }[e.key];
    const el = e.target as HTMLElement;
    // Left and right belong to the text in the search box, and every arrow to the effort switch.
    if (step === undefined || e.metaKey || e.ctrlKey || e.altKey || el.closest('.tm-eff') || (el.matches('input') && !step)) return;
    e.preventDefault();
    e.stopPropagation();
    const root = frame.current!;
    const items = [...root.querySelectorAll<HTMLElement>('.tm-models [role="option"]')];
    const go = (to: HTMLElement | null | undefined) => {
      to?.focus({ preventScroll: true });
      to?.scrollIntoView({ block: 'nearest' });
    };
    const first = root.querySelector<HTMLElement>('.tm-models [aria-selected="true"]') || items[0];
    if (el.closest('.tm-rail')) {
      if (step) {
        const a = shownIds[(shownIds.indexOf(b) + step + shownIds.length) % shownIds.length];
        show(a);
        go(root.querySelector<HTMLElement>(`[data-model-ai="${a}"]`));
      } else if (e.key === 'ArrowRight') go(first);
      return;
    }
    if (e.key === 'ArrowLeft') return go(root.querySelector<HTMLElement>('.tm-rail [aria-selected="true"]'));
    if (!step) return;
    const at = items.indexOf(el.closest<HTMLElement>('[role="option"]')!);
    if (at < 0) return go(el.matches('input') ? items[0] : first);
    if (at === 0 && step < 0 && long) return go(root.querySelector<HTMLElement>('.tm-search input'));
    go(items[Math.max(0, Math.min(items.length - 1, at + step))]);
  };

  return (
    <div className="tm">
      {def && (
        <button role="option" aria-selected={def.on} className={'tm-item tm-def' + (def.on ? ' on' : '')} onClick={def.onPick}>
          <span>{def.label}</span>
          {def.on && <Icon name="check" size={13} sw={2.2} />}
        </button>
      )}
      <div ref={frame} className={'tm-frame' + (shownIds.length + (more ? 1 : 0) >= TALL_FROM ? ' tall' : '')} tabIndex={-1} onKeyDown={onKeyDown} data-own-arrows data-model-view={b}>
        <div className="tm-body">
          {rail && (
            <div className="tm-rail">
              <div className="tm-tabs" role="tablist" aria-label="AIs" aria-orientation="vertical">
                {shownIds.map((a) => {
                  const u = menuUsage(ctx.snap?.usage?.[a], now, a);
                  const tip = tipOf(a);
                  return (
                    <button
                      key={a}
                      type="button"
                      role="tab"
                      id={`${uid}-${a}`}
                      aria-selected={a === b}
                      aria-controls={`${uid}-models`}
                      aria-label={tip}
                      tabIndex={a === b ? 0 : -1}
                      className={'tm-tab' + (inUse(a) ? ' here' : '') + (viewOf(a)?.ready === false ? ' off' : '')}
                      data-tip={tip}
                      data-tip-pos="left"
                      data-model-ai={a}
                      onClick={() => show(a)}
                    >
                      <AgentMark id={a} />
                      {u?.pct !== undefined && (
                        <span className={'tm-mini' + usageTone(u.state)} data-model-usage-bar={a} data-pct={u.pct}>
                          <i style={{ width: `${Math.max(0, Math.min(100, u.pct))}%` }} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              {more && (
                <button type="button" className="tm-tab tm-add" onClick={connect} data-tip="Connect another AI" data-tip-pos="left" aria-label="Connect another AI" data-models-connect>
                  <Icon name="plus" size={16} />
                </button>
              )}
            </div>
          )}
          <div key={b} className="tm-pane" id={`${uid}-models`} role={rail ? 'tabpanel' : undefined} aria-labelledby={rail ? `${uid}-${b}` : undefined}>
            <div className="tm-title">
              {!rail && <AgentMark id={b} />}
              <b>{agentLabel(b)}</b>
              {bu && <span className={'tm-pct' + usageTone(bu.state)} data-model-group-usage={b}><Num v={bu.short} /></span>}
            </div>
            {bv?.expired && !bv.waiting && (
              <div className="tm-expired" role="status" data-sign-in-expired={b}>
                <span>{bv.expired === 'key' ? `${agentLabel(b)} didn’t accept your API key.` : `Your ${agentLabel(b)} sign-in expired.`}</span>
                <button type="button" className="btn small" onClick={() => void signInAgain(b).catch((e) => toast((e as Error).message))}>{signInWord(bv, b)}</button>
              </div>
            )}
            {bReady && long && (
              <div className="tm-search">
                <input type="search" placeholder={`Search ${allModels.length} models`} aria-label={`Search ${agentLabel(b)} models`} value={q} onChange={(e) => setQ(e.target.value)} data-models-search />
              </div>
            )}
            <div className="tm-models" role="listbox" aria-label={`${agentLabel(b)} models`}>
              {bv?.expired && !bv.waiting && !bReady ? null : bReady ? (
                <>
                  {bHere && !model && (
                    <button role="option" aria-selected className="tm-item on" onClick={onClose}>
                      <span>{defaultEntry(modelsOf(agents.view, b))}</span>
                      <Icon name="check" size={13} sw={2.2} />
                    </button>
                  )}
                  {bModels.map((x, i) => {
                    const on = bHere && x.id === model;
                    const isStar = stars.includes(x.id);
                    // Headings: Starred and All for long lists, each endpoint's name for Your own API.
                    const head = long && !ql ? (i === 0 && starred.length ? 'Starred' : i === starred.length && starred.length ? 'All models' : '') : x.group && x.group !== bModels[i - 1]?.group ? x.group : '';
                    return (
                      <Fragment key={x.id}>
                        {head && <span className="tm-sec">{head}</span>}
                        <div className={'tm-item' + (on ? ' on' : '') + (long ? ' tm-starable' : '')} role="option" aria-selected={on} tabIndex={0} onClick={() => onPick(b, x.id)} onKeyDown={(e) => e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onPick(b, x.id))} data-model-id={x.id}>
                          <span className="tm-item-n">{x.label}</span>
                          {x.price && <span className="tm-price" title="US dollars per million tokens, in · out">{priceLabel(x.price)}</span>}
                          {long && (
                            <button type="button" className={'tm-star' + (isStar ? ' on' : '')} aria-label={isStar ? `Unstar ${x.label}` : `Star ${x.label}`} aria-pressed={isStar} onClick={(e) => (e.stopPropagation(), star(x.id))}>
                              <Icon name={isStar ? 'star-fill' : 'star'} size={13} />
                            </button>
                          )}
                          {on && <Icon name="check" size={13} sw={2.2} />}
                        </div>
                      </Fragment>
                    );
                  })}
                  {long && hiddenModels > 0 && <span className="tm-item tm-none faint" data-models-more>{ql ? `${hiddenModels} more · keep typing to narrow` : `${hiddenModels} more · search to find them`}</span>}
                  {long && ql && !matches.length && <span className="tm-item tm-none faint">No model matches “{q.trim()}”</span>}
                  {bHere && !!model && !bModels.some((x) => x.id === model) && (
                    <button role="option" aria-selected className="tm-item on" onClick={onClose}>
                      <span>{modelName(b, model, modelsOf(agents.view, b))}</span>
                      <Icon name="check" size={13} sw={2.2} />
                    </button>
                  )}
                  <ModelsStatus a={bv} agent={b} none={!allModels.length} asking={asking} onRetry={() => ask([b])} />
                </>
              ) : (
                <button className="tm-item tm-connect" onClick={() => (onClose(), connectAgent(b))}>{bv?.waiting ? bv.line : b === 'custom' ? 'Add an endpoint…' : `Connect ${agentLabel(b)}…`}</button>
              )}
            </div>
            <PickerUsageCard usage={ctx.snap?.usage?.[b]} agent={b} />
          </div>
        </div>
        <div className="tm-bottom">
          {bHere && m && m.efforts.length > 1 ? (
            <EffortSeg value={pickEffort(m, effort)} stops={m.efforts} onChange={onEffort} />
          ) : (
            <div className="tm-eff" data-model-says>
              <span className="tm-says">{!bHere ? `${def?.on ? 'Its default' : using} stays in use until you pick a model` : m ? `${using} has no effort levels` : ''}</span>
            </div>
          )}
          <div className="tm-foot">
            <span className="faint tm-note">
              {!rail && more ? <button type="button" className="linkbtn inline" onClick={connect} data-models-connect>Connect another AI</button> : note && <span>{note}</span>}
            </span>
            {anyUsage && <button type="button" className="linkbtn tm-plans" onClick={() => (onClose(), ctx.openSettings('usage'))} data-picker-all-usage>All plans →</button>}
            <button type="button" className="btn small quiet tm-refresh" disabled={asking} onClick={() => ask(readyIds)} title="Ask each AI which models your plan allows" aria-label="Check models again" data-models-refresh><Icon name="reload" size={15} sw={1.6} className={asking ? 'tm-refresh-spin' : undefined} /></button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Under an AI's models in the picker: whether its program is being asked, or why it couldn't be (with Try again).
 * With no list at all it stands in for the list; with Claude's known names (modelsFrom 'known') it is a quiet note.
 * Nothing once the program has answered.
 */
export function ModelsStatus({ a, agent, none, asking, onRetry }: { a: AgentView | undefined; agent: AgentId; none: boolean; asking: boolean; onRetry: () => void }) {
  const checking = asking || !!a?.modelsChecking;
  const known = a?.modelsFrom === 'known';
  if (!none && !known) return null;
  if (checking)
    return (
      <span className="tm-item tm-none faint" role="status" data-models-none={agent} data-models-checking>
        {none ? 'Asking for its models…' : `Checking with ${AGENTS[agent].program}…`}
      </span>
    );
  if (a?.modelsError)
    return (
      <span className="tm-item tm-none tm-models-err" role="status" data-models-none={agent} data-models-error title={a.modelsError}>
        <span className="faint">{none ? "Couldn't get its models" : `Couldn't reach ${AGENTS[agent].program}`}</span>
        <button type="button" className="linkbtn inline" onClick={onRetry} data-models-retry={agent}>Try again</button>
      </span>
    );
  if (!none) return null;
  return (
    <span className="tm-item tm-none faint" data-models-none={agent}>
      Models not listed yet
    </span>
  );
}

/** Lists longer than this get a search box and stars; only the first SHOWN_OF_LONG show until you search. */
const LONG_LIST = 12;
const SHOWN_OF_LONG = 40;
const starKey = (a: AgentId) => `surfers-model-stars:${a}`;
/** The models you starred for an AI, on this Mac. */
function starredModels(a: AgentId): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(starKey(a)) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function toggleStar(a: AgentId, id: string): string[] {
  const now = starredModels(a);
  const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
  localStorage.setItem(starKey(a), JSON.stringify(next));
  return next;
}
/** "$0.60 · $2.50" per million tokens in and out, "Free" when both are 0. */
export function priceLabel(p: { in: number; out: number }): string {
  if (!p.in && !p.out) return 'Free';
  const usd = (n: number) => '$' + (n >= 10 || Number.isInteger(n) ? Math.round(n).toString() : n < 0.1 ? n.toFixed(3).replace(/0+$/, '') : n.toFixed(2));
  return `${usd(p.in)} · ${usd(p.out)}`;
}

/** The lead's (or bot's) model, saved on the project, so new tasks start on it too unless the lead picks another. */
function leadNext(ctx: Ctx, project: Project): NextControls {
  const agent = project.agent || 'claude';
  const moved = !!project.leadSessionId && (project.leadSessionAgent || 'claude') !== agent;
  const note = moved ? `The next message starts on ${agentLabel(agent)}, with the conversation so far.` : 'Applies from your next message. New tasks start on it too.';
  return nextControls(ctx, agent, project.model, project.effort, `/api/projects/${project.id}`, note);
}

/** The task's own model. */
function taskNext(ctx: Ctx, task: Task): NextControls {
  const agent = task.agent || 'claude';
  const note = !task.sessionId || agent === (task.sessionAgent || 'claude') ? 'Applies from the task’s next turn.' : `Its next turn starts on ${agentLabel(agent)}, with the conversation so far.`;
  return nextControls(ctx, agent, task.model, task.effort, `/api/tasks/${task.id}`, note);
}

// ---------- the board's card line ----------

/** A board card's one line in ink3: what it's doing, what it asks, its pull request, or how it ended. The sidebar's task rows use it too. */
export function CardMeta({ ctx, t, now, prIcon }: { ctx: Ctx; t: Task; now: number; prIcon?: boolean }) {
  const m = taskMeta(t, { prs: ctx.snap.prs, msgs: taskMessages(ctx.snap.messages, t.id), now });
  if (m.pr) return <span className={'bmeta bpr pr-' + m.pr.tone}>{prIcon && <Icon name="git-pull-request" size={12} className="bpr-ic" />}{m.pr.text}</span>;
  if (m.icon) return <span className="bmeta" data-tip={m.tip} aria-label={m.tip + ' · ' + m.text}><Icon name={m.icon} size={13} className={'bmeta-ic ic-' + m.icon} /><span className="bmeta-t">{m.text}</span></span>;
  return <span className="bmeta" title={m.text}>{m.text}</span>;
}

let minuteVal = Date.now();
const minuteSubs = new Set<() => void>();
let minuteTimer: ReturnType<typeof setInterval> | null = null;
function subMinute(fn: () => void) {
  minuteSubs.add(fn);
  if (!minuteTimer) {
    minuteVal = Date.now();
    minuteTimer = setInterval(() => {
      minuteVal = Date.now();
      for (const s of minuteSubs) s();
    }, 60_000);
  }
  return () => {
    minuteSubs.delete(fn);
    if (!minuteSubs.size && minuteTimer) {
      clearInterval(minuteTimer);
      minuteTimer = null;
    }
  };
}
const getMinute = () => minuteVal;

/** The time now, updated each minute via one shared timer across the app, for "· 12m" on working cards. */
export function useMinute() {
  return useSyncExternalStore(subMinute, getMinute, getMinute);
}

/** The menu for a task, wherever it shows: sidebar, chat card, Board, Tasks popover. */
export function taskMenu(ctx: Ctx, t: Task, plain = false): MenuItem[] {
  const running = t.busy || t.status === 'working' || (t.status === 'needs' && !!t.question && t.question.kind !== 'error');
  const hasFolder = t.worktrees.some((w) => !w.merged);
  const live = t.worktrees.find((w) => !w.merged && !w.removed && !w.inPlace);
  return [
    // A plain chat has no task to open; its steps are still there for the curious.
    { label: plain ? 'Show the steps' : 'Open', run: () => ctx.openTask(t.id, plain ? { steps: true } : undefined) },
    '-',
    ...(t.worktrees.length ? [{ label: 'Copy branch name', run: () => void copyToast(live?.branch || t.worktrees.find((w) => !w.inPlace)?.branch || t.branch, 'Branch name copied') }] : []),
    ...(hasFolder ? [{ label: SHOW_IN_FINDER, run: () => void ctx.run(() => api('POST', `/api/tasks/${t.id}/show`)) }] : []),
    // Was under the branch chip in the task header, which now shows the task's pull requests.
    ...(live ? [{ label: 'Open in VS Code', run: () => void ctx.run(() => api('POST', `/api/tasks/${t.id}/copy/editor`, { folder: live.folderName })) }] : []),
    ...(live ? [{ label: isMac ? 'Open in Terminal' : 'Open in a console window', run: () => void ctx.run(() => api('POST', `/api/tasks/${t.id}/copy/terminal`, { folder: live.folderName })) }] : []),
    '-',
    ...(t.status !== 'done' ? [{ label: 'Mark as resolved', run: () => resolveTask(ctx, t) }] : []),
    { label: 'Stop task', disabled: !running, run: () => void ctx.run(() => api('POST', `/api/tasks/${t.id}/stop`)) },
    { label: 'Delete task…', key: keys('⌘⌫'), danger: true, run: () => deleteTask(ctx, t) },
  ];
}

/**
 * Mark as resolved, from the task's ⋯ menu: Resolved at once, with no agent turn. A Working task asks first, since
 * it stops. The branch stays, and writing to the task reopens it.
 */
export function resolveTask(ctx: Ctx, t: Task) {
  const go = () => api('POST', `/api/tasks/${t.id}/done`);
  if (t.status !== 'working') return void ctx.run(go).then((ok) => ok && toast('Marked as resolved'));
  confirmFirst({
    title: `Stop and resolve “${t.title}”?`,
    body: 'It stops working now. Its branch stays, and writing to it reopens it.',
    action: 'Resolve',
    done: 'Marked as resolved',
    calm: true,
    run: go,
  });
}

export function deleteTask(ctx: Ctx, t: Task) {
  confirmFirst({
    title: `Delete “${t.title}”?`,
    body: t.worktrees.length ? <>Its chat and working folder are deleted. <b>The branch stays</b>, so you can still find the work in git.</> : 'Its chat is deleted.',
    action: 'Delete',
    done: 'Task deleted',
    run: async () => {
      await api('DELETE', `/api/tasks/${t.id}`);
      if (ctx.taskId === t.id) ctx.openTask(null);
    },
  });
}

/** Edit on a "Saved to memory" line in a chat: the Memory tab opens with that note ready to edit. */
export const editNext = { id: '' };

// ---------- memory ----------

/** "Saved to memory: …" in a chat, where an agent saved, changed or removed a note. Same on iPhone. */
function MemoryLine({ ctx, m, fresh }: { ctx: Ctx; m: Message; fresh?: boolean }) {
  const c = m.memory!;
  const there = ctx.snap.notes.some((n) => n.id === c.noteId);
  const head = c.kind === 'saved' ? 'Saved to memory' : c.kind === 'updated' ? 'Updated memory' : 'Removed from memory';
  const undone = c.kind === 'saved' ? 'Undone, not in memory' : c.kind === 'updated' ? 'Undone, memory says' : 'Undone, back in memory';
  const words = c.undone && c.kind === 'updated' ? c.was || c.text : c.text;
  const edit = !c.undone && c.kind !== 'removed' && there;
  const undo = !c.undone && (c.kind !== 'updated' || there);
  return (
    <p className={'sys mem-line' + (fresh ? ' fresh' : '') + (c.undone ? ' undone' : '')}>
      <Icon name="memory" size={14} />
      <span className="mem-line-txt">
        {c.undone ? undone : head}
        {c.path && <> <span className="mem-line-path">{c.shared ? 'shared ' : ''}{c.path}</span></>}: <b>{words}</b>
        {/* Edit and Undo follow the note's last word, together, and wrap as one. */}
        {(edit || undo) && (
          <span className="mem-line-acts">
            {edit && <button className="linkbtn" onClick={() => ctx.openMemory(c.noteId)}>Edit</button>}
            {undo && <button className="linkbtn" onClick={() => void ctx.run(() => api('POST', `/api/messages/${m.id}/undo-memory`))}>Undo</button>}
          </span>
        )}
      </span>
    </p>
  );
}

/** "Updated expenses: +1 row · Ramen ($14.50) [Undo]" in a chat, when an agent writes to the live store. */
function DataLine({ ctx, m, fresh }: { ctx: Ctx; m: Message; fresh?: boolean }) {
  const c = m.dataChange!;
  return (
    <p className={'sys mem-line' + (fresh ? ' fresh' : '') + (c.undone ? ' undone' : '')}>
      <Icon name="page" size={14} />
      <span className="mem-line-txt">
        {c.undone ? 'Undone' : 'Updated'} <span className="mem-line-path">{c.collection}</span>: <b>{c.summary}</b>
        {!c.undone && (
          <span className="mem-line-acts">
            <button className="linkbtn" onClick={() => void ctx.run(() => api('POST', `/api/messages/${m.id}/undo-data`))}>Undo</button>
          </span>
        )}
      </span>
    </p>
  );
}

/**
 * The bot asked for something its work needs: a folder, an app, a computer or making images. One button gives it; a
 * folder that isn't a repo asks once more whether the bot may change files in it. The bot hears back in its next turn.
 */
function AccessCard({ ctx, project, m, className }: { ctx: Ctx; project: Project; m: Message; className: string }) {
  const a = m.access!;
  const computers = useComputers();
  const [folder, setFolder] = useState<{ path: string; name: string; isGit: boolean } | null>(null);
  const [typing, setTyping] = useState(false);
  const [path, setPath] = useState(a.path || '');
  const send = (body: object) => ctx.run(() => api('POST', `/api/access/${m.id}`, body));
  // Each of the app's accounts it doesn't have yet, so you pick which one it gets.
  const fits = a.kind === 'app' ? serversNamed(a.app, ctx.snap.mcpServers || []) : [];
  const off = fits.filter((s) => !project.mcp?.includes(s.id));
  const servers = off.length ? off : fits;
  const chosen = async (f: { path: string; name: string; isGit: boolean }) => (f.isGit ? void (await send({ path: f.path })) : setFolder(f));
  const pick = async () => {
    if (!ctx.acc.canPickFolder) return setTyping(true);
    await ctx.run(async () => {
      const r = await api<{ path: string; name: string; isGit: boolean; cancelled?: boolean }>('POST', '/api/folders/pick');
      if (!r.cancelled) await chosen(r);
    });
  };
  const typed = () => void ctx.run(async () => chosen(await api<{ path: string; name: string; isGit: boolean }>('POST', '/api/folders/describe', { path })));
  const icon = a.kind === 'folder' ? 'folder' : a.kind === 'computer' ? 'screen' : a.kind === 'images' ? 'image' : 'plug';
  const title =
    a.kind === 'folder' ? `${project.name} would like to use a folder` : a.kind === 'app' ? `Connect ${a.app || 'an app'}` : a.kind === 'computer' ? `${project.name} would like a sandbox computer` : `${project.name} would like to make images`;
  const sandboxes =
    a.kind === 'computer'
      ? [
          ...(computers?.local || []).filter((s) => s.state !== 'installing' && s.state !== 'failed'),
          ...(computers?.remote || []).filter((s) => s.state !== 'waiting'),
          ...(computers?.mac && computers.mac.state !== 'offline' ? [computers.mac] : []),
        ]
      : [];
  if (a.status !== 'open')
    return (
      <p className={'sys access-done' + className} data-access={a.status}>
        {a.status === 'given' ? <>You gave it <b>{a.given}</b></> : <>Not now: {a.kind === 'app' ? a.app : a.kind === 'folder' ? 'a folder' : a.kind === 'computer' ? 'a sandbox computer' : 'making images'}</>}
      </p>
    );
  return (
    <div className={'card access-card' + className} data-access={a.kind}>
      <span className="access-ic"><Icon name={icon} size={18} sw={1.5} /></span>
      <div className="access-main">
        <b>{folder ? folder.name : title}</b>
        <span className="access-why">{folder ? shortHome(folder.path) : a.why}</span>
        {folder ? (
          <span className="answers">
            <button className="btn quiet" onClick={() => void send({ path: folder.path, canChange: false })}>Read only</button>
            <button className="btn" onClick={() => void send({ path: folder.path, canChange: true })}>Can change files</button>
          </span>
        ) : typing ? (
          <span className="answers access-path">
            <input autoFocus className="mono" placeholder={homeExample('Documents/Finance')} value={path} onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && typed()} aria-label="Folder path" />
            <button className="btn" disabled={!path.trim()} onClick={typed}>Use it</button>
          </span>
        ) : a.kind === 'computer' && sandboxes.length > 0 ? (
          <>
            <div className="access-sbx-list" data-access-sandboxes>
              {sandboxes.map((s) => {
                const key = computerKey(s);
                const peers = ctx.snap.projects.filter((p) => p.id !== project.id && p.computer === key);
                const where = s.location === 'remote' ? (s.place ? `VPS · ${s.place}` : 'VPS') : '';
                const sub = s.location === 'mac'
                  ? `${s.browser || 'Browser'} on this Mac with your sign-ins · asks before each new site`
                  : peers.length
                  ? `${where ? where + ' · ' : ''}Shared with ${peers.slice(0, 2).map((p) => p.name).join(', ')}${peers.length > 2 ? ` +${peers.length - 2}` : ''} · shares logins`
                  : `${where ? where + ' · ' : ''}Unused · isolated browser profile${s.state === 'stopped' ? ' · wakes on use' : s.state === 'offline' ? ' · offline' : ''}`;
                return (
                  <button key={key} type="button" className="access-sbx-opt" onClick={() => void send({ computer: key })}>
                    <span className={'cm-dot' + (s.state === 'running' ? ' on' : s.state === 'offline' ? ' off' : '')} aria-hidden="true" />
                    <span className="t"><b>{s.name}</b><span>{sub}</span></span>
                    {peers.length > 0 ? (
                      <span className="cm-av-stack" aria-hidden="true">
                        {peers.slice(0, 2).map((p) => (
                          <span key={p.id} className="cm-av-ring"><Avatar id={avatarOf(p)} accessory={accessoryOf(p)} size={18} /></span>
                        ))}
                      </span>
                    ) : (
                      <span className="access-iso">Isolated</span>
                    )}
                  </button>
                );
              })}
            </div>
            <span className="answers">
              <button className="btn quiet" onClick={() => ctx.openSettings('computers')}>New sandbox…</button>
              <button className="btn quiet" onClick={() => void send({ give: false })}>Not now</button>
            </span>
          </>
        ) : (
          <span className="answers">
            {a.kind === 'folder' && <button className="btn" onClick={() => void pick()}>Choose folder…</button>}
            {a.kind === 'app' && (servers.length ? servers.map((s) => <button key={s.id} className="btn" onClick={() => void send({ mcp: s.id })}>Turn on {fits.length > 1 ? s.account || s.name : s.name}</button>) : <button className="btn" onClick={() => ctx.openSettings('mcp')}>Connect…</button>)}
            {a.kind === 'computer' && (project.computer ? <button className="btn" onClick={() => void send({ computer: project.computer })}>Use its computer</button> : <button className="btn" onClick={() => ctx.openSettings('computers')}>Set up a sandbox…</button>)}
            {a.kind === 'images' && <button className="btn" onClick={() => void send({})}>Turn on images</button>}
            <button className="btn quiet" onClick={() => void send({ give: false })}>Not now</button>
          </span>
        )}
      </div>
    </div>
  );
}
