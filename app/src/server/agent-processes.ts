import fs from 'node:fs';
import path from 'node:path';
import { alive, isWin, killTree, processInfo } from './platform.js';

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
  // Windows can't ask a process to stop: it and what it started are ended at once (platform.ts).
  if (isWin) return killTree(pid);
  try {
    process.kill(pid, sig);
    return true;
  } catch {
    return false;
  }
}

/** Matches command lines belonging to any of the app's supported agent CLIs. */
export function isAgentCommand(cmd: string): boolean {
  return /(?:^|[\s/\\])(claude|codex|grok|gemini|agy|opencode)(?:$|[\s.])|claude-code|@anthropic-ai|@openai\/codex|@google\/gemini/i.test(cmd);
}

/**
 * Only stops a process that is still a left-over agent CLI: the id may belong to something else by now.
 * A left-over lost its parent (the app): a Mac hands it to launchd (parent 1), on Windows its parent's number
 * belongs to nobody any more. An agent you run in a terminal has your shell as its parent, so it is never
 * touched, even if it got a reused id.
 */
function isAgentProcess(pid: number): boolean {
  if (!alive(pid)) return false;
  const info = processInfo(pid);
  return !!info && info.orphan && isAgentCommand(info.command);
}
