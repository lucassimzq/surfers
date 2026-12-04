/**
 * Claude Code for the Agent SDK (Claude on an API key). The Mac app doesn't ship it, to keep the download small.
 * Which one runs, first found wins:
 * 1. the Claude Code you installed (any version, so you keep one copy and its updates),
 * 2. the app's own copy, downloaded the first time Claude is connected with a key,
 * 3. the one npm put next to the SDK (only when running from source).
 * The app's copy is the exact version the SDK was built with, from Anthropic's npm package, checked against npm's checksum.
 */
import { execFile } from 'node:child_process';
import { RM_TREE, tarProgram, renameOver, clearTemp } from './platform.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { findClaude } from './cli-engine.js';

const require = createRequire(import.meta.url);

export interface ClaudeDownloadState {
  state: 'downloading' | 'failed';
  progress: number;
  /** Bytes so far and in all, when npm said how big it is. */
  got: number;
  total: number;
  /** When it started (ms). */
  since?: number;
  error?: string;
}

/** The SDK's version: the app's copy of Claude Code must match it. */
export function sdkVersion(): string {
  try {
    const main = require.resolve('@anthropic-ai/claude-agent-sdk');
    return JSON.parse(fs.readFileSync(path.join(path.dirname(main), 'package.json'), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}

/** The program's file name inside the package. */
const CLAUDE_FILE = process.platform === 'win32' ? 'claude.exe' : 'claude';

function platformPackage(): string {
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : '';
  if (!['darwin', 'linux', 'win32'].includes(process.platform) || !arch) throw new Error(`Claude Code has no build for ${process.platform} ${process.arch}`);
  return `@anthropic-ai/claude-agent-sdk-${process.platform}-${arch}`;
}

function isExecutable(p: string) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    const st = fs.statSync(p);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

export class ClaudeForSdk {
  private root: string;
  state: ClaudeDownloadState | null = null;
  private found: { at: number; path?: string } | null = null;
  onChange?: () => void;

  constructor(
    dataDir: string,
    private fx: typeof fetch = fetch,
    private find: () => Promise<string | undefined> = findClaude,
  ) {
    this.root = path.join(dataDir, 'claude-code');
  }

  /** The app's own copy, once downloaded. */
  ownPath(): string | undefined {
    const p = path.join(this.root, sdkVersion(), 'package', CLAUDE_FILE);
    return isExecutable(p) ? p : undefined;
  }

  /** The one npm installed next to the SDK. The Mac app leaves it out; a source checkout has it. */
  private besideSdk(): string | undefined {
    try {
      const p = path.join(path.dirname(require.resolve(platformPackage() + '/package.json')), CLAUDE_FILE);
      return isExecutable(p) ? p : undefined;
    } catch {
      return undefined;
    }
  }

  /** Your installed Claude Code. Looked up at most every 10 s, since that can ask your login shell. */
  async installed(): Promise<string | undefined> {
    if (this.found && Date.now() - this.found.at < 10_000) return this.found.path;
    const p = await this.find();
    this.found = { at: Date.now(), path: p };
    return p;
  }

  /** Forget the cached path, e.g. after a Claude Code update or reinstall. */
  forget() {
    this.found = null;
  }

  /** The Claude Code to run, and where it came from. */
  async resolve(): Promise<{ path: string; from: 'mac' | 'app' | 'sdk' } | undefined> {
    const mac = await this.installed();
    if (mac) return { path: mac, from: 'mac' };
    const own = this.ownPath();
    if (own) return { path: own, from: 'app' };
    const sdk = this.besideSdk();
    if (sdk) return { path: sdk, from: 'sdk' };
    return undefined;
  }

  async path(): Promise<string | undefined> {
    return (await this.resolve())?.path;
  }

  /** Downloads the app's own copy. Returns at once when one is already downloading. */
  async download(): Promise<void> {
    if (this.state?.state === 'downloading') return;
    const st: ClaudeDownloadState = (this.state = { state: 'downloading', progress: 0, got: 0, total: 0, since: Date.now() });
    const version = sdkVersion();
    const tmp = path.join(this.root, `.download-${process.pid}`);
    try {
      const meta = await this.fx(`https://registry.npmjs.org/${platformPackage()}/${version}`);
      if (!meta.ok) throw new Error(`npm answered ${meta.status}`);
      const dist = ((await meta.json()) as any)?.dist;
      const [algo, want] = String(dist?.integrity || '').split('-');
      if (algo !== 'sha512' || !want || !/^https:\/\/registry\.npmjs\.org\//.test(dist?.tarball || '')) throw new Error('npm sent no checksum for Claude Code');
      const res = await this.fx(dist.tarball);
      if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
      st.total = Number(res.headers.get('content-length')) || 0;
      fs.rmSync(tmp, RM_TREE);
      fs.mkdirSync(tmp, { recursive: true });
      const tgz = path.join(tmp, 'claude.tgz');
      const out = fs.createWriteStream(tgz);
      const hash = crypto.createHash('sha512');
      for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        st.got += chunk.length;
        if (st.total) st.progress = Math.min(99, Math.floor((st.got / st.total) * 100));
        if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', r));
      }
      await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
      if (hash.digest('base64') !== want) throw new Error('The download did not match npm’s checksum, so it was thrown away');
      await new Promise<void>((resolve, reject) => execFile(tarProgram(), ['-xzf', tgz, '-C', tmp], (e) => (e ? reject(e) : resolve())));
      fs.rmSync(tgz);
      const bin = path.join(tmp, 'package', CLAUDE_FILE);
      if (!fs.existsSync(bin)) throw new Error('Claude Code was not in the download');
      fs.chmodSync(bin, 0o755);
      const dest = path.join(this.root, version);
      fs.rmSync(dest, RM_TREE);
      renameOver(tmp, dest);
      // Older versions the app no longer uses.
      // An older one may still be running a turn (Windows won't remove it then): cleared later, never failing this install.
      for (const d of fs.readdirSync(this.root)) if (d !== version && !d.startsWith('.')) clearTemp(path.join(this.root, d));
      this.state = null;
    } catch (e) {
      fs.rmSync(tmp, RM_TREE);
      this.state = { ...st, state: 'failed', error: (e as Error).message };
    } finally {
      this.onChange?.();
    }
  }
}

/** "59 of 140 MB". */
export function sizeLine(got: number, total: number): string {
  const mb = (n: number) => Math.round(n / 1048576);
  return total ? `${mb(got)} of ${mb(total)} MB` : `${mb(got)} MB`;
}
