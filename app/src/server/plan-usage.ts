/**
 * Plan limits for the AIs whose programs report them, shown beside Send and in Settings > AI.
 * The numbers always come from the AI's own program, never from its sign-in:
 *
 * - Claude, on your Claude Code sign-in:
 *   - `get_usage`, the control request behind Claude Code's `/usage` (the Agent SDK's `usage_EXPERIMENTAL…`, experimental).
 *     A short `claude -p` process answers it without a prompt, so no model runs and nothing is used up.
 *   - `rate_limit_event` in a turn's stream-json output when the status changes: allowed, allowed_warning (close)
 *     or rejected (limit reached).
 * - ChatGPT, on your ChatGPT plan through Codex: `account/rateLimits/read` and the `account/rateLimits/updated`
 *   notification of `codex app-server` (learn.chatgpt.com/docs/app-server.md, "Rate limits (ChatGPT)"). An API key
 *   gets no limits from Codex. Codex has no "close" signal, so ChatGPT counts as close from 90%.
 * - Antigravity, on your Google AI plan through `agy`: `agy --print "/usage" --output-format json`, a built-in
 *   read-only command that spends 0 tokens and leaves no conversation. It returns per-group 5-hour and weekly
 *   buckets (`remaining_fraction`, `reset_time`); an API key exits with code 2 (no plan quota). Like Codex, it has
 *   no "close" signal, so Antigravity counts as close from 90%.
 *
 * Gemini (API key only) and Grok report nothing documented, so they get no ring. While a limit is reached, tasks
 * wait for the reset and leads hold your message (Orchestrator); the app tells you when it's reached and reset.
 */
import { execFile } from 'node:child_process';
import { startLine } from './platform.js';
import fs from 'node:fs';
import { AGENTS, DEFAULT_AGENT, limitWarning, resetLabel, usageState, type AgentId, type PlanUsage, type PlanWindow } from '../shared/types.js';
import { claudeControl } from './cli-engine.js';
import type { Store } from './store.js';

/** The AIs whose programs report plan limits. */
/** OpenRouter reports credit (PlanUsage.credit), not plan windows. */
export const USAGE_AGENTS = ['claude', 'codex', 'antigravity', 'openrouter'] as const;
export type UsageAgent = (typeof USAGE_AGENTS)[number];
export const isUsageAgent = (a: unknown): a is UsageAgent => USAGE_AGENTS.includes(a as UsageAgent);

const MODEL_WEEKS: Record<string, string> = { seven_day_opus: 'Opus', seven_day_sonnet: 'Sonnet' };
const MIN_GAP = 60_000;
const EVERY = 15 * 60_000;
/** ChatGPT and Antigravity have no warning of their own: close means this full. */
const CLOSE_PCT = 90;
/** Google env vars that would steer `agy` away from its saved Google sign-in. */
const GOOGLE_ENV = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_GEMINI_BASE_URL'];

/** What Claude Code's `get_usage` answers with, the parts the app uses. */
export interface ClaudeUsageReply {
  rate_limits_available?: boolean;
  rate_limits?: Record<string, { utilization?: number | null; resets_at?: string | null } | null> | null;
}

/** A Claude `rate_limit_event`'s `rate_limit_info`. */
export interface RateLimitInfo {
  status?: 'allowed' | 'allowed_warning' | 'rejected';
  resetsAt?: number;
  rateLimitType?: string;
  utilization?: number;
  overageStatus?: string;
  isUsingOverage?: boolean;
}

const clampPct = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

function claudeWindow(w: { utilization?: number | null; resets_at?: string | null } | null | undefined): PlanWindow | undefined {
  if (!w || typeof w.utilization !== 'number') return undefined;
  const at = w.resets_at ? Date.parse(w.resets_at) : NaN;
  return { pct: clampPct(w.utilization), ...(Number.isFinite(at) ? { resetsAt: at } : {}) };
}

