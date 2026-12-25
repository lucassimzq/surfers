// Browser tests that serve their own scene on top of the app's real state (made-up messages, tasks, a project's
// seenAt…). The window reads state through /api/state/window: a full copy, then only what changed (M01). This
// answers that route the way the server would, with the scene in it: it asks the real server (passing on the
// window's cursor), keeps its own copy of the real state, puts the scene on top, and sends the window only what
// changed in the result. So these tests drive the window's real small-change path, with real server changes and
// scene changes both arriving as small changes. GET /api/state (other callers) gets the scene too.
//
//   await routeScene(page, (s) => { s.messages = [...mine, ...s.messages]; }, { onServe })
//   const stats = ... stats.full / stats.delta / stats.unchanged count the answers the window got.

const COLLECTIONS = ['projects', 'tasks', 'messages', 'prs', 'notes', 'mcpServers', 'workflows', 'queued', 'jobs', 'groups', 'threads'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The server's answer applied to our copy of the real state (the same rules as the app's state-apply.ts). */
function apply(prev, d) {
  if (d.full) return d.state;
  if (d.unchanged) return prev;
  const out = { ...prev };
  for (const [k, cd] of Object.entries(d.collections || {})) {
    let arr = (out[k] || []).filter((x) => !cd.remove?.includes(x.id));
    for (const u of cd.upsert || []) {
      const i = arr.findIndex((x) => x.id === u.id);
      if (i >= 0) arr[i] = u;
      else arr.push(u);
    }
    if (cd.moveToEnd) arr = [...arr.filter((x) => !cd.moveToEnd.includes(x.id)), ...cd.moveToEnd.map((id) => arr.find((x) => x.id === id))];
    if (cd.order) arr = cd.order.map((id) => arr.find((x) => x.id === id));
    out[k] = arr;
  }
  const values = { ...(d.values || {}) };
  for (const k of ['settings', 'usage', 'sideOrder', 'updateCard']) if (d[k] !== undefined) values[k] = d[k];
  for (const [k, v] of Object.entries(values)) v === null ? delete out[k] : (out[k] = v);
  return out;
}

/** What changed from `a` to `b`, as the server's answer would say it. */
function diff(a, b, cursor) {
  const out = { full: false, cursor };
  const collections = {};
  for (const k of COLLECTIONS) {
    const pa = a[k] || [];
    const pb = b[k] || [];
    const old = new Map(pa.map((x) => [x.id, x]));
    const ids = new Set(pb.map((x) => x.id));
    const upsert = pb.filter((x) => !old.has(x.id) || !same(old.get(x.id), x));
    const remove = pa.filter((x) => !ids.has(x.id)).map((x) => x.id);
    const kept = pa.map((x) => x.id).filter((id) => ids.has(id));
    const added = pb.map((x) => x.id).filter((id) => !old.has(id));
    const order = [...kept, ...added].join('\n') === pb.map((x) => x.id).join('\n') ? null : pb.map((x) => x.id);
    if (upsert.length || remove.length || order) collections[k] = { ...(upsert.length ? { upsert } : {}), ...(remove.length ? { remove } : {}), ...(order ? { order } : {}) };
  }
  if (Object.keys(collections).length) out.collections = collections;
  const values = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!COLLECTIONS.includes(k) && !same(a[k], b[k])) values[k] = b[k] ?? null;
  if (Object.keys(values).length) out.values = values;
  if (!out.collections && !out.values) out.unchanged = true;
  else out.sizes = Object.fromEntries(COLLECTIONS.map((k) => [k, (b[k] || []).length]));
  return out;
}

export async function routeScene(page, modify, { onServe } = {}) {
  const stats = { full: 0, delta: 0, unchanged: 0, requests: [] };
  let real = null;
  let realCursor = null;
  let shown = null;
  let sent = null;
  let n = 0;
  await page.route('**/api/state', async (route) => {
    onServe?.();
    const r = await route.fetch();
    const s = await r.json();
    modify(s);
    await route.fulfill({ response: r, json: s });
  });
  await page.route('**/api/state/window*', async (route) => {
    onServe?.();
    const u = new URL(route.request().url());
    const since = u.searchParams.get('since');
    const follow = !!since && since === sent && !!shown;
    const r = await route.fetch({ url: `${u.origin}/api/state/window${follow ? '?since=' + encodeURIComponent(realCursor) : ''}` });
    if (!r.ok()) return route.fulfill({ response: r });
    const d = await r.json();
    stats.requests.push(follow ? (d.full ? 'full' : d.unchanged ? 'unchanged' : 'delta') + ' from server' : 'full');
    real = apply(real, d);
    realCursor = d.cursor;
    const next = structuredClone(real);
    modify(next);
    sent = `scene:${++n}`;
    const out = follow && !d.full ? diff(shown, next, sent) : { full: true, cursor: sent, state: next };
    shown = next;
    stats[out.full ? 'full' : out.unchanged ? 'unchanged' : 'delta']++;
    await route.fulfill({ response: r, json: out });
  });
  return stats;
}
