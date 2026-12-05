/**
 * Native Windows driver for `surfers-node`: drives a real Windows desktop (screenshots, mouse,
 * keyboard, scroll, PowerShell/Git Bash shell, Downloads files, and Edge/Chrome/WebView2 CDP)
 * with zero third-party native addons.
 *
 * Uses one persistent background PowerShell/.NET worker (started lazily and reused across calls)
 * so Win32 SendInput + Graphics.CopyFromScreen run in ~20-50 ms without PowerShell startup lag.
 */
import crypto from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { Desktop } from '../server/desktop.js';
import { gitBash, killTree } from '../server/platform.js';
import { SandboxPage, describeFields } from '../server/sandbox-page.js';
import { MAX_FILE, VIEWPORTS, type ActionResult, type ComputerAction, type FileInfo } from '../server/sandboxes.js';
import type { SandboxExecResult, SandboxViewport } from '../shared/types.js';
import type { NodeDriver, NodeFrame, NodeInfo } from './protocol.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

export interface WinKeyChord {
  mods: number[];
  vk: number;
}

export interface WinShotResult {
  image: Buffer;
  width: number;
  height: number;
  srcW?: number;
  srcH?: number;
}

export interface WinSizeResult {
  srcW: number;
  srcH: number;
  width: number;
  height: number;
}

/** Minimal OS bridge mocked in unit tests and backed by PowerShellWinBridge on Windows. */
export interface WinBridge {
  size(maxW: number, maxH: number): Promise<WinSizeResult>;
  shot(quality: number, maxW: number, maxH: number): Promise<WinShotResult>;
  click(absX: number, absY: number, button: 'left' | 'middle' | 'right', double: boolean): Promise<void>;
  scroll(absX: number, absY: number, delta: number): Promise<void>;
  type(text: string): Promise<void>;
  key(chords: WinKeyChord[]): Promise<void>;
  frontWindow(): Promise<{ title: string; proc: string }>;
  close(): void;
}

/* ───────────── Key mapping (xdotool / browser names -> Windows VK codes) ───────────── */

const WIN_MODS: Record<string, number> = {
  ctrl: 0x11,
  control: 0x11,
  control_l: 0x11,
  control_r: 0x11,
  alt: 0x12,
  alt_l: 0x12,
  alt_r: 0x12,
  shift: 0x10,
  shift_l: 0x10,
  shift_r: 0x10,
  super: 0x5b,
  super_l: 0x5b,
  meta: 0x5b,
  meta_l: 0x5b,
  win: 0x5b,
  lwin: 0x5b,
  rwin: 0x5c,
};

const WIN_KEYS: Record<string, number> = {
  backspace: 0x08,
  tab: 0x09,
  return: 0x0d,
  enter: 0x0d,
  kp_enter: 0x0d,
  pause: 0x13,
  caps_lock: 0x14,
  escape: 0x1b,
  esc: 0x1b,
  space: 0x20,
  page_up: 0x21,
  pageup: 0x21,
  prior: 0x21,
  page_down: 0x22,
  pagedown: 0x22,
  next: 0x22,
  end: 0x23,
  home: 0x24,
  left: 0x25,
  arrowleft: 0x25,
  up: 0x26,
  arrowup: 0x26,
  right: 0x27,
  arrowright: 0x27,
  down: 0x28,
  arrowdown: 0x28,
  print: 0x2c,
  insert: 0x2d,
  delete: 0x2e,
  del: 0x2e,
  minus: 0xbd,
  '-': 0xbd,
  equal: 0xbb,
  '=': 0xbb,
  bracketleft: 0xdb,
  '[': 0xdb,
  bracketright: 0xdd,
  ']': 0xdd,
  backslash: 0xdc,
  '\\': 0xdc,
  semicolon: 0xba,
  ';': 0xba,
  apostrophe: 0xde,
  "'": 0xde,
  grave: 0xc0,
  '`': 0xc0,
  comma: 0xbc,
  ',': 0xbc,
  period: 0xbe,
  '.': 0xbe,
  slash: 0xbf,
  '/': 0xbf,
};

for (let i = 1; i <= 12; i++) WIN_KEYS[`f${i}`] = 0x6f + i;

/** Maps one xdotool-style key chord (like "Return", "ctrl+l", "ctrl+shift+t") to Windows VK codes. */
export function parseKeyChord(chord: string): WinKeyChord {
  const raw = String(chord || '').trim();
  if (!raw) throw httpError(400, 'Give a key to press');
  const parts = raw.split('+').filter(Boolean);
  const mods: number[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    const m = WIN_MODS[parts[i].toLowerCase()];
    if (!m) throw httpError(400, `Unknown modifier "${parts[i]}" in "${raw}"`);
    if (!mods.includes(m)) mods.push(m);
  }
  const last = parts[parts.length - 1];
  const low = last.toLowerCase();
  let vk = WIN_KEYS[low] ?? WIN_MODS[low];
  if (vk === undefined && last.length === 1) {
    const c = last.toUpperCase().charCodeAt(0);
    if ((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a)) vk = c;
  }
  if (vk === undefined) throw httpError(400, `Unknown key "${last}" in "${raw}"`);
  return { mods, vk };
}