/** The latest reset among full windows: a reached limit until then. */
function fullUntil(windows: (PlanWindow | undefined)[], now: number): number | undefined {
  const full = windows.filter((w): w is PlanWindow => !!w && w.pct >= 100 && !!w.resetsAt && w.resetsAt > now);
  return full.length ? Math.max(...full.map((w) => w.resetsAt!)) : undefined;
}

/** A Claude `get_usage` reply in the app's shape. Null when plan limits don't apply (no plan on this sign-in). */
export function fromClaude(r: ClaudeUsageReply, prev: PlanUsage | undefined, now = Date.now()): PlanUsage | null {
  if (!r.rate_limits_available || !r.rate_limits) return null;
  const rl = r.rate_limits;
  const u: PlanUsage = { checkedAt: now };
  const session = claudeWindow(rl.five_hour);
  const week = claudeWindow(rl.seven_day);
  if (session) u.session = session;
  if (week) u.week = week;
  const models = Object.entries(MODEL_WEEKS).flatMap(([k, name]) => {
    const w = claudeWindow(rl[k]);
    return w ? [{ name, ...w }] : [];
  });
  if (models.length) u.models = models;
  u.limitedUntil = fullUntil([session, week], now);
  // A full Opus or Sonnet week stops that model only.
  const limits = models.flatMap((m) => (m.pct >= 100 && m.resetsAt && m.resetsAt > now ? [{ name: m.name, until: m.resetsAt }] : []));
  if (limits.length) u.limits = limits;
  // A limit Claude Code said was reached holds until its time, unless the numbers show room again.
  if (!u.limitedUntil && prev?.limitedUntil && prev.limitedUntil > now && !session && !week) u.limitedUntil = prev.limitedUntil;
  if (!u.limitedUntil) delete u.limitedUntil;
  if (prev?.warnUntil && prev.warnUntil > now && !u.limitedUntil) u.warnUntil = prev.warnUntil;
  return u;
}

/** Folds a Claude rate_limit_event in. Claude Code decides what counts as close; the app doesn't grade it. */
export function withClaudeEvent(prev: PlanUsage | undefined, info: RateLimitInfo, now = Date.now()): PlanUsage {
  const u: PlanUsage = { ...prev };
  const at = typeof info.resetsAt === 'number' ? info.resetsAt * 1000 : undefined;
  // Python's SDK documents utilization as 0 to 1; take 0 to 100 too.
  const pct = typeof info.utilization === 'number' ? clampPct(info.utilization <= 1 ? info.utilization * 100 : info.utilization) : undefined;
  if (pct !== undefined) {
    const w = { pct, ...(at ? { resetsAt: at } : {}) };
    if (info.rateLimitType === 'five_hour') u.session = w;
    else if (info.rateLimitType === 'seven_day') u.week = w;
    else if (info.rateLimitType && MODEL_WEEKS[info.rateLimitType]) {
      const name = MODEL_WEEKS[info.rateLimitType];
      u.models = [...(u.models || []).filter((m) => m.name !== name), { name, ...w }];
    }
  }
  const modelName = info.rateLimitType ? MODEL_WEEKS[info.rateLimitType] : undefined;
  if (modelName) {
    // A model's own week: it only stops that model, so the AI as a whole stays open.
    const rest = (u.limits || []).filter((l) => l.name !== modelName);
    const extraOn = info.isUsingOverage || info.overageStatus === 'allowed' || info.overageStatus === 'allowed_warning';
    if (info.status === 'rejected' && !extraOn) rest.push({ name: modelName, until: at || now + 30 * 60_000 });
    if (rest.length) u.limits = rest;
    else delete u.limits;
    return u;
  }
  // Paying for extra usage keeps work going past the plan's limit.
  const extra = info.isUsingOverage || info.overageStatus === 'allowed' || info.overageStatus === 'allowed_warning';
  if (info.status === 'rejected' && !extra) {
    u.limitedUntil = at || now + 30 * 60_000;
    delete u.warnUntil;
  } else if (info.status === 'allowed_warning') {
    u.warnUntil = at || now + 60 * 60_000;
    delete u.limitedUntil;
  } else if (info.status === 'allowed' || extra) {
    delete u.limitedUntil;
    delete u.warnUntil;
  }
  return u;
}

