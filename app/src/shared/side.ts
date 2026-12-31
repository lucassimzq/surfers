import { appOwner, appsBy, type BotApp } from './apps.js';
import { spaceOf } from './spaces.js';
import { replyText } from './reply-text.js';
import type { Group, Message, Project } from './types.js';

/*
 * The sidebar's one list (owner's pick 2026-12-28, "Quiet top", after the iPhone's): Pinned, Crews (groups too),
 * Projects and Apps. All but Pinned fold. The iPhone has the same rules in Sources/Model/Side.swift.
 */
export type SideSection = 'pinned' | 'crews' | 'projects' | 'apps';

export const SIDE_LABEL: Record<SideSection, string> = { pinned: 'Pinned', crews: 'Crews', projects: 'Projects', apps: 'Apps' };

/** One row of the list: a crew member or project (p), or a group (g). */
export type SideItem = { id: string; p?: Project; g?: Group };

/** The rows by section, each in the order they came (latestFirst: pins in pin order, then latest worked first). */
export function sideSections(items: SideItem[]): Record<'pinned' | 'crews' | 'projects', SideItem[]> {
  const out = { pinned: [] as SideItem[], crews: [] as SideItem[], projects: [] as SideItem[] };
  for (const x of items) out[(x.p || x.g)?.pinnedAt ? 'pinned' : x.p ? spaceOf(x.p) : 'crews'].push(x);
  return out;
}

/**
 * How the sidebar looks (Settings, General; owner's pick 2027-01-01). Classic: your pins and the latest chats as big
 * rows with their last words, everything else behind one line. Compact: every chat on one line, in sections.
 */
export type SideLook = 'classic' | 'compact';

/** Classic always shows this many of the latest chats, so a morning doesn't start with an empty list… */
export const CLASSIC_LEAST = 3;
/** …and never more than this many just because they moved today, so a busy day stays a short list. */
export const CLASSIC_MOST = 6;

export interface ClassicList {
  pinned: SideItem[];
  latest: SideItem[];
  /** What stands behind "10 more". Never something that waits for you. */
  more: SideItem[];
}

/**
 * Classic's list. `items` come latest worked first (latestFirst). A chat with something for you always shows, and so
 * does the open one, unless the rest is unfolded: then it stays where you pressed it.
 */
export function classicList(items: SideItem[], { waits, open, unfolded, now }: { waits: (x: SideItem) => boolean; open?: string | null; unfolded: boolean; now: number }): ClassicList {
  const today = new Date(now).setHours(0, 0, 0, 0);
  const out: ClassicList = { pinned: [], latest: [], more: [] };
  let at = 0;
  for (const x of items) {
    const row = x.p || x.g;
    if (row?.pinnedAt) {
      out.pinned.push(x);
      continue;
    }
    const recent = at < CLASSIC_LEAST || (at < CLASSIC_MOST && (row?.lastActivity || 0) >= today);
    at++;
    (recent || waits(x) || (x.id === open && !unfolded) ? out.latest : out.more).push(x);
  }
  return out;
}

/** What a new chat's last line says before anybody spoke (the server's own words), which is nothing to show. */
const UNSAID = new Set(['Nothing running', 'No threads yet']);
/** A chat's last words, on one line. */
export const lastWords = (line: string): string => (UNSAID.has(line) ? '' : replyText(line));

/** Every App there is, newest first. Two crew members can each have a "Watchlist", so whose it is counts too. */
export const allApps = (messages: Message[]): BotApp[] => appsBy(messages, () => true, (m) => appOwner(m) + '\n' + m.text);

/** The folded sections as this computer keeps them, names joined by commas. Apps starts folded: it is there to look
 * something up in, not to watch. 'none' is every section open, which is not the same as never having picked. */
export function foldedSections(raw: string | null): SideSection[] {
  if (!raw) return ['apps'];
  return raw.split(',').filter((s): s is SideSection => s === 'crews' || s === 'projects' || s === 'apps');
}
export const foldedRaw = (folded: SideSection[]): string => [...folded].sort().join(',') || 'none';