export function parseKeySequence(keys: string[]): WinKeyChord[] {
  if (!keys.length) throw httpError(400, 'Give at least one key to press');
  return keys.map(parseKeyChord);
}

/** Preserves aspect ratio while fitting within maxW x maxH so 4K displays stay fast and within coordinate caps. */
export function scaledSize(srcW: number, srcH: number, maxW: number, maxH: number): { width: number; height: number } {
  const sw = Math.max(1, Math.round(srcW));
  const sh = Math.max(1, Math.round(srcH));
  if (sw <= maxW && sh <= maxH) return { width: sw, height: sh };
  const scale = Math.min(maxW / sw, maxH / sh);
  return { width: Math.max(1, Math.round(sw * scale)), height: Math.max(1, Math.round(sh * scale)) };
}

/** Maps screenshot pixel (x, y) to Win32 SendInput absolute coordinates (0..65535 on the primary display). */
export function normalizedMouse(x: number, y: number, width: number, height: number): { absX: number; absY: number } {
  const w = Math.max(2, Math.round(width));
  const h = Math.max(2, Math.round(height));
  const cx = Math.max(0, Math.min(w - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(h - 1, Math.round(y)));
  return {
    absX: Math.round((cx * 65535) / (w - 1)),
    absY: Math.round((cy * 65535) / (h - 1)),
  };
}

/** Parses SURFERS_CDP_PORTS (default: 9222 for Edge/Chrome, 9333 for Surfers WebView2). */
export function parseCdpPorts(raw?: string): number[] {
  if (!raw || !raw.trim()) return [9222, 9333];
  const out: number[] = [];
  for (const part of raw.split(/[,\s]+/)) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && n >= 1 && n <= 65535 && !out.includes(n)) out.push(n);
  }
  return out.length ? out : [9222, 9333];
}

/** Accepts Chromium browsers and Surfers' own WebView2 window for CDP page reading. */
export function isFrontCdpWindow(title: string, proc: string): boolean {
  return /chromium|chrome|msedge|brave|surfers/i.test(`${proc} ${title}`);
}

/** Rejects path separators, drive prefixes and hidden names on Windows Downloads. */
export function safeWinFileName(raw: unknown): string {
  const s = String(raw || '');
  if (!s || /[/\\:]/.test(s) || s.startsWith('.') || s.length > 255) {
    throw httpError(400, 'Give a file name from Downloads');
  }
  return s;
}

/**
 * How Windows opens a file or a web address with its default app. PowerShell reads the value from an environment
 * variable and hands it to the shell's "open": `Invoke-Item -LiteralPath` for a file, `Start-Process` for an
 * address. The value is never part of a command line, so nothing in it (`&`, `|`, `^`, quotes) is read as a
 * command. It used to go through `cmd /c start "" <value>`, where a file named `x&calc.exe` ran calc.exe.
 */
export function winOpenLine(target: string, kind: 'file' | 'url'): { file: string; args: string[]; env: Record<string, string> } {
  const script = kind === 'file' ? 'Invoke-Item -LiteralPath $env:SURFERS_OPEN_TARGET' : 'Start-Process -FilePath $env:SURFERS_OPEN_TARGET';
  return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script], env: { SURFERS_OPEN_TARGET: target } };
}

function runWinOpen(target: string, kind: 'file' | 'url'): Promise<void> {
  const line = winOpenLine(target, kind);
  return new Promise<void>((resolve, reject) => {
    execFile(line.file, line.args, { env: { ...process.env, ...line.env }, windowsHide: true, timeout: 15_000 }, (err) => (err ? reject(err) : resolve()));
  });
}