function codexWindow(w: any): (PlanWindow & { mins?: number }) | undefined {
  if (!w || typeof w.usedPercent !== 'number') return undefined;
  const at = typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : undefined;
  return { pct: clampPct(w.usedPercent), ...(at ? { resetsAt: at } : {}), ...(typeof w.windowDurationMins === 'number' ? { mins: w.windowDurationMins } : {}) };
}

/**
 * Codex's `account/rateLimits/read` answer (or an `account/rateLimits/updated` that carries the limits) in the app's
 * shape. Its Codex bucket has a primary and a secondary window; the one up to a day long is the session, the longer
 * one the week. Null when there are no limits (an API key).
 */
export function fromCodex(r: any, now = Date.now()): PlanUsage | null {
  const rl = r?.rateLimitsByLimitId?.codex || r?.rateLimits;
  if (!rl || typeof rl !== 'object') return null;
  const wins = [codexWindow(rl.primary), codexWindow(rl.secondary)].filter((w): w is PlanWindow & { mins?: number } => !!w);
  if (!wins.length) return null;
  const isShort = (w: { mins?: number }, i: number) => (w.mins !== undefined ? w.mins <= 24 * 60 : i === 0);
  const strip = ({ mins: _m, ...w }: PlanWindow & { mins?: number }): PlanWindow => w;
  const session = wins.find(isShort);
  const week = wins.find((w, i) => !isShort(w, i));
  const u: PlanUsage = { checkedAt: now };
  if (session) u.session = strip(session);
  if (week) u.week = strip(week);
  let until = fullUntil([u.session, u.week], now);
  // Codex names a reached limit even when its window reads under 100.
  if (!until && rl.rateLimitReachedType) until = Math.max(...wins.map((w) => w.resetsAt || 0)) || now + 30 * 60_000;
  if (until) u.limitedUntil = until;
  else {
    const close = wins.filter((w) => w.pct >= CLOSE_PCT && w.resetsAt && w.resetsAt > now);
    if (close.length) u.warnUntil = Math.min(...close.map((w) => w.resetsAt!));
  }
  return u;
}

/** What `agy --print "/usage" --output-format json` answers with, the parts the app uses. */
export interface AgyUsageBucket {
  id?: string;
  name?: string;
  window?: string;
  remaining_fraction?: number | null;
  reset_time?: string | null;
}

export interface AgyUsageGroup {
  name?: string;
  buckets?: AgyUsageBucket[] | null;
}

export interface AgyUsageReply {
  status?: string;
  command?: { name?: string; data?: { groups?: AgyUsageGroup[] | null } | null } | null;
}

function agyWindow(b: AgyUsageBucket | null | undefined): PlanWindow | undefined {
  if (!b || typeof b.remaining_fraction !== 'number' || !Number.isFinite(b.remaining_fraction)) return undefined;
  const at = b.reset_time ? Date.parse(b.reset_time) : NaN;
  return { pct: clampPct((1 - b.remaining_fraction) * 100), ...(Number.isFinite(at) ? { resetsAt: at } : {}) };
}

const isAgyShort = (b: AgyUsageBucket) => b.window === '5h' || /5h|five.?hour/i.test(b.id || '') || /five.?hour/i.test(b.name || '');

const agyGroupLabel = (name: string) => name.trim().replace(/\s+models$/i, '') || 'Other';

/**
 * Antigravity's `/usage` JSON in the app's shape. The main Gemini Models group fills `session` (5h) and `week`;
 * extra model groups (such as Claude and GPT, or Gemini 4 Argon) go into `models` with their window kind.
 * Null when there are no quota groups (no Google AI plan on this sign-in).
 */
