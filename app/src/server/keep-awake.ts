/**
 * Keeps the computer awake while plugged into AC power so remote viewers (a work computer or iPhone) can always reach
 * this Surfers host. On macOS uses `caffeinate -s -w <pid>` (system sleep disabled on AC power only; exits automatically
 * if this process exits). On Windows uses a PowerShell helper calling SetThreadExecutionState while on AC power.
 */
import { spawn, type ChildProcess } from 'node:child_process';

const WIN_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);' -Name Power -Namespace Surfers
while ($true) {
  $ac = [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus -eq [System.Windows.Forms.PowerLineStatus]::Online
  if ($ac) { [Surfers.Power]::SetThreadExecutionState(0x80000001) | Out-Null }
  else { [Surfers.Power]::SetThreadExecutionState(0x80000000) | Out-Null }
  Start-Sleep -Seconds 30
}
`.trim();

export class KeepAwake {
  private child: ChildProcess | null = null;
  private enabled = false;

  constructor(private disabled = false) {}

  get active(): boolean {
    return this.enabled && !!this.child && this.child.exitCode === null;
  }

  set(on: boolean): void {
    this.enabled = on;
    if (this.disabled) return;
    if (!on) return this.stop();
    if (this.child && this.child.exitCode === null) return;
    if (process.platform === 'darwin') {
      try {
        const c = spawn('caffeinate', ['-s', '-w', String(process.pid)], { stdio: 'ignore' });
        c.unref();
        c.on('error', () => {
          if (this.child === c) this.child = null;
        });
        c.on('exit', () => {
          if (this.child === c) this.child = null;
        });
        this.child = c;
      } catch {
        this.child = null;
      }
    } else if (process.platform === 'win32') {
      try {
        const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', WIN_SCRIPT], {
          stdio: 'ignore',
          windowsHide: true,
        });
        c.unref();
        c.on('error', () => {
          if (this.child === c) this.child = null;
        });
        c.on('exit', () => {
          if (this.child === c) this.child = null;
        });
        this.child = c;
      } catch {
        this.child = null;
      }
    }
  }

  stop(): void {
    const c = this.child;
    this.child = null;
    if (!c) return;
    try {
      c.kill();
    } catch {
      /* already exited */
    }
  }
}
