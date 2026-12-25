import { useEffect, useState, type ReactNode } from 'react';
import type { AgentId, BackgroundJob, JobReport, Message } from '../shared/types';
import { agentLabel, resetLabel } from '../shared/types';
import { waitLine } from '../shared/live';
import { jobTime, jobTitle, jobsState, jobsTitle } from '../shared/app-sent';
import { jobQuietMs } from '../shared/task-meta';
import { api } from './api';
import { copyToast } from './menu';
import { Icon, Text, WorkDots } from './ui';

/*
 * What the app sent an agent, in a chat (Message.app, shared/app-sent.ts): small grey rows that open, never your
 * bubble. A job's report joins its turn's activity row (RunBlock); these are the ones that stand on their own.
 */

const JOB_ICON: Record<JobReport['state'], string> = { passed: 'circle-check', failed: 'circle-x', stopped: 'circle-stop', running: 'clock' };
/** A pass on code that has changed since is no pass: no green tick look, a clock. */
const iconOf = (j: JobReport) => (j.old && j.state === 'passed' ? 'clock' : JOB_ICON[j.state]);

/** The words an activity row adds for the job reports its turn was about. Grey, a failure too: the crew is on it. */
export function JobsBit({ jobs }: { jobs: JobReport[] }) {
  return (
    <span className="run-count run-jobs">
      <span aria-hidden="true">·</span>
      <Icon name={jobs.length === 1 ? iconOf(jobs[0]) : JOB_ICON[jobsState(jobs)]} size={13} className="run-ic" />
      <span className="run-line">{jobsTitle(jobs)}</span>
    </span>
  );
}

/** A job's last lines, with its full log and Copy output. */
function JobOutput({ job }: { job: JobReport }) {
  const [log, setLog] = useState<string | null>(null);
  const [state, setState] = useState<'' | 'loading' | string>('');
  const text = log ?? job.tail ?? '';
  const facts = [log !== null ? 'Full log' : text ? 'Last lines of output' : 'It printed nothing', job.exitCode !== undefined ? `exit code ${job.exitCode}` : '', `${job.state === 'running' ? 'running for' : 'ran for'} ${jobTime(job.ms)}`].filter(Boolean);
  const open = async () => {
    setState('loading');
    try {
      setLog((await api<{ text: string }>('GET', `/api/jobs/${job.id}/log?full=1`)).text || '(empty)');
      setState('');
    } catch (e) {
      setState((e as Error).message);
    }
  };
  return (
    <div className="jobout">
      <span className="jobout-cap">{facts.join(', ')}</span>
      {text && <pre className="jobout-log">{text}</pre>}
      {(job.id || text) && (
        <span className="jobout-acts">
          {job.id && log === null && <button type="button" className="btn small quiet" disabled={state === 'loading'} onClick={() => void open()}>{state === 'loading' ? 'Opening…' : 'Open full log'}</button>}
          {log !== null && <button type="button" className="btn small quiet" onClick={() => setLog(null)}>Show less</button>}
          {text && <button type="button" className="btn small quiet" onClick={() => void copyToast(text)}>Copy output</button>}
        </span>
      )}
      {state && state !== 'loading' && <span className="jobout-cap" role="status">{state}</span>}
    </div>
  );
}

/** The job reports inside an open activity row: one shows its output at once, several are a list to open one by one. */
export function JobReports({ jobs }: { jobs: JobReport[] }) {
  if (jobs.length === 1) return <JobOutput job={jobs[0]} />;
  return (
    <>
      {jobs.map((j, i) => (
        <Row key={j.id || i} icon={iconOf(j)} title={`${jobTitle(j)} · ${jobTime(j.ms)}`}><JobOutput job={j} /></Row>
      ))}
    </>
  );
}

