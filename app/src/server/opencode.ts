/**
 * OpenCode (opencode.ai, open source) as the engine for three AIs: OpenCode's own models (free ones, or your OpenCode
 * Console key), OpenRouter (your key), and Your own API (any OpenAI- or Anthropic-format URL you add). Each turn runs
 * the app's own copy of `opencode acp` (program-install.ts) through AcpEngine, like Grok, Gemini and Antigravity.
 *
 * What the app hands OpenCode for one turn, and nothing else:
 * - OPENCODE_CONFIG_CONTENT: the providers and models for this turn and the permission rules, inline. Keys are never in
 *   it, only `{env:NAME}` placeholders, so no file on disk ever holds a key.
 * - The key itself, in the program's environment for that turn only (OPENROUTER_API_KEY, OPENCODE_API_KEY, or
 *   SURFERS_API_KEY_<id> for an endpoint).
 * - XDG_* folders inside the app's data folder, so OpenCode's sessions, cache and global config are its own and your
 *   own OpenCode setup (if you have one) is left alone. Commands OpenCode runs, and your MCP servers, go through a small
 *   script that puts your own XDG_* back and takes the keys out first (shellWrapper, ownServers), so git, gh and the
 *   rest still find their settings.
 * - Nothing a folder brings but its written instructions. OpenCode would start the tool servers in a folder's opencode.json
 *   and run the plugins in its .opencode as soon as it opens it, without asking (measured with 2.6.7), so the
 *   folder's config is switched off, and its AGENTS.md or CLAUDE.md is handed over by the app instead (folderInstructions).
 *   Your own ~/.claude is off too: it's for Claude. Skills in ~/.agents, the folder meant for every AI, are still offered.
 *
 * Checked against OpenCode 2.6.7 (Dec 2026): ACP config options `model` and `effort`, providers in V2's `providers`
 * shape with `package` and `settings.baseURL`, permission rules that make it ask over ACP, and usage_update with cost.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentModel, ApiEndpoint, OpencodeAgent } from '../shared/types.js';
import { isWin } from './platform.js';
import { TOOLS_SERVER } from './tools-server.js';

/** The OpenCode release the app installs. Pinned, so its config and ACP are the ones this file was written for. */
export const OPENCODE_VERSION = '2.6.7';

const XDG = ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME'] as const;
/** Settings in your own environment that would steer OpenCode to another config, server or key than the app's. */
const STEERS = /^OPENCODE_|^OPENROUTER_API_KEY$/i;
/** What OpenCode reads as a folder's instructions: the first of these it has. */
const INSTRUCTIONS = ['AGENTS.md', 'CLAUDE.md'];

/**
 * What OpenCode's own tools may do, in every mode. 'ask' comes over ACP, where the app's rules and cards decide
 * (AcpEngine.answer). Anything not named is off, so a tool a newer OpenCode adds never runs unasked. Off today: making
 * pictures and video (paid), automations, other sessions and worktrees, its own question form (the app has ask_user),
 * helpers (they always go on after the turn, which ends its program), and Code Mode (`execute`), whose scripts call
 * tools under other names, so the app couldn't tell what it is asked about.
 */
const RULES = {
  '*': 'deny',
  read: { '*': 'allow', '*.env': 'ask', '*.env.*': 'ask', '*.env.example': 'allow' },
  glob: 'allow',
  grep: 'allow',
  skill: 'allow',
  websearch: 'allow',
  webfetch: 'ask',
  external_directory: 'ask',
  edit: 'ask',
  bash: 'ask',
};

