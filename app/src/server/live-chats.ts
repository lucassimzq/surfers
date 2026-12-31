import type { Message } from '../shared/types.js';
import type { LiveTurn, SaidMidTurn } from './engine.js';

/*
 * What you write to an agent while it works, per chat ('task:<id>' or 'lead:<id>'). A message goes to the running turn
 * at once. It is owed an answer until the agent says something after reading it: one that never got one (the turn ended
 * first, or wouldn't take it) comes back from end(), and the caller gives it the next turn. So none is ever lost, and
 * a task isn't Ready while one is owed.
 */

export interface Owed {
  msg: Message;
  /** Your own words, without what the app adds for the agent. */
  text: string;
  files: NonNullable<SaidMidTurn['files']>;
}

interface Chat {
  live?: LiveTurn;
  /** Said before the turn could take it: they go when it can. */
  early: { id: string; said: () => SaidMidTurn }[];
  owed: Map<string, Owed>;
}

export class LiveChats {
  private chats = new Map<string, Chat>();

  constructor(private changed: () => void) {}

  private chat(key: string): Chat {
    let c = this.chats.get(key);
    if (!c) this.chats.set(key, (c = { early: [], owed: new Map() }));
    return c;
  }

  set(key: string, live: LiveTurn | undefined): void {
    const c = this.chat(key);
    c.live = live;
    if (!live) return;
    for (const e of c.early.splice(0)) void this.give(c, e.said());
  }

  /** `prompt` is made when it goes, so what it says about running commands is true then. */
  say(key: string, o: Owed, prompt: () => string): void {
    const c = this.chat(key);
    o.msg.midTurn = 'sent';
    c.owed.set(o.msg.id, o);
    const said = () => ({ id: o.msg.id, text: prompt(), files: o.files });
    if (c.live) void this.give(c, said());
    else c.early.push({ id: o.msg.id, said });
    this.changed();
  }

  /** The app's own word to a running turn: nobody waits for an answer. False: no turn took it. */
  async tell(key: string, text: string): Promise<boolean> {
    return (await this.chats.get(key)?.live?.say({ id: '', text }).catch(() => false)) || false;
  }

  private async give(c: Chat, m: SaidMidTurn): Promise<void> {
    const took = await c.live!.say(m).catch(() => false);
    const o = c.owed.get(m.id);
    if (took || !o || o.msg.midTurn !== 'sent') return;
    o.msg.midTurn = 'held';
    this.changed();
  }

  heard(key: string, id: string): void {
    const o = this.chats.get(key)?.owed.get(id);
    if (!o || o.msg.midTurn === 'read') return;
    o.msg.midTurn = 'read';
    this.changed();
  }

  /** Whether it has read something you wrote while it worked, and not answered it yet. */
  reading(key: string): boolean {
    return this.owed(key).some((o) => o.msg.midTurn === 'read');
  }

  /** The agent said something: that answers every message it has read. */
  answered(key: string): void {
    const c = this.chats.get(key);
    for (const [id, o] of c?.owed || []) {
      if (o.msg.midTurn !== 'read') continue;
      delete o.msg.midTurn;
      c!.owed.delete(id);
    }
  }

  owed(key: string): Owed[] {
    return [...(this.chats.get(key)?.owed.values() || [])];
  }

  /** The turn is over: the messages still owed an answer, oldest first. They are the caller's now. */
  end(key: string): Owed[] {
    const left = this.owed(key);
    this.chats.delete(key);
    for (const o of left) delete o.msg.midTurn;
    return left;
  }
}
