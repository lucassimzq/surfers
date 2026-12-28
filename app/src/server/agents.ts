/**
 * The main agents in Settings > AI: is each one's program on this Mac, is it connected
 * (a plan sign-in inside the program, or an API key in the Keychain), and which models it offers.
 *
 * Sign-ins always happen in the maker's own program: Codex opens OpenAI's page in your browser; Grok's
 * `grok login` runs in Terminal. The app never reads or stores those sign-ins, the same rule as for Claude Code.
 * Gemini only takes an API key: Google ended Gemini CLI's plan sign-in. Antigravity's `agy` opens Google's page in
 * your browser itself and keeps the sign-in (antigravity.ts).
 * OpenCode, OpenRouter and Your own API run on the app's own OpenCode (opencode.ts): OpenCode on its free models or
 * your OpenCode Console key, OpenRouter on your key (pasted, or handed over by OpenRouter's browser sign-in), Your own
 * API on the endpoints you add (their keys in the Keychain as api:<id>).
 */
import { execFile } from 'node:child_process';
import { installDirs, isWin, pathDirs, programFile, startLine, MAC, TERMINAL, renameOver } from './platform.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAccount, AgentId, AgentModel, AgentsView, AgentView, ApiEndpoint } from '../shared/types.js';
import { AGENTS, AGENT_IDS, DEFAULT_AGENT, isAgent, isOpencodeAgent } from '../shared/types.js';
import { accountLine, grokAccount, needsNewKey, sameAccount } from '../shared/ai-account.js';
import { endpointModels } from './api-endpoints.js';
import { opencodeOwnModels } from './opencode.js';
import { askOpenrouterModels } from './openrouter.js';
import type { AcpEngine } from './acp-engine.js';
import { agyForget, agySignedIn } from './antigravity.js';
import { friendlySpawnError, isEnoexec } from './cli-engine.js';
import type { CodexEngine } from './codex-engine.js';
import type { OpenAIImages } from './openai.js';
import type { ProgramInstalls } from './program-install.js';
import type { SecretName, Secrets } from './secrets.js';
import type { Store } from './store.js';
import { fakeSignIn } from './sign-in-errors.js';
import { KNOWN_CLAUDE_MODELS } from './claude-models.js';

/**
 * The Keychain entry for each agent's API key. Codex shares OpenAI's with images; Antigravity uses the same Gemini API
 * key as Gemini. Your own API has one per endpoint (api:<id>).
 */
export const KEY_OF: Record<Exclude<AgentId, 'claude' | 'custom'>, SecretName> = { codex: 'openai', grok: 'xai', gemini: 'gemini', antigravity: 'gemini', opencode: 'opencode', openrouter: 'openrouter' };
/** The Keychain entry for one of Your own API's endpoints. */
export const endpointKey = (id: string): SecretName => `api:${id}`;
/** How old a list may get before it's asked again: models and plans change without an app update. */
export const MODELS_FOR = 60 * 60 * 1000;
/** First wait after a failed ask; doubles on consecutive failures up to MAX_RETRY_AFTER. */
export const RETRY_AFTER = 60 * 1000;
const MAX_RETRY_AFTER = 60 * 60 * 1000;
/**
 * The longest one ask may take before it counts as failed, whatever the program does: past it the menu stops saying
 * "Asking for its models…" and offers Try again. Each program has its own shorter limit (Claude Code 30 s, ACP 60 s);
 * this one is for a program that never answers or never exits.
 */
export const ASK_TIMEOUT = 90 * 1000;
/** How long to wait before asking once more when the program simply didn't answer (it sometimes doesn't, at once). */
export const ASK_RETRY_DELAY = 2 * 1000;

/** The program started but never answered: worth one more try straight away, unlike an error it gave. */
export function isNoAnswer(msg: string): boolean {
  return /didn['’]t (answer|list)|no answer|timed? ?out|in \d+ seconds/i.test(msg);
}

/** Rejects with a plain message when `p` takes longer than `ms`. */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    t = setTimeout(() => reject(new Error(`${what} didn't answer in ${Math.round(ms / 1000)} seconds`)), ms);
    t.unref?.();
  });
  return Promise.race([p, late]).finally(() => clearTimeout(t));
}
/** Cache TTL for slow login-shell PATH lookups (both found and missing). */
const FIND_SHELL_TTL = 5 * 60 * 1000;

/** Auth/session errors won't clear on their own: stop auto-retrying until the user signs in or clicks Refresh. */
export function isModelAuthError(msg: string): boolean {
  return /\b(auth(entication)?\s*required|unauthori[sz]ed|not\s+(signed|logged)\s*in|invalid\s+(api\s*key|token|credentials)|login\s+required|401)\b/i.test(msg);
}

/**
 * How an agent was connected when its list was read: a plan's list holds only what that plan allows and differs
 * from an API key's, so a list read under one never shows under another. '' is not connected.
 */
export type ModelsVia = 'plan' | 'key' | '';
interface AgentModels {
  at: number;
  via: ModelsVia;
  list: AgentModel[];
  /** Claude: the Claude Code version that gave it, so an update asks again. */
  version?: string;
}

/**
 * Lists for SURFERS_ENGINE=fake (the demo and tests), where no AI program runs. Never shown with real AIs: those only
 * ever show what their own program said.
 */
const E5: AgentModel['efforts'] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const FAKE_MODELS: Record<AgentId, AgentModel[]> = {
  claude: [
    { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: E5, defaultEffort: 'medium', alias: 'opus', isDefault: true },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: E5, defaultEffort: 'medium', alias: 'sonnet' },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5', efforts: E5, defaultEffort: 'medium', alias: 'haiku' },
  ],
  codex: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: [...E5, 'ultra'], defaultEffort: 'low', isDefault: true },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
  ],
  grok: [{ id: 'grok-4.6', label: 'Grok 4.6', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' }],
  gemini: [{ id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash', efforts: [] }],
  antigravity: [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: [] },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: [] },
  ],
  opencode: [
    { id: 'opencode/big-pickle', label: 'Big Pickle', efforts: [], isDefault: true },
    { id: 'opencode/deepseek-v4.1-flash-free', label: 'DeepSeek V4.1 Flash Free', efforts: [] },
    { id: 'opencode/mimo-v2.6-flash-free', label: 'MiMo-V2.6-Flash Free', efforts: [] },
  ],
  openrouter: [
    { id: 'openrouter/auto', label: 'Auto Router', efforts: [], isDefault: true },
    { id: 'moonshotai/kimi-k3', label: 'Kimi K3', efforts: [], price: { in: 0.6, out: 2.5 } },
    { id: 'z-ai/glm-5.4', label: 'GLM 5.4', efforts: [], price: { in: 0.6, out: 2.2 } },
    { id: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5', efforts: [], price: { in: 3, out: 15 } },
    { id: 'minimax/minimax-m4', label: 'MiniMax M4', efforts: [], price: { in: 0.3, out: 1.2 } },
    { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: [], price: { in: 1.25, out: 10 } },
    { id: 'deepseek/deepseek-v4.1', label: 'DeepSeek V4.1', efforts: [], price: { in: 0.28, out: 0.42 } },
    { id: 'qwen/qwen4-coder', label: 'Qwen4 Coder', efforts: [], price: { in: 0.22, out: 0.95 } },
    { id: 'google/gemini-3.5-flash', label: 'Gemini 3.5 Flash', efforts: [], price: { in: 0.3, out: 2.5 } },
    { id: 'x-ai/grok-4.6', label: 'Grok 4.6', efforts: [], price: { in: 3, out: 15 } },
    { id: 'mistralai/devstral-3', label: 'Devstral 3', efforts: [], price: { in: 0.4, out: 2 } },
    { id: 'meta-llama/llama-5-maverick', label: 'Llama 5 Maverick', efforts: [], price: { in: 0.2, out: 0.8 } },
    { id: 'openai/gpt-oss-240b:free', label: 'gpt-oss-240b (free)', efforts: [], price: { in: 0, out: 0 } },
  ],
  // Your own API's models are the endpoints' own (endpointModels), never a sample list.
  custom: [],
};

function readAgentModels(file: string | undefined): Map<AgentId, AgentModels> {
  const out = new Map<AgentId, AgentModels>();
  if (!file) return out;
  try {
    const all = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [a, m] of Object.entries<any>(all || {})) {
      if (isAgent(a) && typeof m?.at === 'number' && (m.via === 'plan' || m.via === 'key') && Array.isArray(m.list) && m.list.length) out.set(a, { at: m.at, via: m.via, list: m.list, ...(typeof m.version === 'string' ? { version: m.version } : {}) });
    }
  } catch {
    /* none saved yet */
  }
  return out;
}

/** An install's progress as the row carries it: only while it is still going. */
function progressOf(s: NonNullable<AgentView['setup']>): Pick<AgentView, 'progress'> {
  return s.state === 'installing' ? { progress: { percent: s.progress, since: s.since, note: s.note } } : {};
}

/** The same models, names, efforts and default: nothing to tell anyone about. */
const sameList = (a: AgentModel[], b: AgentModel[]) => JSON.stringify(a) === JSON.stringify(b);

/** Places installers put a program. Apps opened from Finder don't get your shell's PATH. */
function candidates(name: string): string[] {
  const home = os.homedir();
  const fromPath = pathDirs().map((d) => path.join(d, name));
  const own = [path.join(home, '.local', 'bin', name), path.join(home, `.${name}`, 'bin', name)];
  // Windows: only real program files (name.exe, or npm's name.cmd), see platform.ts.
  if (isWin) return [...own, ...installDirs().map((d) => path.join(d, name)), ...fromPath].map((c) => programFile(c)).filter((c): c is string => !!c);
  return [...own, '/opt/homebrew/bin/' + name, '/usr/local/bin/' + name, ...fromPath];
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

function sh(file: string, args: string[], timeout = 10_000, env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve) => {
    try {
      const s = startLine(file, args);
      execFile(s.file, s.args, { timeout, env, maxBuffer: 1024 * 1024, windowsHide: true, windowsVerbatimArguments: s.verbatim }, (_e, out, err) => resolve(String(out || '') + String(err || '')));
    } catch {
      resolve('');
    }
  });
}

