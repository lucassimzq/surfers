/**
 * iPhone notifications, through the relay. The app's APNs key lives on the relay (never in an app, never set up by
 * you): the Mac seals each notification with the phone's key, the relay passes the sealed blob to Apple with a
 * generic line, and the phone's notification service extension opens it and shows the real words.
 * What's inside is in docs/relay-api.md, "Notifications".
 */
import crypto from 'node:crypto';
import type { PushSink } from './notify.js';
import type { RelayLink } from './relay-link.js';

/** What a notification says, as notify.ts builds it. */
export interface PushNote {
  id: string;
  kind: 'needs' | 'ready' | 'done';
  category: 'NEEDS_PERMISSION' | 'NEEDS' | 'READY' | 'DONE';
  projectId: string;
  taskId?: string;
  askId?: string;
  title: string;
  body: string;
  /** What can be picked as the answer, right on the notification. With an askId one of them answers the question; without, it is said in the chat. */
  answers?: string[];
  /** Words typed on the notification go to its chat. Not where they would answer nothing (a form, a sign-in, several things at once). */
  reply?: boolean;
  /** Who it's from: the crew member's name and cat (shared/avatars.ts). The phone shows it as a message from them,
   * with their face on the left and the app icon as a small badge. */
  sender?: { name: string; avatar: string };
}

/** The sealed part keeps well under Apple's 4 KB: titles are cut, and a long clear list goes in several pushes. */
const TITLE_MAX = 100;
const CLEAR_PER_PUSH = 20;
/** Longer answers than this together don't travel: the question then opens in the app, as before. In bytes, since Chinese takes three a letter. */
const ANSWERS_MAX = 600;

const cut = (s: string) => (s.length > TITLE_MAX ? s.slice(0, TITLE_MAX - 1) + '…' : s);

const fits = (answers?: string[]) => !!answers?.length && Buffer.byteLength(JSON.stringify(answers)) <= ANSWERS_MAX;

/** Sealed inside an alert: everything the phone shows and needs for the buttons. */
export function alertInside(n: PushNote) {
  return {
    t: 'notify',
    title: cut(n.title),
    body: n.body,
    category: n.category,
    threadId: n.projectId,
    ...(n.sender ? { sender: { name: cut(n.sender.name), avatar: n.sender.avatar } } : {}),
    // Under "surfers" (phones from before the rename read "ao", so the iPhone app updates first).
    surfers: { kind: n.kind, projectId: n.projectId, ...(n.taskId ? { taskId: n.taskId } : {}), ...(n.askId ? { askId: n.askId } : {}), id: n.id, ...(fits(n.answers) ? { answers: n.answers } : {}), reply: !!n.reply },
  };
}

/** Sealed inside a background push: notifications to take away, answered or seen elsewhere. */
export function clearInside(ids: string[]) {
  return { t: 'clear', ids };
}

/** apns-collapse-id, so an update replaces the old one. A hash, so the relay and Apple see nothing of the id. */
export function collapseId(noteId: string): string {
  return crypto.createHash('sha256').update(noteId).digest('base64url').slice(0, 22);
}

type Link = Pick<RelayLink, 'pushTargets' | 'pushTo'>;

export class RelayPush implements PushSink {
  constructor(private link: Link) {}

  async ready() {
    return this.link.pushTargets().length > 0;
  }

  async alert(n: PushNote, badge: number): Promise<number> {
    const sent = await Promise.all(this.link.pushTargets().map((to) => this.link.pushTo(to, 'alert', alertInside(n), badge, collapseId(n.id))));
    return sent.filter(Boolean).length;
  }

  async clear(ids: string[], badge: number): Promise<number> {
    let n = 0;
    for (let i = 0; i < ids.length; i += CLEAR_PER_PUSH) {
      const part = ids.slice(i, i + CLEAR_PER_PUSH);
      const sent = await Promise.all(this.link.pushTargets().map((to) => this.link.pushTo(to, 'clear', clearInside(part), badge)));
      n += sent.filter(Boolean).length;
    }
    return n;
  }
}
