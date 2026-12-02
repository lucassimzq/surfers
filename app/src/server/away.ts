/**
 * Whether you're away from this Mac, for iPhone pushes: no keyboard or mouse for 5 minutes, or the screen is
 * locked. Read from ioreg: HIDIdleTime (nanoseconds since the last input) on IOHIDSystem, and
 * CGSSessionScreenIsLocked on the console session. A display that went to sleep has no input either, so it
 * counts once the 5 minutes pass. Fixed on purpose: there is no setting.
 */
import { execFile } from 'node:child_process';

export const AWAY_AFTER_S = 5 * 60;

type Run = (cmd: string, args: string[]) => Promise<string>;

const run: Run = (cmd, args) =>
  new Promise((resolve) => execFile(cmd, args, { timeout: 3000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => resolve(err ? '' : String(out))));

/** Seconds since the last keyboard or mouse input, or null when it can't be read. */
export function idleSeconds(ioregHid: string): number | null {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(ioregHid);
  return m ? Number(m[1]) / 1e9 : null;
}

export function screenLocked(ioregRoot: string): boolean {
  return /"CGSSessionScreenIsLocked"\s*=\s*(Yes|1|true)/i.test(ioregRoot);
}

/** True when you're away. Off a Mac (development on Linux), never away. */
export async function awayFromMac(exec: Run = run, platform = process.platform): Promise<boolean> {
  if (platform !== 'darwin') return false;
  const [hid, root] = await Promise.all([exec('ioreg', ['-c', 'IOHIDSystem', '-d', '4']), exec('ioreg', ['-n', 'Root', '-d', '1'])]);
  if (screenLocked(root)) return true;
  const idle = idleSeconds(hid);
  return idle !== null && idle >= AWAY_AFTER_S;
}
