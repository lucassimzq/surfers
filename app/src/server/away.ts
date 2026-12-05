/**
 * Whether you're away from this computer, for iPhone pushes: no keyboard or mouse for 5 minutes, or the screen is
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

/**
 * Windows: seconds since the last input (GetLastInputInfo) and whether the lock screen is up (its program,
 * LogonUI, runs only then), asked through PowerShell, which prints the two numbers on one line.
 */
const WIN_IDLE = [
  `Add-Type 'using System; using System.Runtime.InteropServices; public static class SurfersIdle { [StructLayout(LayoutKind.Sequential)] public struct Info { public uint size; public uint tick; } [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Info i); public static uint Seconds() { Info i = new Info(); i.size = (uint)Marshal.SizeOf(i); GetLastInputInfo(ref i); return ((uint)Environment.TickCount - i.tick) / 1000; } }'`,
  '"$([SurfersIdle]::Seconds()) $(@(Get-Process LogonUI -ErrorAction SilentlyContinue).Count)"',
].join('; ');

/** What that line says: idle seconds and whether the screen is locked, or null when it isn't two numbers. */
export function windowsIdle(line: string): { idle: number; locked: boolean } | null {
  const m = /^(\d+)\s+(\d+)\s*$/.exec(line.trim());
  return m ? { idle: Number(m[1]), locked: Number(m[2]) > 0 } : null;
}

const runWin: Run = (cmd, args) =>
  new Promise((resolve) => execFile(cmd, args, { timeout: 10_000, windowsHide: true }, (err, out) => resolve(err ? '' : String(out))));

/** Asks Windows now. Null when PowerShell couldn't say. */
export const askWindowsIdle = async (exec: Run = runWin) => windowsIdle(await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_IDLE]));

/** True when you're away. On Linux (development), never away. */
export async function awayFromMac(exec?: Run, platform = process.platform): Promise<boolean> {
  if (platform === 'win32') {
    const now = await askWindowsIdle(exec);
    return !!now && (now.locked || now.idle >= AWAY_AFTER_S);
  }
  exec ||= run;
  if (platform !== 'darwin') return false;
  const [hid, root] = await Promise.all([exec('ioreg', ['-c', 'IOHIDSystem', '-d', '4']), exec('ioreg', ['-n', 'Root', '-d', '1'])]);
  if (screenLocked(root)) return true;
  const idle = idleSeconds(hid);
  return idle !== null && idle >= AWAY_AFTER_S;
}
