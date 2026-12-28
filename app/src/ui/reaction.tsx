import type { Message } from '../shared/types';
import { Icon } from './ui';

/*
 * Emoji on a bubble's corner (owner's pick, 2026-12-28: "the corner one"): the agent's on yours, top left; yours on a
 * reply, top right. A 22px badge that hangs over the bubble's edge, clear of its words and of the buttons beside it, so
 * nothing moves when it comes. The iPhone draws the same in Sources/UI/ReactionViews.swift.
 */

/** An emoji centred by its ink: the font draws it a little low, more so at small sizes (.emo in styles.css). */
export function Emoji({ e }: { e: string }) {
  return <i className="emo" aria-hidden="true">{e}</i>;
}

/** Emoji already on screen when a chat opened or was drawn again don't pop in again. */
const popped = new Set<string>();
const startedAt = Date.now();

export function EmojiBadge({ emoji, label, id, at = Date.now(), n = 0 }: { emoji: string; label: string; id?: string; at?: number; n?: number }) {
  const key = id ? id + emoji : '';
  const fresh = !key || (!popped.has(key) && at >= startedAt && Date.now() - at < 5_000);
  if (key) popped.add(key);
  return <span className={'rx' + (fresh ? ' fresh' : '')} role="img" aria-label={label} data-tip={label} style={n ? { left: n * 18 - 9 } : undefined}><Emoji e={emoji} /></span>;
}

/** What the agents put on your message. */
export function Reactions({ m, names }: { m: Message; names?: (botId: string) => string }) {
  if (!m.shows?.length) return null;
  return <>{m.shows.map((r, i) => <EmojiBadge key={r.id} id={r.id} at={r.at} n={i} emoji={r.emoji} label={`${(r.botId && names?.(r.botId)) || 'Your crew'} reacted with ${r.emoji}`} />)}</>;
}

/** Under your message while a promised reply is on its way, and where it is once other messages came between. */
export function LaterLine({ m }: { m: Message }) {
  const line = m.shows?.find((r) => r.line)?.line;
  if (!line) return null;
  if (line.state !== 'came') return <span className="sched-line" role="status"><Icon name="clock" size={12} /><span>{line.text}</span></span>;
  const go = () => document.querySelector(`[data-msg="${line.to}"]`)?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  return <button type="button" className="sched-line sched-go" onClick={go}><Icon name="check" size={12} /><span>{line.text}</span></button>;
}
