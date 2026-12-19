import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Project, PullRequest, Task } from '../shared/types';
import type { Ctx } from './App';
import { api } from './api';
import { Icon, StatusIcon, useOutside } from './ui';
import { prLabel } from './task-prs';
import { prStage } from '../shared/pr-status';
import { mergeBlocked } from './pr-ask';
import { replyText } from '../shared/reply-text';
import { shimmerTitle } from '../shared/task-meta';
import { stepLine } from './workflows';
import { clearNotes, hideJob, notesMessage, useJobTabMemory, useNotes } from './job-state';
import { toast } from './menu';
import { useEscape } from './escape';
import { ProjectAvatar } from './avatar';
import { plainTask } from '../shared/crew-chat';
import { pickTabs } from '../shared/job-tabs';

/*
 * A crew's jobs (its tasks), as tabs under the header (owner's pick 2026-12-19, "Job tabs with 20 jobs"): Chat first,
 * then the jobs that fit (shared/job-tabs.ts decides which), and the rest behind +N, which opens the full list with
 * search. A job opens straight into its talk; its Changes open beside it (the PR workspace).
 */

/** The pull request a Merge button merges: the task's one open, mergeable pull request. */
export function mergeable(prs: PullRequest[]): PullRequest | undefined {
  const open = prs.filter((p) => p.state === 'open');
  return open.length === 1 && !mergeBlocked(prStage(open[0])) && prStage(open[0]) !== 'run' ? open[0] : undefined;
}

/** Merging is the crew's job (owner's rule: actions stay with the agent), so Merge asks for it in words. */
export const mergeAsk = (pr: PullRequest) => `Merge ${prLabel(pr)}${pr.url ? ` (${pr.url})` : ''}.`;

export const sendToTask = (ctx: Ctx, t: Task, text: string) => ctx.run(() => api('POST', `/api/tasks/${t.id}/messages`, { text }));

/** What the job is doing right now, in one line. */
export function liveLine(t: Task): string {
  if (t.status === 'working') return t.appStep ? t.appStep + '…' : stepLine(t) || shimmerTitle(replyText(t.line || '')) || 'Starting';
  if (t.status === 'needs') return t.question ? 'Waiting on your answer' : replyText(t.line || 'Waiting on you');
  if (t.status === 'ready') return replyText(t.summary || '') || 'Done. Waiting for you to look';
  return replyText(t.summary || '') || 'Resolved';
}

/** A crew's open jobs: not Resolved, not a group thread's, and only in a crew with a repo. */
export function openJobs(ctx: Ctx, project: Project): Task[] {
  return ctx.snap.tasks.filter((t) => t.projectId === project.id && t.status !== 'done' && !t.threadId && !plainTask(t, project));
}

const TAB_W = 160;
const PAD_W = 28;
const CHAT_W = 92;
const MORE_W = 64;

/** The job tabs under a crew's header, in its chat and in each of its jobs. Nothing shows while it has no open jobs. */
export function JobStrip({ ctx, project }: { ctx: Ctx; project: Project }) {
  const jobs = openJobs(ctx, project);
  const mem = useJobTabMemory(project.id);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, () => setOpen(false));
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [jobs.length > 0]);
  const fit = Math.max(1, Math.floor((width - PAD_W - CHAT_W - MORE_W) / TAB_W));
  const { shown, hidden } = useMemo(() => pickTabs(jobs, { current: ctx.taskId || '', recent: mem.recent, closed: mem.hidden, fit }), [jobs, ctx.taskId, mem, fit]);
  if (!jobs.length) return null;
  const go = (id: string | null) => (setOpen(false), ctx.openTask(id));
  return (
    <div className="job-strip" ref={box} role="tablist" aria-label={`${project.name}'s jobs`}>
      <button type="button" role="tab" aria-selected={!ctx.taskId} className={'job-tab chat' + (!ctx.taskId ? ' on' : '')} onClick={() => go(null)}>
        <ProjectAvatar project={project} size={18} />
        <span>Chat</span>
      </button>
      {shown.map((t) => {
        const on = ctx.taskId === t.id;
        return (
          <button key={t.id} type="button" role="tab" aria-selected={on} className={'job-tab' + (on ? ' on' : '')} data-job={t.id} title={t.title} onClick={() => !on && go(t.id)}>
            <StatusIcon status={t.status} />
            <span className="job-tab-t">{t.title}</span>
            {on && (
              <span
                role="button"
                tabIndex={-1}
                className="job-tab-x"
                aria-label={`Close the ${t.title} tab`}
                data-tip="Close tab (the job carries on)"
                onClick={(e) => (e.stopPropagation(), hideJob(project.id, t.id), go(null))}
              >
                <Icon name="close" size={11} sw={2} />
              </span>
            )}
          </button>
        );
      })}
      <span className="job-strip-sp" />
      {hidden.length > 0 && (
        <div className="job-more-wrap" ref={ref}>
          <button type="button" className={'job-more' + (open ? ' on' : '')} aria-expanded={open} aria-label={`${hidden.length} more jobs`} data-tip="All jobs" onClick={() => setOpen((o) => !o)}>
            +{hidden.length}
            {hidden.some((t) => t.status === 'needs') && <i className="job-more-dot" aria-label="One needs you" />}
          </button>
          {open && <AllJobs ctx={ctx} jobs={jobs} tabbed={new Set(shown.map((t) => t.id))} onPick={go} onClose={() => setOpen(false)} />}
        </div>
      )}
    </div>
  );
}