const shellFindCache = new Map<string, { at: number; path: string | undefined }>();
const shellFindPending = new Map<string, Promise<string | undefined>>();

/** Clears cached login-shell lookups (after installing/upgrading a CLI, or in tests). */
export function forgetProgram(name?: string): void {
  if (!name) {
    shellFindCache.clear();
    return;
  }
  const prefix = name + '\0';
  for (const k of shellFindCache.keys()) if (k.startsWith(prefix)) shellFindCache.delete(k);
}

/** Finds a program: the usual install places first, then your login shell's PATH (cached + single-flight). */
export async function findProgram(name: string): Promise<string | undefined> {
  for (const c of candidates(name)) if (isExecutable(c)) return c;
  // Windows has no login shell with a PATH of its own.
  if (isWin) return undefined;
  const key = `${name}\0${process.env.PATH || ''}`;
  const hit = shellFindCache.get(key);
  if (hit && Date.now() - hit.at < FIND_SHELL_TTL) {
    if (!hit.path || isExecutable(hit.path)) return hit.path;
    shellFindCache.delete(key);
  }
  const inflight = shellFindPending.get(key);
  if (inflight) return inflight;
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  const p = sh(shell, ['-lc', `command -v ${name}`], 8000)
    .then((out) => {
      const found = out.trim().split('\n').pop() || '';
      const valid = found && path.isAbsolute(found) && isExecutable(found) ? found : undefined;
      shellFindCache.set(key, { at: Date.now(), path: valid });
      return valid;
    })
    .finally(() => shellFindPending.delete(key));
  shellFindPending.set(key, p);
  return p;
}

/** Signed in to legacy Grok v1: its sign-in file exists. Only checks that it's there; the app never reads it. */
export function grokSignedIn(env = process.env): boolean {
  const home = env.GROK_HOME || path.join(os.homedir(), '.grok');
  return fs.existsSync(path.join(home, 'auth.json'));
}

let grokAuthCache: { bin: string; at: number; ok: boolean; account?: AgentAccount } | undefined;
let grokAuthPending: { bin: string; p: Promise<boolean> } | undefined;

/** Drops the cached `grok whoami` answer so the next check asks fresh (after sign-in, sign-out or upgrade). */
export function grokAuthForget(): void {
  grokAuthCache = undefined;
  grokAuthPending = undefined;
}

/** Who `grok whoami` last said is signed in. Legacy v1 isn't asked, so it's unknown there. */
export const grokWho = (): AgentAccount | undefined => grokAuthCache?.account;

/**
 * Signed in to Grok with a plan: Unified 2.0 (`agent-host`) keeps its own sign-in separate from legacy
 * `~/.grok/auth.json`, so ask `grok whoami` (cached + single-flight). Legacy v1 falls back to `~/.grok/auth.json`.
 */
export async function grokPlanSignedIn(bin?: string, quick = false, env = process.env): Promise<boolean> {
  if (!bin) return grokSignedIn(env);
  const v = grokVersion(bin, env);
  if (isLegacyGrokVersion(v)) return grokSignedIn(env);
  const ttl = quick ? 60_000 : 30_000;
  if (grokAuthCache && grokAuthCache.bin === bin && Date.now() - grokAuthCache.at < ttl) return grokAuthCache.ok;
  if (grokAuthPending && grokAuthPending.bin === bin) return grokAuthPending.p;
  const cleanEnv: NodeJS.ProcessEnv = { ...env };
  delete cleanEnv.XAI_API_KEY;
  const p = sh(bin, ['whoami'], 5_000, cleanEnv)
    .then((raw) => {
      const out = raw.trim();
      const ok = /unknown (?:sub)?command|unrecognized/i.test(out)
        ? grokSignedIn(env)
        : !!out && !/not logged in|not authenticated|not signed in|unauthenticated/i.test(out);
      grokAuthCache = { bin, at: Date.now(), ok, account: ok ? grokAccount(out) : undefined };
      return ok;
    })
    .finally(() => {
      if (grokAuthPending?.p === p) grokAuthPending = undefined;
    });
  grokAuthPending = { bin, p };
  return p;
}

/**
 * Installed Grok CLI version: checks the active binary's resolved symlink target first
 * (`agent-host-2.0.13-…` vs `grok-1.0.104-…`), then `~/.grok/agent-host-version.json` (Unified 2.0),
 * then `~/.grok/version.json` (legacy v1, which stays on disk after an upgrade).
 */
export function grokVersion(bin?: string, env = process.env): string | undefined {
  if (bin) {
    try {
      const m = path.basename(fs.realpathSync(bin)).match(/(?:agent-host|grok)-v?(\d+\.\d+\.\d+)/i);
      if (m) return m[1];
    } catch {
      /* ignore */
    }
  }
  const home = env.GROK_HOME || path.join(os.homedir(), '.grok');
  for (const file of ['agent-host-version.json', 'version.json']) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(home, file), 'utf8'));
      if (typeof j?.version === 'string' && j.version.trim()) return j.version.trim();
    } catch {
      /* file missing */
    }
  }
  return undefined;
}

/** Legacy v1 Grok CLI (1.x) predates Unified Grok Build 2.0 (which adds multi-provider models). */
export function isLegacyGrokVersion(version?: string): boolean {
  return !!version && /^v?1\./i.test(version.trim());
}