/** Chooses the shell for computer_exec on Windows: Git Bash if installed, else PowerShell (overridable via SURFERS_NODE_SHELL). */
export function winShellLine(command: string, opts: { pref?: string; bash?: string } = {}): { file: string; args: string[]; verbatim?: boolean } {
  const pref = (opts.pref || process.env.SURFERS_NODE_SHELL || '').trim().toLowerCase();
  const ps = { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', command] };
  if (pref === 'powershell' || pref === 'pwsh') return ps;
  if (pref === 'cmd') return { file: process.env.comspec || 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`], verbatim: true };
  const bash = opts.bash !== undefined ? opts.bash : gitBash();
  if (bash) return { file: bash, args: ['-lc', command] };
  return ps;
}

function viewportMax(vp: SandboxViewport): { maxW: number; maxH: number } {
  const [w, h] = vp.split('x').map(Number);
  return { maxW: Math.max(390, w || 1440), maxH: Math.max(600, h || 900) };
}

/** Finds Edge or Chrome on Windows so open_url launches with a DevTools port for read_page. */
export function findWindowsBrowser(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter((p): p is string => !!p);
  const candidates = [
    ...roots.map((r) => path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe')),
    ...roots.map((r) => path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
  ];
  return candidates.find((p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
}

/* ───────────── Persistent PowerShell/.NET Win32 bridge (C# 5.0 compatible with PS 5.1 & PS 7) ───────────── */

export const WIN_BRIDGE_PS = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$cs = @'
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class SurfersWinBridge {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);

  [StructLayout(LayoutKind.Sequential)]
  struct INPUT {
    public uint type;
    public InputUnion u;
  }

  [StructLayout(LayoutKind.Explicit)]
  struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct HARDWAREINPUT {
    public uint uMsg;
    public ushort wParamL;
    public ushort wParamH;
  }

  const uint INPUT_MOUSE = 0;
  const uint INPUT_KEYBOARD = 1;
  const uint MOUSEEVENTF_MOVE = 0x0001;
  const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  const uint MOUSEEVENTF_LEFTUP = 0x0004;
  const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  const uint MOUSEEVENTF_RIGHTUP = 0x0010;
  const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
  const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
  const uint MOUSEEVENTF_WHEEL = 0x0800;
  const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
  const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
  const uint KEYEVENTF_KEYUP = 0x0002;
  const uint KEYEVENTF_UNICODE = 0x0004;

  static ImageCodecInfo jpegCodec;

  public static void Init() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
    catch { try { SetProcessDPIAware(); } catch { } }
    foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) {
      if (c.FormatID == ImageFormat.Jpeg.Guid) { jpegCodec = c; break; }
    }
  }

  public static int[] ScreenSize(int maxW, int maxH) {
    int sw = GetSystemMetrics(0);
    int sh = GetSystemMetrics(1);
    int ow = sw;
    int oh = sh;
    if (sw > maxW || sh > maxH) {
      double s = Math.Min((double)maxW / sw, (double)maxH / sh);
      ow = Math.Max(1, (int)Math.Round(sw * s));
      oh = Math.Max(1, (int)Math.Round(sh * s));
    }
    return new int[] { sw, sh, ow, oh };
  }

  public static string ShotBase64(int quality, int maxW, int maxH, out int outW, out int outH, out int srcW, out int srcH) {
    int[] dims = ScreenSize(maxW, maxH);
    srcW = dims[0]; srcH = dims[1]; outW = dims[2]; outH = dims[3];
    if (srcW <= 0 || srcH <= 0) throw new InvalidOperationException("No active Windows display detected.");
    using (Bitmap raw = new Bitmap(srcW, srcH, PixelFormat.Format24bppRgb)) {
      using (Graphics g = Graphics.FromImage(raw)) {
        g.CopyFromScreen(0, 0, 0, 0, new Size(srcW, srcH), CopyPixelOperation.SourceCopy);
      }
      Bitmap target = raw;
      Bitmap scaled = null;
      try {
        if (outW != srcW || outH != srcH) {
          scaled = new Bitmap(outW, outH, PixelFormat.Format24bppRgb);
          using (Graphics sg = Graphics.FromImage(scaled)) {
            sg.InterpolationMode = InterpolationMode.HighQualityBilinear;
            sg.DrawImage(raw, 0, 0, outW, outH);
          }
          target = scaled;
        }
        using (MemoryStream ms = new MemoryStream()) {
          using (EncoderParameters ep = new EncoderParameters(1)) {
            ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)Math.Max(20, Math.Min(95, quality)));
            target.Save(ms, jpegCodec, ep);
          }
          return Convert.ToBase64String(ms.ToArray());
        }
      } finally {
        if (scaled != null) scaled.Dispose();
      }
    }
  }

  static void Send(INPUT[] list) {
    if (list.Length == 0) return;
    uint sent = SendInput((uint)list.Length, list, Marshal.SizeOf(typeof(INPUT)));
    if (sent == 0) throw new InvalidOperationException("SendInput blocked (the desktop may be locked or showing a UAC prompt).");
  }

  public static void Click(int absX, int absY, string button, bool dbl) {
    uint down = MOUSEEVENTF_LEFTDOWN;
    uint up = MOUSEEVENTF_LEFTUP;
    if (button == "right") { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
    else if (button == "middle") { down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; }
    INPUT move = new INPUT { type = INPUT_MOUSE, u = new InputUnion { mi = new MOUSEINPUT { dx = absX, dy = absY, dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE } } };
    INPUT dn = new INPUT { type = INPUT_MOUSE, u = new InputUnion { mi = new MOUSEINPUT { dx = absX, dy = absY, dwFlags = down | MOUSEEVENTF_ABSOLUTE } } };
    INPUT upi = new INPUT { type = INPUT_MOUSE, u = new InputUnion { mi = new MOUSEINPUT { dx = absX, dy = absY, dwFlags = up | MOUSEEVENTF_ABSOLUTE } } };
    Send(new INPUT[] { move, dn, upi });
    if (dbl) {
      Thread.Sleep(80);
      Send(new INPUT[] { dn, upi });
    }
  }

  public static void Scroll(int absX, int absY, int delta) {
    INPUT move = new INPUT { type = INPUT_MOUSE, u = new InputUnion { mi = new MOUSEINPUT { dx = absX, dy = absY, dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE } } };
    INPUT wheel = new INPUT { type = INPUT_MOUSE, u = new InputUnion { mi = new MOUSEINPUT { dx = absX, dy = absY, mouseData = unchecked((uint)delta), dwFlags = MOUSEEVENTF_WHEEL | MOUSEEVENTF_ABSOLUTE } } };
    Send(new INPUT[] { move, wheel });
  }

  static bool IsExtended(ushort vk) {
    return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C;
  }

  static INPUT VkInput(ushort vk, bool up) {
    uint flags = (up ? KEYEVENTF_KEYUP : 0u) | (IsExtended(vk) ? KEYEVENTF_EXTENDEDKEY : 0u);
    return new INPUT { type = INPUT_KEYBOARD, u = new InputUnion { ki = new KEYBDINPUT { wVk = vk, dwFlags = flags } } };
  }

  public static void KeyChord(int[] mods, int vk) {
    int total = mods.Length * 2 + 2;
    INPUT[] list = new INPUT[total];
    int idx = 0;
    for (int i = 0; i < mods.Length; i++) list[idx++] = VkInput((ushort)mods[i], false);
    list[idx++] = VkInput((ushort)vk, false);
    list[idx++] = VkInput((ushort)vk, true);
    for (int i = mods.Length - 1; i >= 0; i--) list[idx++] = VkInput((ushort)mods[i], true);
    Send(list);
  }

  public static void TypeText(string text) {
    if (string.IsNullOrEmpty(text)) return;
    for (int i = 0; i < text.Length; i++) {
      char ch = text[i];
      if (ch == '\r') {
        if (i + 1 < text.Length && text[i + 1] == '\n') i++;
        KeyChord(new int[0], 0x0D);
        continue;
      }
      if (ch == '\n') {
        KeyChord(new int[0], 0x0D);
        continue;
      }
      INPUT dn = new INPUT { type = INPUT_KEYBOARD, u = new InputUnion { ki = new KEYBDINPUT { wScan = ch, dwFlags = KEYEVENTF_UNICODE } } };
      INPUT up = new INPUT { type = INPUT_KEYBOARD, u = new InputUnion { ki = new KEYBDINPUT { wScan = ch, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP } } };
      Send(new INPUT[] { dn, up });
    }
  }

  public static string[] FrontWindow() {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return new string[] { "", "" };
    StringBuilder sb = new StringBuilder(512);
    GetWindowText(h, sb, sb.Capacity);
    string proc = "";
    try {
      uint pid = 0;
      GetWindowThreadProcessId(h, out pid);
      if (pid != 0) proc = Process.GetProcessById((int)pid).ProcessName;
    } catch { }
    return new string[] { sb.ToString(), proc };
  }
}
'@

Add-Type -TypeDefinition $cs -ReferencedAssemblies @('System.Drawing')
[SurfersWinBridge]::Init()
Write-Output '{"ready":true}'
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $req = $line | ConvertFrom-Json
    switch ($req.op) {
      'size' {
        $d = [SurfersWinBridge]::ScreenSize([int]$req.maxW, [int]$req.maxH)
        $res = @{ ok = $true; srcW = $d[0]; srcH = $d[1]; width = $d[2]; height = $d[3] }
      }
      'shot' {
        $ow = 0; $oh = 0; $sw = 0; $sh = 0
        $b64 = [SurfersWinBridge]::ShotBase64([int]$req.quality, [int]$req.maxW, [int]$req.maxH, [ref]$ow, [ref]$oh, [ref]$sw, [ref]$sh)
        $res = @{ ok = $true; width = $ow; height = $oh; srcW = $sw; srcH = $sh; image = $b64 }
      }
      'click' {
        [SurfersWinBridge]::Click([int]$req.absX, [int]$req.absY, [string]$req.button, [bool]$req.double)
        $res = @{ ok = $true }
      }
      'scroll' {
        [SurfersWinBridge]::Scroll([int]$req.absX, [int]$req.absY, [int]$req.delta)
        $res = @{ ok = $true }
      }
      'type' {
        [SurfersWinBridge]::TypeText([string]$req.text)
        $res = @{ ok = $true }
      }
      'key' {
        foreach ($c in $req.chords) {
          $mods = @()
          if ($null -ne $c.mods) { foreach ($m in $c.mods) { $mods += [int]$m } }
          [SurfersWinBridge]::KeyChord([int[]]$mods, [int]$c.vk)
        }
        $res = @{ ok = $true }
      }
      'front' {
        $f = [SurfersWinBridge]::FrontWindow()
        $res = @{ ok = $true; title = $f[0]; proc = $f[1] }
      }
      default {
        $res = @{ ok = $false; error = "Unknown bridge op: $($req.op)" }
      }
    }
  } catch {
    $res = @{ ok = $false; error = $_.Exception.Message }
  }
  Write-Output ($res | ConvertTo-Json -Compress)
  [Console]::Out.Flush()
}
`;

/** Persistent PowerShell worker speaking line-delimited JSON over stdio. */
export class PowerShellWinBridge implements WinBridge {
  private proc: ChildProcess | null = null;
  private ready: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private waiter: ((line: string) => void) | null = null;
  private rejecter: ((err: Error) => void) | null = null;
  private scriptPath: string;

  constructor(private dataDir = os.tmpdir()) {
    this.scriptPath = path.join(this.dataDir, 'surfers-win-bridge.ps1');
  }

  private ensureStarted(): Promise<void> {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null && this.ready) return this.ready;
    fs.mkdirSync(path.dirname(this.scriptPath), { recursive: true });
    fs.writeFileSync(this.scriptPath, WIN_BRIDGE_PS, 'utf8');
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = p;
    let errBuf = '';
    p.stderr?.on('data', (d) => {
      errBuf = (errBuf + String(d)).slice(-2000);
    });
    const rl = readline.createInterface({ input: p.stdout! });
    let onReady: (() => void) | null = null;
    let onReadyFail: ((e: Error) => void) | null = null;
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        onReady = onReadyFail = null;
        reject(new Error(`Windows screen bridge timed out starting.${errBuf ? ' ' + errBuf.trim() : ''}`));
      }, 25_000);
      onReady = () => {
        clearTimeout(timer);
        onReady = onReadyFail = null;
        resolve();
      };
      onReadyFail = (e) => {
        clearTimeout(timer);
        onReady = onReadyFail = null;
        reject(e);
      };
    });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (onReady) {
        try {
          const j = JSON.parse(trimmed) as { ready?: boolean };
          if (j.ready) return onReady();
        } catch {
          /* ignore non-json startup noise */
        }
        return;
      }
      if (this.waiter) {
        const w = this.waiter;
        this.waiter = this.rejecter = null;
        w(trimmed);
      }
    });
    const fail = (why: string) => {
      if (this.proc === p) {
        this.proc = null;
        this.ready = null;
      }
      const err = new Error(why);
      onReadyFail?.(err);
      if (this.rejecter) {
        const r = this.rejecter;
        this.waiter = this.rejecter = null;
        r(err);
      }
    };
    p.on('error', (e) => fail(`Could not start PowerShell bridge: ${e.message}`));
    p.on('exit', (code) => fail(`Windows bridge exited (${code ?? 'killed'}).${errBuf ? ' ' + errBuf.trim() : ''}`));
    return this.ready;
  }

  private call<T extends Record<string, unknown>>(req: Record<string, unknown>, timeoutMs = 20_000): Promise<T> {
    const run = this.queue.catch(() => undefined).then(async () => {
      await this.ensureStarted();
      const p = this.proc;
      if (!p || !p.stdin) throw new Error('Windows bridge is not running');
      const line = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.waiter = this.rejecter = null;
          reject(new Error('Windows desktop action timed out.'));
        }, timeoutMs);
        this.waiter = (l) => {
          clearTimeout(timer);
          resolve(l);
        };
        this.rejecter = (e) => {
          clearTimeout(timer);
          reject(e);
        };
        p.stdin!.write(JSON.stringify(req) + '\n');
      });
      const parsed = JSON.parse(line) as T & { ok?: boolean; error?: string };
      if (!parsed.ok) {
        const msg = parsed.error || 'Windows desktop action failed';
        if (/handle is invalid|SendInput blocked|No active Windows display/i.test(msg)) {
          throw httpError(
            409,
            `Windows screen unavailable (${msg}). Make sure the Windows session is unlocked, awake, not on a UAC prompt, and running surfers-node in an interactive desktop (not a Windows Service).`,
          );
        }
        throw new Error(msg);
      }
      return parsed;
    });
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async size(maxW: number, maxH: number): Promise<WinSizeResult> {
    const r = await this.call<{ srcW: number; srcH: number; width: number; height: number }>({ op: 'size', maxW, maxH });
    return { srcW: r.srcW, srcH: r.srcH, width: r.width, height: r.height };
  }

  async shot(quality: number, maxW: number, maxH: number): Promise<WinShotResult> {
    const r = await this.call<{ image: string; width: number; height: number; srcW?: number; srcH?: number }>({ op: 'shot', quality, maxW, maxH });
    return { image: Buffer.from(r.image, 'base64'), width: r.width, height: r.height, srcW: r.srcW, srcH: r.srcH };
  }

  async click(absX: number, absY: number, button: 'left' | 'middle' | 'right', double: boolean): Promise<void> {
    await this.call({ op: 'click', absX, absY, button, double });
  }

  async scroll(absX: number, absY: number, delta: number): Promise<void> {
    await this.call({ op: 'scroll', absX, absY, delta });
  }

  async type(text: string): Promise<void> {
    await this.call({ op: 'type', text }, 60_000);
  }

  async key(chords: WinKeyChord[]): Promise<void> {
    await this.call({ op: 'key', chords });
  }

  async frontWindow(): Promise<{ title: string; proc: string }> {
    const r = await this.call<{ title: string; proc: string }>({ op: 'front' });
    return { title: r.title || '', proc: r.proc || '' };
  }

  close() {
    const p = this.proc;
    this.proc = null;
    this.ready = null;
    if (p) {
      try {
        p.stdin?.end();
      } catch {
        /* ignore */
      }
      killTree(p);
    }
  }
}

