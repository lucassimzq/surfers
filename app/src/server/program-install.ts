/**
 * Installs an AI's missing program from the Connect sheet, in the background, with progress in the sheet.
 * - Gemini CLI: Google's npm package is one bundled file with no dependencies, so the app downloads it itself
 *   (checked against npm's checksum), keeps it in its own folder and runs it with its own Node.js. No Homebrew,
 *   npm or Node needed on the Mac. A small launcher script makes it look like any other `gemini`.
 * - Antigravity CLI: Google's own build for this computer (a Mac or Windows), named by Google's update manifest with
 *   its sha512, downloaded from Google's storage, checked and kept in the app's folder as `agy` (`agy.exe` on Windows).
 * - Claude Code and Grok Build: the makers' own install scripts (shared/install-plan.ts), run without Terminal:
 *   bash scripts on a Mac, PowerShell scripts on Windows.
 * - OpenCode: the pinned release's build for this computer, from npm (@opencode/cli-<system>-<chip>), checked against
 *   npm's sha512 and kept in the app's folder. OpenCode, OpenRouter and Your own API all run on it (opencode.ts).
 * Codex isn't here: its sign-in downloads it (openai.ts).
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentId } from '../shared/types.js';
import { CLAUDE_SCRIPT, CLAUDE_SCRIPT_WIN, GROK_SCRIPT, GROK_SCRIPT_WIN } from '../shared/install-plan.js';
import { isWin, RM_TREE, tarProgram, renameOver } from './platform.js';
import { OPENCODE_VERSION } from './opencode.js';

export type Installable = 'gemini' | 'grok' | 'claude' | 'antigravity' | 'opencode';
export const isInstallable = (a: AgentId): a is Installable => a === 'gemini' || a === 'grok' || a === 'claude' || a === 'antigravity' || a === 'opencode';
/** The program an AI runs on: OpenRouter and Your own API run on OpenCode. */
export const programOf = (a: AgentId): AgentId => (a === 'openrouter' || a === 'custom' ? 'opencode' : a);

/** Where agy's own updater asks which build is current (the same manifest agy reads). */
export const AGY_MANIFEST = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/';
/** The only place a manifest may send the download. */
const AGY_FROM = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/';

export interface InstallState {
  state: 'installing' | 'failed';
  /** Whether this run is installing a missing program or upgrading an existing one. */
  kind?: 'install' | 'upgrade';
  /** 0 to 99 while a download knows its size; missing for installers that don't say. */
  progress?: number;
  error?: string;
  /** When it started (ms), so the sheet can say how long it has been going. */
  since?: number;
  /** The installer's latest line, for installers that talk while they work. */
  note?: string;
}

/** Runs a shell command, resolving with its exit code and output. onLine gets each line it prints, as it prints it. */
export type ScriptRunner = (command: string, timeoutMs: number, onLine?: (line: string) => void) => Promise<{ code: number; out: string }>;

/** A line an installer printed, as a person would read it: no colours, no spinner frames, not too long. Empty when it says nothing. */
export function installerLine(raw: string): string {
  const line = raw
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .split(/[\r\n]/)
    .map((l) => l.replace(/[^\P{C}\t]/gu, '').trim())
    .filter((l) => /[\p{L}\p{N}]{2}/u.test(l))
    .pop();
  return line ? line.slice(0, 120) : '';
}

export const runScript: ScriptRunner = (command, timeout, onLine) =>
  new Promise((resolve) => {
    const done = (e: unknown, out: unknown, err: unknown) => resolve({ code: e ? (typeof (e as any).code === 'number' ? (e as any).code : 1) : 0, out: String(out || '') + String(err || '') });
    // Apps opened from Finder get a bare PATH; the installers need curl, bash and the usual tools.
    const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', process.env.PATH || ''].filter(Boolean).join(':');
    // Windows: the makers' installers there are PowerShell scripts.
    const child = isWin
      ? execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], { timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, done)
      : execFile('/bin/bash', ['-c', `set -o pipefail; ${command}`], { timeout, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, PATH } }, done);
    if (!onLine) return;
    const say = (b: Buffer | string) => {
      const line = installerLine(String(b));
      if (line) onLine(line);
    };
    child.stdout?.on('data', say);
    child.stderr?.on('data', say);
  });

const SCRIPTS: Record<'grok' | 'claude', { command: string; host: string }> = {
  grok: { command: isWin ? GROK_SCRIPT_WIN : GROK_SCRIPT, host: 'x.ai' },
  claude: { command: isWin ? CLAUDE_SCRIPT_WIN : CLAUDE_SCRIPT, host: 'claude.ai' },
};