export interface AgentDeps {
  store: Store;
  secrets: Secrets;
  openai: OpenAIImages;
  codex?: CodexEngine;
  grok?: AcpEngine;
  gemini?: AcpEngine;
  antigravity?: AcpEngine;
  /** OpenCode, for OpenCode's own model list (OpenRouter's comes from OpenRouter, Your own API's from its endpoints). */
  opencode?: AcpEngine;
  /** For OpenRouter's model list. */
  fx?: typeof fetch;
  /** OpenRouter's browser sign-in: resolves with the key it handed over. */
  openrouterSignIn?(signal: AbortSignal): Promise<string>;
  /**
   * Runs a command in a Terminal window you can see (Grok's sign-in). Resolves once it's open, to the file its exit
   * code is written to when it ends: how a second sign-in is told from the one you already had.
   */
  terminal(argv: string[]): Promise<string | void>;
  /** Installs missing programs in the background (Claude Code, Grok Build, Gemini CLI), with progress. */
  installs?: ProgramInstalls;
  /**
   * Claude's own status, from Accounts. quick: before a turn, where a sign-in seen in the last few seconds is
   * good enough (a stale one fails the turn with its own error); Settings always asks fresh.
   */
  claude(quick?: boolean): Promise<{ ready: boolean; line: string; tone: AgentView['tone']; plan: boolean; key: boolean; waiting?: 'install'; progress?: number; since?: number; retry?: boolean; broken?: boolean; error?: string; account?: AgentAccount }>;
  /** Starts the app's own download of Claude Code, for Claude on an API key. */
  claudeDownload?(): Promise<void>;
  find?: (name: string) => Promise<string | undefined>;
  fake?: boolean;
  /**
   * Claude's models from your Claude Code (claude-models.ts). `ask` returns the list and the Claude Code version
   * that gave it, or throws when Claude Code can't be asked.
   */
  claudeModels?: { ask(): Promise<{ list: AgentModel[]; version?: string }> };
  /** Tests: the longest one model ask may take (ASK_TIMEOUT), and the wait before asking once more (ASK_RETRY_DELAY). */
  askTimeout?: number;
  askRetryDelay?: number;
  /** Where every agent's list is kept between launches. */
  modelsFile?: string;
  /** An agent's models list changed: a new answer from its program, or dropped after a sign-in change. */
  onModels?(a: AgentId): void;
  /** An agent's connection changed (connected, disconnected, or switched between plan and API key). */
  onConnection?(a: AgentId, via: ModelsVia): void;
  /** An agent's background status changed (sign-in finished/failed, or a models check finished with an error). */
  onChange?(a: AgentId): void;
  /** Opens Claude Code's own sign-in (`claude auth login`, in Terminal). Sign in again from the chat uses it. */
  claudeSignIn?(): Promise<string | void>;
  /** Signs Claude Code out (`claude auth logout`). */
  claudeSignOut?(): Promise<void>;
  /** Claude Code's sign-in changed: the next look asks it again instead of using a recent answer. */
  claudeForget?(): void;
  /** A plan is signed in with another account or organization than before: its models and usage are another plan's. */
  onAccount?(a: AgentId): void;
  /** Where sign-ins that stopped working are kept between launches (sign-ins-lost.json). */
  lostFile?: string;
}

/** A sign-in that stopped working, and how the agent was connected when it did. */
interface LostSignIn {
  via: 'plan' | 'key';
  at: number;
}

function readLost(file: string | undefined): Map<AgentId, LostSignIn> {
  if (!file) return new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, LostSignIn>;
    return new Map(Object.entries(raw).filter(([a, l]) => isAgent(a) && (l?.via === 'plan' || l?.via === 'key')) as [AgentId, LostSignIn][]);
  } catch {
    return new Map();
  }
}

export class MainAgents {
  private waiting = new Map<AgentId, { what: 'sign-in' | 'install'; until: number; ended?: string; again?: boolean }>();
  /** Who each plan is signed in with, as last seen. Kept in memory only. */
  private accounts = new Map<AgentId, AgentAccount>();
  /** ChatGPT: a sign-in started here, so who is signed in is asked again once it's over. */
  private codexReread = false;
  private codexReading = false;
  private codexReadAt = 0;
  /** When you signed out here: work still ending then isn't a sign-in that expired. */
  private outAt = new Map<AgentId, number>();
  private models: Map<AgentId, AgentModels>;
  /** How each agent is connected now, as last looked at. */
  private via = new Map<AgentId, ModelsVia>();
  /** When each agent was last asked, worked or not, so a failing ask isn't repeated on every look. */
  private asked = new Map<AgentId, number>();
  /** Why the last ask failed, until one works. */
  private failed = new Map<AgentId, string>();
  /** Consecutive model-ask failures per agent, for exponential backoff. */
  private failStreak = new Map<AgentId, number>();
  /** Agents whose last model ask failed with an auth error: paused until sign-in, connection change, or manual Refresh. */
  private authStopped = new Set<AgentId>();
  /** Fake mode (SURFERS_ENGINE=fake): Grok can be "signed in" without anything real (installs.fakeInstalled for installed). */
  private fakeState = { grokPlan: false, agyPlan: false, codexOrg: 0 };
  /** Antigravity's sign-in in your browser, while it runs (Cancel stops it), and why the last one failed. */
  private agySignIn?: AbortController;
  private agyError?: string;
  /** OpenRouter's sign-in in your browser, while it runs, and why the last one failed. */
  private orSignIn?: AbortController;
  private orError?: string;
  /** Asks in flight, so two looks at once start one program. */
  private asking = new Map<AgentId, Promise<AgentModel[]>>();
  /** Sign-ins that stopped working (expired, revoked, a refused key), until you sign in again or a turn works. */
  private lost: Map<AgentId, LostSignIn>;
  /** A sign-in started here for an agent whose sign-in was lost: once it finishes connected, the loss is over. */
  private resigning = new Set<AgentId>();
  /** A fresh ask arrived while one was already in flight (e.g. connection changed mid-ask): ask once more after. */
  private askAgain = new Set<AgentId>();
  /** Agents whose row went out saying modelsChecking: when that ask ends, the app is told, so no menu keeps saying it. */
  private shownChecking = new Set<AgentId>();

  constructor(private d: AgentDeps) {
    this.models = d.fake ? new Map() : readAgentModels(d.modelsFile);
    this.lost = d.fake ? new Map() : readLost(d.lostFile);
  }

  private saveLost() {
    if (!this.d.lostFile || this.d.fake) return;
    try {
      fs.mkdirSync(path.dirname(this.d.lostFile), { recursive: true });
      fs.writeFileSync(this.d.lostFile + '.tmp', JSON.stringify(Object.fromEntries(this.lost)));
      renameOver(this.d.lostFile + '.tmp', this.d.lostFile);
    } catch (e) {
      console.log(`[agents] couldn't save sign-ins: ${(e as Error).message}`);
    }
  }

  private saveModels() {
    if (!this.d.modelsFile || this.d.fake) return;
    try {
      fs.mkdirSync(path.dirname(this.d.modelsFile), { recursive: true });
      fs.writeFileSync(this.d.modelsFile + '.tmp', JSON.stringify(Object.fromEntries(this.models)));
      renameOver(this.d.modelsFile + '.tmp', this.d.modelsFile);
    } catch (e) {
      console.log(`[agents] couldn't save models: ${(e as Error).message}`);
    }
  }

  /**
   * Notes how an agent is connected now. A list read under another connection is dropped (signed in with a
   * different plan, moved to an API key, signed out). A connected agent is asked for its list in the background
   * when it has none or it's a few minutes old, so menus show only what your plan or key can use, as of now.
   */
  private connected(a: AgentId, via: ModelsVia, unsure = false) {
    const prev = this.via.get(a);
    this.via.set(a, via);
    const justOut = Date.now() - (this.outAt.get(a) || 0) < 60_000;
    if (via && !justOut) this.outAt.delete(a);
    const changed = prev !== undefined && prev !== via;
    const got = this.models.get(a);
    // A plan sign-in that went away by itself (not Sign out here, which sets via first): it expired or was revoked.
    // Seen live (plan, then nothing) or across a restart (the saved list was read on the plan). Not while the
    // program is missing, installing or broken: that says nothing about the sign-in.
    if (!via && !unsure && !justOut && (prev ?? got?.via) === 'plan' && !this.lost.has(a)) this.signInFailed(a, 'plan');
    // Signed in again: seen go from nothing to connected (or, after a restart, a sign-in with no saved list, which
    // is dropped when it goes). A turn that works clears it too (signInWorked).
    if (via && this.lost.get(a)?.via === 'plan' && (prev === '' || (prev === undefined && !got))) this.clearLost(a);
    if (changed || (got && got.via !== via)) {
      if (got && got.via !== via) {
        for (const m of got.list) this.seen.set(a + ':' + m.id, m.label);
        this.models.delete(a);
        this.saveModels();
        this.d.onModels?.(a);
      }
      this.asked.delete(a);
      this.failed.delete(a);
      this.failStreak.delete(a);
      this.authStopped.delete(a);
    }
    if (changed) this.d.onConnection?.(a, via);
    if (via) void this.refreshModels(a, changed);
  }

  private find(name: string) {
    return (this.d.find || findProgram)(name);
  }

  get default(): AgentId {
    const a = this.d.store.data.settings?.defaultAgent;
    return isAgent(a) ? a : DEFAULT_AGENT;
  }