/* ───────────── WindowsDesktopDriver (implements NodeDriver for surfers-node on win32) ───────────── */

export interface WindowsDriverOpts {
  name: string;
  shell: boolean;
  /** Started with --no-shell: shell stays off, and configure can't turn it on. */
  shellLocked?: boolean;
  viewport: SandboxViewport;
  dataDir?: string;
  downloadsDir?: string;
  cdpPorts?: number[];
  bridge?: WinBridge;
  openCdp?: (port: number) => Promise<SandboxPage | null>;
  launchUrl?: (url: string) => Promise<void>;
  openFile?: (fullPath: string) => Promise<void>;
  runShell?: (command: string, timeoutMs: number) => Promise<SandboxExecResult>;
  onConfigChange?: (patch: { shell?: boolean; viewport?: SandboxViewport }) => void;
}

export class WindowsDesktopDriver implements NodeDriver {
  private name: string;
  private shell: boolean;
  private shellLocked: boolean;
  private viewport: SandboxViewport;
  private dataDir: string;
  private downloadsDir: string;
  private cdpPorts: number[];
  private bridge: WinBridge;
  private openCdp: (port: number) => Promise<SandboxPage | null>;
  private launchUrl?: (url: string) => Promise<void>;
  private openFileHook?: (fullPath: string) => Promise<void>;
  private runShellHook?: (command: string, timeoutMs: number) => Promise<SandboxExecResult>;
  private onConfigChange?: (patch: { shell?: boolean; viewport?: SandboxViewport }) => void;
  private lastDims: { width: number; height: number } | null = null;
  private desk?: Desktop;

