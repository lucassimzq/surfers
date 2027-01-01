import type { AgentId, Message } from '../shared/types.js';
import type { LiveTurn, SaidMidTurn } from './engine.js';

/*
 * What you write to an agent while it works, per chat ('task:<id>' or 'lead:<id>'). A message goes to the running turn
 * at once. It is owed an answer until the agent says something right after reading it: one that never got one (the turn
 * ended first, or wouldn't take it) comes back from end(), and the caller gives it the next turn. So none is ever lost,
 * and a task isn't Ready while one is owed.
 *
 * Right after: what an agent says once it has gone on with its steps is about those steps, not an answer. Only what a
 * turn ends on counts as well, as its answer to everything it read.
 */

/** Steps an agent may still take between reading your message and answering it. Claude reads between two steps, so none. */
const SLACK: Partial<Record<AgentId, number>> = { claude: 0 };
const SLACK_OTHERS = 2;
/** After this many steps without an answer, Claude is reminded, once per message. */
const REMIND_AFTER = 3;
/** Reminders carry this in front of the message's id, so that reading one starts the count again. */
const REMINDER = 'again:';

export interface Owed {
  msg: Message;
  /** Your own words, without what the app adds for the agent. */
  text: string;
  files: NonNullable<SaidMidTurn['files']>;
  /** Steps the agent took since it read this. */
  steps?: number;
  reminded?: boolean;
  /** The agent's newest words came too late to be an answer, unless the turn ends on them. */
  maybe?: boolean;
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
    const o = this.chats.get(key)?.owed.get(id.replace(REMINDER, ''));
    if (!o) return;
    o.steps = 0;
    if (o.msg.midTurn === 'read') return;
    o.msg.midTurn = 'read';
    this.changed();
  }

  /** The agent said something. True: it answers what it has just read, and that is settled. */
  said(key: string, agent: AgentId): boolean {
    let answer = false;
    for (const o of this.owed(key)) {
      if (o.msg.midTurn !== 'read') continue;
      if ((o.steps || 0) <= (SLACK[agent] ?? SLACK_OTHERS)) {
        this.settle(key, o);
        answer = true;
      } else o.maybe = true;
    }
    return answer;
  }

  /** The agent answered on purpose (an emoji, tell_owner): that settles every message it has read. */
  answered(key: string): boolean {
    const read = this.owed(key).filter((o) => o.msg.midTurn === 'read');
    for (const o of read) this.settle(key, o);
    return read.length > 0;
  }

  private settle(key: string, o: Owed): void {
    delete o.msg.midTurn;
    this.chats.get(key)?.owed.delete(o.msg.id);
    this.changed();
  }

  /** The agent took a step. One that reads your message and only works on is reminded (Claude: it can wait its step). */
  stepped(key: string, agent: AgentId, reminder: (text: string) => string): void {
    for (const o of this.owed(key)) {
      if (o.msg.midTurn !== 'read') continue;
      o.maybe = false;
      o.steps = (o.steps || 0) + 1;
      if (agent !== 'claude' || o.reminded || o.msg.role !== 'user' || o.steps < REMIND_AFTER) continue;
      o.reminded = true;
      void this.chats.get(key)?.live?.say({ id: REMINDER + o.msg.id, text: reminder(o.text), quiet: true }).catch(() => false);
    }
  }

  owed(key: string): Owed[] {
    return [...(this.chats.get(key)?.owed.values() || [])];
  }

  /** The ones still without an answer, if the agent's newest words are its last. */
  unanswered(key: string): Owed[] {
    return this.owed(key).filter((o) => !o.maybe);
  }

  /** The turn is over: the messages still owed an answer, oldest first. They are the caller's now. */
  end(key: string): Owed[] {
    const all = this.owed(key);
    const left = this.unanswered(key);
    this.chats.delete(key);
    for (const o of all) delete o.msg.midTurn;
    return left;
  }
}