  setDefault(a: AgentId) {
    this.d.store.data.settings = { ...this.d.store.data.settings, defaultAgent: a };
    this.d.store.changed();
  }

  /** The API key saved for an agent, if any. Your own API's keys are per endpoint (endpointKeys). */
  async key(a: AgentId): Promise<string | undefined> {
    if (a === 'claude' || a === 'custom') return undefined;
    return (await this.d.secrets.get(KEY_OF[a])) || undefined;
  }

  /** Your own API's endpoints, as saved in settings. */
  get endpoints(): ApiEndpoint[] {
    return this.d.store.data.settings?.apiEndpoints || [];
  }

  /** Each endpoint's key from the Keychain, by endpoint id. */
  async endpointKeys(): Promise<Record<string, string | undefined>> {
    const out: Record<string, string | undefined> = {};
    for (const ep of this.endpoints) out[ep.id] = (await this.d.secrets.get(endpointKey(ep.id))) || undefined;
    return out;
  }

  /** `ended`: the file the Terminal command writes when it's over. Signed in already, only that says it's done. */
  private wait(a: AgentId, what: 'sign-in' | 'install', ended?: string | void) {
    this.waiting.set(a, { what, until: Date.now() + 10 * 60 * 1000, ...(ended ? { ended, again: this.via.get(a) === 'plan' } : {}) });
  }

  /** The sign-in in Terminal ended (done, or given up there): look at the program afresh. */
  private checkEnded(a: AgentId) {
    const w = this.waiting.get(a);
    if (!w?.ended) return;
    let code: string;
    try {
      code = fs.readFileSync(w.ended, 'utf8').trim();
    } catch {
      return; // still going
    }
    if (!code) return;
    fs.rmSync(w.ended, { force: true });
    this.waiting.delete(a);
    if (a === 'claude') this.d.claudeForget?.();
    if (a === 'grok') grokAuthForget();
    if (code === '0') this.clearLost(a);
  }

  /**
   * Notes who a plan is signed in with. Another account or organization is another plan: its models are asked
   * again, and what the old one had used no longer counts.
   */
  private who(a: AgentId, now: AgentAccount | undefined): { account?: AgentAccount } {
    if (!now) return {};
    const was = this.accounts.get(a);
    this.accounts.set(a, now);
    if (was && !sameAccount(was, now)) {
      this.d.onAccount?.(a);
      void this.refreshModels(a, true).catch(() => undefined);
    }
    return { account: now };
  }

  /** Asks Codex who is signed in, in the background. The row shows it on the next look. */
  private readCodexAccount() {
    const c = this.d.codex;
    // At most once a minute, so one that can't answer isn't started on every look.
    if (!c || this.codexReading || Date.now() - this.codexReadAt < 60_000) return;
    this.codexReading = true;
    this.codexReadAt = Date.now();
    c.readAccount()
      .then((acct) => acct && this.d.onChange?.('codex'))
      .catch((e) => console.log(`[agents] couldn't read the ChatGPT account: ${(e as Error).message}`))
      .finally(() => (this.codexReading = false));
  }

  private waitingFor(a: AgentId): 'sign-in' | 'install' | undefined {
    const w = this.waiting.get(a);
    if (!w || w.until < Date.now()) return undefined;
    return w.what;
  }

  async view(quick = false): Promise<AgentsView> {
    const agents = await Promise.all(AGENT_IDS.map((a) => this.one(a, quick).catch((e) => this.failedRow(a, e))));
    return { default: this.effectiveDefault(agents), agents };
  }

  /** One agent's status check threw unexpectedly: keep the rest of Settings working and offer recovery on this row. */
  private failedRow(a: AgentId, e: unknown): AgentView {
    const program = AGENTS[a].program;
    const msg = isEnoexec(e) ? friendlySpawnError(e, program) : `${program} couldn't be checked · ${(e as Error)?.message || 'try again'}`;
    return {
      id: a,
      installed: true,
      plan: false,
      key: false,
      ready: false,
      line: msg,
      tone: 'need',
      canPlan: a !== 'gemini' && a !== 'custom',
      canKey: a !== 'custom',
      broken: true,
      error: msg,
      models: this.modelsOf(a).list,
      modelsFrom: this.modelsOf(a).from,
    };
  }

  /**
   * The default you picked while it can run; otherwise the first AI that can, so nothing starts on an AI you
   * haven't connected. With none connected it stays your pick (Claude when you never picked).
   */
  private effectiveDefault(agents: AgentView[]): AgentId {
    const def = this.default;
    if (agents.find((a) => a.id === def)?.ready) return def;
    return agents.find((a) => a.ready)?.id || def;
  }

  /** The agent new projects and bots start with when none is given. */
  async defaultNow(): Promise<AgentId> {
    return (await this.view()).default;
  }

  /**
   * One agent's row. A sign-in that stopped working says so in the row (Sign-in expired) until you sign in again,
   * while its own program's status says it's still waiting on that; the chat's card reads the same field.
   */
  async one(a: AgentId, quick = false): Promise<AgentView> {
    const v = await this.row(a, quick);
    // Its own program still said "signed in" while turns failed (so nothing changed to see), and a sign-in started
    // here has now finished connected: that's the new sign-in.
    if (this.resigning.has(a) && !v.waiting && v.ready && v.plan) {
      this.resigning.delete(a);
      this.clearLost(a);
    }
    const lost = this.lost.get(a);
    if (!lost) return v;
    const out: AgentView = { ...v, expired: lost.via };
    if (!v.waiting) {
      out.line = lost.via === 'key' ? (needsNewKey(a, 'key') ? 'API key stopped working · update it to carry on' : 'Key stopped working · sign in again to carry on') : 'Sign-in expired · sign in again to carry on';
      out.tone = 'need';
    }
    return out;
  }

