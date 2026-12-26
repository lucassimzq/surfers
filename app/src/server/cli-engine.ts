/**
 * Runs turns through the Claude Code you installed and signed in to yourself, so usage counts
 * against your own Pro or Max plan instead of an API key.
 *
 * Anthropic's terms allow "an end user ... signing in to the unmodified Claude Code binary with
 * their own Claude subscription", but not apps that offer Claude sign-in or hold its tokens
 * (code.claude.com/docs/en/legal-and-compliance). So this engine:
 * - starts your own `claude`, unchanged, with documented command-line flags only,
 * - never asks for, reads, copies or stores your Claude sign-in: Claude Code keeps it,
 * - removes any API key from the environment, so your plan is what pays.
 *
 * The app's own tools and the permission prompts reach Claude Code through a local MCP endpoint
 * (turn-tools.ts), because they can't run in-process as they do with the Agent SDK.
 */
import { execFile, spawn, type ChildProcess, type ExecFileException, type SpawnOptions as NodeSpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';
import type { ClaudeCodeUpdateView, ClaudeCodeView, ClaudeInstall } from '../shared/types.js';
import { compareVersions } from '../shared/types.js';
import { claudeAccount } from '../shared/ai-account.js';
import { NO_ATTRIBUTION } from '../shared/pr-text.js';
import type { Engine, TurnRequest, TurnResult } from './engine.js';
import { forwardMessage, freshFrom, lostSession, rulesFirst } from './engine.js';
import { claudeFolder, type ClaudeFolder } from './claude-folder.js';
import { APPROVE_TOOL, NO_TURN, type TurnToolHandle, type TurnTools, type TurnToolServer } from './turn-tools.js';
import { ClaudeLive, userMessage } from './claude-live.js';
import type { AgentProcesses } from './agent-processes.js';
import { TOOLS_SERVER } from './tools-server.js';
import { TurnTiming } from './turn-timing.js';
import { isSignInError, signInLine } from './sign-in-errors.js';
import { installDirs, isWin, killTree, pathDirs, programFile, realPath, spawnProgram, startLine, MAC, clearTemp, gitBash } from './platform.js';

const LEAD_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch'];
/** Environment that would make Claude Code bill an API key or another endpoint instead of your plan. */
const DROP_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_AGENT_SDK_CLIENT_APP'];
const SIGN_IN_HINT = signInLine('Claude');

export function claudeEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const k of DROP_ENV) delete env[k];
  // Permission prompts and questions wait for you, so tool calls to the app must not time out.
  env.MCP_TOOL_TIMEOUT = String(24 * 60 * 60 * 1000);
  // Claude Code also drops a tool call it hears nothing from for 300 seconds, whatever the limit above says: a
  // question you answered six minutes later went nowhere. Off; the app's own server sends progress too (turn-tools.ts).
  env.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT = '0';
  // Windows: Claude Code runs its commands in Git Bash and only looks in the usual places. Tell it where the app found it.
  const bash = isWin && !env.CLAUDE_CODE_GIT_BASH_PATH ? gitBash() : undefined;
  if (bash) env.CLAUDE_CODE_GIT_BASH_PATH = bash;
  return env;
}