  constructor(opts: WindowsDriverOpts) {
    this.name = opts.name;
    this.shellLocked = !!opts.shellLocked;
    this.shell = opts.shell && !this.shellLocked;
    this.viewport = opts.viewport;
    this.dataDir = opts.dataDir || path.join(os.homedir(), '.surfers-node');
    this.downloadsDir = opts.downloadsDir || path.join(os.homedir(), 'Downloads');
    this.cdpPorts = opts.cdpPorts?.length ? opts.cdpPorts : parseCdpPorts(process.env.SURFERS_CDP_PORTS);
    this.bridge = opts.bridge || new PowerShellWinBridge(this.dataDir);
    this.openCdp = opts.openCdp || ((port) => SandboxPage.open(port).catch(() => null));
    this.launchUrl = opts.launchUrl;
    this.openFileHook = opts.openFile;
    this.runShellHook = opts.runShell;
    this.onConfigChange = opts.onConfigChange;
  }

  private maxDims() {
    return viewportMax(this.viewport);
  }

  private async currentDims(): Promise<{ width: number; height: number }> {
    if (this.lastDims) return this.lastDims;
    const { maxW, maxH } = this.maxDims();
    const s = await this.bridge.size(maxW, maxH);
    this.lastDims = { width: s.width, height: s.height };
    return this.lastDims;
  }

