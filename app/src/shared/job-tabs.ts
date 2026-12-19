import type { Task } from './types.js';

/*
 * Which of a crew's open jobs get a tab (owner's pick 2026-12-19, "Job tabs with 20 jobs"). As many as fit, in this
 * order: the job you're in, jobs that need you, jobs you opened lately, the newest working ones, then the newest
 * ready ones. A tab you closed stays closed until the job needs you or you open it again. The rest go behind +N.
 * Tabs keep a steady order on screen (Needs you, Working, Ready, oldest first) so they don't jump about.
 */

type Job = Pick<Task, 'id' | 'status' | 'createdAt' | 'updatedAt'>;

const RANK: Record<string, number> = { needs: 0, working: 1, ready: 2 };

export function pickTabs<T extends Job>(jobs: T[], o: { current: string; recent: string[]; closed: string[]; fit: number }): { shown: T[]; hidden: T[] } {
  const byId = new Map(jobs.map((t) => [t.id, t]));
  const closed = new Set(o.closed);
  const order: T[] = [];
  const add = (t: T | undefined) => t && !order.includes(t) && order.push(t);
  add(byId.get(o.current));
  const fresh = (a: T, b: T) => b.updatedAt - a.updatedAt;
  jobs.filter((t) => t.status === 'needs').sort(fresh).forEach(add);
  for (const id of o.recent) {
    const t = byId.get(id);
    if (t && !closed.has(id)) add(t);
  }
  jobs.filter((t) => t.status === 'working' && !closed.has(t.id)).sort((a, b) => b.createdAt - a.createdAt).forEach(add);
  jobs.filter((t) => t.status === 'ready' && !closed.has(t.id)).sort(fresh).forEach(add);
  const take = new Set(order.slice(0, Math.max(1, o.fit)));
  const shown = jobs.filter((t) => take.has(t)).sort((a, b) => (RANK[a.status] ?? 3) - (RANK[b.status] ?? 3) || a.createdAt - b.createdAt);
  const hidden = jobs.filter((t) => !take.has(t));
  return { shown, hidden };
}
