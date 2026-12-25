/**
 * Keeps a connection to the relay honest, for both links that hold one (relay-link.ts, remote-accounts.ts).
 *
 * A connection can die without a word to either side: the computer slept or changed networks, or a router forgot it.
 * The app then said it was connected for minutes, while nothing your phone asked for arrived. The relay answers every
 * ping, so one left unanswered means nobody is there: the socket is cut, and the link connects again as it does after
 * any other drop. After a sleep it doesn't wait to find out.
 */
import type { IncomingMessage } from 'node:http';
import { WebSocket } from 'ws';

export interface PulseTimes {
  /** How often it looks. */
  look: number;
  /** How long after the last ping the next one goes. */
  every: number;
  /** How long a ping may go unanswered. */
  within: number;
  /** A look that comes this much too late means the computer slept. */
  slept: number;
}

export const PULSE: PulseTimes = { look: 5_000, every: 20_000, within: 10_000, slept: 30_000 };

/** Watches `ws` until the function it returns is called, also after a drop, while the link waits to try again. `woke`: connect again now. */
export function keepPulse(ws: WebSocket, woke: () => void, t: PulseTimes = PULSE): () => void {
  let socket: IncomingMessage['socket'] | undefined;
  ws.on('upgrade', (res) => (socket = res.socket));
  let looked = Date.now();
  let pinged = performance.now();
  let waiting = false;
  let read = 0;
  let queued = 0;
  /** Bytes came in, or went out, since the last look. On a slow line an answer waits behind a big file, both ways. */
  const moved = () => {
    const was = { read, queued };
    read = socket?.bytesRead ?? 0;
    queued = ws.bufferedAmount;
    return read !== was.read || queued < was.queued;
  };
  const timer = setInterval(() => {
    const late = Date.now() - looked - t.look;
    looked = Date.now();
    if (late > t.slept) return woke();
    if (ws.readyState !== WebSocket.OPEN) return;
    if (moved()) waiting = false;
    const since = performance.now() - pinged;
    // Late by less than a sleep, this app was busy: the answer may be in and not read yet, so it asks again.
    if (waiting && late < t.look) return void (since >= t.within && ws.terminate());
    if (!waiting && since < t.every) return;
    ws.send('{"t":"ping"}');
    pinged = performance.now();
    waiting = true;
  }, t.look);
  timer.unref();
  return () => clearInterval(timer);
}
