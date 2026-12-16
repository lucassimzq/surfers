/**
 * Notifications on this computer about a device joining your account: one asks to be allowed, one gets in by itself in
 * 24 hours because it doesn't have your other device, or one got in that way. The window shows the dialog for each
 * (ApproveHost in sign-in.tsx); these reach you when the window is closed. Your iPhone hears from the relay itself.
 */
import { getsIn } from '../shared/join-wait.js';
import type { RelayDeviceView } from '../shared/types.js';

export interface DeviceNote {
  id: string;
  title: string;
  body: string;
}

const KIND = { iphone: 'iPhone', mac: 'computer', computer: 'computer', viewer: 'computer' } as const;

/** What there is to say about a device right now, or null. */
export function noteAbout(d: RelayDeviceView, now = Date.now()): DeviceNote | null {
  if (d.me) return null;
  const kind = KIND[d.kind];
  const who = `“${d.name}”${d.place ? ` near ${d.place}` : ''}`;
  if (d.waiting && d.waitUntil)
    return { id: `device:${d.id}:wait`, title: `A new ${kind} wants in`, body: `${who} says it doesn’t have your other device. If you do nothing, it gets in ${getsIn(d.waitUntil, now)}.` };
  if (d.waiting) return { id: `device:${d.id}:ask`, title: `Allow a new ${kind}?`, body: `${who} wants to join your Surfers account. Check the number is ${d.number}.` };
  if (d.gotIn) return { id: `device:${d.id}:in`, title: `A new ${kind} got in`, body: `${who} waited 24 hours and nobody said no. Not yours? Open Surfers to remove it.` };
  return null;
}

/** Shows each once, and takes it back when it's answered or out of date. */
export class DeviceNews {
  private shown = new Set<string>();
  constructor(
    private show: (n: DeviceNote) => void,
    private hide: (ids: string[]) => void,
  ) {}

  check(devices: RelayDeviceView[]) {
    const notes = devices.map((d) => noteAbout(d)).filter((n) => n !== null);
    const now = new Set(notes.map((n) => n.id));
    const over = [...this.shown].filter((id) => !now.has(id));
    if (over.length) this.hide(over);
    for (const id of over) this.shown.delete(id);
    for (const n of notes) {
      if (this.shown.has(n.id)) continue;
      this.shown.add(n.id);
      this.show(n);
    }
  }
}
