import type { Message } from './types.js';

/*
 * Apps: artifacts you come back to. An artifact is something you look at once (a report, a mock, slides) and
 * belongs to its chat. An App keeps its own data in a live store and belongs to whoever made it: a bot (made in the
 * bot's own chats) or a group (made in one of its threads, `artifact.groupId`). Asking for a change updates the same
 * App with its data kept. In a group, the group's Apps and its crew's Apps are both at hand (groupAppList).
 * The phone has the same rules in Sources/Model/Apps.swift.
 */

/** One App of a bot: its newest version, which version that is, and when it last changed. */
export interface BotApp {
  /** The newest artifact message for this App. Open this one. */
  m: Message;
  version: number;
  at: number;
  /** The emoji on its icon ('' when the agent gave none: show the first letter). */
  icon: string;
  /** Its icon's colour. */
  tint: string;
}

export const isApp = (m: Pick<Message, 'role' | 'artifact'>) => m.role === 'artifact' && !!m.artifact?.app;

/** Whose App it is, which is also whose live store its page reads: the group it was made in, or its bot. */
export const appOwner = (m: Pick<Message, 'projectId' | 'artifact'>) => m.artifact?.groupId || m.projectId;

/** Whether `x` is a version of the same App as `m`: same owner, same title. */
const sameApp = (x: Message, m: Message) => !x.groupId && isApp(x) && x.text === m.text && appOwner(x) === appOwner(m);

/** Newest version per App of the App messages `keep` picks, newest first. `key` says which messages are one App. */
export function appsBy(messages: Message[], keep: (m: Message) => boolean, key: (m: Message) => string = (m) => m.text): BotApp[] {
  const byKey = new Map<string, BotApp>();
  for (const m of messages) {
    if (m.groupId || !isApp(m) || !m.attachments?.length || !keep(m)) continue;
    const was = byKey.get(key(m));
    const icon = m.artifact?.icon || was?.icon || '';
    byKey.set(key(m), { m, version: (was?.version || 0) + 1, at: m.at, icon, tint: appTint(m.text) });
  }
  return [...byKey.values()].sort((a, b) => b.at - a.at);
}

/** Icon colours, picked from the title so an App keeps its colour. Readable under white text in light and dark. */
export const APP_TINTS = ['#0B6A5D', '#C2501A', '#2F5BFF', '#8250DF', '#B42318', '#17753A', '#2F8FCB', '#8A4B00'];

export function appTint(title: string): string {
  let h = 0;
  for (const c of title.toLowerCase()) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return APP_TINTS[h % APP_TINTS.length];
}

/** What shows on the icon when the agent gave no emoji: the title's first letter. */
export const appLetter = (title: string) => (title.trim()[0] || 'A').toUpperCase();

/**
 * A bot's Apps, newest first: every App message in any of its chats (lead and tasks), one entry per title at its newest
 * version. `messages` can be every message in the app; only the bot's own count.
 */
export function botApps(messages: Message[], projectId: string): BotApp[] {
  return appsBy(messages, (m) => m.projectId === projectId && !m.artifact?.groupId);
}

/** A group's own Apps (made in its threads, by any of its crew), newest first. */
export function groupApps(messages: Message[], groupId: string): BotApp[] {
  return appsBy(messages, (m) => m.artifact?.groupId === groupId);
}

/** What a group's Apps pill lists: its own Apps, then each crew member's Apps (shared while in the group). */
export function groupAppList(messages: Message[], groupId: string, members: string[]): { own: BotApp[]; crew: { botId: string; apps: BotApp[] }[] } {
  return {
    own: groupApps(messages, groupId),
    crew: members.map((botId) => ({ botId, apps: botApps(messages, botId) })).filter((c) => c.apps.length),
  };
}

/** The newest version of the App `m` is a version of, so an open App swaps to it when the bot updates it. */
export function newestApp(messages: Message[], m: Message): Message | undefined {
  let newest: Message | undefined;
  for (const x of messages) if (sameApp(x, m)) newest = x;
  return newest;
}

/** Which version of its App `m` is, counted over all the bot's chats. */
export function appVersion(messages: Message[], m: Message): number {
  let n = 0;
  for (const x of messages) {
    if (sameApp(x, m)) n++;
    if (x.id === m.id) break;
  }
  return Math.max(1, n);
}

/** Keeps one emoji (or a short symbol) from what the agent sent as an App's icon. */
export function cleanIcon(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const seg = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)][0]?.segment : [...s][0];
  return (seg || '').slice(0, 16);
}

/** Whether an HTML page uses the bot's live data store, which makes it an App unless the agent said otherwise. */
export const usesLiveData = (html: string) => /surfers\s*\.\s*data\b/.test(html);
