/**
 * Persistent background daemon support (Mac app):
 * - Build identity (`buildId` in `build.json`)
 * - Planned-restart auto-resume (`restart-intent.json`) when a swap or update interrupts tasks that work or wait for an OK
 * - Drain-then-swap controller (`DaemonController`): stages a newer build and swaps automatically as soon as
 *   active turns and background jobs reach 0, or immediately on explicit "Restart now" / `FORCE=1`.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DaemonState } from '../shared/types.js';
import { renameOver } from './platform.js';

export interface RestartIntent {
  at: number;
  reason: 'swap' | 'update' | 'dev';
  tasks: string[];
  leads: string[];
}

export interface StagedBuild {
  buildId: string;
  nodePath: string;
  serverPath: string;
  version?: string;
}

const INTENT_FILE = 'restart-intent.json';
const DEFAULT_INTENT_MAX_AGE_MS = 3 * 60 * 1000;
/** Windows' installer runs between the stop and the start, and can wait for you. */
const UPDATE_INTENT_MAX_AGE_MS = 15 * 60 * 1000;

/** Reads `buildId` from `<distDir>/build.json`, falling back to `SURFERS_BUILD_ID`. */
export function readBuildId(distDir: string): string | undefined {
  if (process.env.SURFERS_BUILD_ID) return process.env.SURFERS_BUILD_ID;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(distDir, 'build.json'), 'utf8')) as { buildId?: unknown };
    return typeof raw.buildId === 'string' && raw.buildId.trim() ? raw.buildId.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Records a planned restart so the next launch auto-resumes interrupted working tasks instead of pausing them. */
export function writeRestartIntent(dataDir: string, intent: RestartIntent): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const file = path.join(dataDir, INTENT_FILE);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(intent), { mode: 0o600 });
    renameOver(tmp, file);
  } catch {
    // Best effort: without the file, the next launch falls back to the safe Continue card.
  }
}

/** Reads and deletes a planned-restart marker if it is fresh enough; returns null on normal starts or crashes. */
export function consumeRestartIntent(dataDir: string, maxAgeMs?: number, now = Date.now()): RestartIntent | null {
  const file = path.join(dataDir, INTENT_FILE);
  if (!fs.existsSync(file)) return null;
  let parsed: Partial<RestartIntent> | null = null;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<RestartIntent>;
  } catch {
    parsed = null;
  }
  try {
    fs.unlinkSync(file);
  } catch {}
  if (!parsed || typeof parsed.at !== 'number') return null;
  if (now - parsed.at > (maxAgeMs ?? (parsed.reason === 'update' ? UPDATE_INTENT_MAX_AGE_MS : DEFAULT_INTENT_MAX_AGE_MS)) || parsed.at - now > 30_000) return null;
  return {
    at: parsed.at,
    reason: parsed.reason === 'update' || parsed.reason === 'dev' ? parsed.reason : 'swap',
    tasks: Array.isArray(parsed.tasks) ? parsed.tasks.filter((x): x is string => typeof x === 'string') : [],
    leads: Array.isArray(parsed.leads) ? parsed.leads.filter((x): x is string => typeof x === 'string') : [],
  };
}

/** Removes old staged daemon builds under `<dataDir>/daemon/builds/`, keeping the active and pending ones. */
export function cleanOldDaemonBuilds(dataDir: string, keepBuildIds: (string | undefined)[]): string[] {
  const buildsDir = path.join(dataDir, 'daemon', 'builds');
  if (!fs.existsSync(buildsDir)) return [];
  const keep = new Set(keepBuildIds.filter((x): x is string => !!x));
  const removed: string[] = [];
  try {
    for (const entry of fs.readdirSync(buildsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || keep.has(entry.name)) continue;
      try {
        fs.rmSync(path.join(buildsDir, entry.name), { recursive: true, force: true });
        removed.push(entry.name);
      } catch {
        // Ignore if another process still holds a handle.
      }
    }
  } catch {}
  return removed;
}

