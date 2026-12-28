import { isDev } from './channel.js';
import { execFile, spawn } from 'node:child_process';
import { renameOver } from './platform.js';
import fs from 'node:fs';
import path from 'node:path';

export type SecretName =
  | 'claude'
  | 'github'
  | 'github-refresh'
  | 'github-expires'
  | 'bitbucket'
  | 'bitbucket-user'
  | 'openai'
  | 'xai'
  | 'gemini'
  | 'openrouter'
  | 'opencode'
  | `api:${string}`
  | 'relay-token'
  | 'relay-key'
  | `remote-relay-token-${string}`
  | `remote-relay-key-${string}`
  | `mcp:${string}`;

/**
 * macOS: the login Keychain, through the `security` tool. Values go over stdin, never argv,
 * so they do not show up in a process list.
 * Elsewhere (only for development): a file only this user can read.
 */
export interface Secrets {
  get(name: SecretName): Promise<string | undefined>;
  set(name: SecretName, value: string): Promise<void>;
  remove(name: SecretName): Promise<void>;
}

const SERVICE = 'Surfers';
/** Surfers Dev's own (channel.ts), so it never reads or changes the sign-ins of the app you use. */
const DEV_SERVICE = 'Surfers Dev';
/**
 * The service of the Agent Orchestrator days. A secret not found under SERVICE is looked for here, moved to SERVICE
 * and deleted here, the first time it's read; removing one removes it here too, so it can't come back.
 */
const OLD_SERVICE = 'Agent Orchestrator';
/** The system tool by its full path: no shell, no PATH lookup, nothing from the user's shell setup. */
const SECURITY = '/usr/bin/security';
/**
 * `security -i` reads each command into a 4096-byte buffer and runs whatever is past it as a new command
 * (a long Datadog sign-in failed with `unknown command "_tracking_write"`, the tail of its scope list).
 * Longer values are split over several entries, each line kept well under the limit.
 */
const LINE_MAX = 3000;
const PART_MAX = 2000;
/** The main entry of a split value holds this and the number of parts; the parts are `<name>#1`, `<name>#2`, … */
const SPLIT = 'surfers-split:';
/** The same marker as older builds wrote it. */
const OLD_SPLIT = 'ao-split:';

/** The number of parts when the value is a split entry's marker. */
function splitCount(head: string | undefined): number | null {
  const tail = head?.startsWith(SPLIT) ? head.slice(SPLIT.length) : head?.startsWith(OLD_SPLIT) ? head.slice(OLD_SPLIT.length) : null;
  return tail !== null && /^\d+$/.test(tail) ? Number(tail) : null;
}

const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

function securityCli(stdin: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(SECURITY, ['-i'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', () => reject(new Error("Couldn't reach the macOS Keychain")));
    // security echoes the failing command, secret included, so its output never goes into the error.
    p.on('close', (code) => (code === 0 && !err.trim() ? resolve() : reject(new Error(keychainProblem(err)))));
    p.stdin.end(stdin);
  });
}

/** A plain reason for a failed write, without any of security's own output (which holds the secret). */
export function keychainProblem(stderr: string): string {
  if (/interaction is not allowed|-25308/i.test(stderr)) return `The macOS Keychain is locked. Unlock your Mac and try again.`;
  return "The macOS Keychain didn't save it. Try again, or open Keychain Access to check your login keychain.";
}