  private async row(a: AgentId, quick = false): Promise<AgentView> {
    const key = !!(await this.key(a));
    this.checkEnded(a);
    const shown = (via: ModelsVia, unsure = false) => {
      this.connected(a, via, unsure);
      const models = this.menuModelsOf(a, via);
      const err = this.failed.get(a);
      const checking = this.asking.has(a);
      // Whoever sees "checking" now hears when it ends, even when nothing else changed (askModels).
      if (checking) this.shownChecking.add(a);
      return { id: a, key, models: models.list, modelsFrom: models.from, ...(checking ? { modelsChecking: true } : {}), ...(err && via ? { modelsError: err } : {}) } as const;
    };
    const setup = this.d.installs?.state(a);
    if (a === 'claude') {
      const c = await this.d.claude(quick);
      const out: AgentView = { ...shown(c.ready ? (c.plan ? 'plan' : 'key') : '', !!(c.broken || c.waiting || c.error)), installed: true, plan: c.plan, key: c.key, ready: c.ready, line: c.line, tone: c.tone, canPlan: true, canKey: true, waiting: c.waiting, retry: c.retry, broken: c.broken, error: c.error, ...this.who(a, c.plan ? c.account : undefined) };
      if (out.account && out.tone === 'ok') out.line = `Connected · ${accountLine(out.account)}`;
      // Sign in again from the chat: Claude Code's sign-in is open in Terminal until it reports signed in again.
      if (c.ready && !this.lost.has(a) && !this.waiting.get(a)?.again) this.clearWait(a, 'sign-in');
      if (!c.waiting && this.waitingFor(a) === 'sign-in') Object.assign(out, { waiting: 'sign-in', line: `Finish signing in, in ${TERMINAL}`, tone: 'work' });
      if (c.ready || !setup) return c.waiting === 'install' ? { ...out, progress: { percent: c.progress, since: c.since } } : out;
      return { ...out, ...this.setupLine(a, setup), setup, ...progressOf(setup) };
    }
    if (a === 'codex') {
      const v = await this.d.openai.view();
      const installed = v.codex.state === 'ready';
      const ready = v.chatgpt || key;
      const base = shown(v.chatgpt ? 'plan' : key ? 'key' : '', !installed || v.signIn?.status === 'waiting');
      const codex = this.d.codex;
      const busy = v.signIn?.status === 'waiting';
      if (this.codexReread && !busy) {
        this.codexReread = false;
        this.codexReadAt = 0;
        if (codex) codex.account = undefined;
      }
      if (v.chatgpt && !busy && !this.d.fake && !codex?.account) this.readCodexAccount();
      const who = this.who(a, !v.chatgpt || busy ? undefined : this.d.fake ? { email: 'sam@example.com', org: ['Example Studio', 'Northwind'][this.fakeState.codexOrg % 2], plan: 'Plus plan' } : codex?.account);
      let line: string, tone: AgentView['tone'];
      if (v.signIn?.status === 'waiting') (line = 'Finish signing in, in your browser'), (tone = 'work');
      else if (v.codex.state === 'installing') (line = `Downloading Codex… ${v.codex.progress ?? 0}%`), (tone = 'work');
      else if (v.chatgpt) (line = `Connected · ${accountLine(who.account) || 'your ChatGPT plan through Codex'}`), (tone = 'ok');
      else if (key) (line = 'Connected · OpenAI API key, billed per use'), (tone = 'ok');
      else (line = v.signIn?.error || (installed ? `Not connected · Codex is on this ${MAC}` : 'Not connected · downloads Codex when you connect')), (tone = v.signIn?.error ? 'need' : '');
      return { ...base, ...who, installed, plan: v.chatgpt, ready, line, tone, canPlan: true, canKey: true, waiting: v.signIn?.status === 'waiting' ? 'sign-in' : v.codex.state === 'installing' ? 'install' : undefined, ...(v.signIn?.status !== 'waiting' && v.codex.state === 'installing' ? { progress: { percent: v.codex.progress ?? 0, since: v.codex.since } } : {}), error: v.signIn?.status === 'error' ? v.signIn.error : undefined };
    }
    if (a === 'grok') {
      const bin = this.d.fake ? (this.d.installs?.fakeInstalled('grok') ? '/fake/grok' : undefined) : await this.find('grok');
      const plan = this.d.fake ? this.fakeState.grokPlan : await grokPlanSignedIn(bin, quick);
      if (plan && !this.waiting.get(a)?.again) this.clearWait(a, 'sign-in');
      const waiting = this.waitingFor(a);
      const base = shown(!bin ? '' : plan ? 'plan' : key ? 'key' : '', !bin || waiting === 'sign-in');
      const who = this.who(a, plan && !waiting ? (this.d.fake ? { email: 'sam@example.com' } : grokWho()) : undefined);
      const version = bin ? (this.d.fake ? (process.env.SURFERS_FAKE_GROK_LEGACY === '1' && !this.d.installs?.fakeIsUpgraded('grok') ? '1.0.104' : '2.0.0') : grokVersion(bin)) : undefined;
      const legacy = isLegacyGrokVersion(version);
      const upgrade = legacy ? { label: 'Upgrade to Unified', note: `Grok CLI ${version} is on the legacy channel. Upgrade to Unified Grok Build (2.0) for multi-provider models.` } : undefined;
      if ((!bin || setup?.kind === 'upgrade') && setup) {
        return { ...base, ...this.setupLine(a, setup), setup, ...progressOf(setup), installed: !!bin, version, plan, ready: !!bin && (plan || key) && setup.state !== 'installing', canPlan: true, canKey: true, ...(upgrade ? { upgrade } : {}) };
      }
      let line: string, tone: AgentView['tone'];
      if (!bin) (line = 'Not connected · installs Grok Build when you connect'), (tone = '');
      else if (plan && waiting === 'sign-in') (line = `Finish signing in, in ${TERMINAL}`), (tone = 'work');
      else if (plan) (line = `Connected · ${who.account ? `${accountLine(who.account)} · your Grok plan` : 'your Grok Build, SuperGrok or X Premium+ plan'}`), (tone = 'ok');
      else if (key) (line = 'Connected · xAI API key, billed per use'), (tone = 'ok');
      else (line = waiting === 'sign-in' ? `Finish signing in, in ${TERMINAL}` : `Not connected · Grok Build is on this ${MAC}`), (tone = waiting === 'sign-in' ? 'work' : '');
      return { ...base, ...who, installed: !!bin, version, plan, ready: !!bin && (plan || key), line, tone, canPlan: true, canKey: true, waiting, ...(upgrade ? { upgrade } : {}) };
    }
    if (a === 'antigravity') return this.antigravityRow(key, shown, setup);
    if (isOpencodeAgent(a)) return this.opencodeRow(a, key, shown, setup);
    const bin = this.d.fake ? (process.env.SURFERS_FAKE_GEMINI !== 'missing' || this.d.installs?.fakeInstalled('gemini') ? '/fake/gemini' : undefined) : (await this.find('gemini')) || this.d.installs?.ownGemini();
    const base = shown(bin && key ? 'key' : '');
    let line: string, tone: AgentView['tone'];
    if (!bin && setup) return { ...base, ...this.setupLine(a, setup), setup, ...progressOf(setup), installed: false, plan: false, ready: false, canPlan: false, canKey: true };
    if (!bin) (line = key ? 'Not connected · install Gemini CLI to use your key' : 'Not connected · API key only, installs Gemini CLI'), (tone = key ? 'need' : '');
    else if (key) (line = 'Connected · Gemini API key, billed by Google'), (tone = 'ok');
    else (line = `Not connected · Gemini CLI is on this ${MAC}, API key only`), (tone = '');
    return { ...base, installed: !!bin, plan: false, ready: !!bin && key, line, tone, canPlan: false, canKey: true };
  }

  /** Your own agy first, else the app's copy. Fake mode: SURFERS_FAKE_AGY=installed has it from the start. */
  private async agyBin(): Promise<string | undefined> {
    if (this.d.fake) return process.env.SURFERS_FAKE_AGY === 'installed' || this.d.installs?.fakeInstalled('antigravity') ? '/fake/agy' : undefined;
    return (await this.find('agy')) || this.d.installs?.ownAgy();
  }

  private async antigravityRow(key: boolean, shown: (via: ModelsVia, unsure?: boolean) => Pick<AgentView, 'id' | 'key' | 'models' | 'modelsFrom' | 'modelsChecking' | 'modelsError'>, setup: AgentView['setup']): Promise<AgentView> {
    const a: AgentId = 'antigravity';
    const bin = await this.agyBin();
    const plan = this.d.fake ? this.fakeState.agyPlan : await agySignedIn();
    const signingIn = !!this.agySignIn;
    const base = shown(!bin ? '' : plan ? 'plan' : key ? 'key' : '', !bin || signingIn);
    const out = { ...base, installed: !!bin, plan, ready: !!bin && (plan || key), canPlan: true, canKey: true };
    if (!bin && setup) return { ...out, ...this.setupLine(a, setup), setup, ...progressOf(setup) };
    if (signingIn) return { ...out, line: 'Finish signing in, in your browser', tone: 'work', waiting: 'sign-in' };
    if (!bin) return { ...out, line: key ? 'Not connected · installs Antigravity CLI to use your key' : 'Not connected · installs Antigravity CLI when you connect', tone: '' };
    if (plan) return { ...out, line: 'Connected · your Google AI plan through Antigravity CLI', tone: 'ok' };
    if (key) return { ...out, line: 'Connected · Gemini API key, billed by Google', tone: 'ok' };
    if (this.agyError) return { ...out, line: this.agyError, tone: 'need', error: this.agyError };
    return { ...out, line: `Not connected · Antigravity CLI is on this ${MAC}`, tone: '' };
  }

  /** The app's own OpenCode, which OpenCode, OpenRouter and Your own API all run on. Fake mode: SURFERS_FAKE_OPENCODE=installed has it from the start. */
  private opencodeBin(): string | undefined {
    if (this.d.fake) return process.env.SURFERS_FAKE_OPENCODE === 'installed' || this.d.installs?.fakeInstalled('opencode') ? '/fake/opencode' : undefined;
    return this.d.installs?.ownOpencode();
  }

  /**
   * Downloads the app's OpenCode when one of the three AIs that run on it is set up and its copy is missing: a Surfers
   * update can come with a newer version than the one on disk (OPENCODE_VERSION). Messages wait for it like for any download.
   */
  async fetchOpencode(): Promise<void> {
    if (this.opencodeBin() || this.d.installs?.state('opencode')) return;
    const s = this.d.store.data.settings;
    if (s?.opencodeFree || s?.apiEndpoints?.length || (await this.key('opencode')) || (await this.key('openrouter'))) await this.install('opencode');
  }