export function fromAntigravity(r: AgyUsageReply | null | undefined, now = Date.now()): PlanUsage | null {
  const groups = (Array.isArray(r?.command?.data?.groups) ? r!.command!.data!.groups : []).filter((g): g is AgyUsageGroup => !!g && Array.isArray(g.buckets) && g.buckets.length > 0);
  if (!groups.length) return null;
  const primary =
    groups.find((g) => /^gemini\s+models$/i.test((g.name || '').trim())) ||
    groups.find((g) => g.buckets!.some((b) => b.id === 'gemini-5h' || b.id === 'gemini-weekly')) ||
    groups[0];
  const u: PlanUsage = { checkedAt: now };
  const models: NonNullable<PlanUsage['models']> = [];
  for (const b of primary.buckets || []) {
    const w = agyWindow(b);
    if (!w) continue;
    if (isAgyShort(b) && !u.session) u.session = w;
    else if (!isAgyShort(b) && !u.week) u.week = w;
    else models.push({ name: b.name?.trim() || agyGroupLabel(primary.name || ''), window: isAgyShort(b) ? 'session' : 'week', ...w });
  }
  for (const g of groups) {
    if (g === primary) continue;
    const label = agyGroupLabel(g.name || '');
    const entries = (g.buckets || [])
      .map((b) => {
        const w = agyWindow(b);
        return w ? { name: label, window: (isAgyShort(b) ? 'session' : 'week') as 'session' | 'week', ...w } : undefined;
      })
      .filter((x): x is NonNullable<typeof x> => !!x);
    // Show the 5-hour window before the weekly one within each group.
    entries.sort((a, b) => (a.window === b.window ? 0 : a.window === 'session' ? -1 : 1));
    models.push(...entries);
  }
  if (!u.session && !u.week && !models.length) return null;
  if (models.length) u.models = models;
  // Each quota group limits its own models. Only when every group is full is the whole AI out.
  const byGroup = groups.map((g) => ({ name: agyGroupLabel(g.name || ''), until: fullUntil((g.buckets || []).map(agyWindow), now) }));
  const limits = byGroup.flatMap((g) => (g.until ? [{ name: g.name, until: g.until }] : []));
  if (limits.length) u.limits = limits;
  if (limits.length === groups.length) u.limitedUntil = Math.max(...limits.map((l) => l.until));
  else {
    const all = [u.session, u.week, ...models].filter((w): w is PlanWindow => !!w);
    const close = all.filter((w) => w.pct >= CLOSE_PCT && w.resetsAt && w.resetsAt > now);
    if (close.length) u.warnUntil = Math.min(...close.map((w) => w.resetsAt!));
  }
  return u;
}