const DAY = 24 * 60 * 60 * 1000;
const GROUPS: [Task['status'], string][] = [['needs', 'Needs you'], ['working', 'Working'], ['ready', 'Ready']];

/** Every open job of the crew, behind +N: search, then Needs you, Working and Ready (Ready ones over a day old fold away). */
function AllJobs({ ctx, jobs, tabbed, onPick, onClose }: { ctx: Ctx; jobs: Task[]; tabbed: Set<string>; onPick: (id: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [older, setOlder] = useState(false);
  useEscape(true, () => (onClose(), true));
  const words = q.trim().toLowerCase();
  const hits = words ? jobs.filter((t) => (t.title + ' ' + (t.line || '')).toLowerCase().includes(words)) : jobs;
  const now = Date.now();
  return (
    <div className="job-all" role="dialog" aria-label="All jobs">
      <label className="job-all-search">
        <Icon name="search" size={14} />
        <input autoFocus value={q} placeholder={`Search ${jobs.length} jobs`} aria-label="Search jobs" onChange={(e) => setQ(e.target.value)} />
      </label>
      <div className="job-all-list">
        {GROUPS.map(([s, label]) => {
          const list = hits.filter((t) => t.status === s).sort((a, b) => b.updatedAt - a.updatedAt);
          if (!list.length) return null;
          const fresh = s === 'ready' && !words && !older ? list.filter((t) => now - t.updatedAt < DAY) : list;
          const folded = list.length - fresh.length;
          return (
            <div key={s} className="job-all-grp">
              <div className="job-all-gh"><span>{label}</span><span>{list.length}</span></div>
              {fresh.map((t) => (
                <button key={t.id} type="button" className={'job-all-row' + (ctx.taskId === t.id ? ' on' : '')} onClick={() => onPick(t.id)}>
                  <StatusIcon status={t.status} />
                  <span className="job-all-t">
                    <b>{t.title}{tabbed.has(t.id) && <small> · in tabs</small>}</b>
                    <span>{liveLine(t)}</span>
                  </span>
                </button>
              ))}
              {folded > 0 && <button type="button" className="job-all-fold" onClick={() => setOlder(true)}>Show {folded} older</button>}
            </div>
          );
        })}
        {!hits.length && <div className="job-all-none">No jobs match.</div>}
      </div>
    </div>
  );
}

/** Notes you left on the changes, over the message box: send them all in one message, or drop them. */
export function NotesTray({ ctx, t }: { ctx: Ctx; t: Task }) {
  const notes = useNotes(t.id);
  if (!notes.length) return null;
  const sendAll = () =>
    void sendToTask(ctx, t, notesMessage(notes)).then((ok) => {
      if (ok === false) return;
      clearNotes(t.id);
      toast(notes.length === 1 ? 'Sent your note' : `Sent your ${notes.length} notes`);
    });
  return (
    <div className="notes-tray" role="status">
      <Icon name="chat" size={14} />
      <span className="notes-tray-t">{notes.length === 1 ? '1 note on the changes' : `${notes.length} notes on the changes`}</span>
      <button type="button" className="btn small quiet" onClick={() => clearNotes(t.id)}>Clear</button>
      <button type="button" className="btn small primary" onClick={sendAll}>Send {notes.length === 1 ? 'note' : `${notes.length} notes`}</button>
    </div>
  );
}