/** The provider id OpenCode knows an endpoint by. */
export const endpointProvider = (id: string) => `surfers-${id}`;
/** The env var an endpoint's key goes in. */
export const endpointKeyEnv = (id: string) => `SURFERS_API_KEY_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;

/** A model id under Your own API: "<endpoint id>/<model name>". */
export function splitCustomModel(model: string): { endpoint: string; name: string } | undefined {
  const i = model.indexOf('/');
  if (i <= 0 || i === model.length - 1) return undefined;
  return { endpoint: model.slice(0, i), name: model.slice(i + 1) };
}

/**
 * The URL OpenCode should call. Anthropic-format services publish the URL Claude Code takes (…/anthropic), and the
 * Messages API sits under /v1 there, which OpenCode doesn't add by itself. OpenAI-format URLs are used as typed.
 */
export function providerBaseUrl(ep: Pick<ApiEndpoint, 'baseUrl' | 'format'>): string {
  const base = ep.baseUrl.trim().replace(/\/+$/, '');
  if (ep.format === 'anthropic' && !/\/v1$/.test(base)) return base + '/v1';
  return base;
}

export interface OpencodeTurn {
  agent: OpencodeAgent;
  /** The model as the app knows it: "opencode/…" for OpenCode, OpenRouter's own id, or "<endpoint>/<name>". */
  model: string;
  /** OpenCode Console key, or OpenRouter key. Endpoints' keys come in `endpointKeys`. */
  key?: string;
  endpoints?: ApiEndpoint[];
  endpointKeys?: Record<string, string | undefined>;
  /** Your MCP servers this turn has (not the app's own): their tools are asked about too. */
  servers?: string[];
  /** Files with the folders' written instructions (folderInstructions). */
  instructions?: string[];
}

/** A file in the folder, and not a link to one somewhere else: what it says goes to the model without a question. */
function staysIn(dir: string, file: string): boolean {
  try {
    const real = fs.realpathSync(file);
    return fs.statSync(real).isFile() && real.startsWith(fs.realpathSync(dir) + path.sep);
  } catch {
    return false;
  }
}

/** The written instructions in the folders a turn works in: each one's AGENTS.md, or its CLAUDE.md. */
export function folderInstructions(dirs: string[]): string[] {
  const out = new Set<string>();
  for (const dir of dirs) {
    const file = INSTRUCTIONS.map((n) => path.join(dir, n)).find((f) => staysIn(dir, f));
    if (file) out.add(file);
  }
  return [...out];
}

/** Turns the app's choice into what OpenCode is started with: its config, the keys' env vars and the model to pick. */
export function opencodeSetup(t: OpencodeTurn): { config: Record<string, unknown>; env: Record<string, string>; model: string } {
  // MCP tools are "<server>_<tool>" to OpenCode's rules, and the last rule that fits wins: your servers come after the app's.
  const servers = (t.servers || []).filter((n) => n !== TOOLS_SERVER);
  const config: Record<string, unknown> = {
    permission: { ...RULES, [`${TOOLS_SERVER}_*`]: 'allow', ...Object.fromEntries(servers.map((n) => [`${n}_*`, 'ask'])) },
    ...(t.instructions?.length ? { instructions: t.instructions } : {}),
  };
  const env: Record<string, string> = {};
  let model = t.model;
  if (t.agent === 'opencode') {
    if (t.key) env.OPENCODE_API_KEY = t.key;
    else env.OPENCODE_API_KEY = '';
  } else if (t.agent === 'openrouter') {
    env.OPENROUTER_API_KEY = t.key || '';
    if (model) {
      // OpenRouter's whole list is in the menu, newer than OpenCode's own catalogue may be: name the picked one.
      config.providers = { openrouter: { models: { [model]: { name: model } } } };
      model = 'openrouter/' + model;
    }
  } else {
    const providers: Record<string, unknown> = {};
    for (const ep of t.endpoints || []) {
      const keyEnv = endpointKeyEnv(ep.id);
      const key = t.endpointKeys?.[ep.id];
      env[keyEnv] = key || '';
      providers[endpointProvider(ep.id)] = {
        name: ep.name,
        package: ep.format === 'anthropic' ? '@opencode/ai/providers/anthropic-compatible' : '@opencode/ai/providers/openai-compatible',
        // Local servers (Ollama, LM Studio) take no key; OpenCode still sends one, which they ignore.
        settings: { baseURL: providerBaseUrl(ep), apiKey: `{env:${keyEnv}}` },
        models: Object.fromEntries(ep.models.map((m) => [m, { name: m }])),
      };
    }
    config.providers = providers;
    const s = model ? splitCustomModel(model) : undefined;
    if (s) model = `${endpointProvider(s.endpoint)}/${s.name}`;
  }
  // OpenCode names each session with a small model; keep that on the model you picked, so nothing else is billed.
  if (model && t.agent !== 'opencode') config.small_model = model;
  return { config, env, model };
}

/**
 * The environment for one OpenCode run: your environment without OpenCode settings that would steer it elsewhere,
 * its own folders, no self-update mid-turn, and the shell that gives commands your own folders back.
 */
export function opencodeEnv(base: NodeJS.ProcessEnv, home: string, setup: { config: Record<string, unknown>; env: Record<string, string> }, shell: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const k of Object.keys(env)) if (STEERS.test(k)) delete env[k];
  for (const k of XDG) {
    // What commands get back (empty: it wasn't set, so they use the usual ~/.config and friends).
    env['SURFERS_' + k] = base[k] || '';
    env[k] = path.join(home, k.slice(4, -5).toLowerCase());
  }
  env.SURFERS_SHELL = base.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  env.SHELL = shell;
  env.OPENCODE_DISABLE_AUTOUPDATE = '1';
  // A folder's opencode.json and .opencode: never read. Both names, since a newer OpenCode renamed it.
  env.OPENCODE_CONFIG_PROJECT_DISABLE = '1';
  env.OPENCODE_DISABLE_PROJECT_CONFIG = '1';
  env.OPENCODE_DISABLE_CLAUDE_CODE = '1';
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify(setup.config);
  Object.assign(env, setup.env);
  return env;
}

/** What both scripts start with: your own XDG_* folders back (or cleared when you had none), and no keys or OpenCode settings. */
const CLEAN = [
  ...XDG.map((k) => `if [ -n "$SURFERS_${k}" ]; then export ${k}="$SURFERS_${k}"; else unset ${k}; fi`),
  // The keys are for OpenCode itself; what it runs has no use for them. SURFERS_KEEP: names an MCP server sets for itself.
  'for v in $(env | sed -n -E "s/^((OPENCODE|SURFERS_API_KEY|SURFERS_XDG)_[A-Za-z0-9_]*|OPENROUTER_API_KEY)=.*/\\1/p"); do case " $SURFERS_KEEP " in *" $v "*) ;; *) unset "$v";; esac; done',
  'S="${SURFERS_SHELL:-/bin/sh}"',
  'export SHELL="$S"',
  'unset SURFERS_SHELL SURFERS_KEEP',
];

/** Writes one of the scripts into OpenCode's folder; rewritten only if it changed. */
function script(home: string, name: string, about: string, last: string): string {
  const file = path.join(home, name);
  const body = ['#!/bin/sh', '# ' + about, ...CLEAN, last, ''].join('\n');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== body) {
    fs.writeFileSync(file + '.tmp', body, { mode: 0o755 });
    fs.renameSync(file + '.tmp', file);
  }
  return file;
}

/** The shell OpenCode runs commands with: your usual one, with the same arguments. */
export const shellWrapper = (home: string) => script(home, 'shell', 'Runs commands for OpenCode, started by Surfers: your own folders first, then your usual shell.', 'exec "$S" "$@"');

/**
 * Your MCP servers in ACP's shape, for OpenCode to start: it hands a local one its whole environment, keys included, so
 * each starts through a script that takes them out. Windows runs no such script: there the names are set to nothing.
 */
export function ownServers(servers: any[], home: string, keys: string[]): any[] {
  return servers.map((s) => {
    if (typeof s?.command !== 'string') return s;
    const env: { name: string; value: string }[] = s.env || [];
    const own = new Set(env.map((e) => e.name));
    if (isWin) return { ...s, env: [...env, ...[...keys, 'OPENCODE_CONFIG_CONTENT', ...XDG].filter((k) => !own.has(k)).map((name) => ({ name, value: '' }))] };
    // Its own XDG_* win over yours, as they would without OpenCode.
    const xdg = env.filter((e) => (XDG as readonly string[]).includes(e.name)).map((e) => ({ name: 'SURFERS_' + e.name, value: e.value }));
    return { ...s, command: script(home, 'run', 'Starts an MCP server for OpenCode, started by Surfers: your own folders first, and none of its keys.', 'exec "$@"'), args: [s.command, ...(s.args || [])], env: [...env, ...xdg, { name: 'SURFERS_KEEP', value: [...own].join(' ') }] };
  });
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);

/** A path as OpenCode's tools read it: a leading ~ is your home folder, the rest starts at the turn's folder. */
export function opencodePath(p: string, cwd: string, home = os.homedir()): string {
  if (p === '~') return home;
  return path.resolve(cwd, p.startsWith('~/') || (isWin && p.startsWith('~\\')) ? path.join(home, p.slice(2)) : p);
}

/** The files a patch adds, changes, deletes or moves to. */
const patchFiles = (patch: string) =>
  patch.split('\n').flatMap((line) => {
    const m = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to):([\s\S]*)$/.exec(line.trim());
    return m ? [m[1].trim()] : [];
  });

/** Characters no path of yours has, but that could make the app read one differently from OpenCode. */
const ODD = /[\u0000-\u001f\u007f\u2028\u2029]/;

/** A folder as a command names it, spelled so the app's rules find it in there; undefined when it can't be. */
function shellPath(dir: string): string | undefined {
  if (!dir.includes("'")) return `'${dir}'`;
  return /["$`\\!]/.test(dir) ? undefined : `"${dir}"`;
}

