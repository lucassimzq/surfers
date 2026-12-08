/**
 * The Mac sidebar shows bots and groups latest worked first (latestFirst, owner's pick 2026-11-25), like the iPhone's
 * Home. The server still keeps an order of its own (`Snapshot.projects`, `sideOrder`) for older phones and the API.
 */

/** Bots and groups in one list, the one that worked last on top. Ties keep their order (groups before bots). */
export function latestFirst<T extends { id: string; lastActivity: number; pinnedAt?: number }>(groups: T[], projects: T[]): T[] {
  // Pinned rows come first and stay put, in the order they were pinned; the rest follow, latest worked first.
  return [...groups, ...projects]
    .map((x, i) => ({ x, i }))
    .sort((a, b) => {
      const pa = a.x.pinnedAt || 0;
      const pb = b.x.pinnedAt || 0;
      if (pa || pb) return pa && pb ? pa - pb : pa ? -1 : 1;
      return (b.x.lastActivity || 0) - (a.x.lastActivity || 0) || a.i - b.i;
    })
    .map((e) => e.x);
}

/** The listed ids first, in that order, then everything else as it was. Unknown and repeated ids are ignored. */
export function orderByIds<T extends { id: string }>(items: T[], ids: string[]): T[] {
  const byId = new Map(items.map((x) => [x.id, x]));
  const listed: T[] = [];
  for (const id of ids) {
    const x = byId.get(id);
    if (!x) continue;
    listed.push(x);
    byId.delete(id);
  }
  return [...listed, ...items.filter((x) => byId.has(x.id))];
}

/**
 * The sidebar's one mixed list of groups and bots: the ids in `order` that still exist, in that order, after
 * everything not in it yet (groups, then bots, each in its own list's order), so new ones show on top. With no
 * order yet, that's all groups and then all bots. The iPhone mirrors this in Order.swift.
 */
export function sideIds(projects: { id: string }[], groups: { id: string }[], order?: string[]): string[] {
  const all = new Set([...groups.map((g) => g.id), ...projects.map((p) => p.id)]);
  const known: string[] = [];
  for (const id of order || []) if (all.has(id) && !known.includes(id)) known.push(id);
  const fresh = [...all].filter((id) => !known.includes(id));
  return [...fresh, ...known];
}

/**
 * A crew's tasks in the Mac sidebar, latest active first (owner's ask, 2026-12-08). "Last active" is the task's
 * updatedAt, which moves on every step, status change, question, finish and owner message. Working tasks are active
 * now, so they all sit on top, newest started first: sorting them by updatedAt would swap them on every step. Tasks
 * have no pin of their own; a pinnedAt, if one is ever added, keeps a task on top in pin order.
 */
export function latestTasks<T extends { id: string; status: string; createdAt: number; updatedAt: number; pinnedAt?: number }>(tasks: T[]): T[] {
  const live = (t: T) => (t.status === 'working' ? 1 : 0);
  return tasks
    .map((t, i) => ({ t, i }))
    .sort((a, b) => {
      const pa = a.t.pinnedAt || 0;
      const pb = b.t.pinnedAt || 0;
      if (pa || pb) return pa && pb ? pa - pb : pa ? -1 : 1;
      return live(b.t) - live(a.t) || (live(a.t) ? b.t.createdAt - a.t.createdAt : (b.t.updatedAt || 0) - (a.t.updatedAt || 0)) || b.t.createdAt - a.t.createdAt || a.i - b.i;
    })
    .map((e) => e.t);
}

/**
 * The order to show while the list is held (the pointer is on it, or a row has focus), so nothing moves under a
 * click: rows keep their last place, new rows go on top in their own order, and gone rows drop out.
 */
export function heldOrder<T extends { id: string }>(was: string[], items: T[]): T[] {
  const at = new Map(was.map((id, i) => [id, i]));
  const fresh = items.filter((x) => !at.has(x.id));
  const kept = items.filter((x) => at.has(x.id)).sort((a, b) => at.get(a.id)! - at.get(b.id)!);
  return [...fresh, ...kept];
}