/** The installer's own last words, without colours, as the reason it stopped. */
export function scriptError(out: string, code: number, host: string): string {
  // curl: 6 can't resolve the host, 7 can't connect, 28 timed out, 35 TLS failed.
  if ([6, 7, 28, 35].includes(code) || /could not resolve host|failed to connect|timed out/i.test(out)) return `Couldn’t reach ${host}. Check your internet connection.`;
  if (/curl: \(22\)/.test(out)) return `${host} didn’t send the installer. Try again later.`;
  const lines = out
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const last = lines.reverse().find((l) => /error|fail|denied|not |cannot|can't|unsupported/i.test(l)) || lines[0];
  return last ? last.slice(0, 240) : `The installer stopped (exit code ${code}).`;
}

/** Quotes a path for a POSIX shell script. */
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export class ProgramInstalls {
  private states = new Map<Installable, InstallState>();
  private running = new Map<Installable, Promise<void>>();
  private root: string;
  private agyRoot: string;
  private ocRoot: string;
  /** Fake mode: the programs "installed" here. */
  private fakeHave = new Set<Installable>();

  constructor(
    dataDir: string,
    private o: { fx?: typeof fetch; run?: ScriptRunner; fake?: boolean; node?: string; nodeVersion?: string; find?: (a: Installable) => Promise<string | undefined>; arch?: string; os?: string; onChange?: (a: Installable) => void; onReplace?: (a: Installable) => void } = {},
  ) {
    this.root = path.join(dataDir, 'gemini-cli');
    this.agyRoot = path.join(dataDir, 'antigravity-cli');
    this.ocRoot = path.join(dataDir, 'opencode-cli');
  }

  /** The app's own OpenCode, if it installed the pinned version. */
  ownOpencode(): string | undefined {
    const p = path.join(this.ocRoot, OPENCODE_VERSION, this.os === 'win32' ? 'opencode.exe' : 'opencode');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      return undefined;
    }
  }

  /** The app's own Antigravity CLI, if it installed one. */
  ownAgy(): string | undefined {
    const p = path.join(this.agyRoot, this.agyFile());
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      return undefined;
    }
  }

  /** The versions of the app's own copies. */
  ownAgyVersion(): string | undefined {
    try {
      return this.ownAgy() && fs.readFileSync(path.join(this.agyRoot, 'version'), 'utf8').trim();
    } catch {
      return undefined;
    }
  }

  ownGeminiVersion(): string | undefined {
    try {
      return fs.readdirSync(this.root).filter((d) => /^\d/.test(d) && fs.existsSync(path.join(this.root, d, 'package', 'bundle', 'gemini.js'))).sort(byVersion).pop();
    } catch {
      return undefined;
    }
  }

  /** Which system's build to get: this one's, unless a test names another. */
  private get os(): string {
    return this.o.os || process.platform;
  }

  private agyFile(): string {
    return this.os === 'win32' ? 'agy.exe' : 'agy';
  }

  state(a: AgentId): InstallState | undefined {
    const p = programOf(a);
    return isInstallable(p) ? this.states.get(p) : undefined;
  }

  /** Fake mode: whether a program was "installed" here. */
  fakeInstalled(a: Installable): boolean {
    return this.fakeHave.has(a);
  }

  /**
   * The app's own Gemini CLI: the launcher script, written again whenever the app's Node.js moved (an app update
   * or the app moved to another folder), so it always runs the bundled file with the Node.js running the app now.
   */
  ownGemini(): string | undefined {
    let dirs: string[];
    try {
      dirs = fs.readdirSync(this.root).filter((d) => !d.startsWith('.') && fs.existsSync(path.join(this.root, d, 'package', 'bundle', 'gemini.js')));
    } catch {
      return undefined;
    }
    const dir = dirs.sort(byVersion).pop();
    if (!dir) return undefined;
    const node = this.o.node || process.execPath;
    const bundle = path.join(this.root, dir, 'package', 'bundle', 'gemini.js');
    // Windows starts a .cmd file, not a shell script.
    const launcher = path.join(this.root, isWin ? 'gemini.cmd' : 'gemini');
    const script = isWin ? `@echo off\r\nrem Gemini CLI, installed by Surfers. Runs on the app's own Node.js.\r\n"${node}" "${bundle}" %*\r\n` : `#!/bin/sh\n# Gemini CLI, installed by Surfers. Runs on the app's own Node.js.\nexec ${q(node)} ${q(bundle)} "$@"\n`;
    try {
      if (!fs.existsSync(launcher) || fs.readFileSync(launcher, 'utf8') !== script) {
        fs.writeFileSync(launcher + '.tmp', script, { mode: 0o755 });
        renameOver(launcher + '.tmp', launcher);
      }
    } catch {
      return undefined;
    }
    return launcher;
  }

  /** Starts installing or upgrading in the background; a second call while one runs joins it. Progress and errors are in state(). */
  install(a: Installable, o: { upgrade?: boolean; bin?: string } = {}): Promise<void> {
    let p = this.running.get(a);
    if (!p) {
      const kind = o.upgrade ? ({ kind: 'upgrade' } as const) : {};
      this.states.set(a, { state: 'installing', ...kind, since: Date.now(), ...(a === 'gemini' || a === 'antigravity' || a === 'opencode' ? { progress: 0 } : {}) });
      p = this.work(a, o)
        .then(() => void this.states.delete(a))
        .catch((e) => void this.states.set(a, { state: 'failed', ...kind, error: (e as Error).message || 'Something went wrong.' }))
        .finally(() => {
          this.running.delete(a);
          this.o.onChange?.(a);
        });
      this.running.set(a, p);
    }
    return p;
  }

  private async work(a: Installable, o: { upgrade?: boolean; bin?: string } = {}) {
    if (this.o.fake) return this.fakeWork(a, o);
    if (a === 'grok' && o.upgrade) {
      const bin = o.bin || (this.o.find ? await this.o.find('grok') : undefined);
      if (!bin) throw new Error('Install Grok Build first.');
      const cmd = isWin ? `& "${bin.replace(/"/g, '`"')}" update --channel unified` : `${q(bin)} update --channel unified`;
      const st = this.states.get(a)!;
      const run = this.o.run || runScript;
      const r = await run(cmd, 10 * 60 * 1000, (line) => (st.note = line));
      if (r.code === 0) return;
      // Older v1 binaries (or already-unified agent-host binaries) reject `--channel unified`: run the official unified installer instead.
      if (/unknown channel/i.test(r.out)) {
        const fallback = await run(SCRIPTS.grok.command, 10 * 60 * 1000, (line) => (st.note = line));
        if (fallback.code === 0) return;
        throw new Error(scriptError(fallback.out, fallback.code, SCRIPTS.grok.host));
      }
      throw new Error(scriptError(r.out, r.code, 'x.ai'));
    }
    if (a === 'gemini') return this.downloadGemini();
    if (a === 'antigravity') return this.downloadAgy();
    if (a === 'opencode') return this.downloadOpencode();
    const s = SCRIPTS[a];
    const st = this.states.get(a)!;
    const r = await (this.o.run || runScript)(s.command, 10 * 60 * 1000, (line) => (st.note = line));
    if (r.code !== 0) throw new Error(scriptError(r.out, r.code, s.host));
    if (this.o.find && !(await this.o.find(a))) throw new Error(`The installer finished, but the app can’t find ${a === 'grok' ? 'grok' : 'claude'}. Open a new ${isWin ? 'PowerShell window' : 'Terminal'} and run it once, then check again.`);
  }

  /** Fake mode: whether Grok was upgraded to Unified here. */
  private fakeUpgraded = new Set<Installable>();
  fakeIsUpgraded(a: Installable): boolean {
    return this.fakeUpgraded.has(a);
  }

  /** SURFERS_FAKE_INSTALL=fail makes it fail; SURFERS_FAKE_INSTALL_MS sets how long it takes. */
  private async fakeWork(a: Installable, o: { upgrade?: boolean } = {}) {
    const ms = Number(process.env.SURFERS_FAKE_INSTALL_MS) || 2000;
    const st = this.states.get(a)!;
    for (let i = 1; i <= 10; i++) {
      await new Promise((r) => setTimeout(r, ms / 10));
      if (st.progress !== undefined) st.progress = Math.min(99, i * 10);
    }
    if (process.env.SURFERS_FAKE_INSTALL === 'fail') throw new Error('The download stopped: no internet connection.');
    this.fakeHave.add(a);
    if (o.upgrade) this.fakeUpgraded.add(a);
  }

  /** Streams a download to `file`, with progress in the state, and returns its sha512 as hex and base64. */
  private async download(a: Installable, url: string, file: string): Promise<{ hex: string; base64: string }> {
    const fx = this.o.fx || fetch;
    const st = this.states.get(a)!;
    let res: Response;
    try {
      res = await fx(url);
    } catch {
      throw new Error('The download stopped. Check your internet connection.');
    }
    if (!res.ok || !res.body) throw new Error(`The download failed (${res.status}).`);
    const total = Number(res.headers.get('content-length')) || 0;
    const out = fs.createWriteStream(file);
    const hash = crypto.createHash('sha512');
    let got = 0;
    try {
      for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        got += chunk.length;
        if (total) st.progress = Math.min(99, Math.floor((got / total) * 100));
        if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', r));
      }
    } catch {
      out.destroy();
      throw new Error('The download stopped. Check your internet connection.');
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
    const digest = hash.digest();
    return { hex: digest.toString('hex'), base64: digest.toString('base64') };
  }

  private async downloadAgy() {
    // Google names its builds by system and chip. Windows gets one .exe; a Mac gets a .tar.gz with the program inside.
    const win = this.os === 'win32';
    if (!win && this.os !== 'darwin') throw new Error('The app installs Antigravity CLI on a Mac or Windows only. Install it yourself from antigravity.google/download.');
    const arch = `${win ? 'windows' : 'darwin'}_${(this.o.arch || process.arch) === 'arm64' ? 'arm64' : 'amd64'}`;
    const fx = this.o.fx || fetch;
    const tmp = path.join(this.agyRoot, `.download-${process.pid}`);
    try {
      let meta: Response;
      try {
        meta = await fx(AGY_MANIFEST + arch + '.json');
      } catch {
        throw new Error('Couldn’t reach Google. Check your internet connection.');
      }
      if (!meta.ok) throw new Error(`Google’s update server answered ${meta.status}. Try again later.`);
      const info = (await meta.json()) as any;
      const want = String(info?.sha512 || '').toLowerCase();
      const url = String(info?.url || '');
      if (!/^[0-9a-f]{128}$/.test(want) || !url.startsWith(AGY_FROM)) throw new Error('Google’s manifest had no checksum or pointed somewhere unexpected, so nothing was downloaded');
      fs.rmSync(tmp, RM_TREE);
      fs.mkdirSync(tmp, { recursive: true });
      const packed = /\.(tar\.gz|tgz)$/i.test(url.split('?')[0]);
      const got = path.join(tmp, packed ? 'agy.tar.gz' : 'download.exe');
      if ((await this.download('antigravity', url, got)).hex !== want) throw new Error('The download didn’t match Google’s checksum, so it was thrown away.');
      let bin: string | undefined = got;
      if (packed) {
        await new Promise<void>((resolve, reject) => execFile(tarProgram(), ['-xzf', got, '-C', tmp], { windowsHide: true }, (e) => (e ? reject(new Error('Couldn’t unpack the download.')) : resolve())));
        fs.rmSync(got);
        bin = ['antigravity', 'agy', 'antigravity.exe', 'agy.exe'].map((n) => path.join(tmp, n)).find((p) => fs.existsSync(p));
      } else if (!/\.exe$/i.test(url.split('?')[0])) bin = undefined;
      if (!bin) throw new Error('Antigravity CLI wasn’t in the download. Google may have changed how it’s packaged; install it yourself instead.');
      fs.chmodSync(bin, 0o755);
      const dest = path.join(this.agyRoot, this.agyFile());
      // The ones waiting for a message (kept-programs.ts) stop: they'd be the old version, and hold the file on Windows.
      this.o.onReplace?.('antigravity');
      try {
        renameOver(bin, dest);
      } catch (e) {
        // Windows won't replace a program that is running.
        if ((e as NodeJS.ErrnoException).code === 'EPERM' || (e as NodeJS.ErrnoException).code === 'EBUSY') throw new Error('Antigravity CLI is in use, so it couldn’t be replaced. Stop its tasks and try again.');
        throw e;
      }
      if (info.version) fs.writeFileSync(path.join(this.agyRoot, 'version'), String(info.version));
    } finally {
      fs.rmSync(tmp, RM_TREE);
    }
  }

  /** npm's name for this computer's build: darwin-arm64, darwin-x64, windows-x64, linux-arm64… */
  private ocPlatform(): string {
    const os = this.os === 'win32' ? 'windows' : this.os;
    const arch = (this.o.arch || process.arch) === 'arm64' ? 'arm64' : 'x64';
    if (!['darwin', 'windows', 'linux'].includes(os)) throw new Error('OpenCode has no build for this computer. Install it yourself from opencode.ai.');
    return `${os}-${arch}`;
  }

  private async downloadOpencode() {
    const fx = this.o.fx || fetch;
    const pkg = `@opencode/cli-${this.ocPlatform()}`;
    const tmp = path.join(this.ocRoot, `.download-${process.pid}`);
    try {
      let meta: Response;
      try {
        meta = await fx(`https://registry.npmjs.org/${pkg.replace('/', '%2F')}/${OPENCODE_VERSION}`);
      } catch {
        throw new Error('Couldn’t reach npm. Check your internet connection.');
      }
      if (!meta.ok) throw new Error(`npm answered ${meta.status}. Try again later.`);
      const info = (await meta.json()) as any;
      const dist = info?.dist;
      const [algo, want] = String(dist?.integrity || '').split('-');
      if (info?.version !== OPENCODE_VERSION || algo !== 'sha512' || !want || !/^https:\/\/registry\.npmjs\.org\//.test(dist?.tarball || '')) throw new Error('npm sent no checksum for OpenCode, so nothing was downloaded');
      fs.rmSync(tmp, RM_TREE);
      fs.mkdirSync(tmp, { recursive: true });
      const tgz = path.join(tmp, 'opencode.tgz');
      if ((await this.download('opencode', dist.tarball, tgz)).base64 !== want) throw new Error('The download didn’t match npm’s checksum, so it was thrown away.');
      await new Promise<void>((resolve, reject) => execFile(tarProgram(), ['-xzf', tgz, '-C', tmp], { windowsHide: true }, (e) => (e ? reject(new Error('Couldn’t unpack the download.')) : resolve())));
      fs.rmSync(tgz);
      const file = this.os === 'win32' ? 'opencode.exe' : 'opencode';
      const bin = path.join(tmp, 'package', 'bin', file);
      if (!fs.existsSync(bin)) throw new Error('OpenCode wasn’t in the download. It may have changed how it’s packaged; install it yourself instead.');
      fs.chmodSync(bin, 0o755);
      const dest = path.join(this.ocRoot, OPENCODE_VERSION);
      fs.rmSync(dest, RM_TREE);
      fs.mkdirSync(dest, { recursive: true });
      renameOver(bin, path.join(dest, file));
      // Older copies the app no longer runs.
      for (const d of fs.readdirSync(this.ocRoot)) if (d !== OPENCODE_VERSION && !d.startsWith('.') && d !== 'home') fs.rmSync(path.join(this.ocRoot, d), RM_TREE);
    } finally {
      fs.rmSync(tmp, RM_TREE);
    }
  }

  private async downloadGemini() {
    const major = Number((this.o.nodeVersion || process.versions.node).split('.')[0]);
    if (major < 20) throw new Error(`Gemini CLI needs Node.js 20 or newer, and the app runs on ${this.o.nodeVersion || process.versions.node}. Update the app, or install Gemini CLI yourself.`);
    const fx = this.o.fx || fetch;
    const tmp = path.join(this.root, `.download-${process.pid}`);
    try {
      let meta: Response;
      try {
        meta = await fx('https://registry.npmjs.org/@google/gemini-cli/latest');
      } catch {
        throw new Error('Couldn’t reach npm. Check your internet connection.');
      }
      if (!meta.ok) throw new Error(`npm answered ${meta.status}. Try again later.`);
      const info = (await meta.json()) as any;
      const version = String(info?.version || '');
      const dist = info?.dist;
      const [algo, want] = String(dist?.integrity || '').split('-');
      if (!/^\d+\.\d+\.\d+/.test(version) || algo !== 'sha512' || !want || !/^https:\/\/registry\.npmjs\.org\//.test(dist?.tarball || '')) throw new Error('npm sent no checksum for Gemini CLI, so nothing was downloaded');
      fs.rmSync(tmp, RM_TREE);
      fs.mkdirSync(tmp, { recursive: true });
      const tgz = path.join(tmp, 'gemini.tgz');
      if ((await this.download('gemini', dist.tarball, tgz)).base64 !== want) throw new Error('The download didn’t match npm’s checksum, so it was thrown away.');
      await new Promise<void>((resolve, reject) => execFile(tarProgram(), ['-xzf', tgz, '-C', tmp], (e) => (e ? reject(new Error('Couldn’t unpack the download.')) : resolve())));
      fs.rmSync(tgz);
      if (!fs.existsSync(path.join(tmp, 'package', 'bundle', 'gemini.js'))) throw new Error('Gemini CLI wasn’t in the download. Google may have changed how it’s packaged; install it yourself instead.');
      const dest = path.join(this.root, version);
      fs.rmSync(dest, RM_TREE);
      renameOver(tmp, dest);
      // Older copies the app no longer runs.
      for (const d of fs.readdirSync(this.root)) if (d !== version && !d.startsWith('.') && d !== 'gemini') fs.rmSync(path.join(this.root, d), RM_TREE);
      if (!this.ownGemini()) throw new Error('Couldn’t set up Gemini CLI in the app’s folder.');
    } finally {
      fs.rmSync(tmp, RM_TREE);
    }
  }
}

function byVersion(a: string, b: string): number {
  const pa = a.split(/[.-]/).map(Number);
  const pb = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}
