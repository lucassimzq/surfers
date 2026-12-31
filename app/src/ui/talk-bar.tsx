import { useEffect, useRef, useState } from 'react';
import { keys } from './platform';
import { cancel, closeNote, done, getNames, onLevel, openMicrophoneSettings, pause, press, start, talkedFor, type Note, type Phase, type TalkBox } from './talk';
import { Icon } from './ui';

/** The parts of the message box that show it listens (talk.ts). Every one of them is only there while the box can listen. */

/** Keeps the caret in the text: the words go where it is. */
const stay = (e: React.MouseEvent) => e.preventDefault();

export function MicButton({ box, disabled }: { box: TalkBox; disabled?: boolean }) {
  return (
    <button
      type="button"
      className="iconbtn mic"
      aria-label="Talk"
      data-talk
      data-tip={`Talk, or hold to talk  ${keys('⌘D')}`}
      disabled={disabled}
      onMouseDown={stay}
      // The button is gone before the mouse is up, so the press must not move the keyboard out of the text either.
      onPointerDown={(e) => (e.preventDefault(), e.button === 0 && press(box))}
      // By keyboard there is nothing to hold.
      onClick={(e) => e.detail === 0 && start(box)}
    >
      <Icon name="mic" size={16} sw={1.7} />
    </button>
  );
}

const BARS = 24;

/** The last two seconds of sound, newest on the right. Drawn straight onto the bars. */
function Wave({ live }: { live: boolean }) {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const bars = [...(el.current?.children || [])] as HTMLElement[];
    const draw = (h: number[]) => bars.forEach((b, i) => (b.style.transform = `scaleY(${Math.max(0.1, h[i])})`));
    let loud = Array<number>(BARS).fill(0);
    draw(loud);
    if (live) return onLevel((v) => draw((loud = [...loud.slice(1), v])));
  }, [live]);
  return <span ref={el} className={'wave' + (live ? '' : ' rest')} aria-hidden="true">{Array.from({ length: BARS }, (_, i) => <i key={i} />)}</span>;
}

function Clock() {
  const now = () => Math.floor(talkedFor() / 1000);
  const [s, setS] = useState(now);
  useEffect(() => {
    const t = window.setInterval(() => setS(now()), 250);
    return () => clearInterval(t);
  }, []);
  return <span className="talk-t" aria-hidden="true">{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>;
}

const SAYS: Record<Exclude<Phase, 'off'>, string> = { opening: 'Starting', on: 'Listening', paused: 'Paused' };

export function TalkBar({ phase }: { phase: Exclude<Phase, 'off'> }) {
  return (
    <div className="talkbar" data-talkbar={phase}>
      <Wave live={phase === 'on'} />
      <b role="status">{SAYS[phase]}</b>
      <Clock />
    </div>
  );
}

export const CancelTalk = () => (
  <button type="button" className="iconbtn" aria-label="Cancel" data-tip="Take out what you said  Esc" onMouseDown={stay} onClick={cancel}>
    <Icon name="close" size={16} />
  </button>
);

export function TalkButtons({ box, phase }: { box: TalkBox; phase: Phase }) {
  return (
    <>
      {phase === 'paused' ? (
        <button key="go" type="button" className="iconbtn" aria-label="Go on" data-tip="Go on" onMouseDown={stay} onClick={() => start(box)}>
          <Icon name="mic" size={16} sw={1.7} />
        </button>
      ) : (
        <button key="pause" type="button" className="iconbtn" aria-label="Pause" data-tip="Pause" disabled={phase !== 'on'} onMouseDown={stay} onClick={pause}>
          <Icon name="pause" size={16} sw={1.7} />
        </button>
      )}
      <button type="button" className="btn small quiet" data-tip={`Stop listening  ${keys('⌘D')}`} onMouseDown={stay} onClick={done}>Done</button>
    </>
  );
}

/** One line over the box, when something stands between you and talking, or once to offer the file for names. */
export function TalkNote({ note, box }: { note: Note; box: TalkBox }) {
  const not = <button type="button" className="btn small quiet" onClick={closeNote}>Not now</button>;
  return (
    <div className="talk-note" role="status" data-talk-note={note.is}>
      {note.is === 'not-allowed' && <><span>The microphone is off for Surfers.</span>{not}<button type="button" className="btn small" onClick={openMicrophoneSettings}>Open System Settings</button></>}
      {note.is === 'no-microphone' && <><span>No microphone found. Connect one, or your headphones.</span>{not}<button type="button" className="btn small" onClick={() => start(box)}>Try again</button></>}
      {note.is === 'language' && (
        <>
          <span><b>Getting {note.name} ready.</b> Once, from Apple.</span>
          <span className="talk-pct" role="progressbar" aria-label={`Getting ${note.name}`} aria-valuenow={note.pct} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${note.pct}%` }} /></span>
          <button type="button" className="btn small quiet" onClick={closeNote}>Cancel</button>
        </>
      )}
      {note.is === 'language-ready' && <span>{note.name} is ready. Press the microphone to talk.</span>}
      {note.is === 'offer' && <><span><b>Get names like Tauri and Redis right?</b> 574 MB, once. It stays on this Mac.</span>{not}<button type="button" className="btn small" onClick={getNames}>Get it</button></>}
    </div>
  );
}
