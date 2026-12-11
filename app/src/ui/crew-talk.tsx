import { useState } from 'react';
import type { CrewTalk, Message, Project } from '../shared/types';
import { accessoryOf, avatarOf } from '../shared/avatars';
import { replyText } from '../shared/reply-text';
import { api } from './api';
import { Avatar } from './avatar';
import type { Ctx } from './App';
import { Icon, Text, type Mentionable } from './ui';

/**
 * One bot asked another a question (ask_crew), or handed it work (hand_to_crew). In the asking chat it reads "Asked
 * Job Searcher" or "Handed to Job Applier"; in the other bot's chat "Trip Planner asked a question" or "Job Searcher
 * handed work", quietly. Both open to show the ask and the answer or result. A hand-off waiting for your OK in a bot
 * chat has Send it and Not now on it (in a task, the task's question asks).
 */
export function CrewTalkCard({ ctx, m, className = '' }: { ctx: Ctx; m: Message; className?: string }) {
  const t = m.talk!;
  const [open, setOpen] = useState(false);
  const from = ctx.snap.projects.find((p) => p.id === t.fromId);
  const to = ctx.snap.projects.find((p) => p.id === t.toId);
  const face = (p: Project | undefined, size: number) => (p ? <Avatar id={avatarOf(p)} accessory={accessoryOf(p)} size={size} /> : <span className="talk-noface" style={{ width: size, height: size }} />);
  const asker = t.side === 'asker';
  const hand = t.kind === 'hand';
  const decide = asker && hand && t.state === 'waiting' && !m.taskId;
  const result = hand && asker && t.state === 'done' && t.answer ? replyText(t.answer) : '';
  return (
    <div className={'talk' + (asker ? '' : ' talk-quiet') + (open ? ' open' : '') + className} data-msg={m.id} data-talk={t.kind || 'ask'}>
      <button className="talk-h" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="talk-pair" aria-hidden="true">{face(from, 20)}{face(to, 20)}</span>
        <span className="talk-what">
          {hand ? (asker ? <>Handed to <b>{t.toName}</b></> : <><b>{t.fromName}</b> handed work</>) : asker ? <>Asked <b>{t.toName}</b></> : <><b>{t.fromName}</b> asked a question</>}
        </span>
        <span className={'talk-state ' + t.state}>
          <i className="talk-dot" aria-hidden="true" />
          {talkState(t, m.at)}
        </span>
        <Icon name="chev" size={13} sw={1.8} />
      </button>
      {result && !open && <p className="talk-result">{result}</p>}
      {decide && (
        <span className="answers talk-decide">
          <button className="btn" onClick={() => void ctx.run(() => api('POST', `/api/talk/${m.id}`, { send: true }))}>Send it</button>
          <button className="btn quiet" onClick={() => void ctx.run(() => api('POST', `/api/talk/${m.id}`, { send: false }))}>Not now</button>
        </span>
      )}
      {open && (
        <div className="talk-b">
          <TalkLine face={face(from, 20)} name={t.fromName} text={t.ask} />
          {t.answer ? <TalkLine face={face(to, 20)} name={t.toName} text={t.answer} /> : <p className="talk-wait">{waitLine(t)}</p>}
        </div>
      )}
    </div>
  );
}

/** The card's state in a few words. */
export function talkState(t: CrewTalk, at: number): string {
  const took = t.doneAt ? ' · ' + secs(t.doneAt - at) : '';
  switch (t.state) {
    case 'asking':
      return 'asking…';
    case 'failed':
      return t.kind === 'hand' ? "didn't finish" : 'no answer';
    case 'waiting':
      return 'waiting for you';
    case 'sent':
      return 'sent';
    case 'working':
      return 'working…';
    case 'declined':
      return 'not sent';
    case 'done':
      return 'done' + took;
    default:
      return 'answered' + took;
  }
}

function waitLine(t: CrewTalk): string {
  if (t.kind !== 'hand') return t.state === 'asking' ? `${t.toName} is looking…` : `${t.toName} couldn't answer.`;
  if (t.state === 'waiting') return `Waits for your OK before it goes to ${t.toName}.`;
  if (t.state === 'declined') return 'You said not now.';
  if (t.state === 'failed') return `${t.toName} couldn't finish it.`;
  return `${t.toName} is on it. The result comes back to ${t.fromName}.`;
}

function TalkLine({ face, name, text }: { face: React.ReactNode; name: string; text: string }) {
  return (
    <div className="talk-line">
      {face}
      <div className="talk-txt"><b>{name}</b><Text text={text} breaks /></div>
    </div>
  );
}

function secs(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.round(s / 60)}m`;
}

/** The owner's other bots for a bot chat's "@" list: tagging one makes this bot ask it (ask_crew). */
export function crewMentionables(ctx: Ctx, self: string): Mentionable[] {
  return ctx.snap.projects
    .filter((p) => p.id !== self)
    .map((p) => ({ id: p.id, name: p.name, line: replyText(p.job || '').split(/(?<=[.!?])\s/)[0] || 'Ask it something', face: <Avatar id={avatarOf(p)} accessory={accessoryOf(p)} size={26} /> }));
}