/** Places the Claude Code installers put `claude`. Apps opened from Finder don't get your shell's PATH. */
function candidates(): string[] {
  const home = os.homedir();
  const fromPath = pathDirs().map((d) => path.join(d, 'claude'));
  const own = process.env.SURFERS_CLAUDE_PATH ? [process.env.SURFERS_CLAUDE_PATH] : [];
  // Windows: claude.exe from Claude's own installer, or claude.cmd from npm. The file named just `claude` that npm
  // also leaves there is a shell script Windows can't start, so only real program files count.
  if (isWin) {
    const places = [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), ...installDirs()].map((d) => path.join(d, 'claude'));
    return [...own, ...places, ...fromPath].map((c) => programFile(c)).filter((c): c is string => !!c);
  }
  return [...own, path.join(home, '.local', 'bin', 'claude'), path.join(home, '.claude', 'local', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude', ...fromPath];
}

function isExecutable(p: string) {
  // Windows: a path with a program's ending that programFile accepts (it knows Microsoft Store aliases, which can't be stat'ed).
  if (isWin) return programFile(p) === p;
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** True when a spawn/execFile error is ENOEXEC (the file can't be executed directly by the OS). */
export function isEnoexec(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown };
  return e.code === 'ENOEXEC' || /\bENOEXEC\b/.test(String(e.message || ''));
}

/** Transient spawn errors that can happen while an installer/updater is replacing the binary. */
export function isRetryableSpawn(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return isEnoexec(err) || code === 'ETXTBSY' || code === 'ENOENT' || code === 'EBUSY';
}

const BINARY_MAGICS = [
  [0xfe, 0xed, 0xfa, 0xce], // Mach-O 32 BE
  [0xfe, 0xed, 0xfa, 0xcf], // Mach-O 64 BE
  [0xce, 0xfa, 0xed, 0xfe], // Mach-O 32 LE
  [0xcf, 0xfa, 0xed, 0xfe], // Mach-O 64 LE
  [0xca, 0xfe, 0xba, 0xbe], // Mach-O universal / fat
  [0xbe, 0xba, 0xfe, 0xca], // Mach-O universal / fat swapped
  [0x7f, 0x45, 0x4c, 0x46], // ELF
];

/** A Windows program (.exe) starts with "MZ". */
const isWinExe = (head: Buffer) => head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a;

function readHead(file: string, len = 512): Buffer | null {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(len);
      const n = fs.readSync(fd, buf, 0, len, 0);
      return buf.subarray(0, n);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

function hasBinaryMagic(head: Buffer): boolean {
  if (head.length < 4) return false;
  return isWinExe(head) || BINARY_MAGICS.some((m) => head[0] === m[0] && head[1] === m[1] && head[2] === m[2] && head[3] === m[3]);
}

function isPlainTextScript(head: Buffer): boolean {
  if (head.length === 0) return false;
  for (let i = 0; i < head.length; i++) {
    const b = head[i];
    // NUL or non-whitespace control characters indicate a binary/corrupt file, not a shell script.
    if (b === 0 || (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d)) return false;
  }
  const text = head.toString('utf8').trimStart().toLowerCase();
  if (!text || text.startsWith('<!doctype') || text.startsWith('<html') || text.startsWith('<?xml')) return false;
  return true;
}

/**
 * True when `file` looks like a plain-text shell script/shim that is missing a `#!` shebang.
 * POSIX `execvp` falls back to `/bin/sh` for these, while Node's `posix_spawn` throws `ENOEXEC`.
 */
export function isShellScriptWithoutShebang(file: string): boolean {
  const head = readHead(file);
  if (!head || head.length === 0) return false;
  if (head.length >= 2 && head[0] === 0x23 && head[1] === 0x21) return false; // already has #!
  if (hasBinaryMagic(head)) return false;
  return isPlainTextScript(head);
}

/** Quick check that an executable file isn't empty, truncated garbage, or an HTML error page. */
function looksRunnable(file: string): boolean {
  const head = readHead(file);
  if (!head || head.length === 0) return false;
  if (head.length >= 2 && head[0] === 0x23 && head[1] === 0x21) return true; // #! script
  if (hasBinaryMagic(head)) return true;
  return isPlainTextScript(head);
}

/** Plain-language explanation when `claude` can't be started (never raw "spawn ENOEXEC"). */
export function friendlySpawnError(err: unknown, program = 'Claude Code'): string {
  const e = err as { code?: string; message?: string } | undefined;
  if (isEnoexec(err)) return `${program} couldn't start · its program file looks incomplete or damaged from an update. Try again or reinstall it.`;
  if (e?.code === 'ENOENT') return `${program} wasn't found where it used to be. Try again or reinstall it.`;
  if (e?.code === 'EACCES') return `${program} doesn't have permission to run. Reinstall it or check its file permissions.`;
  return e?.message || `${program} couldn't start.`;
}

/**
 * Spawns a binary, falling back to `/bin/sh` when a shell script lacks a `#!` shebang.
 * On Windows, npm's .cmd wrappers go through cmd.exe and Node scripts through Node (platform.ts).
 */
export function spawnBin(bin: string, args: string[], opts: NodeSpawnOptions): ChildProcess {
  try {
    return spawnProgram(bin, args, opts);
  } catch (e) {
    if (isEnoexec(e) && isShellScriptWithoutShebang(bin)) {
      return spawn('/bin/sh', [bin, ...args], opts);
    }
    throw e;
  }
}

interface RunResult {
  out: string;
  err: string;
  code: number;
  spawnError?: NodeJS.ErrnoException;
}

function runOnce(file: string, args: string[], timeout = 15000): Promise<RunResult> {
  return new Promise((resolve) => {
    const finish = (e: ExecFileException | NodeJS.ErrnoException | null, out?: string | Buffer, err?: string | Buffer) => {
      if (e && isEnoexec(e) && isShellScriptWithoutShebang(file)) {
        try {
          execFile('/bin/sh', [file, ...args], { env: claudeEnv(), timeout, maxBuffer: 1024 * 1024 }, (e2, out2, err2) => {
            const se2 = e2 && typeof (e2 as any).code === 'string' ? (e2 as NodeJS.ErrnoException) : undefined;
            resolve({ out: String(out2 || ''), err: String(err2 || (se2 ? se2.message : '')), code: e2 ? (typeof (e2 as any).code === 'number' ? (e2 as any).code : 1) : 0, ...(se2 ? { spawnError: se2 } : {}) });
          });
          return;
        } catch (e2) {
          resolve({ out: '', err: (e2 as Error).message, code: 1, spawnError: e2 as NodeJS.ErrnoException });
          return;
        }
      }
      const se = e && typeof (e as any).code === 'string' ? (e as NodeJS.ErrnoException) : undefined;
      resolve({ out: String(out || ''), err: String(err || (se ? se.message : '')), code: e ? (typeof (e as any).code === 'number' ? (e as any).code : 1) : 0, ...(se ? { spawnError: se } : {}) });
    };
    try {
      // On Node 22 macOS (posix_spawn), ENOEXEC throws synchronously instead of calling the callback.
      const s = startLine(file, args);
      execFile(s.file, s.args, { env: claudeEnv(), timeout, maxBuffer: 1024 * 1024, windowsHide: true, windowsVerbatimArguments: s.verbatim }, finish);
    } catch (e) {
      finish(e as NodeJS.ErrnoException);
    }
  });
}

function run(file: string, args: string[], timeout = 15000): Promise<RunResult> {
  return runOnce(file, args, timeout);
}

/** Runs `claude` with short retries and fresh path lookup when a transient spawn error (e.g. mid-update ENOEXEC) hits. */
async function runWithRetry(
  find: () => Promise<string | undefined>,
  args: string[],
  opts: { bin?: string; timeout?: number; retries?: number; retryDelayMs?: number } = {},
): Promise<RunResult & { bin?: string }> {
  const retries = opts.retries ?? 2;
  const delay = opts.retryDelayMs ?? 250;
  let bin = opts.bin || (await find());
  if (!bin) return { out: '', err: '', code: 1 };
  let res = await runOnce(bin, args, opts.timeout);
  for (let i = 0; i < retries && res.spawnError && isRetryableSpawn(res.spawnError); i++) {
    if (delay > 0) await new Promise((r) => setTimeout(r, delay * (i + 1)));
    const fresh = await find();
    if (fresh) bin = fresh;
    res = await runOnce(bin, args, opts.timeout);
  }
  return { ...res, bin };
}

const CLAUDE_PATH_TTL = 5 * 60_000;
let claudeCache: { env: string; at: number; path: string | undefined } | null = null;
let claudeInFlight: Promise<string | undefined> | null = null;

/** Clears the cached `claude` path (called after updates or spawn failures). */
export function forgetClaude(): void {
  claudeCache = null;
}

async function findClaudeUncached(): Promise<string | undefined> {
  let fallback: string | undefined;
  for (const c of candidates()) {
    if (!isExecutable(c)) continue;
    if (looksRunnable(c)) return c;
    fallback ||= c;
  }
  // Windows has no login shell with a PATH of its own: the places above are all there is.
  if (isWin) return fallback;
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  const r = await run(shell, ['-lc', 'command -v claude'], 8000);
  const p = r.out.trim().split(/\r?\n/).pop() || '';
  if (p && path.isAbsolute(p) && isExecutable(p)) {
    if (looksRunnable(p)) return p;
    fallback ||= p;
  }
  return fallback;
}

/** Finds your `claude`: the usual install places first, then your login shell's PATH. Cached for 5m; prefers runnable files over broken ones. */
export async function findClaude(): Promise<string | undefined> {
  const env = process.env.SURFERS_CLAUDE_PATH || '';
  if (claudeCache && claudeCache.env === env && Date.now() - claudeCache.at < CLAUDE_PATH_TTL) {
    if (!claudeCache.path || isExecutable(claudeCache.path)) return claudeCache.path;
    claudeCache = null;
  }
  if (!claudeInFlight) {
    claudeInFlight = findClaudeUncached()
      .then((found) => {
        // Don't cache misses for 5m: the user may install Claude Code moments later.
        if (found) claudeCache = { env, at: Date.now(), path: found };
        return found;
      })
      .finally(() => {
        claudeInFlight = null;
      });
  }
  return claudeInFlight;
}

/**
 * What Settings shows: is Claude Code installed, which version, and is it signed in.
 * Uses `claude auth status`, which reports whether you're signed in without printing any token.
 */
export async function claudeCodeStatus(find = findClaude, opts: { retryDelayMs?: number } = {}): Promise<ClaudeCodeView> {
  const bin = await find();
  if (!bin) return { signedIn: false };
  const [v, s] = await Promise.all([
    runWithRetry(find, ['--version'], { bin, retryDelayMs: opts.retryDelayMs }),
    runWithRetry(find, ['auth', 'status', '--json'], { bin, retryDelayMs: opts.retryDelayMs }),
  ]);
  const usedBin = s.bin || v.bin || bin;
  const spawnErr = v.spawnError || s.spawnError;
  if (spawnErr) {
    return { path: usedBin, signedIn: false, broken: true, error: friendlySpawnError(spawnErr) };
  }
  const version = v.out.trim().split(/\s+/)[0] || undefined;
  try {
    const st = JSON.parse(s.out);
    const account = claudeAccount(st);
    return { path: usedBin, version, signedIn: st.loggedIn === true, ...(account ? { account } : {}) };
  } catch {
    return { path: usedBin, version, signedIn: false, error: "Couldn't read Claude Code's sign-in status. Update Claude Code, then check again." };
  }
}

export { compareVersions };

/** Signs Claude Code out with its own `claude auth logout`: in the terminal too, since it's the same sign-in. */
export async function claudeSignOut(bin: string): Promise<void> {
  const r = await runOnce(bin, ['auth', 'logout'], 30_000);
  if (r.code !== 0) throw new Error(`Claude Code couldn’t sign out. ${(r.err || r.out).trim().split(/\r?\n/).pop()?.slice(0, 200) || 'Try again.'}`);
}

/** `claude --version`'s number, like 2.1.327. */
export async function claudeVersion(bin: string): Promise<string | undefined> {
  return (await run(bin, ['--version'])).out.trim().split(/\s+/)[0] || undefined;
}

/**
 * Sends one control request to your Claude Code in stream-json mode and returns its answer. No prompt is sent, so
 * no model runs and nothing is used up. The protocol is the Agent SDK's (its `initialize` reply is the documented
 * SDKControlInitializeResponse). An empty folder and project settings only, so your own hooks and plugins don't start.
 */
export async function claudeControl(
  bin: string,
  dir: string,
  request: Record<string, unknown>,
  opts: { timeout?: number; failed?: string; silent?: string } = {},
): Promise<any> {
  fs.mkdirSync(dir, { recursive: true });
  let child: ChildProcess;
  try {
    child = spawnBin(bin, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--setting-sources='], {
      cwd: dir,
      env: claudeEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch (e) {
    throw new Error(friendlySpawnError(e));
  }
  let spawnErr: Error | null = null;
  child.stdin!.on('error', () => undefined);
  child.on('error', (e) => {
    spawnErr = e;
  });
  const id = `${request.subtype}-${Date.now()}`;
  child.stdin!.write(JSON.stringify({ type: 'control_request', request_id: id, request }) + '\n');
  const timer = setTimeout(() => killTree(child), opts.timeout ?? 20_000);
  try {
    for await (const line of readline.createInterface({ input: child.stdout! })) {
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (m.type !== 'control_response' || m.response?.request_id !== id) continue;
      if (m.response.subtype !== 'success') throw new Error(String(m.response.error || opts.failed || "Claude Code didn't answer"));
      return m.response.response || {};
    }
    if (spawnErr) throw new Error(friendlySpawnError(spawnErr));
    throw new Error(opts.silent || "Claude Code didn't answer. Update Claude Code, then check again.");
  } finally {
    clearTimeout(timer);
    child.stdin!.end();
    if (child.exitCode === null) killTree(child);
  }
}

/**
 * Reads how Claude Code was installed and which release channel it follows, from `claude doctor`
 * ("Running: native (2.1.327)", "Auto-update channel: latest"). Homebrew is told by where the file
 * really lives; its cask decides the channel: claude-code is stable, claude-code@latest is latest
 * (code.claude.com/docs/en/setup). The doctor's wording isn't a fixed format, so anything unclear is "unknown".
 */
export function parseInstall(doctor: string, realPath: string): { install: ClaudeInstall; channel: 'latest' | 'stable'; cask?: string } {
  const cask = realPath.match(/\/Caskroom\/(claude-code(?:@latest)?)\//)?.[1];
  if (cask) return { install: 'homebrew', channel: cask.endsWith('@latest') ? 'latest' : 'stable', cask };
  const text = doctor.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
  const running = text.match(/^\s*Running:\s*(.+)$/m)?.[1] || '';
  const channel = /^\s*Auto-update channel:\s*stable/m.test(text) ? 'stable' : 'latest';
  if (/homebrew|brew/i.test(running)) return { install: 'homebrew', channel };
  if (/native/i.test(running)) return { install: 'native', channel };
  if (/npm/i.test(running)) return { install: 'npm', channel };
  return { install: 'unknown', channel };
}

/** No saved copy on the way: the newest version, as it is now. */
export const FRESH = { 'cache-control': 'no-cache' };
const NPM_TAGS = 'https://registry.npmjs.org/-/package/@anthropic-ai/claude-code/dist-tags';
/** Where Anthropic's installer and `claude update` get their versions: one plain version per channel, never cached. */
const RELEASES = 'https://downloads.claude.ai/claude-code-releases/';
const BREW_CASK_API = 'https://formulae.brew.sh/api/cask';
let updateCache: { at: number; bin: string; view: ClaudeCodeUpdateView } | null = null;

/**
 * Is a newer Claude Code out on your channel? Asked where your install gets its updates: Anthropic's own release
 * address for its installer, the npm registry's tags for npm, Homebrew's cask for Homebrew. `newest` says when
 * Anthropic has a newer one than that place offers. Remembered for an hour unless `fresh`.
 */
export async function claudeCodeUpdate(opts: { find?: typeof findClaude; fetchFn?: typeof fetch; fresh?: boolean; retryDelayMs?: number } = {}): Promise<ClaudeCodeUpdateView> {
  const find = opts.find || findClaude;
  const bin = await find();
  if (!bin) return { channel: 'latest', install: 'unknown', available: false, canUpdate: false, error: "Claude Code isn't installed." };
  if (!opts.fresh && updateCache && updateCache.bin === bin && Date.now() - updateCache.at < 60 * 60 * 1000) return updateCache.view;
  const [v, doctor] = await Promise.all([
    runWithRetry(find, ['--version'], { bin, retryDelayMs: opts.retryDelayMs }),
    runWithRetry(find, ['doctor'], { bin, timeout: 20000, retryDelayMs: opts.retryDelayMs }),
  ]);
  const spawnErr = v.spawnError || doctor.spawnError;
  if (spawnErr) return { channel: 'latest', install: 'unknown', available: false, canUpdate: false, error: friendlySpawnError(spawnErr) };
  const usedBin = v.bin || doctor.bin || bin;
  const current = v.out.trim().split(/\s+/)[0] || undefined;
  let real = usedBin;
  try {
    real = realPath(usedBin);
  } catch {
    // keep the path as found
  }
  const { install, channel, cask } = parseInstall(doctor.out + doctor.err, real);
  const view: ClaudeCodeUpdateView = { current, channel, install, available: false, canUpdate: install !== 'unknown' };
  const fetchFn = opts.fetchFn || fetch;
  const ahead = (v?: string) => v && view.latest && compareVersions(v, view.latest) > 0 && (view.newest = v);
  // Homebrew's cask often trails npm by a release or more, and brew upgrade can only install what the cask has, so a
  // Homebrew install is only ever offered the cask's version, never npm's.
  if (install === 'homebrew') {
    view.latest = await caskVersion(fetchFn, cask || 'claude-code');
    if (!view.latest) view.error = "Couldn't check for a newer Claude Code: Homebrew didn't answer.";
    else ahead(await releaseVersion(fetchFn, 'latest'));
  } else {
    try {
      if (install === 'native') {
        view.latest = await releaseVersion(fetchFn, channel);
        if (view.latest && channel === 'stable') ahead(await releaseVersion(fetchFn, 'latest'));
      }
      if (!view.latest) {
        const r = await fetchFn(NPM_TAGS, { headers: FRESH, signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const tags = (await r.json()) as Record<string, string>;
        view.latest = tags[channel] || tags.latest;
        if (channel === 'stable') ahead(tags.latest);
      }
    } catch (e) {
      view.error = "Couldn't check for a newer Claude Code: " + (e as Error).message;
    }
  }
  view.available = !!(current && view.latest && compareVersions(view.latest, current) > 0);
  updateCache = { at: Date.now(), bin: usedBin, view };
  return view;
}

/** The version Anthropic's own release address has on a channel, or nothing when it doesn't say. */
async function releaseVersion(fetchFn: typeof fetch, channel: 'latest' | 'stable'): Promise<string | undefined> {
  try {
    const r = await fetchFn(RELEASES + channel, { headers: FRESH, signal: AbortSignal.timeout(10000) });
    const v = r.ok ? (await r.text()).trim() : '';
    return /^\d+(\.\d+)+$/.test(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** The version Homebrew's cask would install now, from Homebrew's public API (formulae.brew.sh). */
async function caskVersion(fetchFn: typeof fetch, cask: string): Promise<string | undefined> {
  try {
    const r = await fetchFn(`${BREW_CASK_API}/${encodeURIComponent(cask)}.json`, { headers: FRESH, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return undefined;
    const v = ((await r.json()) as { version?: unknown }).version;
    return typeof v === 'string' && /^\d+(\.\d+)*$/.test(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

function brewPath(): string | undefined {
  return ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'].find(isExecutable);
}

/**
 * Updates Claude Code the way it was installed: `claude update` for Anthropic's installer and npm
 * (it runs npm itself for npm installs), `brew upgrade --cask` for Homebrew. Returns the new version.
 */
export async function updateClaudeCode(find = findClaude, opts: { retryDelayMs?: number } = {}): Promise<{ version?: string; error?: string }> {
  const bin = await find();
  if (!bin) return { error: "Claude Code isn't installed." };
  let real = bin;
  try {
    real = realPath(bin);
  } catch {
    // keep the path as found
  }
  const beforeRes = await runWithRetry(find, ['--version'], { bin, retryDelayMs: opts.retryDelayMs });
  if (beforeRes.spawnError) return { error: friendlySpawnError(beforeRes.spawnError) };
  const before = beforeRes.out.trim().split(/\s+/)[0];
  const activeBin = beforeRes.bin || bin;
  const doctor = await runWithRetry(find, ['doctor'], { bin: activeBin, timeout: 20000, retryDelayMs: opts.retryDelayMs });
  if (doctor.spawnError) return { error: friendlySpawnError(doctor.spawnError) };
  const { install, cask } = parseInstall(doctor.out + doctor.err, real);
  let r: RunResult;
  if (install === 'homebrew') {
    const brew = brewPath();
    if (!brew) return { error: "Couldn't find Homebrew. Run brew upgrade claude-code in Terminal." }; // Homebrew installs are Mac only
    r = await run(brew, ['upgrade', '--cask', cask || 'claude-code'], 5 * 60 * 1000);
  } else if (install === 'native' || install === 'npm') {
    r = await run(activeBin, ['update'], 5 * 60 * 1000);
  } else {
    return { error: "The app can't tell how Claude Code was installed. Update it the way you installed it." };
  }
  updateCache = null;
  forgetClaude();
  if (r.spawnError) return { error: friendlySpawnError(r.spawnError) };
  // Resolve the path fresh after the update (installers can move or replace the binary) and retry briefly if settling.
  const afterRes = await runWithRetry(find, ['--version'], { retryDelayMs: opts.retryDelayMs });
  if (afterRes.spawnError) return { error: friendlySpawnError(afterRes.spawnError) };
  const after = afterRes.out.trim().split(/\s+/)[0];
  if (r.code !== 0 && after === before) {
    const why = (r.err || r.out).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 300);
    return { error: "The update didn't finish" + (why ? ': ' + why : '.') };
  }
  // The updater ran fine but nothing changed: usually the newer release hasn't reached Homebrew or the installer yet.
  // Saying "Updated" here would show the old version as if it were new.
  if (before && after === before) {
    const where = install === 'homebrew' ? 'Homebrew' : "Claude Code's updater";
    return { error: `Still on ${before}. ${where} doesn't have a newer version yet. Try again later.` };
  }
  return { version: after || before };
}

/** Turns Claude Code's sign-in and limit errors into words for the chat. */
export function friendlyError(text: string): string {
  if (isSignInError(text)) return SIGN_IN_HINT;
  return text.trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 400) || 'Claude Code stopped without saying why.';
}

/** Scoped allow rules for file tools inside a turn's own writable folders, avoiding HTTP approve hops for safe edits/reads. */
function scopedToolAllows(req: TurnRequest): string[] {
  if ((req.role !== 'task' && !req.fullTools) || !req.writeRoots?.length || isWin) return [];
  const tools = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'NotebookEdit'];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of req.writeRoots) {
    const abs = path.resolve(raw).replace(/\/+$/, '');
    if (!abs.startsWith('/') || abs.includes(',') || seen.has(abs)) continue;
    seen.add(abs);
    // Claude Code path patterns use // for filesystem-root absolute paths.
    const pat = `/${abs}/**`;
    for (const t of tools) out.push(`${t}(${pat})`);
  }
  return out;
}

/** The command line for one turn. Only documented flags; nothing that changes how Claude Code signs in. */
export function cliArgs(req: TurnRequest, mcpConfig: object, preCheckHook?: { url: string; headers: Record<string, string> }, folder: ClaudeFolder = claudeFolder(req)): string[] {
  const allowed = [...req.tools.map((t) => `mcp__${TOOLS_SERVER}__${t.name}`), ...scopedToolAllows(req)];
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--input-format', 'stream-json',
    '--verbose',
    // Says when Claude reads a message sent while it works (claude-live.ts).
    '--replay-user-messages',
    // Words as they are written, shown in a live bubble (M06, live-text.ts).
    '--include-partial-messages',
    // No model: Claude Code runs its own default (the app hasn't heard the list yet).
    ...(req.model ? ['--model', req.model] : []),
    '--effort', req.effort === 'ultra' ? 'max' : req.effort,
    '--append-system-prompt', req.system + folder.system,
    // Never your global settings, so their allow rules can't skip the app's checks; what the folder itself may set is
    // decided in claude-folder.ts. With "=", so that none isn't an empty argument.
    '--setting-sources=' + folder.sources.join(','),
    '--tools', req.role === 'lead' && !req.fullTools ? LEAD_TOOLS.join(',') : 'default',
    '--mcp-config', JSON.stringify(mcpConfig),
    '--strict-mcp-config',
    '--permission-prompt-tool', `mcp__${TOOLS_SERVER}__${APPROVE_TOOL}`,
    '--permission-mode', req.permissionMode === 'auto' ? 'auto' : 'default',
  ];
  if (req.sessionId) args.push('--resume', req.sessionId);
  for (const d of folder.addDirs) args.push('--add-dir', d);
  if (allowed.length) args.push('--allowedTools', allowed.join(','));
  const off = [...(req.disallowedTools || []), ...folder.deny];
  if (off.length) args.push('--disallowedTools', off.join(','));
  // Summarized thinking, shown inside the phases of a run, as with the Agent SDK. The app's own rules run first,
  // through an HTTP hook to the turn's endpoint (turn-tools.ts); hooks stay on whatever the folder's settings say.
  // No "Co-Authored-By: Claude" or "Generated with Claude Code" in commits and pull requests (NO_ATTRIBUTION).
  const settings: Record<string, unknown> = { showThinkingSummaries: true, ...NO_ATTRIBUTION, ...folder.settings };
  if (preCheckHook) {
    settings.disableAllHooks = false;
    settings.hooks = { PreToolUse: [{ matcher: '*', hooks: [{ type: 'http', url: preCheckHook.url, headers: preCheckHook.headers }] }] };
  }
  args.push('--settings', JSON.stringify(settings));
  return args;
}

/**
 * The same command line with its three long values (the system prompt, the MCP servers and the settings) written
 * to files in `dir` and named by path instead, each readable by you alone (0600). Two reasons: the MCP servers and
 * the settings hold secrets (MCP sign-in headers, this turn's key), and on a Mac every account can read every
 * program's command line (`ps`); and Windows allows a command line of 32,767 characters, less than a task's system
 * prompt can be.
 */
export function argsViaFiles(args: string[], dir: string): string[] {
  const out = [...args];
  const move = (flag: string, file: string, fileFlag = flag) => {
    const i = out.indexOf(flag);
    if (i < 0 || i + 1 >= out.length) return;
    const to = path.join(dir, file);
    fs.writeFileSync(to, out[i + 1], { mode: 0o600 });
    out.splice(i, 2, fileFlag, to);
  };
  move('--append-system-prompt', 'system.md', '--append-system-prompt-file');
  move('--mcp-config', 'mcp.json');
  move('--settings', 'settings.json');
  return out;
}

export interface WarmPoolOptions {
  /** Maximum idle warm `claude` processes kept alive across sessions (0 disables pooling). */
  max?: number;
  /** How long an idle warm process stays alive before eviction (ms). */
  idleMs?: number;
}

interface WarmSlot {
  sessionId: string;
  fingerprint: string;
  child: ChildProcess;
  rl: readline.Interface;
  turn: TurnToolHandle;
  argDir?: string;
  stderr: string[];
  busy: boolean;
  dead: boolean;
  disposed: boolean;
  lastUsed: number;
  idleTimer?: NodeJS.Timeout;
  onLine?: (line: string) => void;
  onClose?: (code: number | null, err?: Error) => void;
}

function slotFingerprint(bin: string, req: TurnRequest, folder: ClaudeFolder): string {
  const env = Object.entries(req.env || {}).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    bin,
    role: req.role,
    fullTools: !!req.fullTools,
    cwd: req.cwd,
    model: req.model || '',
    effort: req.effort,
    permissionMode: req.permissionMode === 'auto' ? 'auto' : 'default',
    hasPreCheck: !!req.preCheck,
    // A settings file that appeared, went or changed since the last turn starts a new process.
    folder: { sources: folder.sources, addDirs: folder.addDirs, settings: folder.settings, deny: folder.deny },
    writeRoots: req.writeRoots || [],
    disallowedTools: req.disallowedTools || [],
    tools: req.tools.map((t) => t.name),
    mcpServers: req.mcpServers || {},
    env,
  });
}

function turnToolsFor(req: TurnRequest): TurnTools {
  return {
    tools: req.tools,
    canUseTool: req.canUseTool,
    preCheck: rulesFirst(req),
    server: TOOLS_SERVER,
    dropped: (name) => req.onToolDropped?.(name),
  };
}

function userLine(req: TurnRequest): string {
  return JSON.stringify(userMessage(req.prompt, req.attachments)) + '\n';
}

export class CliEngine implements Engine {
  kind = 'sdk' as const;
  private pool = new Map<string, WarmSlot>();
  /** Counts updates of Claude Code (renew), so a warm process of an older one never matches. */
  private build = 0;
  private warmMax: number;
  private warmIdleMs: number;

  constructor(
    private tools: TurnToolServer,
    private find = findClaude,
    private procs?: AgentProcesses,
    warm?: WarmPoolOptions,
  ) {
    this.warmMax = Math.max(0, warm?.max ?? 0);
    this.warmIdleMs = Math.max(100, warm?.idleMs ?? 10 * 60_000);
  }

  /** Number of warm Claude Code processes currently held in the pool. */
  get poolSize(): number {
    return this.pool.size;
  }

  /** Claude Code was updated: warm processes still run the old version, so no later turn reuses one. A turn going on ends in peace. */
  renew(): void {
    this.build++;
    for (const slot of [...this.pool.values()]) if (!slot.busy) this.disposeSlot(slot);
  }

  release(sessionId: string): void {
    const slot = this.pool.get(sessionId);
    if (slot && !slot.busy) this.disposeSlot(slot);
  }

  /** Stops every pooled warm process and clears their temp files and MCP turn keys. */
  close(): void {
    for (const slot of [...this.pool.values()]) this.disposeSlot(slot);
    this.pool.clear();
  }

  async run(req: TurnRequest): Promise<TurnResult> {
    const r = await this.once(req);
    // Claude Code doesn't have the earlier session (cleared, or made on another Mac): a new one starts from the recap.
    if (r.lost && req.sessionId) return this.once(freshFrom(req));
    return r;
  }

  private disposeSlot(slot: WarmSlot): void {
    if (slot.disposed) return;
    slot.disposed = true;
    slot.dead = true;
    slot.busy = false;
    slot.onLine = undefined;
    slot.onClose = undefined;
    if (slot.idleTimer) {
      clearTimeout(slot.idleTimer);
      slot.idleTimer = undefined;
    }
    if (slot.sessionId && this.pool.get(slot.sessionId) === slot) {
      this.pool.delete(slot.sessionId);
    }
    try {
      slot.rl.close();
    } catch {
      // ignore
    }
    try {
      if (slot.child.stdin && !slot.child.stdin.destroyed && slot.child.stdin.writable) slot.child.stdin.end();
    } catch {
      // ignore
    }
    if (slot.child.exitCode === null) killTree(slot.child);
    slot.turn.close();
    // These files carry the turn's key: cleared on every system, even when Windows holds them a moment longer (clearTemp).
    if (slot.argDir) clearTemp(slot.argDir);
  }

  private parkSlot(slot: WarmSlot, sessionId: string): void {
    if (slot.disposed || slot.dead || slot.child.exitCode !== null || !sessionId || this.warmMax <= 0) {
      this.disposeSlot(slot);
      return;
    }
    slot.onLine = undefined;
    slot.onClose = undefined;
    slot.turn.swap(NO_TURN);
    slot.busy = false;
    slot.lastUsed = Date.now();
    if (slot.sessionId && slot.sessionId !== sessionId && this.pool.get(slot.sessionId) === slot) {
      this.pool.delete(slot.sessionId);
    }
    const prev = this.pool.get(sessionId);
    if (prev && prev !== slot) this.disposeSlot(prev);
    slot.sessionId = sessionId;
    this.pool.set(sessionId, slot);
    if (slot.idleTimer) clearTimeout(slot.idleTimer);
    slot.idleTimer = setTimeout(() => {
      if (!slot.busy) this.disposeSlot(slot);
    }, this.warmIdleMs);
    slot.idleTimer.unref?.();
    this.evictOverflow();
  }

  private evictOverflow(): void {
    while (this.pool.size > this.warmMax) {
      let oldest: WarmSlot | undefined;
      for (const s of this.pool.values()) {
        if (s.busy) continue;
        if (!oldest || s.lastUsed < oldest.lastUsed) oldest = s;
      }
      if (!oldest) break;
      this.disposeSlot(oldest);
    }
  }

  private async runOnSlot(
    slot: WarmSlot,
    req: TurnRequest,
    isWarm: boolean,
    timing: TurnTiming,
  ): Promise<{ result: TurnResult; staleWarm?: boolean }> {
    let sessionId = req.sessionId || slot.sessionId || undefined;
    let errorText = '';
    let signIn = false;
    let gotResult = false;
    let lost = false;
    let sawOutput = false;
    let closeCode: number | null = null;
    slot.stderr.length = 0;
    const send = (m: Record<string, unknown>) => {
      if (slot.child.stdin && !slot.child.stdin.destroyed && slot.child.stdin.writable) slot.child.stdin.write(JSON.stringify(m) + '\n');
    };
    let over = () => {};
    const live = new ClaudeLive(req, { write: send, control: (request) => send({ type: 'control_request', request_id: `live-${crypto.randomUUID()}`, request }), over: () => over() });

    let killTimer: NodeJS.Timeout | null = null;
    const stop = () => {
      // Try a clean control_request interrupt first so Claude Code flushes its session before exiting; fall back to SIGTERM.
      try {
        if (!slot.child.stdin!.destroyed && slot.child.stdin!.writable) {
          slot.child.stdin!.write(JSON.stringify({ type: 'control_request', request_id: `int-${Date.now()}`, request: { subtype: 'interrupt' } }) + '\n');
        }
      } catch {
        // Fall through to SIGTERM.
      }
      killTimer = setTimeout(() => {
        if (slot.child.exitCode === null) killTree(slot.child);
      }, 1500);
      killTimer.unref?.();
    };
    req.signal.addEventListener('abort', stop, { once: true });

    let keepParked = false;
    let staleWarm = false;
    try {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          slot.onLine = undefined;
          slot.onClose = undefined;
          resolve();
        };

        slot.onLine = (line) => {
          if (!line.trim()) return;
          let m: any;
          try {
            m = JSON.parse(line);
          } catch {
            return;
          }
          sawOutput = true;
          live.saw(m);
          if (typeof m.session_id === 'string' && m.session_id) sessionId = m.session_id;
          timing.saw(m);
          // "You've hit your limit" and "Please run /login" aren't replies: the app says them itself, with a card.
          if (m.type === 'assistant' && m.error === 'authentication_failed') signIn = true;
          if (!(m.type === 'assistant' && (m.error === 'rate_limit' || m.error === 'authentication_failed'))) forwardMessage(m, req);
          if (m.type === 'rate_limit_event') req.onRateLimit?.(m.rate_limit_info);
          if (m.type === 'result') {
            gotResult = true;
            if (m.subtype !== 'success') errorText = 'The run stopped: ' + String(m.subtype).replace(/_/g, ' ');
            if (m.subtype !== 'success' && lostSession(m)) lost = true;
            else if (m.is_error) {
              if (isSignInError(String(m.result || ''))) signIn = true;
              errorText = signIn ? SIGN_IN_HINT : friendlyError(String(m.result || ''));
            }
            // A command you wrote during still runs, or a message waits to be read: Claude Code goes on by itself.
            if (!errorText && !lost && !signIn && !req.signal.aborted && !live.ended()) return;
            over();
          }
        };
        over = () => {
          const canPark = this.warmMax > 0 && !req.oneOff && !req.signal.aborted && !lost && !signIn && !errorText && !slot.dead && slot.child.exitCode === null && !!sessionId;
          if (canPark) {
            keepParked = true;
            finish();
          } else {
            try {
              slot.child.stdin?.end();
            } catch {
              // ignore
            }
          }
        };

        slot.onClose = (code, err) => {
          closeCode = code;
          if (err && !errorText) errorText = friendlySpawnError(err);
          finish();
        };

        if (req.signal.aborted) {
          stop();
          finish();
          return;
        }
        try {
          slot.child.stdin!.write(userLine(req));
          req.onLive?.(live);
        } catch (e) {
          if (!isWarm) errorText = friendlySpawnError(e);
          finish();
        }
      });

      if (isWarm && !gotResult && !sawOutput && !req.signal.aborted) {
        staleWarm = true;
        return { result: { sessionId }, staleWarm: true };
      }
      if (req.signal.aborted) return { result: { sessionId, error: 'Stopped' } };
      if (lost) return { result: { lost: true, error: errorText } };
      if (signIn) return { result: { sessionId, error: SIGN_IN_HINT, signIn: true } };
      if (errorText) return { result: { sessionId, error: errorText } };
      const said = slot.stderr.join('') || `Claude Code exited (code ${closeCode}).`;
      if (!gotResult) return { result: { sessionId, error: friendlyError(said), ...(isSignInError(said) ? { signIn: true } : {}) } };
      return { result: { sessionId } };
    } finally {
      if (!staleWarm) timing.end();
      req.onLive?.(undefined);
      live.close();
      if (killTimer) clearTimeout(killTimer);
      req.signal.removeEventListener('abort', stop);
      if (keepParked && sessionId) {
        this.parkSlot(slot, sessionId);
      } else {
        this.disposeSlot(slot);
      }
    }
  }

  private async once(req: TurnRequest): Promise<TurnResult> {
    const bin = await this.find();
    if (!bin) return { error: `Claude Code isn't installed on this ${MAC}. Install it, sign in, then try again. Or switch to your API key in Settings, AI.` };
    const folder = claudeFolder(req);
    const fp = `${this.build} ${slotFingerprint(bin, req, folder)}`;

    // Warm pool lookup: reuse an already-running Claude Code process for the same session and launch config.
    if (this.warmMax > 0 && req.sessionId) {
      const cached = this.pool.get(req.sessionId);
      if (cached && !cached.busy) {
        const alive = !cached.dead && !cached.disposed && cached.child.exitCode === null && !cached.child.killed && !!cached.child.stdin?.writable;
        if (alive && cached.fingerprint === fp) {
          if (cached.idleTimer) {
            clearTimeout(cached.idleTimer);
            cached.idleTimer = undefined;
          }
          cached.busy = true;
          cached.lastUsed = Date.now();
          cached.turn.swap(turnToolsFor(req));
          const timing = new TurnTiming('cli', req.role);
          timing.warm();
          const out = await this.runOnSlot(cached, req, true, timing);
          if (!out.staleWarm) return out.result;
          // Parked process closed before accepting the turn: fall through cleanly to a cold spawn.
        } else {
          this.disposeSlot(cached);
        }
      }
    }

    const turn = this.tools.open(turnToolsFor(req));
    const mcpConfig = { mcpServers: { ...(req.mcpServers || {}), [TOOLS_SERVER]: { type: 'http', url: turn.url, headers: turn.headers, timeout: 24 * 60 * 60 * 1000 } } };
    let args = cliArgs(req, mcpConfig, req.preCheck ? { url: turn.preCheckUrl, headers: turn.headers } : undefined, folder);
    // The long values go in files of this turn's own, in a folder only you can open (mkdtemp makes it 0700), removed
    // when the turn ends (or when a pooled process is evicted): they hold the turn's key and MCP secrets, which must not sit on a command line.
    let argDir: string | undefined;
    try {
      argDir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-turn-'));
      args = argsViaFiles(args, argDir);
    } catch {
      // No temp folder: try with the plain command line.
    }

    const timing = new TurnTiming('cli', req.role);
    const spawnOpts = { cwd: req.cwd, env: claudeEnv({ ...req.env, ...folder.env }), stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'] };
    let child: ChildProcess;
    try {
      child = spawnBin(bin, args, spawnOpts);
    } catch (e) {
      if (!isRetryableSpawn(e)) {
        turn.close();
        if (argDir) clearTemp(argDir);
        return { sessionId: req.sessionId, error: friendlySpawnError(e) };
      }
      forgetClaude();
      await new Promise((r) => setTimeout(r, 300));
      const fresh = (await this.find()) || bin;
      try {
        child = spawnBin(fresh, args, spawnOpts);
      } catch (e2) {
        turn.close();
        if (argDir) clearTemp(argDir);
        return { sessionId: req.sessionId, error: friendlySpawnError(e2) };
      }
    }

    timing.spawned();
    this.procs?.track(child.pid);
    child.on('exit', () => this.procs?.untrack(child.pid));

    const rl = readline.createInterface({ input: child.stdout! });
    const slot: WarmSlot = {
      sessionId: req.sessionId || '',
      fingerprint: fp,
      child,
      rl,
      turn,
      argDir,
      stderr: [],
      busy: true,
      dead: false,
      disposed: false,
      lastUsed: Date.now(),
    };

    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (s: string) => {
      slot.stderr.push(s);
      if (slot.stderr.length > 50) slot.stderr.shift();
    });
    child.stdin!.on('error', () => undefined); // the process may exit before reading everything
    rl.on('line', (line) => slot.onLine?.(line));
    child.on('error', (e) => {
      slot.dead = true;
      if (slot.onClose) slot.onClose(null, e);
      else this.disposeSlot(slot);
    });
    child.on('close', (code) => {
      slot.dead = true;
      if (slot.onClose) slot.onClose(code);
      else this.disposeSlot(slot);
    });

    const out = await this.runOnSlot(slot, req, false, timing);
    return out.result;
  }
}

/** Picks the engine for each turn from the Settings choice: the Agent SDK with your API key, or your own Claude Code. */
export class ClaudeEngine implements Engine {
  kind = 'sdk' as const;
  constructor(
    private sdk: Engine,
    private cli: Engine,
  ) {}
  run(req: TurnRequest): Promise<TurnResult> {
    return req.claudeVia === 'claude-code' ? this.cli.run(req) : this.sdk.run(req);
  }
  release(sessionId: string): void {
    this.cli.release?.(sessionId);
  }
  close(): void {
    if (this.cli instanceof CliEngine) this.cli.close();
  }
}
