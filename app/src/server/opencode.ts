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
 *   own OpenCode setup (if you have one) is left alone. Commands OpenCode runs go through a small shell that puts your
 *   own XDG_* back first (shellWrapper), so git, gh and the rest still find their settings.
 *
 * Checked against OpenCode 2.4.5 (Dec 2026): ACP config options `model` and `effort`, providers in V2's `providers`
 * shape with `package` and `settings.baseURL`, permission rules that make it ask over ACP, and usage_update with cost.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AgentModel, ApiEndpoint, OpencodeAgent } from '../shared/types.js';
import { TOOLS_SERVER } from './tools-server.js';

/** The OpenCode release the app installs. Pinned, so its config and ACP are the ones this file was written for. */
export const OPENCODE_VERSION = '2.4.5';

const XDG = ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME'] as const;
/** Settings in your own environment that would steer OpenCode to another config, server or key than the app's. */
const OPENCODE_ENV = ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG_CONTENT', 'OPENCODE_API_KEY', 'OPENROUTER_API_KEY', 'OPENCODE_SERVER_PASSWORD'];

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
  /** Auto mode: OpenCode's own rules decide (it asks about little); otherwise commands, edits and fetches are asked about. */
  auto?: boolean;
  /** Your MCP servers this turn has (not the app's own): their tools are asked about too, outside auto mode. */
  servers?: string[];
}

/** Turns the app's choice into what OpenCode is started with: its config, the keys' env vars and the model to pick. */
export function opencodeSetup(t: OpencodeTurn): { config: Record<string, unknown>; env: Record<string, string>; model: string } {
  // Asked over ACP, so the app's rules and cards decide (AcpEngine.answer). Auto mode leaves OpenCode's own rules.
  // MCP tools are "<server>_<tool>" to OpenCode's rules; it runs them from small scripts (Code Mode), and the question
  // carries the script, so the app sees which tools it calls (codeTools). The app's own server is never asked about.
  const servers = (t.servers || []).filter((n) => n !== TOOLS_SERVER);
  const config: Record<string, unknown> = {
    ...(t.auto ? {} : { permission: { bash: 'ask', edit: 'ask', webfetch: 'ask', ...Object.fromEntries(servers.map((n) => [`${n}_*`, 'ask'])) } }),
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
  for (const k of OPENCODE_ENV) delete env[k];
  for (const k of XDG) {
    // What commands get back (empty: it wasn't set, so they use the usual ~/.config and friends).
    env['SURFERS_' + k] = base[k] || '';
    env[k] = path.join(home, k.slice(4, -5).toLowerCase());
  }
  env.SURFERS_SHELL = base.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  env.SHELL = shell;
  env.OPENCODE_DISABLE_AUTOUPDATE = '1';
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify(setup.config);
  Object.assign(env, setup.env);
  return env;
}

/**
 * The shell OpenCode runs commands with: it puts back your own XDG_* folders (or clears them when you had none), then
 * runs your usual shell with the same arguments. Written into OpenCode's folder; rewritten if it changed.
 */
export function shellWrapper(home: string): string {
  const file = path.join(home, 'shell');
  const lines = ['#!/bin/sh', '# Runs commands for OpenCode, started by Surfers: your own folders first, then your usual shell.'];
  for (const k of XDG) lines.push(`if [ -n "$SURFERS_${k}" ]; then export ${k}="$SURFERS_${k}"; else unset ${k}; fi`);
  lines.push('unset SURFERS_XDG_DATA_HOME SURFERS_XDG_CONFIG_HOME SURFERS_XDG_CACHE_HOME SURFERS_XDG_STATE_HOME OPENCODE_CONFIG_CONTENT', 'S="${SURFERS_SHELL:-/bin/sh}"', 'export SHELL="$S"', 'unset SURFERS_SHELL', 'exec "$S" "$@"', '');
  const script = lines.join('\n');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== script) {
    fs.writeFileSync(file + '.tmp', script, { mode: 0o755 });
    fs.renameSync(file + '.tmp', file);
  }
  return file;
}

/**
 * The MCP tools an OpenCode Code Mode script calls, as the app names them (mcp__<server>__<tool>):
 * `tools.github.create_issue(…)`, `tools["my-server"]["do_it"](…)` or `tools['x'].y(…)`.
 */
export function codeTools(code: string): string[] {
  const out = new Set<string>();
  const re = /tools(?:\.([A-Za-z_$][\w$]*)|\[\s*(['"`])([^'"`]+)\2\s*\])(?:\.([A-Za-z_$][\w$]*)|\[\s*(['"`])([^'"`]+)\5\s*\])/g;
  for (const m of code.matchAll(re)) out.add(`mcp__${m[1] || m[3]}__${m[4] || m[6]}`);
  return [...out];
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