function quote(s: string): string {
  if (/[\n\r]/.test(s)) throw new Error('Secrets cannot contain line breaks');
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

/** Splits a value into parts whose quoted form stays under PART_MAX bytes, never inside a character. */
export function splitValue(value: string, max = PART_MAX): string[] {
  const parts: string[] = [];
  let cur = '';
  let size = 0;
  for (const ch of value) {
    const n = bytes(quote(ch)) - 2;
    if (size + n > max && cur) {
      parts.push(cur);
      cur = '';
      size = 0;
    }
    cur += ch;
    size += n;
  }
  if (cur || !parts.length) parts.push(cur);
  return parts;
}

/** How long a Keychain read is kept in memory (KeychainSecrets.get). */
const SECRET_CACHE_MS = 60_000;

export class KeychainSecrets implements Secrets {
  /** keychain: a keychain file to use instead of the login keychain (tests). dev: Surfers Dev's entries, which never had an older name. */
  constructor(
    private keychain?: string,
    private dev = false,
  ) {}

  private get service() {
    return this.dev ? DEV_SERVICE : SERVICE;
  }

  private tail() {
    return this.keychain ? ' ' + quote(this.keychain) : '';
  }
  private args(...a: string[]) {
    return this.keychain ? [...a, this.keychain] : a;
  }
  private addLine(account: string, value: string) {
    return 'add-generic-password -U -s ' + quote(this.service) + ' -a ' + quote(account) + ' -w ' + quote(value) + this.tail() + '\n';
  }
  private read(account: string, service = this.service): Promise<string | undefined> {
    return new Promise((resolve) => {
      execFile(SECURITY, this.args('find-generic-password', '-s', service, '-a', account, '-w'), (err, out) => resolve(err ? undefined : out.replace(/\n$/, '')));
    });
  }
  private delete(account: string, service = this.service): Promise<boolean> {
    return new Promise((resolve) => execFile(SECURITY, this.args('delete-generic-password', '-s', service, '-a', account), (e) => resolve(!e)));
  }
  /** Removes parts from `from` on, stopping at the first that isn't there. */
  private async dropParts(name: string, from: number, service = this.service) {
    for (let i = from; await this.delete(`${name}#${i}`, service); i++);
  }
  /** Names already looked for under the old service in this run and not there. */
  private notOld = new Set<string>();

  private async getFrom(name: string, service: string): Promise<string | undefined> {
    const head = await this.read(name, service);
    const n = splitCount(head);
    if (n === null) return head;
    const parts: string[] = [];
    for (let i = 1; i <= n; i++) {
      const p = await this.read(`${name}#${i}`, service);
      if (p === undefined) return undefined;
      parts.push(p);
    }
    return parts.join('');
  }

  /**
   * What get answered lately, kept in memory: each Keychain read is a `security` process (10 to 20 ms), and a turn
   * asks for several keys. set and remove forget the name; a change made outside the app shows within a minute.
   * Each one is let go of when its minute is up (a timer), so a secret doesn't sit in memory for the whole run.
   */
  private cache = new Map<string, { value: Promise<string | undefined>; timer: NodeJS.Timeout }>();
  /** How long a read is kept (tests shorten it). */
  cacheMs = SECRET_CACHE_MS;

  get(name: SecretName): Promise<string | undefined> {
    const hit = this.cache.get(name);
    if (hit) return hit.value;
    const value = this.getUncached(name);
    const entry = { value, timer: setTimeout(() => this.forget(name, entry), this.cacheMs) };
    entry.timer.unref?.();
    this.cache.set(name, entry);
    value.catch(() => this.forget(name, entry));
    return value;
  }

  private forget(name: string, entry?: { timer: NodeJS.Timeout }) {
    const cur = this.cache.get(name);
    if (!cur || (entry && cur !== entry)) return;
    clearTimeout(cur.timer);
    this.cache.delete(name);
  }

  private async getUncached(name: SecretName): Promise<string | undefined> {
    const now = await this.getFrom(name, this.service);
    if (now !== undefined || this.dev || this.notOld.has(name)) return now;
    const old = await this.getFrom(name, OLD_SERVICE);
    if (old === undefined) {
      this.notOld.add(name);
      return undefined;
    }
    // Moved over: written under the new name first, so a failed write leaves the old one in place for next time.
    await this.set(name, old);
    await this.removeFrom(name, OLD_SERVICE);
    return old;
  }

  private async removeFrom(name: string, service: string) {
    await this.delete(name, service);
    await this.dropParts(name, 1, service);
  }

  async set(name: SecretName, value: string): Promise<void> {
    this.forget(name);
    try {
      await this.write(name, value);
    } finally {
      this.forget(name);
    }
  }

  private async write(name: SecretName, value: string): Promise<void> {
    quote(value);
    const one = this.addLine(name, value);
    if (bytes(one) <= LINE_MAX && splitCount(value) === null) {
      await securityCli(one);
      await this.dropParts(name, 1);
      return;
    }
    const parts = splitValue(value);
    // Parts first, then the entry that points at them, so a reader never finds a pointer to missing parts.
    await securityCli(parts.map((p, i) => this.addLine(`${name}#${i + 1}`, p)).join('') + this.addLine(name, SPLIT + parts.length));
    await this.dropParts(name, parts.length + 1);
  }

  async remove(name: SecretName): Promise<void> {
    this.forget(name);
    try {
      await this.removeFrom(name, this.service);
      if (!this.dev && !this.notOld.has(name)) await this.removeFrom(name, OLD_SERVICE);
      this.notOld.add(name);
    } finally {
      this.forget(name);
    }
  }
}

export class FileSecrets implements Secrets {
  private file: string;
  constructor(dir: string) {
    this.file = path.join(dir, 'secrets.json');
  }
  private read(): Record<string, string> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return {};
    }
  }
  private write(d: Record<string, string>) {
    fs.writeFileSync(this.file, JSON.stringify(d), { mode: 0o600 });
    fs.chmodSync(this.file, 0o600);
  }
  async get(name: SecretName) {
    return this.read()[name];
  }
  async set(name: SecretName, value: string) {
    this.write({ ...this.read(), [name]: value });
  }
  async remove(name: SecretName) {
    const d = this.read();
    delete d[name];
    this.write(d);
  }
}

