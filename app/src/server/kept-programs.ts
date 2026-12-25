/**
 * Agent programs left open between two messages of one conversation, so the next message doesn't wait for the program
 * to start, sign in, open the conversation and connect its tools all over again. acp-engine.ts takes one out for a
 * turn and puts it back when the turn ended well; here it waits a few minutes, and only a few wait at a time.
 * Claude Code has its own like this in cli-engine.ts.
 */
import os from 'node:os';

export interface KeptProgram {
  /** Settles when the program ends, by itself or not. */
  readonly ended: Promise<unknown>;
  alive(): boolean;
  stop(): void;
}

export interface KeepOptions {
  /** How many may wait at a time. The one used longest ago goes first. */
  max: number;
  /** How long one waits for its next message. */
  idleMs: number;
}

/** How often the waiting ones are looked at. A gap this many times longer means the computer slept. */
const LOOK_MS = 10_000;
const SLEPT = 3;

export class KeptPrograms<T extends KeptProgram> {
  /** By conversation, the one used longest ago first. */
  private waiting = new Map<string, { program: T; key: string; since: number }>();
  private timer?: NodeJS.Timeout;
  private looked = 0;
  private network = '';

  constructor(private o: KeepOptions) {}

  get size(): number {
    return this.waiting.size;
  }

  /** The program that has this conversation open, if it was started the way this turn needs (`key`). Any other is stopped. */
  take(conversation: string, key: string): T | undefined {
    this.look();
    const w = this.waiting.get(conversation);
    if (w?.key !== key || !w.program.alive()) {
      this.stop(conversation);
      return undefined;
    }
    this.waiting.delete(conversation);
    return w.program;
  }

  put(conversation: string, key: string, program: T): void {
    this.look();
    this.stop(conversation);
    if (!program.alive()) return program.stop();
    this.waiting.set(conversation, { program, key, since: Date.now() });
    void program.ended.then(() => this.stop(conversation, program));
    for (const oldest of [...this.waiting.keys()].slice(0, Math.max(0, this.waiting.size - this.o.max))) this.stop(oldest);
    this.timer ??= setInterval(() => this.look(), Math.min(LOOK_MS, this.o.idleMs));
    this.timer.unref?.();
  }

  /** Stops the one that has this conversation open, if any. `only`: not another program that waits for it by now. */
  stop(conversation: string, only?: T): void {
    const w = this.waiting.get(conversation);
    if (!w || (only && w.program !== only)) return;
    this.waiting.delete(conversation);
    w.program.stop();
  }

  clear(): void {
    for (const conversation of [...this.waiting.keys()]) this.stop(conversation);
  }

  /**
   * Stops the ones that waited too long, and all of them once the computer slept or its network changed: their
   * connections are dead then, and Antigravity was seen to wait on those for minutes instead of making new ones.
   */
  private look(): void {
    const now = Date.now();
    const network = addresses();
    if (now - this.looked > SLEPT * LOOK_MS || network !== this.network) this.clear();
    this.looked = now;
    this.network = network;
    for (const [conversation, w] of [...this.waiting]) if (now - w.since >= this.o.idleMs) this.stop(conversation);
    if (this.waiting.size) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }
}

/** The computer's own addresses, without the ones that only reach what's next to it (those come and go by themselves). */
function addresses(): string {
  try {
    return Object.values(os.networkInterfaces())
      .flatMap((all) => all || [])
      .filter((a) => !a.internal && !a.address.startsWith('fe80:'))
      .map((a) => a.address)
      .sort()
      .join(' ');
  } catch {
    return ''; // the system wouldn't say
  }
}
