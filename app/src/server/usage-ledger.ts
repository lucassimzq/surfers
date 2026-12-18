/**
 * Tokens by day, for Settings, Usage ("Where it went", shared/usage-spend.ts): one row per local day, AI, chat
 * (crew member or group) and task, added up each time a turn reports its tokens (Orchestrator's onTokens).
 *
 * Kept in its own file next to state.json (usage-days.json), not in the state, so it never travels to the window or
 * the phone with every change. Run messages can't stand in for it: a run with no steps is dropped when its turn ends.
 * The first time, it starts from the runs still in the chats. Rows older than KEEP_DAYS go.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AgentId, Message, TokenUse } from '../shared/types.js';
import { localDay, type UsageDay } from '../shared/usage-spend.js';

export const KEEP_DAYS = 120;
const SAVE_MS = 2000;

const keyOf = (r: Pick<UsageDay, 'day' | 'agent' | 'chat' | 'taskId'>) => `${r.day}|${r.agent}|${r.chat}|${r.taskId || ''}`;

export class UsageLedger {
  private file: string;
  private days = new Map<string, UsageDay>();
  private timer?: NodeJS.Timeout;

  constructor(dir: string, messages: Message[] = [], now = Date.now()) {
    this.file = path.join(dir, 'usage-days.json');
    let saved: UsageDay[] | null = null;
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Array.isArray(j?.days)) saved = j.days;
    } catch {
      // No file yet (or a broken one): start from the runs still in the chats.
    }
    const oldest = localDay(now - KEEP_DAYS * 86_400_000);
    if (saved) {
      for (const r of saved) if (r && typeof r.day === 'string' && r.day >= oldest && r.tokens) this.days.set(keyOf(r), r);
    } else {
      for (const m of messages) {
        const t = m.run?.tokens;
        // Tokens only ever came from Claude Code before this ledger.
        if (m.role === 'run' && t) this.add(m.run!.startedAt || m.at, 'claude', m.botId || m.projectId, m.taskId, t, false);
      }
      this.save();
    }
  }

  /** A turn's tokens, on the day `at` falls on. */
  add(at: number, agent: AgentId, chat: string, taskId: string | undefined, t: TokenUse, persist = true) {
    if (!(t.input + t.cacheWrite + t.cacheRead + t.output)) return;
    const row: UsageDay = { day: localDay(at), agent, chat, ...(taskId ? { taskId } : {}), tokens: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 } };
    const k = keyOf(row);
    const r = this.days.get(k) || row;
    const cost = (r.tokens.cost || 0) + (t.cost || 0);
    r.tokens = { input: r.tokens.input + t.input, cacheWrite: r.tokens.cacheWrite + t.cacheWrite, cacheRead: r.tokens.cacheRead + t.cacheRead, output: r.tokens.output + t.output, ...(cost ? { cost } : {}) };
    this.days.set(k, r);
    if (persist) this.later();
  }

  rows(): UsageDay[] {
    return [...this.days.values()];
  }

  private writing: Promise<void> = Promise.resolve();

  private later() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.saveAsync();
    }, SAVE_MS);
    this.timer.unref?.();
  }

  /** Non-blocking atomic write for periodic timer flushes so active turns don't stall on disk I/O. */
  private saveAsync() {
    const payload = JSON.stringify({ days: this.rows() });
    const tmp = this.file + '.tmp';
    this.writing = this.writing
      .then(async () => {
        await fs.promises.writeFile(tmp, payload, { mode: 0o600 });
        await fs.promises.rename(tmp, this.file);
      })
      .catch(() => {
        // The folder went away (tests clean up): nothing to keep.
      });
  }

  /** Writes now (also on quit). Atomic: a temp file renamed over the old one. */
  save() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ days: this.rows() }), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch {
      // The folder went away (tests clean up): nothing to keep.
    }
  }
}
