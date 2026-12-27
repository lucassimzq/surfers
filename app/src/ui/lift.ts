import { useLayoutEffect, type RefObject } from 'react';
import { D, EASE, reduced } from './motion';

/*
 * Your words lift out of the message box and become the bubble (DESIGN.md, Motion). Composer says where its words were
 * as it sends; the bubble that shows the message a moment later starts from there. The bubble is in its place from the
 * first frame, for the scroll and everything around it; only its picture travels.
 */
let from: { box: DOMRect; at: number } | null = null;

/** Your message leaves this message box now. */
export function liftFrom(words: Element | null | undefined): void {
  from = words && !reduced() && !document.hidden ? { box: words.getBoundingClientRect(), at: performance.now() } : null;
}

/** How far to the side the words come from at most: they rise out of the box, they don't cross the chat. */
const SIDE = 96;

const LIFT_MS = D.d3 + 60;
/** The lift under way. The saved copy of a message takes the sending one's place within it, and goes on from there. */
let flight: { words: string; x: number; y: number; at: number } | null = null;

/** Plays the lift on the bubble of a message you just sent. sent: it is on its way (pending-send.ts). */
export function useLift(bubble: RefObject<HTMLElement>, words: string, sent: boolean): void {
  useLayoutEffect(() => {
    if (!(sent && from) && !flight) return;
    let stop: (() => void) | undefined;
    let gone = false;
    // Once the chat has gone to its end for the new message, and still before it is drawn.
    queueMicrotask(() => {
      if (!gone && bubble.current) stop = play(bubble.current, words, sent);
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, []);
}

function play(el: HTMLElement, words: string, sent: boolean): (() => void) | undefined {
  const now = performance.now();
  if (sent && from && now - from.at < 400) {
    const to = el.getBoundingClientRect();
    const y = from.box.top - to.top;
    const x = Math.max(-SIDE, Math.min(0, from.box.left - to.left));
    from = null;
    // Out of sight, or in a chat somewhere else: it is simply there.
    if (!to.width || y <= 0 || y > innerHeight / 2) return;
    flight = { words, x, y, at: now };
  }
  if (!flight || flight.words !== words || now - flight.at >= LIFT_MS) return;
  // Under the last message is where the chat's scroll ends: cut there, or the picture would make the chat longer.
  const col = el.closest<HTMLElement>('.chatcol');
  col?.classList.add('lifting');
  const run = el.animate([{ transform: `translate(${flight.x}px, ${flight.y}px)` }, { transform: 'none' }], { duration: LIFT_MS, easing: EASE.out });
  run.currentTime = now - flight.at;
  run.onfinish = () => col?.classList.remove('lifting');
  return () => {
    run.cancel();
    col?.classList.remove('lifting');
  };
}
