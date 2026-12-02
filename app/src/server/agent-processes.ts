import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The agent processes the app started for turns (Claude Code, Codex, Grok, Gemini, Antigravity),
 * kept in agents.json beside state.json.
 *
 * A turn can't outlive the app: when the app quits, every one is stopped, and if the app was killed
 * before it could (a crash, a force quit), the next start stops the ones left over. Without this an
 * old run could keep working in a task's folder while the reopened app starts a new one next to it.
 */
export class AgentProcesses {
  private file: string;
  private pids = new Set<number>();

  constructor(dir: string) {
    this.file = path.join(dir, 'agents.json');
  }

  /**
   * Stops the processes a previous launch left running. Call once at start, before any turn. They are asked to stop
   * (SIGTERM) at once; the ones still there after 2 seconds are killed then, without holding up the start.
   */
  reapLeftovers(): number[] {
    let old: number[] = [];
    try {
      old = (JSON.parse(fs.readFileSync(this.file, 'utf8')).pids || []).filter((p: unknown) => Number.isInteger(p) && (p as number) > 1);
    } catch {
      // No file: nothing was left.
    }
    const stopped = old.filter((pid) => isAgentProcess(pid) && signal(pid, 'SIGTERM'));
    if (stopped.length) {
      // Give them a moment to shut down cleanly, then make sure.
      const until = Date.now() + 2000;
      const check = setInterval(() => {
        if (Date.now() < until && stopped.some(alive)) return;
        clearInterval(check);
        for (const pid of stopped) if (alive(pid)) signal(pid, 'SIGKILL');
      }, 100);
      check.unref();
    }
    this.save();
    return stopped;
  }

  track(pid: number | undefined) {
    if (!pid) return;
    this.pids.add(pid);
    this.save();
  }

  untrack(pid: number | undefined) {
    if (!pid || !this.pids.delete(pid)) return;
    this.save();
  }

  /** Stops every running agent process now. Called when the app quits. */
  stopAll() {
    for (const pid of this.pids) signal(pid, 'SIGTERM');
  }

  private save() {
    try {
      fs.writeFileSync(this.file, JSON.stringify({ pids: [...this.pids] }), { mode: 0o600 });
    } catch {
      // Best effort: a missing file only means leftovers can't be found after a crash.
    }
  }
}

function signal(pid: number, sig: NodeJS.Signals): boolean {
  try {
    process.kill(pid, sig);
    return true;
  } catch {
    return false;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Matches command lines belonging to any of the app's supported agent CLIs. */
export function isAgentCommand(cmd: string): boolean {
  return /(?:^|[\s/\\])(claude|codex|grok|gemini|agy)(?:$|[\s.])|claude-code|@anthropic-ai|@openai\/codex|@google\/gemini/i.test(cmd);
}

/**
 * Only stops a process that is still a left-over agent CLI: the id may belong to something else by now.
 * A left-over lost its parent (the app) and was taken over by launchd (parent 1). An agent you run
 * in a terminal has your shell as its parent, so it is never touched, even if it got a reused id.
 */
function isAgentProcess(pid: number): boolean {
  if (!alive(pid)) return false;
  try {
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'ppid=,command='], { encoding: 'utf8', timeout: 3000 }).trim();
    const m = out.match(/^(\d+)\s+(.*)$/s);
    return !!m && m[1] === '1' && isAgentCommand(m[2]);
  } catch {
    return false;
  }
}