/** Asks `agy` for `/usage` data via print mode. Spends 0 tokens and leaves no conversation. Null when no plan quota exists. */
export function askAntigravity(bin: string, dir: string, timeout = 20_000): Promise<AgyUsageReply | null> {
  fs.mkdirSync(dir, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
  for (const k of GOOGLE_ENV) delete env[k];
  return new Promise((resolve, reject) => {
    try {
      const s = startLine(bin, ['--print', '/usage', '--output-format', 'json', '--print-timeout', '15s']);
      execFile(s.file, s.args, { cwd: dir, env, timeout, maxBuffer: 1024 * 1024, windowsHide: true, windowsVerbatimArguments: s.verbatim }, (err, stdout) => {
        if (err) {
          // agy exits with code 2 when connected with an API key (no account quota to show).
          if ((err as { code?: number | string }).code === 2) return resolve(null);
          return reject(err);
        }
        const raw = stdout.trim();
        if (!raw) return resolve(null);
        try {
          resolve(JSON.parse(raw) as AgyUsageReply);
        } catch (e) {
          reject(e);
        }
      });
    } catch (e) {
      reject(e);
    }
  });
}

/** Asks your Claude Code for `/usage` data with the `get_usage` control request. No prompt is sent. */
export function askClaudeCode(bin: string, dir: string, timeout = 20_000): Promise<ClaudeUsageReply> {
  return claudeControl(bin, dir, { subtype: 'get_usage', skip_behaviors: true }, {
    timeout,
    failed: "Claude Code couldn't read your plan usage",
    silent: "Claude Code didn't report your plan usage. Update Claude Code, then check again.",
  });
}

/** Where each AI's numbers come from. Null: no plan limits for it now (not on a plan); the old numbers go. Throws: keep them. */
/** OpenRouter's is optional: without one (tests, older callers) it is never asked. */
export type UsageSources = Record<Exclude<UsageAgent, 'openrouter'>, () => Promise<PlanUsage | null>> & Partial<Record<'openrouter', () => Promise<PlanUsage | null>>>;

export class PlanUsageWatch {
  private last: Partial<Record<UsageAgent, number>> = {};
  private running: Partial<Record<UsageAgent, Promise<void>>> = {};
  private again: Partial<Record<UsageAgent, boolean>> = {};
  private follow: Partial<Record<UsageAgent, Promise<void>>> = {};
  private timer: NodeJS.Timeout | null = null;
  private resetTimers: Partial<Record<UsageAgent, NodeJS.Timeout>> = {};
  private waiters = new Set<() => void>();
  /** Shows a Mac notification. Set by main. */
  notify: (title: string, body: string) => void = () => undefined;
  /** A limit ended: messages waiting for it can go. Set by main. */
  onReset: () => void = () => undefined;

  constructor(
    private store: Store,
    private sources: UsageSources,
  ) {}

  of(agent: AgentId): PlanUsage | undefined {
    return this.store.data.usage?.[agent];
  }

  start(first = 5_000) {
    setTimeout(() => void this.refreshAll(true), first).unref();
    this.timer = setInterval(() => void this.refreshAll(), EVERY);
    this.timer.unref();
    for (const a of USAGE_AGENTS) this.armReset(a);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    for (const t of Object.values(this.resetTimers)) if (t) clearTimeout(t);
  }

  refreshAll(force = false): Promise<void> {
    return Promise.all(USAGE_AGENTS.map((a) => this.refresh(a, force))).then(() => undefined);
  }

  /** Asks the AI's program for fresh numbers, at most once a minute unless forced. Keeps the old ones if it fails. */
  refresh(agent: UsageAgent, force = false): Promise<void> {
    const running = this.running[agent];
    if (running) {
      if (!force) return running;
      this.again[agent] = true;
      return (this.follow[agent] ||= running
        .then(() => {
          if (!this.again[agent]) return;
          delete this.again[agent];
          return this.refresh(agent, true);
        })
        .finally(() => delete this.follow[agent]));
    }
    const source = this.sources[agent];
    if (!source) return Promise.resolve();
    if (!force && Date.now() - (this.last[agent] || 0) < MIN_GAP) return Promise.resolve();
    this.last[agent] = Date.now();
    const p = source()
      .then((u) => this.set(agent, u ?? undefined))
      .catch(() => undefined)
      .finally(() => delete this.running[agent]);
    this.running[agent] = p;
    return p;
  }

  /** Another account or organization is signed in: the old one's numbers (and its limit) aren't this one's. */
  switched(agent: UsageAgent): Promise<void> {
    if (this.of(agent)) this.set(agent, undefined);
    return this.refresh(agent, true);
  }

  /** A Claude rate_limit_event from a turn. */
  claudeEvent(info: RateLimitInfo) {
    if (!info || typeof info !== 'object') return;
    this.set('claude', withClaudeEvent(this.of('claude'), info));
  }

  /** Codex's account/rateLimits/updated. It can carry only what changed, so without whole limits it asks again. */
  codexUpdate(params: any) {
    const u = fromCodex(params);
    if (u && u.session && u.week) this.set('codex', u);
    else void this.refresh('codex', true);
  }

  /** After a turn the numbers moved: look again (at most once a minute). */
  afterTurn(agent: AgentId) {
    if (isUsageAgent(agent)) void this.refresh(agent);
  }

  /** Until when the whole AI is out of usage. Limits on one model group never count: they only warn (limitWarning). */
  limited(agent: AgentId, now = Date.now()): number | undefined {
    const u = this.of(agent);
    return usageState(u, now) === 'limited' ? u!.limitedUntil : undefined;
  }

  /** A heads-up for the lead's model list when some of the AI's model groups are out, such as "Gemini models out until 10:26 PM, may fail". */
  warning(agent: AgentId, now = Date.now()): string | undefined {
    return limitWarning(this.of(agent), now);
  }

  /**
   * Waits while the AI's limit is reached. Calls onWait with the reset time first, so the caller can say why.
   * Ends at the reset, when a fresh check says the limit is gone, or when the signal aborts.
   */
  async hold(agent: AgentId, signal: AbortSignal, onWait: (until: number) => void): Promise<void> {
    let until = this.limited(agent);
    while (until && !signal.aborted) {
      onWait(until);
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(t);
          this.waiters.delete(done);
          signal.removeEventListener('abort', done);
          resolve();
        };
        const t = setTimeout(done, Math.max(1_000, Math.min(until! - Date.now() + 5_000, 10 * 60_000)));
        this.waiters.add(done);
        signal.addEventListener('abort', done, { once: true });
      });
      if (Date.now() >= until && isUsageAgent(agent)) await this.refresh(agent, true);
      until = this.limited(agent);
    }
  }

  private set(agent: UsageAgent, next: PlanUsage | undefined) {
    const was = usageState(this.of(agent));
    const usage = { ...this.store.data.usage };
    if (next) usage[agent] = next;
    else delete usage[agent];
    this.store.data.usage = usage;
    const now = usageState(next);
    const name = AGENTS[agent].label;
    if (was !== 'limited' && now === 'limited') {
      // One notice per AI, with how much of your work it holds back; each chat it touches says the rest (LimitStrip).
      const held = this.store.data.tasks.filter((t) => t.status === 'working' && !t.question && (t.agent || DEFAULT_AGENT) === agent).length;
      const back = resetLabel(next!.limitedUntil!);
      this.notify(`${name} ran out`, held ? `${held === 1 ? '1 job waits' : held + ' jobs wait'} until ${back}, then ${held === 1 ? 'carries' : 'carry'} on by ${held === 1 ? 'itself' : 'themselves'}.` : `It is back at ${back}.`);
    }
    if (was === 'limited' && now !== 'limited' && next) this.notify(`${name} is back`, 'Work that was waiting is running again.');
    this.store.changed();
    this.armReset(agent);
    if (now !== 'limited') {
      for (const w of [...this.waiters]) w();
      if (was === 'limited') this.onReset();
    }
  }

  /** At the reset time, look again so the ring and any waiting work move on. */
  private armReset(agent: UsageAgent) {
    const old = this.resetTimers[agent];
    if (old) clearTimeout(old);
    const at = this.of(agent)?.limitedUntil;
    if (!at || at <= Date.now()) return;
    const t = setTimeout(() => void this.refresh(agent, true).then(() => this.wake(agent)), Math.min(at - Date.now() + 5_000, 2 ** 31 - 1));
    t.unref();
    this.resetTimers[agent] = t;
  }

  private wake(agent: UsageAgent) {
    const u = this.of(agent);
    // The reset passed and the program didn't say otherwise: the limit is over.
    if (u?.limitedUntil && u.limitedUntil <= Date.now()) {
      const { limitedUntil: _l, ...rest } = u;
      this.set(agent, rest);
    }
    for (const w of [...this.waiters]) w();
  }
}