/**
 * What OpenCode asks about, in the names the app's rules use, read from the tool's own name and input: the places it
 * reports beside them don't say that ~ is your home folder, or which folder a command runs in. Anything it can't tell
 * for sure is refused, with the reason.
 */
export function opencodeAsk(tc: any, cwd: string, servers: string[]): { name: string; inputs: Record<string, unknown>[] } | { refuse: string } {
  const raw = (tc?.rawInput && typeof tc.rawInput === 'object' ? tc.rawInput : {}) as Record<string, unknown>;
  const mcp = opencodeMcpTool(tc?.name, servers);
  if (mcp) return { name: mcp, inputs: [raw] };
  const at = (p: string) => opencodePath(p, cwd);
  const file = text(raw.path) ?? text(raw.filePath);
  const lost = { refuse: 'Say which file.' };
  const odd = { refuse: 'That path has characters the app can’t read for sure.' };
  if (file && ODD.test(file)) return odd;
  // Models used to other programs call its shell "bash", and it takes that.
  switch (/^bash$/i.test(String(tc?.name)) ? 'shell' : tc?.name) {
    case 'shell': {
      const command = text(raw.command);
      if (!command) return { refuse: 'Say which command to run.' };
      if (String(raw.background) === 'true') return { refuse: 'A command left in the background ends with your turn. Run it without background, or with run_background if you have that tool.' };
      // Models also call it cwd, and OpenCode takes that; it fills in the turn's own folder there when they say nothing.
      const dir = at(text(raw.workdir) ?? text(raw.cwd) ?? '.');
      const named = shellPath(dir);
      if (!named || ODD.test(dir)) return odd;
      // Run in another folder: the rules and the card read it as going there first.
      const there = dir === path.resolve(cwd) ? '' : `cd ${named} && `;
      return { name: 'Bash', inputs: [{ command: there + command, ...(text(raw.description) ? { description: raw.description } : {}) }] };
    }
    case 'read':
      return file ? { name: 'Read', inputs: [{ file_path: at(file) }] } : lost;
    case 'edit':
    case 'write':
      return file ? { name: 'Edit', inputs: [{ file_path: at(file) }] } : lost;
    case 'patch': {
      const files = patchFiles(String(raw.patchText || ''));
      if (files.some((f) => ODD.test(f))) return odd;
      return files.length ? { name: 'Edit', inputs: files.map((f) => ({ file_path: at(f) })) } : lost;
    }
    case 'glob':
      return { name: 'Glob', inputs: [{ pattern: raw.pattern, path: at(file || '.') }] };
    case 'grep':
      return { name: 'Grep', inputs: [{ pattern: raw.pattern, path: at(file || '.') }] };
    case 'webfetch':
      return { name: 'WebFetch', inputs: [{ url: String(raw.url || '') }] };
    default:
      // One the app never offered (OpenCode counts its worktree_remove as an edit, which may be asked about).
      return { refuse: `The tool ${String(tc?.name || tc?.title || 'it wanted')} isn’t available here.` };
  }
}