  private async opencodeRow(a: 'opencode' | 'openrouter' | 'custom', key: boolean, shown: (via: ModelsVia, unsure?: boolean) => Pick<AgentView, 'id' | 'key' | 'models' | 'modelsFrom' | 'modelsChecking' | 'modelsError'>, setup: AgentView['setup']): Promise<AgentView> {
    const bin = this.opencodeBin();
    const installing = setup?.state === 'installing';
    if (a === 'custom') {
      const eps = this.endpoints;
      const keys = await this.endpointKeys();
      const endpoints = eps.map((ep) => ({ ...ep, key: !!keys[ep.id] }));
      const ready = !!bin && eps.length > 0;
      const base = { ...shown(ready ? 'key' : ''), installed: !!bin, plan: false, ready, canPlan: false, canKey: false, endpoints };
      if (eps.length && !bin && setup) return { ...base, ...this.setupLine(a, setup), setup, ...progressOf(setup) };
      if (!eps.length) return { ...base, line: 'Not connected · any OpenAI- or Anthropic-format URL', tone: '' };
      if (!bin) return { ...base, line: 'Not ready · install OpenCode to use your endpoints', tone: 'need', retry: true };
      return { ...base, line: `Connected · ${eps.map((e) => e.name).join(', ')}`, tone: 'ok' };
    }
    if (a === 'opencode') {
      const free = !!this.d.store.data.settings?.opencodeFree;
      const via: ModelsVia = !bin ? '' : key ? 'key' : free ? 'plan' : '';
      const base = { ...shown(via, !bin), installed: !!bin, plan: free, ready: !!bin && (key || free), canPlan: true, canKey: true };
      // OpenCode downloading for OpenRouter or Your own API isn't OpenCode being connected: only show it once you asked for it.
      if (!bin && setup && (key || free)) return { ...base, ...this.setupLine(a, setup), setup, ...progressOf(setup) };
      if (!bin) return { ...base, line: key || free ? 'Not ready · install OpenCode to use it' : 'Not connected · installs OpenCode when you connect', tone: key || free ? 'need' : '', ...(key || free ? { retry: true } : {}) };
      if (key) return { ...base, line: 'Connected · OpenCode Console key, billed per use', tone: 'ok' };
      if (free) return { ...base, line: 'Connected · OpenCode’s free models', tone: 'ok' };
      return { ...base, line: `Not connected · OpenCode is on this ${MAC}`, tone: '' };
    }
    const base = { ...shown(bin && key ? 'key' : ''), installed: !!bin, plan: false, ready: !!bin && key && !installing, canPlan: true, canKey: true };
    if (this.orSignIn) return { ...base, line: 'Finish signing in, in your browser', tone: 'work', waiting: 'sign-in' };
    if (key && !bin && setup) return { ...base, ...this.setupLine(a, setup), setup, ...progressOf(setup) };
    if (this.orError && !key) return { ...base, line: this.orError, tone: 'need', error: this.orError };
    if (!key) return { ...base, line: bin ? 'Not connected · sign in or add an OpenRouter key' : 'Not connected · installs OpenCode when you connect', tone: '' };
    if (!bin) return { ...base, line: 'Not ready · install OpenCode to use your key', tone: 'need', retry: true };
    return { ...base, line: 'Connected · OpenRouter key, billed per use', tone: 'ok' };
  }

  /** OpenRouter's browser sign-in, in the background: the key it hands over goes into the Keychain. */
  private startOpenrouterSignIn() {
    this.orSignIn?.abort();
    const ctl = new AbortController();
    this.orSignIn = ctl;
    this.orError = undefined;
    const done = async (key?: string, err?: string) => {
      if (this.orSignIn !== ctl) return;
      if (key) await this.d.secrets.set(KEY_OF.openrouter, key).catch((e) => (err = `Couldn’t save the key · ${(e as Error).message}`));
      this.orSignIn = undefined;
      this.orError = err;
      if (key && !err) {
        this.resigning.delete('openrouter');
        this.clearLost('openrouter');
        if (!this.opencodeBin()) void this.install('openrouter');
      }
      void this.one('openrouter').catch(() => undefined);
      this.d.onChange?.('openrouter');
    };
    if (this.d.fake) {
      // SURFERS_FAKE_OPENROUTER_SIGNIN=fail makes it fail; SURFERS_FAKE_SIGNIN_MS sets how long you "take" in the browser.
      const t = setTimeout(() => {
        if (process.env.SURFERS_FAKE_OPENROUTER_SIGNIN === 'fail') return void done(undefined, 'Couldn’t sign in · the sign-in was cancelled in the browser');
        void done('sk-or-v1-' + 'f'.repeat(64));
      }, Number(process.env.SURFERS_FAKE_SIGNIN_MS) || 1500);
      ctl.signal.addEventListener('abort', () => clearTimeout(t));
      return;
    }
    if (!this.d.openrouterSignIn) throw new Error('OpenRouter can’t sign in here. Paste a key instead.');
    this.d.openrouterSignIn(ctl.signal).then(
      (key) => done(key),
      (e) => done(undefined, ctl.signal.aborted ? undefined : `Couldn’t sign in · ${(e as Error).message}`),
    );
  }

  /** Antigravity's Google sign-in, in the background: agy opens your browser; the row shows it waiting. */
  private startAgySignIn(outFirst: boolean) {
    this.agySignIn?.abort();
    const ctl = new AbortController();
    this.agySignIn = ctl;
    this.agyError = undefined;
    const done = (err?: string) => {
      if (this.agySignIn !== ctl) return;
      this.agySignIn = undefined;
      this.agyError = err;
      agyForget();
      if (!err) void this.one('antigravity').catch(() => undefined);
      this.d.onChange?.('antigravity');
    };
    if (this.d.fake) {
      // SURFERS_FAKE_AGY_SIGNIN=fail makes it fail; SURFERS_FAKE_SIGNIN_MS sets how long you "take" in the browser.
      const t = setTimeout(() => {
        if (process.env.SURFERS_FAKE_AGY_SIGNIN === 'fail') return done('Couldn’t sign in · the sign-in was cancelled in the browser');
        this.fakeState.agyPlan = true;
        done();
      }, Number(process.env.SURFERS_FAKE_SIGNIN_MS) || 1500);
      ctl.signal.addEventListener('abort', () => clearTimeout(t));
      return;
    }
    if (!this.d.antigravity) throw new Error('Antigravity can’t sign in here.');
    const agy = this.d.antigravity;
    // Still signed in, agy would go on with the account it has instead of asking: so it's signed out first.
    (outFirst ? agy.signOut().then(agyForget) : Promise.resolve()).then(() => {
      if (ctl.signal.aborted) throw new Error('Stopped');
      return agy.signIn(ctl.signal);
    }).then(
      () => done(),
      (e) => done(ctl.signal.aborted ? undefined : `Couldn’t sign in · ${(e as Error).message}`),
    );
  }

  /** The row while the app installs or upgrades the program, or why it couldn't. */
  private setupLine(a: AgentId, s: NonNullable<AgentView['setup']>): Pick<AgentView, 'line' | 'tone' | 'waiting' | 'retry'> {
    const program = AGENTS[a].program;
    const up = s.kind === 'upgrade';
    if (s.state === 'installing') return { line: `${up ? 'Upgrading' : 'Installing'} ${program}…${s.progress !== undefined ? ` ${s.progress}%` : ''}`, tone: 'work', waiting: 'install' };
    return { line: `Couldn’t ${up ? 'upgrade' : 'install'} ${program} · ${s.error || 'try again'}`, tone: 'need', retry: true };
  }

  /** Stops showing "Finish signing in" once the sign-in happened. */
  private clearWait(a: AgentId, what: 'sign-in' | 'install') {
    if (this.waiting.get(a)?.what === what) this.waiting.delete(a);
  }

  /**
   * Installs the agent's program in the background; the row and the Connect sheet show progress and any error.
   * Codex is downloaded by the app. Gemini CLI too, into the app's folder. Grok Build and Claude Code (for the
   * plan, or `program`) run their makers' install scripts. Claude on an API key retries the app's own download.
   */
  async install(a: AgentId, o: { program?: boolean; upgrade?: boolean } = {}): Promise<void> {
    const inst = this.d.installs;
    if (isOpencodeAgent(a)) {
      if (!inst) throw new Error('Install OpenCode yourself, then check again.');
      void inst.install('opencode');
      return;
    }
    if (a === 'codex') {
      void this.d.openai.installCodex().catch(() => undefined);
      return;
    }
    if (a === 'claude' && !o.program && inst?.state('claude')?.state !== 'failed') {
      if (!this.d.claudeDownload) throw new Error('Install Claude Code from Settings, AI.');
      void this.d.claudeDownload();
      return;
    }
    if (!inst) throw new Error(`Install ${AGENTS[a].program} yourself, then check again.`);
    const bin = a === 'grok' && o.upgrade ? (this.d.fake ? '/fake/grok' : await this.find('grok')) : undefined;
    void inst.install(a as 'grok', { upgrade: o.upgrade, bin });
    if (a === 'antigravity') this.agyError = undefined;
  }

