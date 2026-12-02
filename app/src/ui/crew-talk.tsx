import { useState } from 'react';
import type { Message, Project } from '../shared/types';
import { accessoryOf, avatarOf } from '../shared/avatars';
import { replyText } from '../shared/reply-text';
import { Avatar } from './avatar';
import type { Ctx } from './App';
import { Icon, Text, type Mentionable } from './ui';

/**
 * One bot asked another a question (ask_crew). In the asking chat it reads "Asked Job Searcher"; in the asked bot's
 * chat "Aus Migration asked", quietly. Both open to show the question and the answer.
 */
export function CrewTalkCard({ ctx, m, className = '' }: { ctx: Ctx; m: Message; className?: string }) {
  const t = m.talk!;
  const [open, setOpen] = useState(false);
  const from = ctx.snap.projects.find((p) => p.id === t.fromId);
  const to = ctx.snap.projects.find((p) => p.id === t.toId);
  const face = (p: Project | undefined, size: number) => (p ? <Avatar id={avatarOf(p)} accessory={accessoryOf(p)} size={size} /> : <span className="talk-noface" style={{ width: size, height: size }} />);
  const asker = t.side === 'asker';
  const state = t.state === 'asking' ? 'asking…' : t.state === 'failed' ? 'no answer' : `answered${t.doneAt ? ' · ' + secs(t.doneAt - m.at) : ''}`;
  return (
    <div className={'talk' + (asker ? '' : ' talk-quiet') + (open ? ' open' : '') + className} data-msg={m.id}>
      <button className="talk-h" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="talk-pair" aria-hidden="true">{face(from, 20)}{face(to, 20)}</span>
        <span className="talk-what">{asker ? <>Asked <b>{t.toName}</b></> : <><b>{t.fromName}</b> asked a question</>}</span>
        <span className={'talk-state ' + t.state}>
          <i className="talk-dot" aria-hidden="true" />
          {state}
        </span>
        <Icon name="chev" size={13} sw={1.8} />
      </button>
      {open && (
        <div className="talk-b">
          <TalkLine face={face(from, 20)} name={t.fromName} text={t.ask} />
          {t.answer ? <TalkLine face={face(to, 20)} name={t.toName} text={t.answer} /> : <p className="talk-wait">{t.state === 'asking' ? `${t.toName} is looking…` : `${t.toName} couldn't answer.`}</p>}
        </div>
      )}
    </div>
  );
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
