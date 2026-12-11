import type { Run, RunPhase } from './types.js';

/** A step at or over this is slow, whatever else the turn did. */
export const SLOW_MS = 30_000;
/** The turn's longest steps count as slow too, up to this many, when they took at least TOP_MIN_MS. */
export const SLOW_TOP = 3;
export const TOP_MIN_MS = 10_000;

/** How long a step took, or has taken so far while it runs. Undefined for a step with no mark. */
export function stepMs(p: RunPhase, i: number, now: number): number | undefined {
  const m = p.marks?.[i];
  if (!m) return undefined;
  return m.ms ?? Math.max(0, now - m.at);
}

/**
 * The run's slow steps, as "phase:step" keys: any of SLOW_MS or more, and the longest SLOW_TOP of TOP_MIN_MS or more.
 * Short turns get none, so their timeline stays plain.
 */
export function slowSteps(run: Run, now: number): Set<string> {
  const all: { key: string; ms: number }[] = [];
  run.phases.forEach((p, i) => p.marks?.forEach((_, j) => all.push({ key: `${i}:${j}`, ms: stepMs(p, j, now)! })));
  const slow = new Set(all.filter((s) => s.ms >= SLOW_MS).map((s) => s.key));
  for (const s of all.filter((x) => x.ms >= TOP_MIN_MS).sort((a, b) => b.ms - a.ms).slice(0, SLOW_TOP)) slow.add(s.key);
  return slow;
}

/** The time a phase's timeline spans: from its first start to its last end, at least 1 ms. */
export function phaseSpan(p: RunPhase, now: number): { from: number; span: number } {
  let from = p.startedAt ?? Infinity;
  let to = p.endedAt ?? (p.state === 'live' ? now : 0);
  p.marks?.forEach((m, j) => {
    from = Math.min(from, m.at);
    to = Math.max(to, m.at + stepMs(p, j, now)!);
  });
  if (!Number.isFinite(from)) return { from: 0, span: 1 };
  return { from, span: Math.max(1, to - from) };
}

/** Whether any step of a phase has a time to show. */
export const hasMarks = (p: RunPhase) => !!p.marks?.length;

/** "<1s", "4s", "1m 12s", "1h 3m": a step's time, short enough for the timeline. */
export function stepTime(ms: number): string {
  if (ms < 1000) return '<1s';
  const s = Math.round(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
