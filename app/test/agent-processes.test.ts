import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentProcesses } from '../src/server/agent-processes';

// Skipped on Windows for now: the stand-in is started with bash.
const WIN = process.platform === 'win32';

describe('agent processes', () => {
  it('keeps the ids of running agents and forgets them when they exit', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-procs-'));
    const procs = new AgentProcesses(dir);
    const child = spawn('sleep', ['30']);
    procs.track(child.pid);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'agents.json'), 'utf8')).pids).toEqual([child.pid]);
    const gone = new Promise((r) => child.on('exit', r));
    procs.stopAll();
    await gone;
    procs.untrack(child.pid);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'agents.json'), 'utf8')).pids).toEqual([]);
  });

  it('leaves alone a listed process that is not a left-over Claude Code', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-procs-'));
    // Still has this test as its parent, and is not Claude Code: never stopped.
    const child = spawn('sleep', ['30']);
    fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify({ pids: [child.pid, 999999] }));
    expect(new AgentProcesses(dir).reapLeftovers()).toEqual([]);
    expect(child.exitCode).toBe(null);
    child.kill();
  });

  it.skipIf(WIN)('stops a Claude Code left over from a launch that was killed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-procs-'));
    // An orphan named like Claude Code, taken over by init, as after the app was force-quit.
    const { execFileSync } = await import('node:child_process');
    const pid = Number(execFileSync('bash', ['-c', '(exec -a claude sleep 30) >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).trim());
    await new Promise((r) => setTimeout(r, 200));
    fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify({ pids: [pid] }));
    const t0 = Date.now();
    expect(new AgentProcesses(dir).reapLeftovers()).toEqual([pid]);
    // Asked to stop at once, without holding up the start; gone within a moment.
    expect(Date.now() - t0).toBeLessThan(500);
    const gone = () => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    };
    for (let i = 0; i < 30 && !gone(); i++) await new Promise((r) => setTimeout(r, 100));
    expect(gone()).toBe(true);
  });
});