  /** Signs in with a plan, in the agent's own program. */
  async signIn(a: AgentId): Promise<void> {
    // Clearing auth-failure pause lets the next refresh try again once sign-in finishes.
    this.authStopped.delete(a);
    if (this.lost.has(a) && a !== 'claude') this.resigning.add(a);
    this.failStreak.delete(a);
    // Runs in the background: it may download Codex first. The row shows progress and any error.
    if (a === 'codex') {
      this.codexReread = true;
      if (this.d.fake && (await this.d.openai.chatgptSignedIn())) this.fakeState.codexOrg++;
      return void this.d.openai.startSignIn().catch(() => undefined);
    }
    if (a === 'openrouter') return this.startOpenrouterSignIn();
    if (a === 'opencode') {
      // OpenCode's free models need no account: connecting is choosing them (and installing OpenCode when it's missing).
      this.d.store.data.settings = { ...this.d.store.data.settings, opencodeFree: true };
      this.d.store.changed();
      if (!this.opencodeBin()) await this.install('opencode');
      return;
    }
    if (a === 'antigravity') {
      if (!(await this.agyBin())) throw new Error('Install Antigravity CLI first.');
      return this.startAgySignIn(this.d.fake ? false : await agySignedIn(undefined, true));
    }
    if (a === 'grok') {
      grokAuthForget();
      if (this.d.fake) {
        this.wait(a, 'sign-in');
        this.waiting.get(a)!.again = true;
        setTimeout(() => {
          if (!this.waiting.has(a)) return; // cancelled
          this.clearWait(a, 'sign-in');
          this.fakeState.grokPlan = true;
          void this.one('grok').catch(() => undefined);
          this.d.onChange?.('grok');
        }, 1500);
        return;
      }
      const bin = await this.find('grok');
      if (!bin) throw new Error('Install Grok Build first.');
      this.wait(a, 'sign-in', await this.d.terminal([bin, 'login']));
      return;
    }
    throw new Error(a === 'gemini' ? 'Gemini only works with an API key here. Google doesn’t allow other apps to use a Google sign-in.' : 'Sign in to Claude Code from Settings, AI.');
  }

  /** Stops waiting on a sign-in (Cancel). False when none was waiting. Never signs you out. */
  cancelSignIn(a: AgentId): boolean {
    if (a === 'openrouter') {
      if (!this.orSignIn) return false;
      this.orSignIn.abort();
      this.orSignIn = undefined;
      return true;
    }
    if (a === 'antigravity') {
      if (!this.agySignIn) return false;
      this.agySignIn.abort();
      this.agySignIn = undefined;
      return true;
    }
    if (this.waitingFor(a) !== 'sign-in') return false;
    this.waiting.delete(a);
    return true;
  }

  /** Signs out of the plan, in the agent's own program. A sign-in still waiting is stopped too. */
  async signOut(a: AgentId): Promise<void> {
    this.cancelSignIn(a);
    this.resigning.delete(a);
    this.signedOut(a);
    await this.programSignOut(a);
    // A look that started before this may have seen it signed in still.
    this.signedOut(a);
    this.accounts.delete(a);
  }

  private async programSignOut(a: AgentId): Promise<void> {
    if (a === 'claude') {
      if (!this.d.claudeSignOut) throw new Error('Nothing to sign out of.');
      return this.d.claudeSignOut();
    }
    if (a === 'codex') {
      if (this.d.codex) this.d.codex.account = undefined;
      return this.d.openai.signOut();
    }
    if (a === 'opencode') {
      this.d.store.data.settings = { ...this.d.store.data.settings, opencodeFree: false };
      this.d.store.changed();
      return;
    }
    if (a === 'openrouter') {
      this.orError = undefined;
      return this.d.secrets.remove(KEY_OF.openrouter);
    }
    if (a === 'grok') {
      grokAuthForget();
      if (this.d.fake) return void (this.fakeState.grokPlan = false);
      const bin = await this.find('grok');
      if (bin) await sh(bin, ['logout'], 15_000);
      grokAuthForget();
      return;
    }
    if (a === 'antigravity') {
      this.agyError = undefined;
      if (this.d.fake) return void (this.fakeState.agyPlan = false);
      try {
        await this.d.antigravity?.signOut();
      } finally {
        agyForget();
      }
      return;
    }
    throw new Error('Nothing to sign out of.');
  }

  /** The models your sign-in can use, as the agent's program last said; empty (from 'none') until it has. */
  /** Names of models seen in earlier lists, so a note about a model the list dropped can still name it. */
  private seen = new Map<string, string>();

  /** A model's name from the current list or an earlier one this run. */
  labelOf(a: AgentId, id: string): string | undefined {
    for (const m of [...this.modelsOf(a).list, ...(this.models.get(a)?.list || [])]) if (m.id === id) return m.label;
    return this.seen.get(a + ':' + id);
  }

  modelsOf(a: AgentId): { list: AgentModel[]; from: 'agent' | 'none' } {
    // Your own API's are the endpoints' own, as saved when you added them.
    if (a === 'custom') {
      const list = endpointModels(this.endpoints);
      return list.length ? { list, from: 'agent' } : { list: [], from: 'none' };
    }
    const got = this.models.get(a);
    if (got?.list.length) return { list: got.list, from: 'agent' };
    // The fake engine (demo, tests) has its sample lists from the start; SURFERS_FAKE_MODELS=none shows the empty menus.
    if (this.d.fake && process.env.SURFERS_FAKE_MODELS !== 'none') return { list: FAKE_MODELS[a], from: 'agent' };
    return { list: [], from: 'none' };
  }

  /**
   * What menus offer: the program's own list, else (Claude, while connected) the models Claude Code is known to have,
   * so the menu shows proper names instead of nothing or a raw id while Claude Code hasn't answered. Only for menus:
   * turns and Orchestrator.fitModels go by modelsOf, so nothing is moved off a model because of this stand-in.
   */
  menuModelsOf(a: AgentId, via: ModelsVia = this.via.get(a) ?? ''): { list: AgentModel[]; from: 'agent' | 'known' | 'none' } {
    const got = this.modelsOf(a);
    if (got.list.length || !via || a !== 'claude') return got;
    return { list: KNOWN_CLAUDE_MODELS, from: 'known' };
  }

  /**
   * Asks the agent's program for its models when its list is missing or a few minutes old, or always when fresh
   * (the refresh button, a sign-in change, a turn its program refused). A failed ask keeps the last list and is
   * tried again a minute later. A model menu opening asks with a shorter maxAge. Resolves to the list after the ask.
   */
  async refreshModels(a: AgentId, fresh = false, maxAge = MODELS_FOR): Promise<AgentModel[]> {
    if (a === 'custom') return this.modelsOf(a).list;
    const got = this.models.get(a);
    if (fresh) {
      this.authStopped.delete(a);
      this.failStreak.delete(a);
    }
    if (!fresh && got && Date.now() - got.at < maxAge) return got.list;
    if (!fresh && this.authStopped.has(a)) return this.modelsOf(a).list;
    if (!fresh && this.failed.has(a)) {
      const streak = this.failStreak.get(a) || 1;
      const wait = Math.min(MAX_RETRY_AFTER, RETRY_AFTER * 2 ** Math.min(streak - 1, 6));
      if (Date.now() - (this.asked.get(a) || 0) < wait) return this.modelsOf(a).list;
    }
    const asking = this.asking.get(a);
    if (asking) {
      if (fresh) this.askAgain.add(a);
      return asking;
    }
    this.asked.set(a, Date.now());
    const p = this.askModels(a);
    this.asking.set(a, p);
    return p;
  }