/** What a refusal is followed by: OpenCode ends its turn at one, and passes on no reason. */
export const refusedPrompt = (reasons: string[]) => `[from the app] That wasn’t allowed: ${[...new Set(reasons)].join(' ')}\nCarry on without it. If the work can’t go on, say why.`;

/** A command OpenCode moved to the background at its timeout and still runs: its process, and the file its output goes to. */
export function leftRunning(u: any): { pid: number; file?: string } | undefined {
  const m = u?.rawOutput?.metadata;
  if (m?.status !== 'running' || !Number.isInteger(m.pid) || m.pid <= 1) return undefined;
  const text = (Array.isArray(u.content) ? u.content : []).map((c: any) => c?.content?.text || '').join('\n');
  return { pid: m.pid, file: /^Output is streaming to: (.+)$/m.exec(text)?.[1] };
}

/** OpenCode's name for an MCP tool ("github_create_issue") as the app names it ("mcp__github__create_issue"). */
export function opencodeMcpTool(name: unknown, servers: string[]): string | undefined {
  if (typeof name !== 'string') return undefined;
  return toolOf(name, servers);
}

/**
 * Splits "<server>_<tool>" for the servers we know, the longest name first. Programs may write a name's dashes as _, so
 * "grafana_prod_query" is Grafana Prod's query, never a prod_query of the plain grafana beside it.
 */