  async info(): Promise<NodeInfo> {
    const { maxW, maxH } = this.maxDims();
    const s = await this.bridge.size(maxW, maxH).catch(() => null);
    if (s) this.lastDims = { width: s.width, height: s.height };
    return {
      name: this.name,
      os: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      viewport: this.viewport,
      shell: this.shell,
      hasDisplay: !!s && s.srcW > 0 && s.srcH > 0,
    };
  }

  async configure(patch: { shell?: boolean; viewport?: SandboxViewport }): Promise<NodeInfo> {
    if (patch.shell !== undefined && !this.shellLocked) this.shell = !!patch.shell;
    if (patch.viewport && VIEWPORTS.includes(patch.viewport)) {
      this.viewport = patch.viewport;
      this.lastDims = null;
      this.desk = undefined;
    }
    this.onConfigChange?.(patch);
    return this.info();
  }

  async frame(quality = 55): Promise<NodeFrame> {
    const q = Math.max(20, Math.min(90, Math.round(quality)));
    const { maxW, maxH } = this.maxDims();
    const s = await this.bridge.shot(q, maxW, maxH);
    this.lastDims = { width: s.width, height: s.height };
    return { image: s.image.toString('base64'), width: s.width, height: s.height };
  }

  private async settledShot(waitMs = 0, frames = 1): Promise<Buffer> {
    if (waitMs > 0) await sleep(waitMs);
    const { maxW, maxH } = this.maxDims();
    const count = Math.max(1, Math.round(frames));
    let prevHash = '';
    let lastBuf = Buffer.alloc(0);
    for (let i = 0; i < count; i++) {
      const s = await this.bridge.shot(70, maxW, maxH);
      this.lastDims = { width: s.width, height: s.height };
      lastBuf = s.image;
      if (count === 1) break;
      const hash = crypto.createHash('sha1').update(lastBuf).digest('hex');
      if (hash === prevHash) break;
      prevHash = hash;
      if (i + 1 < count) await sleep(120);
    }
    return lastBuf;
  }

