import { describe, expect, it } from 'vitest';
import { jobLayout, jobLine, jobTime, jobTitle, jobsState, jobsTitle, markOldReports, steers, yoursToSee } from '../src/shared/app-sent';
import type { JobReport, Message } from '../src/shared/types';
import { choiceState } from '../src/ui/reply-format';

const job = (label: string, state: JobReport['state'], ms = 1000, more: Partial<JobReport> = {}): JobReport => ({ id: 'job_' + label, label, state, ms, ...more });
let n = 0;
const msg = (role: Message['role'], text: string, more: Partial<Message> = {}): Message => ({ id: 'm' + ++n, projectId: 'p', taskId: 't', role, text, at: ++n, ...more });
const run = () => msg('run', '', { run: { startedAt: 1, endedAt: 2, live: false, phases: [] } as unknown as Message['run'] });
const bubble = (label: string, said: string, dur: string, tail = 'make: *** Stop.') =>
  `[Background job "${label}" (job_913627fa3343) finished: ${said} in ${dur}. Full log: /private/var/T/surfers/tasks/t_1/job_913627fa3343.log]\n\nLast lines of output:\n\`\`\`\n${tail}\n\`\`\`\n\nCarry on from here.`;

describe('what a job report says', () => {
  it('is plain words for each result', () => {
    expect(jobLine(job('Full check', 'failed'))).toBe('Full check failed after 1s.');
    expect(jobLine(job('Full check', 'passed', 252_000))).toBe('Full check passed after 4m 12s.');
    expect(jobTitle(job('Full check', 'stopped', 1, { byYou: true }))).toBe('You stopped Full check');
    expect(jobTitle(job('Full check', 'running'))).toBe('Checked on Full check, still running');
    expect([jobTime(400), jobTime(60_000), jobTime(7_500_000)]).toEqual(['1s', '1m', '2h 5m']);
  });
  it('sums up several, a failure first', () => {
    const three = [job('A', 'passed'), job('B', 'failed'), job('C', 'passed')];
    expect(jobsTitle(three)).toBe('3 jobs finished, 1 failed');
    expect(jobsState(three)).toBe('failed');
    expect(jobsTitle(three.filter((j) => j.state === 'passed'))).toBe('2 jobs finished');
  });
});

describe('where it shows', () => {
  it('goes in its run, and keeps its own line without one', () => {
    const r = run();
    const a = msg('system', '', { app: { kind: 'job', job: job('A', 'failed', 1, { runId: r.id }) } });
    const b = msg('system', '', { app: { kind: 'job', job: job('B', 'stopped') } });
    const c = msg('system', '', { app: { kind: 'job', job: job('C', 'failed', 1, { runId: 'not loaded' }) } });
    const l = jobLayout([a, r, b, c]);
    expect([...l.hidden]).toEqual([a.id]);
    expect(l.jobs.get(r.id)).toEqual([a]);
  });
  it('stays out of your queue, but a follow-up set for later shows there', () => {
    expect(yoursToSee({ kind: 'next' })).toBe(true);
    expect(yoursToSee({ kind: 'next', app: { kind: 'job' } })).toBe(false);
    expect(yoursToSee({ kind: 'scheduled', app: { kind: 'followup' } })).toBe(true);
    expect(yoursToSee({ kind: 'next', paused: true, app: { kind: 'note' } })).toBe(true);
  });
  it("doesn't answer a choice, while a note from the main chat does", () => {
    const card = msg('assistant', 'Pick.\n\n> [!CHOOSE] Which?\n> - A · One: x\n> - B · Two: y');
    const report = msg('system', 'x', { app: { kind: 'job', job: job('A', 'passed') } });
    expect(choiceState([card, report], card.id).kind).toBe('open');
    const note = msg('system', 'From AO: B', { app: { kind: 'note', from: 'AO', words: 'B' } });
    expect(steers(note)).toBe(true);
    expect(choiceState([card, report, note], card.id)).toEqual({ kind: 'answered', answer: 'B' });
  });
});

describe('old chats', () => {
  it('turns your bubble and its small line into one report in its run', () => {
    const line = msg('system', 'Background job finished: Full check · failed (exit 2) in 1s.');
    const reply = msg('assistant', 'Running it.');
    const said = msg('user', bubble('Full check', 'failed (exit 2)', '1s'), { delivery: 'read' });
    const r = run();
    const list = [line, reply, said, r];
    expect(markOldReports(list)).toBe(2);
    expect(list).toEqual([reply, said, r]);
    expect(said).toMatchObject({ role: 'system', text: 'Full check failed after 1s.', app: { kind: 'job', job: { label: 'Full check', state: 'failed', exitCode: 2, ms: 1000, tail: 'make: *** Stop.', runId: r.id } } });
    expect(said.delivery).toBeUndefined();
    expect(markOldReports(list)).toBe(0);
  });
  it('reads a line with no bubble, a check-in on a long job, and jobs told together', () => {
    const line = msg('system', 'Background job finished: iOS · passed in 4m 12s.');
    const r1 = run();
    const look = msg('user', '[Background job "CI wait" (job_ab12) is still running and has printed nothing for 45 minutes. Full log: /x/job_ab12.log]\n\nLast lines of output:\n```\n(no output)\n```\n\nLook at what it is waiting on.');
    const two = msg('user', bubble('Lint', 'passed', '9s'));
    const r2 = run();
    markOldReports([line, r1, look, two, r2]);
    expect(line.app?.job).toMatchObject({ state: 'passed', ms: 252_000, runId: r1.id });
    expect(look.app?.job).toEqual({ id: 'job_ab12', label: 'CI wait', state: 'running', ms: 2_700_000, runId: r2.id });
    expect(two.app?.job?.runId).toBe(r2.id);
  });
  it('never touches what you wrote, or quoted', () => {
    const mine = [msg('user', 'Background job finished: x · passed in 1s.'), msg('user', 'Why does it say ' + bubble('A', 'passed', '1s')), msg('assistant', bubble('A', 'passed', '1s'))];
    const before = JSON.stringify(mine);
    expect(markOldReports(mine)).toBe(0);
    expect(JSON.stringify(mine)).toBe(before);
  });
});