  private async askModels(a: AgentId): Promise<AgentModel[]> {
    let modelsChanged = false;
    let askFailed = false;
    try {
      // Asked (the refresh button, a refused turn) before anything looked: see how it's connected first.
      if (!this.via.has(a)) await this.one(a);
      const via = this.via.get(a) ?? '';
      if (!via) return this.modelsOf(a).list;
      let got: { list: AgentModel[]; version?: string } = { list: [] };
      try {
        try {
          got = await within(this.askOnce(a), this.d.askTimeout ?? ASK_TIMEOUT, AGENTS[a].program);
        } catch (e) {
          // Claude Code (and the others) sometimes start and never answer: one more try before saying it failed.
          if (!isNoAnswer((e as Error).message) || via !== this.via.get(a)) throw e;
          console.log(`[agents] ${a} didn't answer for its models, asking once more: ${(e as Error).message}`);
          await new Promise((r) => setTimeout(r, this.d.askRetryDelay ?? ASK_RETRY_DELAY));
          got = await within(this.askOnce(a), this.d.askTimeout ?? ASK_TIMEOUT, AGENTS[a].program);
        }
        this.failed.delete(a);
        this.failStreak.delete(a);
        this.authStopped.delete(a);
      } catch (e) {
        const msg = (e as Error).message;
        const prevErr = this.failed.get(a);
        console.log(`[agents] couldn't read ${a}'s models: ${msg}`);
        this.failed.set(a, msg);
        this.failStreak.set(a, (this.failStreak.get(a) || 0) + 1);
        if (isModelAuthError(msg)) this.authStopped.add(a);
        // Only broadcast a change event when the failure status actually changed, avoiding feedback-loop cascades.
        askFailed = prevErr !== msg;
      }
      // Kept only when the connection is still the one it was asked under.
      if (got.list.length && via === this.via.get(a)) {
        const before = this.models.get(a);
        for (const m of before?.list || []) this.seen.set(a + ':' + m.id, m.label);
        this.models.set(a, { at: Date.now(), via, list: got.list, ...(got.version ? { version: got.version } : {}) });
        this.saveModels();
        if (!before || !sameList(before.list, got.list)) modelsChanged = true;
      }
      return this.modelsOf(a).list;
    } finally {
      this.asking.delete(a);
      // A row went out saying "checking": tell the app it ended even when nothing else changed (the same failure
      // as last time, say), or every open menu keeps saying "Asking for its models…" until something else changes.
      const seen = this.shownChecking.delete(a);
      if (modelsChanged) this.d.onModels?.(a);
      else if (askFailed || seen) this.d.onChange?.(a);
      if (this.askAgain.delete(a) && this.via.get(a)) void this.refreshModels(a, true);
    }
  }

  /** One ask of the agent's program. Throws when it can't be asked or lists nothing. */
  private async askOnce(a: AgentId): Promise<{ list: AgentModel[]; version?: string }> {
    let got: { list: AgentModel[]; version?: string } = { list: [] };
    if (this.d.fake) got = { list: process.env.SURFERS_FAKE_MODELS === 'none' ? [] : FAKE_MODELS[a] };
    else if (a === 'claude') {
      if (!this.d.claudeModels) throw new Error("Claude Code can't be asked here");
      got = await this.d.claudeModels.ask();
    } else if (a === 'codex') {
      await this.d.openai.ready();
      if (!this.d.codex || !this.d.openai.codexPath()) throw new Error(`Codex isn’t on this ${MAC} yet`);
      got.list = await this.d.codex.models();
    } else if (a === 'grok' && this.d.grok) got.list = await this.d.grok.models(await this.key(a));
    else if (a === 'gemini' && this.d.gemini) got.list = await this.d.gemini.models(await this.key(a));
    else if (a === 'antigravity' && this.d.antigravity) got.list = await this.d.antigravity.models(await this.key(a));
    else if (a === 'opencode' && this.d.opencode) got.list = opencodeOwnModels(await this.d.opencode.models(await this.key(a)));
    else if (a === 'openrouter') got.list = await askOpenrouterModels(this.d.fx || fetch);
    if (!got.list.length) throw new Error('it listed no models');
    return got;
  }

  /** Why the AI's program couldn't list its models last time, unless that was its sign-in or it just didn't answer. */
  modelsBroke(a: AgentId): string | undefined {
    const e = this.failed.get(a);
    return e && this.via.get(a) && !this.authStopped.has(a) && !isNoAnswer(e) ? e : undefined;
  }

  /** The Claude Code version Claude's list came from. */
  get claudeModelsVersion(): string | undefined {
    return this.models.get('claude')?.version;
  }

  /** Claude's list again when due, or now when fresh or when `version` (Claude Code's, just checked) isn't the one it came from. */
  async refreshClaude(fresh = false, version?: string): Promise<AgentModel[]> {
    const was = this.models.get('claude')?.version;
    return this.refreshModels('claude', fresh || (!!version && !!was && version !== was));
  }

  /** Every connected agent's list, asked again when due: run periodically so a Mac waking from sleep catches up too. */
  async checkAll(): Promise<void> {
    await this.view(true).catch(() => undefined);
  }

  // ---------- sign-ins that stopped working ----------

  /** How the agent's sign-in stopped working ('plan' or 'key'), or nothing while it works. */
  lostSignIn(a: AgentId): 'plan' | 'key' | undefined {
    return this.lost.get(a)?.via;
  }

  /**
   * A turn (or a status check) says the agent's sign-in no longer works. `via` defaults to how it's connected now.
   * The row says Sign-in expired until you sign in again; model asks wait for that too.
   */
  signInFailed(a: AgentId, via?: 'plan' | 'key') {
    // Work that was still going when you signed out: that's the sign-out, not an expired sign-in.
    if (this.outAt.has(a) && !this.via.get(a)) return;
    const was = this.lost.get(a);
    const how = via || (this.via.get(a) === 'key' ? 'key' : 'plan');
    if (was?.via === how) return;
    this.lost.set(a, { via: how, at: Date.now() });
    this.authStopped.add(a);
    this.saveLost();
    this.d.onChange?.(a);
  }

  /** A turn on the agent worked: whatever was lost, the sign-in it has now is fine. */
  signInWorked(a: AgentId) {
    if (this.lost.has(a)) this.clearLost(a);
  }

  /** Forgets that the sign-in stopped working: you signed in again or changed the key. */
  clearLost(a: AgentId) {
    if (!this.lost.delete(a)) return;
    this.authStopped.delete(a);
    this.clearWait(a, 'sign-in');
    this.saveLost();
    this.d.onChange?.(a);
    void this.refreshModels(a, true).catch(() => undefined);
  }

  /** You signed out here (or removed the key): not connected any more, which isn't an expired sign-in. */
  signedOut(a: AgentId) {
    this.via.set(a, '');
    this.outAt.set(a, Date.now());
    if (this.lost.delete(a)) this.saveLost();
  }

  /**
   * Sign in again, from the chat's card, the model picker or Settings: the agent's own sign-in, with nothing in
   * between (Claude Code's in Terminal, ChatGPT's and Google's in your browser, Grok Build's in Terminal).
   * Gemini has only an API key, so that one is changed in the Connect sheet instead.
   */
  async signInAgain(a: AgentId): Promise<void> {
    if (needsNewKey(a, this.lost.get(a)?.via)) throw new Error(`${AGENTS[a].label} needs a new API key. Change it in Settings > AI.`);
    if (a !== 'claude') return this.signIn(a);
    this.authStopped.delete(a);
    this.failStreak.delete(a);
    if (this.d.fake) {
      this.wait(a, 'sign-in');
      this.waiting.get(a)!.again = true;
      setTimeout(() => {
        if (!this.waiting.has(a)) return; // cancelled
        fakeSignIn.expired.delete(a);
        this.clearWait(a, 'sign-in');
        void this.d.claudeSignIn?.();
        this.clearLost(a);
        this.d.onChange?.(a);
      }, Number(process.env.SURFERS_FAKE_SIGNIN_MS) || 1500);
      return;
    }
    if (!this.d.claudeSignIn) throw new Error('Sign in to Claude Code from Settings > AI.');
    this.wait(a, 'sign-in', await this.d.claudeSignIn());
    this.d.onChange?.(a);
  }

  /** Can this agent take a turn now? Checked before each lead or bot turn, so a message waits instead of failing. */
  async ready(a: AgentId): Promise<boolean> {
    return (await this.one(a, true)).ready;
  }
}