  async files(): Promise<FileInfo[]> {
    fs.mkdirSync(this.downloadsDir, { recursive: true });
    const entries = fs.readdirSync(this.downloadsDir, { withFileTypes: true });
    const out: { name: string; size: number; mtime: number }[] = [];
    for (const e of entries) {
      if (!e.isFile() || e.name.startsWith('.') || /\.(crdownload|part|tmp)$/i.test(e.name)) continue;
      const st = fs.statSync(path.join(this.downloadsDir, e.name));
      out.push({ name: e.name, size: st.size, mtime: st.mtimeMs });
    }
    return out
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 50)
      .map(({ name, size }) => ({ name, size }));
  }

  async execShell(command: string, timeoutMs?: number): Promise<SandboxExecResult> {
    if (!this.shell) throw httpError(403, 'Shell access is turned off on this server.');
    const cmd = String(command || '').trim();
    if (!cmd) throw httpError(400, 'Give a command to run');
    const timeout = Math.max(1000, Math.min(120_000, Number(timeoutMs) || 30_000));
    if (this.runShellHook) return this.runShellHook(cmd, timeout);
    const sh = winShellLine(cmd);
    return new Promise((resolve) => {
      const child = spawn(sh.file, sh.args, {
        windowsHide: true,
        ...(sh.verbatim ? { windowsVerbatimArguments: true } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const cap = (s: string) => (s.length > 32_000 ? s.slice(0, 32_000) + '\n…(truncated)' : s);
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      child.stdout?.on('data', (d) => {
        if (stdout.length < 40_000) stdout += String(d);
      });
      child.stderr?.on('data', (d) => {
        if (stderr.length < 40_000) stderr += String(d);
      });
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
      }, timeout);
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ exitCode: 1, stdout: cap(stdout), stderr: cap(stderr || err.message) });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ exitCode: timedOut ? 1 : (code ?? 1), stdout: cap(stdout), stderr: cap(stderr), ...(timedOut ? { timedOut: true } : {}) });
      });
    });
  }

  private async frontPage(front = true): Promise<SandboxPage | null> {
    if (front) {
      const fw = await this.bridge.frontWindow().catch(() => ({ title: '', proc: '' }));
      if (!isFrontCdpWindow(fw.title, fw.proc)) return null;
    }
    for (const port of this.cdpPorts) {
      const p = await this.openCdp(port).catch(() => null);
      if (p) return p;
    }
    return null;
  }

  private async defaultOpenUrl(url: string): Promise<void> {
    const browser = findWindowsBrowser();
    if (browser) {
      const profile = path.join(this.dataDir, 'browser-profile');
      fs.mkdirSync(profile, { recursive: true });
      const port = this.cdpPorts[0] || 9222;
      const child = spawn(
        browser,
        [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', url],
        { detached: true, stdio: 'ignore', windowsHide: true },
      );
      child.unref();
      return;
    }
    // No Chrome or Edge found: the default browser. Only a web address, since "open" would run anything else.
    if (!/^https?:\/\//i.test(url)) throw httpError(400, 'Only http and https addresses');
    await runWinOpen(url, 'url');
  }

  private async defaultOpenFile(fullPath: string): Promise<void> {
    await runWinOpen(fullPath, 'file');
  }

  private desktop(): Desktop {
    if (this.desk?.viewport === this.viewport) return this.desk;
    const d = new Desktop(
      {
        run: async () => {
          throw httpError(500, 'Unexpected xdotool call on Windows driver');
        },
        bytes: () => this.settledShot(0, 1),
        page: (front) => this.frontPage(front),
        openUrl: (url) => (this.launchUrl ? this.launchUrl(url) : this.defaultOpenUrl(url)),
        shotFile: '',
        shot: (waitMs, frames) => this.settledShot(waitMs, frames),
        screenSize: () => (this.lastDims ? `${this.lastDims.width}x${this.lastDims.height}` : this.viewport),
        click: async (x, y, button, double) => {
          const dims = await this.currentDims();
          const pt = normalizedMouse(x, y, dims.width, dims.height);
          await this.bridge.click(pt.absX, pt.absY, button, double);
        },
        type: (text) => this.bridge.type(text),
        key: (keys) => this.bridge.key(parseKeySequence(keys)),
        scroll: async (x, y, direction, clicks) => {
          const dims = await this.currentDims();
          const pt = normalizedMouse(x, y, dims.width, dims.height);
          const delta = (direction === 'up' ? 1 : -1) * 120 * Math.max(1, clicks);
          await this.bridge.scroll(pt.absX, pt.absY, delta);
        },
      },
      this.viewport,
    );
    if (this.desk) d.pxPerClick = this.desk.pxPerClick;
    return (this.desk = d);
  }

  async act(a: ComputerAction): Promise<ActionResult> {
    const desk = this.desktop();
    const screen = await desk.act(a);
    if (screen) return screen;
    const after = async (text: string, wait = 600) => ({ text, image: await desk.look(wait, 6) });

    switch (a.action) {
      case 'exec': {
        const res = await this.execShell(a.command, a.timeout);
        const out = [res.stdout, res.stderr ? `[stderr]\n${res.stderr}` : ''].filter(Boolean).join('\n').trim();
        const header = res.timedOut ? `Timed out (exit ${res.exitCode}).` : `Exit ${res.exitCode}.`;
        return { text: out ? `${header}\n${out}` : header };
      }
      case 'files': {
        const list = await this.files();
        return { text: list.length ? list.map((f) => `${f.name} (${f.size} B)`).join('\n') : 'Downloads is empty.' };
      }
      case 'open_file': {
        const name = safeWinFileName(a.name);
        const full = path.join(this.downloadsDir, name);
        if (this.openFileHook) await this.openFileHook(full);
        else await this.defaultOpenFile(full);
        return after('Opened ' + name + '.', 800);
      }
      case 'read_file': {
        const name = safeWinFileName(a.name);
        const full = path.join(this.downloadsDir, name);
        const buf = fs.readFileSync(full);
        if (buf.length > MAX_FILE) throw httpError(413, 'Files over 20 MB are not copied yet');
        return { text: `${name} (${buf.length} B)`, file: buf.toString('base64') };
      }
      case 'write_file': {
        const want = safeWinFileName(a.name);
        const buf = Buffer.from(String(a.file || ''), 'base64');
        if (buf.length > MAX_FILE) throw httpError(413, 'Files over 20 MB are not copied yet');
        fs.mkdirSync(this.downloadsDir, { recursive: true });
        let name = want;
        for (let n = 2; fs.existsSync(path.join(this.downloadsDir, name)); n++) {
          name = want.replace(/(\.[^.]*)?$/, ` (${n})$1`);
        }
        fs.writeFileSync(path.join(this.downloadsDir, name), buf);
        return { text: `Copied ${name} into Downloads.`, name };
      }
      case 'attach_file': {
        const name = safeWinFileName(a.name);
        const page = await this.frontPage();
        if (!page) throw httpError(409, 'Browser or Surfers WebView2 is not in front.');
        try {
          const fields = await page.fileFields();
          if (!fields.length) return after('This page has no upload field I can fill.', 100);
          const want = a.field === undefined ? (fields.length === 1 ? 1 : 0) : Math.round(Number(a.field));
          if (!want) return after(`This page has ${fields.length} upload fields:\n${describeFields(fields)}`, 100);
          await page.attach(want, path.join(this.downloadsDir, name));
          return after(`Put ${name} into upload field ${want}.`, 1200);
        } finally {
          page.close();
        }
      }
      default:
        throw httpError(400, 'Unknown action');
    }
  }

  close() {
    this.bridge.close();
  }
}