export class DaemonController {
  private pending: (StagedBuild & { stagedAt: number }) | null = null;
  private swapping = false;
  private timer: NodeJS.Timeout | null = null;
  private lastActiveCount = -1;

  constructor(
    readonly buildId: string | undefined,
    readonly persistent: boolean,
    private opts: {
      activeCount: () => number;
      onState: (state: DaemonState) => void;
      onSwap: (target: StagedBuild, swapOpts: { force: boolean }) => Promise<void>;
      checkEveryMs?: number;
    },
  ) {}

  getState(): DaemonState {
    return {
      ...(this.buildId ? { buildId: this.buildId } : {}),
      ...(this.persistent ? { persistent: true } : {}),
      ...(this.pending
        ? {
            pendingUpdate: {
              buildId: this.pending.buildId,
              ...(this.pending.version ? { version: this.pending.version } : {}),
              stagedAt: this.pending.stagedAt,
              activeCount: Math.max(0, this.opts.activeCount()),
            },
          }
        : {}),
      ...(this.swapping ? { swapping: true } : {}),
    };
  }

  /** True when a newer build is staged and waiting for active work to finish, or already swapping. */
  isDraining(): boolean {
    return !!this.pending || this.swapping;
  }

  /**
   * Registers a newly built/staged daemon target.
   * - Same buildId (without `force`): no-op (`current`).
   * - Idle (or `force: true`): swaps immediately (`swapping`).
   * - Active turns/jobs running: enters drain mode and swaps automatically as soon as work hits 0 (`draining`).
   */
  stage(target: StagedBuild & { force?: boolean }): { status: 'current' | 'swapping' | 'draining'; state: DaemonState } {
    if (this.swapping) return { status: 'swapping', state: this.getState() };
    if (!target.force && this.buildId && target.buildId === this.buildId) {
      if (this.pending) {
        this.pending = null;
        this.clearTimer();
        this.emit();
      }
      return { status: 'current', state: this.getState() };
    }
    this.pending = {
      buildId: target.buildId,
      nodePath: target.nodePath,
      serverPath: target.serverPath,
      version: target.version,
      stagedAt: Date.now(),
    };
    const active = this.opts.activeCount();
    this.lastActiveCount = active;
    if (target.force || active === 0) {
      this.triggerSwap(!!target.force);
      return { status: 'swapping', state: this.getState() };
    }
    this.armTimer();
    this.emit();
    return { status: 'draining', state: this.getState() };
  }

  /** Forces an immediate swap to the staged build (recording restart intent so active tasks auto-resume). */
  restartNow(): { status: 'swapping' | 'idle'; state: DaemonState } {
    if (this.swapping) return { status: 'swapping', state: this.getState() };
    if (!this.pending) return { status: 'idle', state: this.getState() };
    this.triggerSwap(true);
    return { status: 'swapping', state: this.getState() };
  }

  /** Re-checks whether all active turns/jobs have finished so a staged update can swap cleanly. */
  checkDrain(): void {
    if (!this.pending || this.swapping) return;
    const active = this.opts.activeCount();
    if (active === 0) {
      this.triggerSwap(false);
      return;
    }
    if (active !== this.lastActiveCount) {
      this.lastActiveCount = active;
      this.emit();
    }
  }

  stop(): void {
    this.clearTimer();
  }

  private triggerSwap(force: boolean): void {
    if (!this.pending || this.swapping) return;
    this.swapping = true;
    this.clearTimer();
    const target = this.pending;
    this.emit();
    void this.opts.onSwap(target, { force }).catch((err) => {
      // If spawning the new daemon failed, stay alive and clear swapping so the user can retry.
      console.error('Daemon swap failed:', err);
      this.swapping = false;
      this.emit();
    });
  }

  private armTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.checkDrain(), this.opts.checkEveryMs ?? 2000);
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  private emit(): void {
    this.opts.onState(this.getState());
  }
}
