/**
 * Each task's own scratch folder for temporary files (test output, screenshots, downloads, throwaway scripts).
 * Every command the task runs gets TMPDIR, TMP and TEMP set to it, so tools that make temporary files put them
 * here instead of /tmp. The app deletes it when the task is Done, and sweeps leftovers when it starts, so agents
 * never have to clean up (and never ask the owner to approve deleting temporary files).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { realPath, RM_TREE, clearTemp } from './platform.js';

/** Folders of tasks this app doesn't know (another data folder, or a task deleted while the app was closed) go after this long. */
const STRANGER_AGE = 7 * 24 * 60 * 60 * 1000;

export const defaultScratchRoot = () => process.env.SURFERS_SCRATCH_DIR || path.join(os.tmpdir(), 'surfers', 'tasks');

export class Scratch {
  private real?: string;
  constructor(private root = defaultScratchRoot()) {}

  /** The root with symlinks resolved (/var/folders is /private/var/folders on macOS), so paths compare as the shell sees them. */
  private base(): string {
    if (this.real) return this.real;
    try {
      fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
      this.real = realPath(this.root);
    } catch {
      return path.resolve(this.root);
    }
    return this.real;
  }

  /** Where a task's scratch folder is. It may not exist yet. */
  dir(taskId: string): string {
    return path.join(this.base(), taskId);
  }

  /** Makes the folder if it's missing (the first turn, after Done and reopening, or after macOS cleared it) and returns it. */
  make(taskId: string): string {
    const d = this.dir(taskId);
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    return d;
  }

  remove(taskId: string): void {
    // Never fails the task's ending: a program still letting go of it (Windows) gets it cleared a moment later.
    clearTemp(this.dir(taskId));
  }

  /** What a task's commands get, so temporary files land in its folder. */
  env(taskId: string): Record<string, string> {
    const d = this.make(taskId);
    return { TMPDIR: d, TMP: d, TEMP: d };
  }

  /**
   * On start: Done tasks' folders go, and so do ones of tasks this app doesn't know once they're a week old
   * (they may belong to another data folder that is still running).
   */
  sweep(tasks: { id: string; status: string }[], now = Date.now()): string[] {
    const gone: string[] = [];
    for (const full of this.toSweep(tasks, now)) {
      try {
        fs.rmSync(full, RM_TREE);
        gone.push(path.basename(full));
      } catch {}
    }
    return gone;
  }

  /**
   * sweep, removing the folders in the background (fs.promises), one after another. `tasks` is asked again before
   * each removal, so a task picked up again meanwhile keeps its folder.
   */
  async sweepLater(tasks: () => { id: string; status: string }[], now = Date.now()): Promise<string[]> {
    const gone: string[] = [];
    for (const full of this.toSweep(tasks(), now)) {
      const t = tasks().find((x) => x.id === path.basename(full));
      if (t && t.status !== 'done') continue;
      try {
        await fs.promises.rm(full, { recursive: true, force: true });
        gone.push(path.basename(full));
      } catch {}
    }
    return gone;
  }

  /** The folders sweep removes. */
  private toSweep(tasks: { id: string; status: string }[], now: number): string[] {
    const byId = new Map(tasks.map((t) => [t.id, t]));
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.base());
    } catch {
      return [];
    }
    const out: string[] = [];
    for (const name of names) {
      const t = byId.get(name);
      if (t && t.status !== 'done') continue;
      const full = path.join(this.base(), name);
      try {
        if (!t && now - fs.statSync(full).mtimeMs < STRANGER_AGE) continue;
        out.push(full);
      } catch {}
    }
    return out;
  }
}
