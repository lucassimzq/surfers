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
