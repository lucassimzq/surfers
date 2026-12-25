import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { BackgroundJob } from '../shared/types.js';
import { HttpError, newId } from './store.js';
import { isWin, killTree as killWinTree, spawnShell } from './platform.js';

/** The newest lines of each job kept in memory: as many as readLog ever gives. */
const MAX_MEM_LINES = 500;
/** A job with no limit of its own may run this long before its task is asked whether it should go on. */
export const JOB_MAX_MINUTES = 120;
/** A job that printed nothing for this long has its task woken once to look at it. */
export const JOB_QUIET_MS = 30 * 60_000;
const SNAPSHOT_TAIL_LINES = 40;

interface LiveJob {
  job: BackgroundJob;
  child?: ChildProcess;
  stream?: fs.WriteStream;
  /** Stops one the app didn't start (adopt). */
  halt?: () => void;
  lines: string[];
  partial: string;
  manuallyStopped: boolean;
}

/**
 * App-managed background shell jobs for tasks. Survives across agent turns (unlike engine-local shells that die
 * when a turn ends), streams output to a rolling tail and a scratch log file, and notifies the orchestrator on exit
 * so the task automatically wakes up with the result across all 5 engines.
 */
export class BackgroundJobs {
  private entries = new Map<string, LiveJob>();
  private notifyTimer: NodeJS.Timeout | null = null;

  /** Called whenever a job starts, streams output (throttled), or exits. */
  onChange = () => {};
  /** Called once when a job finishes, fails, or is stopped. */
  onExit: (job: BackgroundJob) => void = () => {};

  list(taskId?: string): BackgroundJob[] {
    const out: BackgroundJob[] = [];
    for (const e of this.entries.values()) {
      if (!taskId || e.job.taskId === taskId) out.push({ ...e.job });
    }
    return out.sort((a, b) => a.startedAt - b.startedAt);
  }

  runningFor(taskId: string): BackgroundJob[] {
    return this.list(taskId).filter((j) => j.status === 'running');
  }

  /** Of a crew member's own chat. */
  ofChat(projectId: string): BackgroundJob[] {
    return this.list().filter((j) => !j.taskId && j.projectId === projectId);
  }

  get(id: string): BackgroundJob | undefined {
    const e = this.entries.get(id);
    return e ? { ...e.job } : undefined;
  }

  start(opts: {
    projectId: string;
    taskId: string;
    label: string;
    command: string;
    cwd: string;
    env?: Record<string, string>;
    logDir: string;
    maxMinutes?: number;
  }): BackgroundJob {
    const id = newId('job');
    fs.mkdirSync(opts.logDir, { recursive: true, mode: 0o700 });
    const logPath = path.join(opts.logDir, `${id}.log`);
    const stream = fs.createWriteStream(logPath, { flags: 'a', mode: 0o600 });
    const job: BackgroundJob = {
      id,
      projectId: opts.projectId,
      taskId: opts.taskId,
      label: opts.label.trim().slice(0, 80) || opts.command.trim().slice(0, 50),
      command: opts.command,
      cwd: opts.cwd,
      status: 'running',
      startedAt: Date.now(),
      tail: '',
      logPath,
      lastOutputAt: Date.now(),
      maxMinutes: opts.maxMinutes && opts.maxMinutes > 0 ? Math.min(Math.round(opts.maxMinutes), 24 * 60) : JOB_MAX_MINUTES,
    };
    const entry: LiveJob = { job, stream, lines: [], partial: '', manuallyStopped: false };
    this.entries.set(id, entry);

    // Windows: Git Bash when it's installed (agents write bash), cmd.exe when it isn't (platform.ts).
    const child = spawnShell(opts.command, {
      login: false,
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !isWin,
    });
    entry.child = child;

    const pushChunk = (buf: Buffer | string) => {
      const s = typeof buf === 'string' ? buf : buf.toString('utf8');
      try {
        stream.write(s);
      } catch {}
      const parts = (entry.partial + s).split(/\r?\n/);
      entry.partial = parts.pop() || '';
      for (const line of parts) entry.lines.push(line);
      if (entry.lines.length > MAX_MEM_LINES) entry.lines.splice(0, entry.lines.length - MAX_MEM_LINES);
      const preview = [...entry.lines, ...(entry.partial ? [entry.partial] : [])].slice(-SNAPSHOT_TAIL_LINES).join('\n');
      entry.job.tail = preview.slice(-4000);
      entry.job.lastOutputAt = Date.now();
      this.scheduleNotify();
    };

    child.stdout?.on('data', pushChunk);
    child.stderr?.on('data', pushChunk);

    let finished = false;
    const finish = (code: number | null, err?: Error) => {
      if (finished) return;
      finished = true;
      if (err) pushChunk(`\n[error] ${err.message}\n`);
      if (entry.partial) {
        entry.lines.push(entry.partial);
        entry.partial = '';
      }
      entry.job.tail = entry.lines.slice(-SNAPSHOT_TAIL_LINES).join('\n').slice(-4000);
      entry.job.exitCode = code;
      entry.job.endedAt = Date.now();
      entry.job.status = entry.manuallyStopped ? 'stopped' : code === 0 ? 'done' : 'failed';
      entry.child = undefined;
      try {
        stream.end();
      } catch {}
      this.flushNotify();
      this.onExit({ ...entry.job });
    };

    child.on('error', (err) => finish(null, err));
    child.on('close', (code) => finish(code));
    // 'close' waits until everything that shares the job's output has let go of it. Something the job started
    // and left running (or, on Windows, a child that outlived the stop for a moment) would hold it open for good,
    // so once the job's own process has ended it counts as over shortly after: at once when you stopped it.
    child.on('exit', (code) => {
      const t = setTimeout(() => finish(code), entry.manuallyStopped ? 100 : 2000);
      t.unref?.();
    });

    this.flushNotify();
    return { ...job };
  }

