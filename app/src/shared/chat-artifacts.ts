import type { Message } from './types.js';

/** One artifact in a chat for the Artifacts pill: its newest version, which version that is, and when it came. */
export interface ChatArtifact {
  /** The newest message for this title (role 'artifact'). Open this one. */
  m: Message;
  /** How many times the agent showed it, so v1, v2… */
  version: number;
  at: number;
}

/**
 * The artifacts in one chat (pass that chat's messages only: a lead's or bot's own, or one task's).
 * An artifact shown again with the same title is one entry, at its newest version.
 * `order`: `'desc'` (newest first, default) or `'asc'` (oldest first, latest at the bottom).
 */
export function chatArtifacts(msgs: Message[], order: 'desc' | 'asc' = 'desc'): ChatArtifact[] {
  const byTitle = new Map<string, ChatArtifact>();
  for (const m of msgs) {
    if (m.role !== 'artifact' || !m.attachments?.length) continue;
    const was = byTitle.get(m.text);
    byTitle.set(m.text, { m, version: (was?.version || 0) + 1, at: m.at });
  }
  return [...byTitle.values()].sort((a, b) => (order === 'asc' ? a.at - b.at : b.at - a.at));
}

/** How a chat lays out its artifact cards: the order to show messages in, each artifact's version, and what to leave out. */
export interface ArtifactLayout {
  /** The chat's messages in the order to show them. Only artifacts move; everything else keeps its place. */
  order: Message[];
  /** v1, v2… for each artifact message, counted per title in this chat. */
  version: Map<string, number>;
  /** Artifacts shown again with the same title later: their newest version is shown elsewhere. */
  older: Set<string>;
  /** Older versions to leave out, because a newer one shows at the end of the same turn. */
  hidden: Set<string>;
}

/**
 * Artifacts show at the end of the turn that made them, after its last reply, so they're the last thing you read
 * even when the agent made one before it finished writing. A turn starts at your message, a note from the app,
 * or a second steps block. This only changes what the window shows: the stored order stays as it happened.
 */
export function artifactLayout(msgs: Message[]): ArtifactLayout {
  const version = new Map<string, number>();
  const newest = new Map<string, string>();
  const count = new Map<string, number>();
  for (const m of msgs) {
    if (m.role !== 'artifact') continue;
    const v = (count.get(m.text) || 0) + 1;
    count.set(m.text, v);
    version.set(m.id, v);
    newest.set(m.text, m.id);
  }
  const older = new Set<string>();
  for (const m of msgs) if (m.role === 'artifact' && newest.get(m.text) !== m.id) older.add(m.id);
  if (!version.size) return { order: msgs, version, older, hidden: new Set() };

  const turns: Message[][] = [];
  let turn: Message[] = [];
  let hasRun = false;
  for (const m of msgs) {
    if (m.role === 'user' || m.role === 'system' || (m.role === 'run' && hasRun)) {
      if (turn.length) turns.push(turn);
      turn = [];
      hasRun = false;
    }
    if (m.role === 'run') hasRun = true;
    turn.push(m);
  }
  if (turn.length) turns.push(turn);

  const order: Message[] = [];
  const hidden = new Set<string>();
  for (const t of turns) {
    let last = -1;
    // Progress notes fold away, so the card goes after the turn's answer.
    t.forEach((m, i) => m.role === 'assistant' && !m.progress && (last = i));
    const moved = t.filter((m, i) => m.role === 'artifact' && i < last);
    order.push(...t.slice(0, last + 1).filter((m) => !moved.includes(m)), ...moved, ...t.slice(last + 1));
    const titles = new Map<string, string>();
    for (const m of t) if (m.role === 'artifact') titles.set(m.text, m.id);
    for (const m of t) if (m.role === 'artifact' && titles.get(m.text) !== m.id) hidden.add(m.id);
  }
  return { order, version, older, hidden };
}
