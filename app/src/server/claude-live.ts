import crypto from 'node:crypto';
import fs from 'node:fs';
import type { LiveTurn, SaidMidTurn, TurnRequest } from './engine.js';
import { inlineImage } from './attachments.js';

/*
 * Talking to Claude Code while its turn runs, the same for your own Claude Code (cli-engine.ts) and the Agent SDK
 * (sdk-engine.ts), which speak the same messages.
 *
 * A message sent to a running turn waits inside Claude Code until the tool call it is in ends, which can be minutes for
 * a test run. So the app also moves that command to the background (what Ctrl+B does in the terminal): the call ends at
 * once, Claude reads the message, and the command goes on. Claude Code can only move a command it has said it started
 * (task_started, a few seconds after the call), so an earlier message waits for that.
 *
 * The command lives in this program, and Claude Code starts a turn by itself when it ends. So the app's turn isn't over
 * with the first result: it lasts until every moved command has ended and every message was read.
 */

/** After the last moved command ended, how long Claude Code gets to start its turn about it. */
export const WAKE_MS = 15_000;
/** The same when it ended while Claude was still at work: the turn about it, if any, follows the result at once. */
const FOLLOW_MS = 2_500;

interface Task {
  id: string;
  label: string;
  at: number;
  moved: boolean;
}

export interface ClaudePipe {
  write(message: Record<string, unknown>): void;
  control(request: Record<string, unknown>): void;
  /** Nothing is left for this turn to wait for, though no result says so. */
  over(): void;
}

/** One user message for Claude Code, with any small images first. */
export function userMessage(text: string, files: TurnRequest['attachments'] = [], uuid?: string): Record<string, unknown> {
  const content: Record<string, unknown>[] = files.filter(inlineImage).map((f) => ({ type: 'image', source: { type: 'base64', media_type: f.mime, data: fs.readFileSync(f.path).toString('base64') } }));
  content.push({ type: 'text', text });
  return { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, ...(uuid ? { uuid } : {}) };
}

export class ClaudeLive implements LiveTurn {
  private tasks = new Map<string, Task>();
  /** Messages Claude hasn't read yet: Claude Code's uuid for each, and the app's id. */
  private unread = new Map<string, string>();
  /** The ones of those that wait for the command Claude is in (SaidMidTurn.quiet). */
  private quiet = new Set<string>();
  /** A moved command ended while Claude was at work, so a turn about it may follow the next result. */
  private news = false;
  private idle = false;
  private closed = false;
  private timer?: NodeJS.Timeout;

  constructor(
    private req: Pick<TurnRequest, 'onHeard' | 'onMoved' | 'onMovedEnd'>,
    private pipe: ClaudePipe,
    private wakeMs = WAKE_MS,
  ) {}

  async say(m: SaidMidTurn): Promise<boolean> {
    if (this.closed) return false;
    const uuid = crypto.randomUUID();
    this.unread.set(uuid, m.id);
    if (m.quiet) this.quiet.add(uuid);
    this.idle = false;
    clearTimeout(this.timer);
    this.pipe.write(userMessage(m.text, m.files, uuid));
    if (!m.quiet) this.moveAside();
    return true;
  }

  /** Every message Claude Code prints goes through here first. */
  saw(m: any): void {
    if (m?.type === 'user' && m.isReplay) {
      this.heard(String(m.uuid || ''));
      return;
    }
    if (m?.type === 'assistant' || m?.type === 'stream_event') {
      this.idle = false;
      clearTimeout(this.timer);
    }
    if (m?.type !== 'system') return;
    if (m.subtype === 'task_started' && typeof m.task_id === 'string') {
      this.tasks.set(m.task_id, { id: m.task_id, label: String(m.description || 'Command'), at: Date.now(), moved: false });
      // One started in the background on purpose isn't in the way, and isn't the app's to follow.
      if (m.is_backgrounded === true) this.tasks.delete(m.task_id);
      else if (this.unread.size > this.quiet.size) this.moveAside();
    } else if (m.subtype === 'task_updated') {
      const t = this.tasks.get(m.task_id);
      if (t && m.patch?.is_backgrounded === true && !t.moved) {
        t.moved = true;
        this.req.onMoved?.({ id: t.id, command: t.label, startedAt: t.at, stop: () => this.pipe.control({ subtype: 'stop_task', task_id: t.id }) });
      }
    } else if (m.subtype === 'task_notification') {
      const t = this.tasks.get(m.task_id);
      if (!t) return;
      this.tasks.delete(t.id);
      if (!t.moved) return;
      const said = /exit code (-?\d+)/.exec(String(m.summary || ''))?.[1];
      const exitCode = said !== undefined ? Number(said) : m.status === 'completed' ? 0 : null;
      this.req.onMovedEnd?.(t.id, { exitCode, ...(m.status === 'stopped' || m.status === 'killed' ? { stopped: true } : {}), tail: tailOf(m.output_file) });
      if (!this.idle) this.news = true;
      else if (!this.waiting) this.wait(this.wakeMs);
    }
  }

  /** A result came. True: the app's turn is over. */
  ended(): boolean {
    this.idle = true;
    if (this.waiting) return false;
    if (!this.news) return true;
    this.news = false;
    this.wait(Math.min(FOLLOW_MS, this.wakeMs));
    return false;
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    for (const t of this.tasks.values()) if (t.moved) this.req.onMovedEnd?.(t.id, { exitCode: null, stopped: true });
    this.tasks.clear();
  }

  private get waiting(): boolean {
    return this.unread.size > 0 || [...this.tasks.values()].some((t) => t.moved);
  }

  private heard(uuid: string) {
    const id = this.unread.get(uuid);
    if (id === undefined) return;
    this.unread.delete(uuid);
    this.quiet.delete(uuid);
    this.req.onHeard?.(id);
  }

  private moveAside() {
    if ([...this.tasks.values()].some((t) => !t.moved)) this.pipe.control({ subtype: 'background_tasks' });
  }

  /** Claude Code normally starts a turn about a command that ended. If it doesn't, the turn is over. */
  private wait(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.idle && !this.waiting && !this.closed) this.pipe.over();
    }, ms);
    this.timer.unref?.();
  }
}

/** The last of what a command printed, from the file Claude Code keeps it in. */
function tailOf(file: unknown): string | undefined {
  if (typeof file !== 'string' || !file) return undefined;
  try {
    const text = fs.readFileSync(file, 'utf8');
    return text.slice(-8000).replace(/\n*\[exited with code -?\d+\]\s*$/, '').trimEnd() || undefined;
  } catch {
    return undefined;
  }
}
