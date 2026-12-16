import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, it, expect, vi } from 'vitest';
import { BackgroundJobs } from '../src/server/bg-jobs';
import type { BackgroundJob } from '../src/shared/types';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-jobs-'));

/** Starts a job and waits for it to end. */
function run(jobs: BackgroundJobs, command: string, dir: string): { job: BackgroundJob; ended: Promise<BackgroundJob> } {
  let done: (j: BackgroundJob) => void = () => {};
  const ended = new Promise<BackgroundJob>((r) => (done = r));
  jobs.onExit = done;
  const job = jobs.start({ projectId: 'p', taskId: 't', label: 'job', command, cwd: dir, logDir: path.join(dir, 'logs') });
  return { job, ended };
}

// The commands agents write are bash. On Windows they run in Git Bash (platform.ts), which GitHub's machines have.
describe('background jobs', () => {
  it('runs a bash command line to the end and keeps what it printed', async () => {
    const dir = tmp();
    const { ended } = run(new BackgroundJobs(), 'echo "step 1 ok" && sleep 0.25 && echo "all 42 tests passed"', dir);
    const job = await ended;
    expect(job.status).toBe('done');
    expect(job.exitCode).toBe(0);
    expect(job.tail.split(/\r?\n/).filter(Boolean)).toEqual(['step 1 ok', 'all 42 tests passed']);
  }, 30_000);

  it('says so when the command fails', async () => {
    const { ended } = run(new BackgroundJobs(), 'echo before; exit 3', tmp());
    const job = await ended;
    expect(job.status).toBe('failed');
    expect(job.exitCode).toBe(3);
  }, 30_000);

  it('stops a running job together with what it started', async () => {
    const jobs = new BackgroundJobs();
    const { job, ended } = run(jobs, 'echo started; sleep 60; echo never', tmp());
    for (let i = 0; i < 200 && !jobs.get(job.id)!.tail.includes('started'); i++) await new Promise((r) => setTimeout(r, 50));
    jobs.stop(job.id);
    const end = await ended;
    expect(end.status).toBe('stopped');
    expect(end.tail).not.toContain('never');
  }, 30_000);

  it('hands over the last lines when a job ends, even when the disk is slow to take the log', async () => {
    // A log file that takes nothing for now: what a busy disk looks like at the moment the job ends.
    const slow = new Writable({ write: () => undefined });
    const spy = vi.spyOn(fs, 'createWriteStream').mockImplementation((file) => {
      fs.writeFileSync(file, 'step 1 ok\n');
      return slow as unknown as fs.WriteStream;
    });
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-slow-log-'));
    const slowJobs = new BackgroundJobs();
    try {
      const said = new Promise<string>((resolve) => (slowJobs.onExit = (job) => resolve(slowJobs.readLog(job.id).text)));
      slowJobs.start({ projectId: 'p', taskId: 't', label: 'Tests', command: 'echo "step 1 ok" && echo "all 42 tests passed"', cwd: logDir, logDir });
      expect(await said).toContain('all 42 tests passed');
    } finally {
      spy.mockRestore();
      slowJobs.stopAll();
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });
});
