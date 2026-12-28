import { Component } from 'react';
import { forgetIn, getActiveRemote, onForgetProfile, profileOf, scoped, type ProfileId } from './active-remote';

/*
 * Where each open chat stood when its profile left the screen, so it opens there again when you come back: at the end,
 * or at the message you were reading. Used once, by the chat that was open; opening a chat any other way still starts
 * at its end (useStickToBottom in views.tsx).
 */
export interface ChatPlace {
  /** The message at the top of the view, and how far below the top it sat. None: you were at the end. */
  msg?: string;
  y: number;
}

/** A chat on screen, that can say where it stands. */
interface Open {
  key: string;
  profile: ProfileId;
  where: () => ChatPlace | null;
}
const open = new Set<Open>();
const places = new Map<string, ChatPlace>();
onForgetProfile((id) => forgetIn(places, id));

export function watchPlace(key: string, where: Open['where']): () => void {
  const o: Open = { key, profile: getActiveRemote(), where };
  open.add(o);
  return () => void open.delete(o);
}

/** Where this chat stood when its profile was last on screen, without using it up (the first draw reads it). */
export const placeOfChat = (key: string): ChatPlace | undefined => places.get(scoped(key));

export function takePlace(key: string): ChatPlace | undefined {
  const p = places.get(scoped(key));
  places.delete(scoped(key));
  return p;
}

function keepPlaces(profile: ProfileId) {
  for (const k of [...places.keys()]) if (profileOf(k) === profile) places.delete(k);
  for (const o of open) {
    if (o.profile !== profile) continue;
    const p = o.where();
    if (p) places.set(scoped(o.key, profile), p);
  }
}

/** The row of a message, by its id. */
export const rowOf = (box: Element, msg: string): Element | null => box.querySelector(`[data-msg="${CSS.escape(msg)}"]`);

/** How far down the sidebar's list was scrolled, by profile. */
const lists = new Map<string, number>();
onForgetProfile((id) => lists.delete(id));
const list = () => document.querySelector<HTMLElement>('.side .side-scroll');

/**
 * Notes where the chats stand just before their profile leaves the screen (you switched, or its computer went offline):
 * React calls this with the old page still whole, whatever it was that changed. Puts the sidebar's list back after.
 */
export class KeepPlaces extends Component<{ profile: ProfileId; shown: boolean }> {
  getSnapshotBeforeUpdate(prev: { profile: ProfileId; shown: boolean }) {
    if (prev.shown && (prev.profile !== this.props.profile || !this.props.shown)) {
      keepPlaces(prev.profile);
      lists.set(prev.profile || '', list()?.scrollTop || 0);
    }
    return null;
  }
  componentDidUpdate(prev: { profile: ProfileId; shown: boolean }) {
    if (!this.props.shown || (prev.shown && prev.profile === this.props.profile)) return;
    const el = list();
    if (el) el.scrollTop = lists.get(this.props.profile || '') || 0;
  }
  render() {
    return null;
  }
}