  /** A command of the AI's own that goes on beside its turn: shown and stopped like a job, but run by the AI's program. */
  adopt(opts: { projectId: string; taskId: string; label: string; command: string; cwd: string; startedAt?: number; stop?: () => void }): BackgroundJob {
    const now = Date.now();
    const job: BackgroundJob = { id: newId('job'), projectId: opts.projectId, taskId: opts.taskId, label: opts.label, command: opts.command, cwd: opts.cwd, status: 'running', startedAt: opts.startedAt || now, lastOutputAt: now, moved: true, ...(opts.stop ? {} : { noStop: true as const }) };
    this.entries.set(job.id, { job, halt: opts.stop, lines: [], partial: '', manuallyStopped: false });
    this.flushNotify();
    return { ...job };
  }

  /** An adopted one has ended. */
  settle(id: string, e: { exitCode: number | null; stopped?: boolean; tail?: string }): void {
    const entry = this.entries.get(id);
    if (!entry || entry.job.status !== 'running') return;
    if (e.tail) entry.lines = e.tail.split('\n').slice(-MAX_MEM_LINES);
    entry.job.tail = entry.lines.slice(-SNAPSHOT_TAIL_LINES).join('\n').slice(-4000);
    entry.job.exitCode = e.exitCode;
    entry.job.endedAt = Date.now();
    entry.job.status = entry.manuallyStopped || e.stopped ? 'stopped' : e.exitCode === 0 ? 'done' : 'failed';
    this.flushNotify();
    this.onExit({ ...entry.job });
  }

  /**
   * Running jobs that need a look, each said once: `quiet` printed nothing for quietMs, `late` ran past its limit.
   * A job has no time limit that stops it: a wait for CI or a dev server may be meant to run long. But one that
   * hangs would keep its task "Waiting on…" for hours with nobody told, so the task is woken to decide.
   */
  overdue(now = Date.now(), quietMs = JOB_QUIET_MS): { job: BackgroundJob; why: 'quiet' | 'late' }[] {
    const out: { job: BackgroundJob; why: 'quiet' | 'late' }[] = [];
    for (const e of this.entries.values()) {
      const j = e.job;
      // The AI's own are followed by its turn.
      if (j.status !== 'running' || j.moved) continue;
      if (!j.lateToldAt && now - j.startedAt >= (j.maxMinutes || JOB_MAX_MINUTES) * 60_000) {
        j.lateToldAt = now;
        out.push({ job: { ...j }, why: 'late' });
      } else if (!j.quietToldAt && !j.lateToldAt && now - (j.lastOutputAt || j.startedAt) >= quietMs) {
        j.quietToldAt = now;
        out.push({ job: { ...j }, why: 'quiet' });
      }
    }
    if (out.length) this.flushNotify();
    return out;
  }

  /**
   * The job's newest lines, from memory. The log file can be a moment behind: read as a job ended, it missed the
   * last lines on a busy disk, and those say what passed or failed.
   */
  readLog(id: string, tailLines = 120): { job: BackgroundJob; text: string } {
    const entry = this.entries.get(id);
    if (!entry) throw new HttpError(404, 'No such background job');
    const max = Math.max(10, Math.min(MAX_MEM_LINES, Number.isFinite(tailLines) ? tailLines : 120));
    const text = [...entry.lines, ...(entry.partial ? [entry.partial] : [])].slice(-max).join('\n');
    return { job: { ...entry.job }, text };
  }

  stop(id: string, by: 'you' | 'agent' = 'you'): BackgroundJob {
    const entry = this.entries.get(id);
    if (!entry) throw new HttpError(404, 'No such background job');
    if (entry.job.status !== 'running') return { ...entry.job };
    entry.manuallyStopped = true;
    entry.job.stoppedBy = by;
    if (entry.job.moved) {
      entry.halt?.();
      return { ...entry.job };
    }
    const child = entry.child;
    if (child && child.pid) {
      killTree(child.pid, 'SIGTERM');
      const pid = child.pid;
      const t = setTimeout(() => {
        if (entry.job.status === 'running') killTree(pid, 'SIGKILL');
      }, 2000);
      t.unref?.();
    }
    return { ...entry.job };
  }

  stopForTask(taskId: string) {
    this.stopWhere((j) => j.taskId === taskId);
  }

  /** The jobs of a crew member's own chat. */
  stopForChat(projectId: string) {
    this.stopWhere((j) => !j.taskId && j.projectId === projectId);
  }

  private stopWhere(which: (j: BackgroundJob) => boolean) {
    for (const [id, entry] of [...this.entries]) {
      if (!which(entry.job)) continue;
      if (entry.job.status === 'running') this.stop(id);
      this.entries.delete(id);
    }
    this.flushNotify();
  }

  stopAll() {
    if (this.notifyTimer) clearTimeout(this.notifyTimer);
    this.notifyTimer = null;
    for (const [id, entry] of this.entries) {
      if (entry.job.status === 'running') this.stop(id);
    }
  }

  private scheduleNotify() {
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.onChange();
    }, 300);
    this.notifyTimer.unref?.();
  }

  private flushNotify() {
    if (this.notifyTimer) clearTimeout(this.notifyTimer);
    this.notifyTimer = null;
    this.onChange();
  }
}

function killTree(pid: number, sig: NodeJS.Signals) {
  // Windows has no process groups to signal: taskkill ends the job and everything it started.
  if (isWin) return void killWinTree(pid);
  try {
    process.kill(-pid, sig);
  } catch {
    try {
      process.kill(pid, sig);
    } catch {}
  }
}