/** One quiet row that opens, drawn like the activity row so the two line up. */
function Row({ icon, title, id, className = '', children }: { icon: ReactNode; title: string; id?: string; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={'run' + className} data-msg={id}>
      <button type="button" className="run-sum" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="chev" size={14} sw={1.6} />
        {typeof icon === 'string' ? <Icon name={icon} size={13} className="run-ic" /> : icon}
        <span className="run-line">{title}</span>
      </button>
      {open && <div className="run-phases has-notes">{children}</div>}
    </div>
  );
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** A message the app sent the agent, on its own row: a job you stopped, a note from the main chat, its own follow-up. */
export function AppLine({ m, className = '' }: { m: Message; className?: string }) {
  const a = m.app!;
  if (a.kind === 'job' && a.job) return <Row id={m.id} className={className} icon={iconOf(a.job)} title={`${jobTitle(a.job)} · ${jobTime(a.job.ms)}`}><JobOutput job={a.job} /></Row>;
  const words = a.words || m.text;
  const title = a.kind === 'note' ? `${a.from || 'The main chat'} sent a note: ${oneLine(words)}` : `Follow-up it set${a.at ? ` for ${resetLabel(a.at, m.at)}` : ''}: ${oneLine(words)}`;
  return (
    <Row id={m.id} className={className} icon={a.kind === 'note' ? 'message-square-text' : 'clock'} title={title}>
      <div className="run-note-text"><Text text={words} breaks /></div>
    </Row>
  );
}

/** Under a prompt of yours that ran later: "Scheduled by you for 22:30". */
export function ScheduledLine({ m }: { m: Message }) {
  const s = m.scheduled;
  if (!s) return null;
  return <span className="sched-line"><Icon name="clock" size={12} /><span>{s.after ? `Scheduled by you after ${s.after}` : s.at ? `Scheduled by you for ${resetLabel(s.at, m.at)}` : 'Scheduled by you'}</span></span>;
}

/**
 * What runs beside the talk, over the message box: one calm line with how long and Stop, and its output one click
 * away. Everything still running in this chat is here and nowhere else, so you always know what you're not waiting for.
 */
export function RunningStrip({ jobs, onStop }: { jobs: (BackgroundJob & { who?: string })[]; onStop: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const now = useNow(jobs.length > 0);
  if (!jobs.length) return null;
  const one = jobs.length === 1 ? jobs[0] : undefined;
  const nameOf = (j: (typeof jobs)[number]) => (j.who ? `${j.who} · ${j.label}` : j.label);
  const timeOf = (j: BackgroundJob) => {
    const quiet = j.moved ? 0 : jobQuietMs(j, now);
    return jobTime(now - j.startedAt) + (quiet ? `, no output for ${jobTime(quiet)}` : '');
  };
  const stop = (j: BackgroundJob) => !j.noStop && <button type="button" className="btn small quiet" aria-label={`Stop ${j.label}`} onClick={() => onStop(j.id)}>Stop</button>;
  return (
    <div className="jobstrip" role="group" aria-label="Running now">
      <div className="jobstrip-line">
        <button type="button" className="jobstrip-sum" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <WorkDots />
          <span className="jobstrip-name">{one ? nameOf(one) : `${jobs.length} running`}</span>
          <span className="jobstrip-time">{one ? timeOf(one) : jobTime(now - Math.min(...jobs.map((j) => j.startedAt)))}</span>
          <Icon name="chev" size={12} />
        </button>
        {one && stop(one)}
      </div>
      {open && jobs.map((j) => (
        <div key={j.id} className="jobstrip-job">
          {!one && <div className="jobstrip-line"><span className="jobstrip-name">{nameOf(j)}</span><span className="jobstrip-time">{timeOf(j)}</span>{stop(j)}</div>}
          {j.tail ? <pre className="jobout-log">{j.tail.split('\n').slice(-12).join('\n')}</pre> : <span className="jobout-cap">{j.moved ? 'Its output comes when it ends' : 'No output yet'}{j.noStop ? '. It stops only with the whole turn' : ''}</span>}
        </div>
      ))}
    </div>
  );
}

function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

/** Under a message the AI hasn't read yet, when that takes more than a moment: why. */
export function WaitLine({ m, agent }: { m: Message; agent: AgentId }) {
  const waits = m.midTurn === 'sent' || m.midTurn === 'held';
  const now = useNow(waits);
  const line = waits ? waitLine(m, agentLabel(agent), agent, now) : '';
  return line ? <span className="sched-line" role="status"><Icon name="clock" size={12} /><span>{line}</span></span> : null;
}
