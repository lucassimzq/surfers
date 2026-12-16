/**
 * Words for a device getting in without your other device: it waits 24 hours, your devices can say no meanwhile, and
 * after that it's in (relay/src/wait.ts). Used by the new device's waiting screen, the Allow dialog and notifications.
 */
import { dayMonthOf, sameDay, timeOf, weekdayOf } from './format.js';

/** "today at 3:40 PM", "tomorrow at 3:40 PM". */
export function dayAndTime(at: number, now = Date.now()): string {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day = sameDay(at, now) ? 'today' : sameDay(at, tomorrow) ? 'tomorrow' : at - now < 6 * 864e5 ? 'on ' + weekdayOf(at) : 'on ' + dayMonthOf(at);
  return `${day} at ${timeOf(at)}`;
}

/** "23 hours left", "1 hour left", "40 minutes left". */
export function timeLeft(at: number, now = Date.now()): string {
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  const [n, what] = minutes >= 60 ? [Math.round(minutes / 60), 'hour'] : [minutes, 'minute'];
  return `${n} ${what}${n === 1 ? '' : 's'} left`;
}

/** The end of "If you do nothing, it gets in …". Past its time, it only has to open Surfers once. */
export const getsIn = (until: number, now = Date.now()) => (until > now ? dayAndTime(until, now) : 'the next time Surfers opens there');
