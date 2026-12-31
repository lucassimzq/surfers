import type { DataStep, Message } from './types.js';

/*
 * One line for what a turn changed in the live data (owner's pick, 2026-12-31): "Updated launch, 2 changes". It opens
 * to each change with its Undo. DataLines in ios/Sources/Model/AppSent.swift has the same rules.
 */

/** Where a new turn starts: your message, one the app sent, or the next activity row. */
const startsTurn = (m: Message) => m.role === 'user' || m.role === 'run' || !!m.app;

const drawn = new WeakMap<Message, { key: string; out: Message }>();

/** One chat's messages with each turn's data changes on the first of them (Message.changes). Unchanged ones stay the same object. */
export function foldData(list: Message[]): Message[] {
  if (!list.some((m) => m.role === 'data')) return list;
  const steps = new Map<string, DataStep[]>();
  let open: DataStep[] | undefined;
  const kept = list.filter((m) => {
    if (startsTurn(m)) open = undefined;
    if (m.role !== 'data' || !m.dataChange) return m.role !== 'data';
    const step = { id: m.id, change: m.dataChange };
    if (open) {
      open.push(step);
      return false;
    }
    steps.set(m.id, (open = [step]));
    return true;
  });
  return kept.map((m) => {
    const changes = steps.get(m.id);
    if (!changes) return m;
    const key = JSON.stringify(changes);
    const was = drawn.get(m);
    if (was?.key === key) return was.out;
    const out = { ...m, changes };
    drawn.set(m, { key, out });
    return out;
  });
}

/** "Updated launch, 2 changes", or "Undid 2 changes to launch" once every one was taken back. */
export function dataTitle(changes: DataStep[]): string {
  const on = changes.filter((c) => !c.change.undone);
  const said = on.length ? on : changes;
  const names = [...new Set(said.map((c) => c.change.collection))];
  const what = names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const n = said.length === 1 ? '1 change' : said.length + ' changes';
  return on.length ? `Updated ${what}, ${n}` : `Undid ${n} to ${what}`;
}
