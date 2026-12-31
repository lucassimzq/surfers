import { useLayoutEffect, type RefObject } from 'react';
import { MOVE_MS, MOVE_S, left, reduced } from './motion';

/*
 * The message box becomes your bubble (DESIGN.md, Motion). Composer says where the box and its words were as it sends;
 * the bubble that shows the message a moment later takes over from there. The bubble has its place from the first
 * frame, for the scroll and everything around it. What travels is a picture of it, over the chat and the box: it starts
 * as the box, narrows from the left and ends exactly on the bubble, which then shows itself.
 */
let from: { box: DOMRect; words: DOMRect; at: number } | null = null;

/** Your message leaves this message box now. */
export function liftFrom(box: Element | null | undefined): void {
  const words = box?.querySelector('.rich');
  from = box && words && !reduced() && !document.hidden ? { box: box.getBoundingClientRect(), words: words.getBoundingClientRect(), at: performance.now() } : null;
}

/** One on its way. The saved copy of a message takes the sending one's place within it, and it goes on to that one. */
interface Flight { words: string; bubble: HTMLElement; picture: HTMLElement }
const flights = new Set<Flight>();

/** Plays it for the bubble of a message you just sent. sent: it is on its way (pending-send.ts). */
export function useLift(bubble: RefObject<HTMLElement>, words: string, sent: boolean): void {
  useLayoutEffect(() => {
    if (!(sent && from) && !flights.size) return;
    let gone = false;
    // Once the chat has gone to its end for the new message, and still before it is drawn.
    queueMicrotask(() => {
      if (gone || !bubble.current) return;
      const going = [...flights].find((f) => f.words === words && !f.bubble.isConnected);
      if (going) {
        going.bubble = bubble.current;
        going.bubble.setAttribute('data-lifting', '');
      } else if (sent) play(bubble.current, words);
    });
    return () => void (gone = true);
  }, []);
}

function play(bubble: HTMLElement, words: string) {
  const start = from;
  from = null;
  const host = bubble.closest<HTMLElement>('.chatbody');
  if (!start || !host || performance.now() - start.at > 400) return;
  const to = bubble.getBoundingClientRect();
  // In a chat somewhere else, or so long that it has no place to go to: it is simply there.
  if (!to.width || to.top >= start.box.top || to.height > host.clientHeight / 2) return;

  const picture = document.createElement('div');
  picture.className = 'lift';
  picture.setAttribute('aria-hidden', 'true');
  const ground = picture.appendChild(document.createElement('div'));
  ground.className = 'lift-ground';
  const inside = bubble.cloneNode(true) as HTMLElement;
  for (const x of inside.querySelectorAll('.mact, .rx')) x.remove();
  inside.removeAttribute('data-lifting');
  inside.style.width = to.width + 'px';
  picture.append(inside);
  host.append(picture);
  bubble.setAttribute('data-lifting', '');
  host.setAttribute('data-lift', '');

  const flight: Flight = { words, bubble, picture };
  flights.add(flight);
  const t0 = performance.now();
  let last = to;
  const mix = (a: number, b: number, p: number) => a + (b - a) * p;
  const draw = () => {
    const ms = performance.now() - t0;
    // Read first, then write: the picture is the only thing that changes, so the chat isn't laid out again.
    if (flight.bubble.isConnected) last = flight.bubble.getBoundingClientRect();
    if (ms >= MOVE_MS || !host.isConnected || reduced()) {
      flights.delete(flight);
      host.removeAttribute('data-lift');
      flight.bubble.removeAttribute('data-lifting');
      return picture.remove();
    }
    const at = host.getBoundingClientRect();
    const p = 1 - left(ms, MOVE_S);
    // The empty box says what it is for once the picture has left it.
    if (p > 0.6) host.removeAttribute('data-lift');
    // It takes the bubble's colour within the first few frames, while it is still nearly the box.
    const ink = Math.min(1, p * 4);
    const x = mix(start.box.left, last.left, p);
    const right = mix(start.box.right, last.right, p);
    const y = mix(start.box.top, last.top, p);
    const h = mix(start.box.height, last.height, p);
    picture.style.transform = `translate(${x - at.left}px, ${y - at.top}px)`;
    picture.style.width = right - x + 'px';
    picture.style.height = h + 'px';
    ground.style.opacity = String(ink);
    inside.style.setProperty('--lift-ink', Math.round(ink * 100) + '%');
    // The words go from their place in the box to theirs: 16 in from the bubble's side, and 10 down (8, and the
    // difference between the box's 20px lines and the bubble's 24px ones).
    inside.style.transform = `translate(${mix(start.words.left - 16, last.left, p) - x}px, ${mix(start.words.top - 10, last.top, p) - y}px)`;
    requestAnimationFrame(draw);
  };
  draw();
}