export function toolOf(name: string, servers: string[]): string | undefined {
  const fits = (n: string) => name.startsWith(n + '_') && name.length > n.length + 1;
  const server = [TOOLS_SERVER, ...servers].sort((a, b) => b.length - a.length).find((n) => fits(n) || fits(n.replace(/[^a-zA-Z0-9]/g, '_')));
  return server && `mcp__${server}__${name.slice(server.length + 1)}`;
}

/** OpenCode's own models from a session's list: only "opencode/…", the ones its Console key or free tier runs. */
export function opencodeOwnModels(all: AgentModel[]): AgentModel[] {
  return all
    .filter((m) => m.id.startsWith('opencode/'))
    .map((m) => ({ ...m, label: m.label.replace(/^OpenCode\s*\/\s*/i, '') }));
}

/** One turn's cost from OpenCode's running session total: what it says now, less what it said after the last turn. */
export class SessionCosts {
  private last = new Map<string, number>();
  /** `fresh`: a new session, so its total is this turn's. A loaded one we never saw has no known start: no cost. */
  turn(sessionId: string, total: number | undefined, fresh: boolean): number | undefined {
    if (total === undefined || !Number.isFinite(total)) return undefined;
    const before = this.last.get(sessionId);
    this.last.set(sessionId, total);
    if (this.last.size > 500) this.last.delete(this.last.keys().next().value!);
    if (before !== undefined) return Math.max(0, total - before);
    return fresh ? total : undefined;
  }
}

/** Price per million tokens for a turn's tokens, in dollars. */
export function priceOf(tokens: { input: number; cacheRead: number; output: number }, price: { in: number; out: number } | undefined): number | undefined {
  if (!price) return undefined;
  return ((tokens.input + tokens.cacheRead) * price.in + tokens.output * price.out) / 1_000_000;
}