/**
 * Windows: each value is sealed with Windows' own data protection (DPAPI) for your Windows account, and the sealed
 * values are kept in secrets.win.json in the data folder. Only your account on this PC can open them: another
 * user, or the file copied to another computer, gets nothing. It is what Windows' Credential Manager uses
 * underneath, without its 2.5 KB limit per entry.
 *
 * Sealing and opening go through PowerShell (it ships with Windows), with values on stdin and stdout, never on a
 * command line. Opened values are kept in memory while the app runs, so each is opened once.
 */
export class WindowsSecrets implements Secrets {
  private file: string;
  private open = new Map<string, string>();

  constructor(dir: string) {
    this.file = path.join(dir, 'secrets.win.json');
  }

  private read(): Record<string, string> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return {};
    }
  }

  private write(d: Record<string, string>) {
    // Written whole to a new file, then swapped in, so a crash mid-write never loses the others.
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(d));
    renameOver(tmp, this.file);
  }

  async get(name: SecretName) {
    const had = this.open.get(name);
    if (had !== undefined) return had;
    const sealed = this.read()[name];
    if (!sealed) return undefined;
    let value: string;
    try {
      value = await dpapi('open', sealed);
    } catch {
      // Sealed by another Windows account or on another PC (a copied data folder): as good as not there.
      return undefined;
    }
    this.open.set(name, value);
    return value;
  }

  async set(name: SecretName, value: string) {
    const sealed = await dpapi('seal', value);
    this.write({ ...this.read(), [name]: sealed });
    this.open.set(name, value);
  }

  async remove(name: SecretName) {
    this.open.delete(name);
    const d = this.read();
    if (!(name in d)) return;
    delete d[name];
    this.write(d);
  }
}

/** Values cross as base64 of UTF-8 both ways, so no character depends on the console's code page. */
const DPAPI_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Security',
  '$op = [Console]::In.ReadLine()',
  '$data = [Convert]::FromBase64String([Console]::In.ReadLine())',
  "$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser",
  "if ($op -eq 'seal') { $out = [Security.Cryptography.ProtectedData]::Protect($data, $null, $scope) } else { $out = [Security.Cryptography.ProtectedData]::Unprotect($data, $null, $scope) }",
  '[Console]::Out.Write([Convert]::ToBase64String($out))',
].join('; ');

function dpapi(op: 'seal' | 'open', value: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', DPAPI_SCRIPT], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('error', () => reject(new Error("Couldn't reach Windows' data protection")));
    p.on('close', (code) => {
      if (code !== 0 || !out.trim()) return reject(new Error(op === 'seal' ? "Windows didn't seal it. Try again." : "Windows couldn't open it."));
      // Sealed values stay base64 in the file; opened ones go back to text.
      resolve(op === 'seal' ? out.trim() : Buffer.from(out.trim(), 'base64').toString('utf8'));
    });
    // Sealing takes the text; opening takes what sealing gave.
    p.stdin.end(`${op}\n${op === 'seal' ? Buffer.from(value, 'utf8').toString('base64') : value}\n`);
  });
}

/** The Keychain on a Mac, Windows' data protection on Windows, and a plain file elsewhere (or in tests). */
export function makeSecrets(dataDir: string): Secrets {
  // Never touch the developer's login Keychain from Vitest runs (tests that want KeychainSecrets use a temp keychain).
  if (process.env.SURFERS_FILE_SECRETS || process.env.VITEST) return new FileSecrets(dataDir);
  if (process.platform === 'darwin') return new KeychainSecrets(undefined, isDev());
  if (process.platform === 'win32') return new WindowsSecrets(dataDir);
  return new FileSecrets(dataDir);
}
