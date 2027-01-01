/**
 * The MCP server library from Settings: servers you add once (with their secrets in the Keychain),
 * then switch on per project or bot. Agents get them through the Agent SDK's `mcpServers` option.
 *
 * The app also checks each server itself, with the MCP client SDK, to show a health dot and list
 * its tools so you can set Allow, Ask or Block per tool.
 */
// The MCP client SDK is loaded when a server is first checked (probeServer), not at start (over 100 ms).
import fs from 'node:fs';
import type { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
let HttpErrorClass: typeof StreamableHTTPError | undefined;
import type { FoundMcpView, McpCatalogView, McpLimit, McpServer, McpTool, McpToolRule, McpUseBy, Project } from '../shared/types.js';
import { ACCOUNT_MAX, LIMITS, accountsOf, appName, limitOf, toolRule } from '../shared/app-accounts.js';
import { HttpError, Store, newId } from './store.js';
import type { Secrets } from './secrets.js';
import { toolEnv } from './sandboxes.js';
import { CATALOG, catalogEntry, catalogSite } from './mcp-catalog.js';
import { alreadyHave, findToolServers, foundView, sharedLines } from './mcp-import.js';
import { CALLBACK_PORTS, McpOAuth, NeedsSignIn, redirectUri, type SignInTarget } from './mcp-oauth.js';
import type { GoogleBroker } from './google-relay.js';
import { GRAFANA_READ_ONLY, GrafanaProgram, checkGrafana, grafanaEnv, grafanaHost, grafanaSettings, grafanaUrl, type GrafanaInput } from './grafana-mcp.js';
import { findProgramFile, MAC } from './platform.js';

const GOOGLE_CLIENT = 'mcp:google-client' as const;

const USE_BY: McpUseBy[] = ['all', 'tasks', 'lead'];
const RULES: McpToolRule[] = ['allow', 'ask', 'block'];
/** The app's own in-process server. Nobody else may take its name. */
const RESERVED = ['surfers', 'ao'];
const CHECK_TIMEOUT = 20_000;

/** What the Agent SDK takes for one server, with secrets filled in. Matches its stdio / http / sse configs. */
export type McpRunConfig =
  | { type: 'stdio'; command: string; args: string[]; env: Record<string, string> }
  | { type: 'http' | 'sse'; url: string; headers: Record<string, string> };

export interface McpAddInput {
  name?: string;
  kind?: string;
  url?: string;
  transport?: string;
  /** Local servers: one command line, like `npx -y @scope/server --flag`. */
  commandLine?: string;
  command?: string;
  args?: string[];
  /** Remote servers: a bearer token, sent as the Authorization header. */
  token?: string;
  /** Header names (remote) or environment variable names (local), with their values. */
  secrets?: Record<string, string>;
  useBy?: string;
  onByDefault?: boolean;
  /** Sign in instead of a token (see McpServer.auth). */
  auth?: 'oauth' | 'github';
  catalogId?: string;
}

/** Another account of an app you have: its name, and one for the account you had when that has none yet. */
export interface AccountInput {
  account?: string;
  current?: string;
  limit?: string;
}

/** Which account a gallery sheet is about: one you have (`server`), or a new one (`account`). */
export type AccountPick = AccountInput & { server?: string };

/** What add() needs to know about an account, worked out before anything is saved. */
interface NewAccount {
  account: string;
  app: string;
  key: string;
  limit: McpLimit;
  group?: string;
  /** The account you had, and its name from now on. */
  first?: { server: McpServer; account: string };
}

export interface McpPatch {
  name?: string;
  account?: string;
  limit?: string;
  url?: string;
  commandLine?: string;
  token?: string;
  secrets?: Record<string, string>;
  useBy?: string;
  onByDefault?: boolean;
  newTools?: string;
  rules?: Record<string, string>;
}

/** Splits a command line the way a shell would for plain words and quotes. No variables, pipes or globs. */
export function splitCommand(line: string, win = process.platform === 'win32'): string[] {
  // Windows paths are full of backslashes (C:\tools\server.exe), so there a backslash only escapes a quote or a space.
  const escapes = (next: string) => !win || next === '"' || next === "'" || /\s/.test(next);
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < line.length && (!win || line[i + 1] === '"')) cur += line[++i];
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (c === '\\' && i + 1 < line.length && escapes(line[i + 1])) {
      cur += line[++i];
      has = true;
    } else if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
    }
  }
  if (quote) throw new HttpError(400, 'The command has an unclosed quote');
  if (has || cur) out.push(cur);
  return out;
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'server';
}

/** One part of an account's key: single dashes only, so `mcp__<key>__<tool>` always splits in the right place. */
function keyPart(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** "Grafana" and "Non-prod" → "grafana-non-prod", so the account is in every tool's name. The app's part gives way first. */
function accountKey(app: string, account: string): string {
  const end = keyPart(account) || 'account';
  return `${(keyPart(app) || 'app').slice(0, Math.max(4, 31 - end.length)).replace(/-+$/, '')}-${end}`;
}

function cleanAccount(name: unknown, what = 'the account'): string {
  const v = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!v) throw new HttpError(400, `Name ${what}, like Prod`);
  if (v.length > ACCOUNT_MAX) throw new HttpError(400, `Keep the name to ${ACCOUNT_MAX} characters`);
  // Agents read these names as part of their rules, so they stay plain words.
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._/&+-]*$/u.test(v)) throw new HttpError(400, 'Use letters, digits, spaces and - . _ / & + in the name');
  return v;
}

function cleanLimit(v: unknown): McpLimit {
  if (!LIMITS.includes(v as McpLimit)) throw new HttpError(400, 'A limit is all, ask or read');
  return v as McpLimit;
}

function secretName(id: string, key: string) {
  return `mcp:${id}:${key}` as const;
}

function cleanKey(k: string): string {
  const v = String(k || '').trim();
  if (!/^[A-Za-z_][\w-]*$/.test(v)) throw new HttpError(400, `"${v}" can't be a secret name. Use letters, digits, - and _.`);
  return v;
}

/** `mcp__github__search_issues` → key "github", tool "search_issues". */
export function parseToolName(name: string): { key: string; tool: string } | null {
  const m = name.match(/^mcp__([a-z0-9_-]+?)__(.+)$/);
  return m ? { key: m[1], tool: m[2] } : null;
}

/**
 * A local server's command as an agent's program can start it. On Windows npx, uvx and friends are script wrappers
 * (npx.cmd), which nothing starts by a bare name: they go through cmd.exe, by their full path. Unchanged on a Mac.
 */
export function winCommand(
  command: string,
  args: string[],
  find: (name: string) => string | undefined = findProgramFile,
  win = process.platform === 'win32',
  exists: (file: string) => boolean = fs.existsSync,
): { command: string; args: string[] } {
  if (!win) return { command, args };
  const file = /[\\/]/.test(command) ? command : find(command);
  if (!file) return { command, args };
  // npx and npm are thin wrappers around a Node script next to node.exe. Started as Node itself they skip cmd.exe,
  // which cuts a line at the first space in "C:\Program Files" once an argument has quotes too, and splits on & | ^ %.
  const npm = /^(.*)[\\/](npx|npm)\.cmd$/i.exec(file);
  if (npm) {
    const node = `${npm[1]}\\node.exe`;
    const cli = `${npm[1]}\\node_modules\\npm\\bin\\${npm[2].toLowerCase()}-cli.js`;
    if (exists(node) && exists(cli)) return { command: node, args: [cli, ...args] };
  }
  return /\.(cmd|bat)$/i.test(file) ? { command: process.env.comspec || 'cmd.exe', args: ['/d', '/c', file, ...args] } : { command: file, args };
}

export class McpLibrary {
  /** Set by tests to swap the network check. */
  probe: (cfg: McpRunConfig) => Promise<McpTool[]> = probeServer;
  /** Where agents reach servers you sign in to: the app's own relay, which adds a fresh token to each request. */
  relay?: { base: string; secret: string };
  readonly oauth: McpOAuth;
  /** Grafana's own server, downloaded once (see grafana-mcp.ts). Tests swap it and the Grafana check. */
  grafana: GrafanaProgram;
  grafanaCheck: typeof checkGrafana = checkGrafana;
  /** Surfers' own Google sign-in through the relay, once this Mac is signed in to Surfers (main.ts sets it). */
  googleBroker: () => GoogleBroker | undefined = () => undefined;
  /**
   * Keys a running turn may still call an account by, after it was renamed or removed: key → server id. No other
   * account gets such a key, so a turn that started on one account can never end up on another's sign-in or rules.
   */
  private retired = new Map<string, string>();
  /** Accounts whose first sign-in hasn't ended, with what their app's other account was before, to undo a cancelled add. */
  private adding = new Map<string, { firstId: string; was: Pick<McpServer, 'name' | 'key' | 'account' | 'app' | 'group'> } | null>();

  constructor(
    private store: Store,
    private secrets: Secrets,
    private githubToken: () => Promise<string | undefined> = async () => undefined,
  ) {
    this.oauth = new McpOAuth(secrets);
    this.grafana = new GrafanaProgram(store.dir);
    // A sign-in can't survive a restart: its listener is gone.
    for (const s of this.servers) delete s.signIn;
  }

  get servers(): McpServer[] {
    return (this.store.data.mcpServers ||= []);
  }

  get(id: string): McpServer {
    const s = this.servers.find((x) => x.id === id);
    if (!s) throw new HttpError(404, 'No such MCP server');
    return s;
  }

  /** Which secrets are saved, per server, without their values. */
  async secretsSet(): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    for (const s of this.servers) {
      out[s.id] = [];
      for (const k of s.secrets) if (await this.secrets.get(secretName(s.id, k))) out[s.id].push(k);
    }
    return out;
  }

  /* ───────── Several accounts of one app (shared/app-accounts.ts) ───────── */

  /** Checks the names of a new account before anything is asked of the service or saved. */
  private planAccount(have: McpServer[], input: AccountInput): NewAccount {
    const app = appName(have[0]);
    const account = cleanAccount(input.account, 'the new account');
    const bare = have.find((x) => !x.account);
    const first = bare && { server: bare, account: cleanAccount(input.current, `the ${app} you have`) };
    const names = [...have.filter((x) => x !== bare).map((x) => x.account!), ...(first ? [first.account] : [])];
    if (names.some((n) => n.toLowerCase() === account.toLowerCase())) throw new HttpError(409, `You already have ${app} ${account}. Give this one another name.`);
    if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) throw new HttpError(409, `You already have ${app} ${first!.account}. Give it another name.`);
    if (first) this.freeName(`${app} ${first.account}`, first.server.id);
    this.freeName(`${app} ${account}`);
    return {
      app,
      account,
      key: this.freeKey(accountKey(app, account)),
      limit: input.limit === undefined ? 'all' : cleanLimit(input.limit),
      ...(have[0].catalogId ? {} : { group: have[0].group || have[0].id }),
      ...(first ? { first } : {}),
    };
  }

  private freeName(name: string, own?: string) {
    if (this.servers.some((x) => x.id !== own && x.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, `You already have a server called ${name}`);
  }

  /** Gives an account its name, and its tools the name that says so. */
  private nameAccount(s: McpServer, app: string, account: string) {
    s.app = app;
    s.account = account;
    s.name = `${app} ${account}`;
    this.rekey(s, this.freeKey(accountKey(app, account), s.id));
  }

  private rekey(s: McpServer, key: string) {
    if (s.key === key) return;
    const old = s.key;
    if (this.turnsRunning()) this.retired.set(old, s.id);
    this.retired.delete(key);
    s.key = key;
    // What you allowed for a task stays with this account, and never passes to one that takes its old name.
    for (const t of this.store.data.tasks) if (t.allowedTools) t.allowedTools = t.allowedTools.map((n) => (parseToolName(n)?.key === old ? `mcp__${key}__${parseToolName(n)!.tool}` : n));
  }

  private turnsRunning(): boolean {
    return this.store.data.tasks.some((t) => t.busy) || this.store.data.projects.some((p) => p.leadBusy);
  }

  /**
   * The server a tool's key means: one you have, null for one that was removed while a turn still had it, undefined
   * for a key that was never the library's. Some AIs' programs write a key's dashes as _.
   */
  private byKey(key: string): McpServer | null | undefined {
    const exact = this.servers.find((s) => s.key === key);
    if (exact) return exact;
    const id = this.retired.get(key);
    if (id) return this.servers.find((s) => s.id === id) || null;
    const loose = this.servers.filter((s) => s.key.replace(/-/g, '_') === key);
    return loose.length === 1 ? loose[0] : undefined;
  }

  /** A tool's name with its server's key as it is now, so a rename in the middle of a turn keeps what you allowed. */
  toolNameNow(fullName: string): string {
    const t = parseToolName(fullName);
    const s = t && this.byKey(t.key);
    return s ? `mcp__${s.key}__${t.tool}` : fullName;
  }

  /** The account a step or question is about, for apps with several: "Grafana Prod". */
  accountName(fullName: string): string | undefined {
    const t = parseToolName(fullName);
    const s = t && this.byKey(t.key);
    return s && s.account ? s.name : undefined;
  }

  /** Another account of a server you added yourself: the same address or command, with its own secrets. */
  async addAccount(id: string, input: AccountInput & Pick<McpAddInput, 'url' | 'commandLine' | 'token' | 'secrets'>): Promise<McpServer> {
    const s = this.get(id);
    if (s.catalogId) throw new HttpError(400, `Add another ${appName(s)} account from the gallery`);
    const plan = this.planAccount(accountsOf(s, this.servers), input);
    const parts = s.kind === 'local' && input.commandLine === undefined ? { command: s.command, args: s.args } : { commandLine: input.commandLine };
    return this.add(
      { kind: s.kind, url: input.url ?? s.url, transport: s.transport, ...parts, token: input.token, secrets: input.secrets, useBy: s.useBy, onByDefault: false, ...(s.auth === 'oauth' && !input.token ? { auth: 'oauth' as const } : {}) },
      plan,
    );
  }

  /** Takes back an account whose sign-in you cancelled, and the name its app's other account got for it. */
  private async undoAdd(id: string) {
    const undo = this.adding.get(id);
    this.adding.delete(id);
    await this.remove(id);
    const first = undo && this.servers.find((x) => x.id === undo.firstId);
    if (!first || accountsOf(first, this.servers).length > 1) return;
    const { key, ...was } = undo.was;
    for (const k of ['account', 'app', 'group'] as const) delete first[k];
    Object.assign(first, was);
    this.rekey(first, this.freeKey(key, first.id));
    this.store.changed();
  }

  async add(input: McpAddInput, acct?: NewAccount): Promise<McpServer> {
    const name = acct ? `${acct.app} ${acct.account}` : String(input.name || '').trim();
    if (!name) throw new HttpError(400, 'Give the server a name');
    this.freeName(name);
    const kind = input.kind === 'local' ? 'local' : 'remote';
    const authKind = kind === 'remote' && (input.auth === 'oauth' || input.auth === 'github') ? input.auth : undefined;
    const s: McpServer = {
      id: newId('mcp'),
      name,
      key: this.freeKey(acct ? acct.key : slug(name)),
      kind,
      secrets: [],
      useBy: USE_BY.includes(input.useBy as McpUseBy) ? (input.useBy as McpUseBy) : 'all',
      onByDefault: input.onByDefault ?? true,
      newTools: 'allow',
      rules: {},
      tools: [],
      status: 'checking',
      createdAt: Date.now(),
      ...(authKind ? { auth: authKind } : {}),
      ...(input.catalogId ? { catalogId: input.catalogId } : {}),
      ...(acct ? { account: acct.account, app: acct.app, ...(acct.group ? { group: acct.group } : {}), ...(acct.limit !== 'all' ? { limit: acct.limit } : {}) } : {}),
    };
    if (kind === 'remote') {
      s.url = checkUrl(input.url);
      s.transport = input.transport === 'sse' ? 'sse' : 'http';
    } else {
      const parts = input.command ? [input.command, ...(input.args || [])] : splitCommand(String(input.commandLine || '').trim());
      if (!parts.length || !parts[0]) throw new HttpError(400, 'Type the command that starts the server');
      s.command = parts[0];
      s.args = parts.slice(1);
    }
    const values: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.secrets || {})) if (String(v).length) values[cleanKey(k)] = String(v);
    const token = String(input.token || '').trim();
    if (token && kind === 'remote') values.Authorization = /^(bearer|basic|token)\s/i.test(token) ? token : 'Bearer ' + token;
    for (const [k, v] of Object.entries(values)) {
      await this.secrets.set(secretName(s.id, k), v);
      s.secrets.push(k);
    }
    this.servers.push(s);
    const first = acct?.first;
    const was = first && { firstId: first.server.id, was: { name: first.server.name, key: first.server.key, account: first.server.account, app: first.server.app, group: first.server.group } };
    if (acct?.group) for (const x of this.servers) if (x.id === acct.group) x.group = acct.group;
    if (first) this.nameAccount(first.server, acct.app, first.account);
    if (authKind === 'oauth') {
      if (acct) this.adding.set(s.id, was || null);
      // Nothing to check until you've signed in.
      s.status = 'needs-auth';
      s.error = 'Sign in to use this server';
      this.store.changed();
      return s;
    }
    this.store.changed();
    void this.check(s.id);
    return s;
  }

  /* ───────── Gallery and sign-in ───────── */

  async catalog(): Promise<McpCatalogView> {
    return {
      entries: CATALOG,
      googleClient: !!(await this.googleClient()),
      googleRelay: !!this.googleBroker(),
      googleRedirect: redirectUri(CALLBACK_PORTS[0]),
      github: !!(await this.githubToken().catch(() => undefined)),
    };
  }

  private async googleClient(): Promise<{ client_id: string; client_secret?: string } | undefined> {
    const raw = await this.secrets.get(GOOGLE_CLIENT);
    if (!raw) return undefined;
    try {
      const v = JSON.parse(raw);
      return v && typeof v.client_id === 'string' ? v : undefined;
    } catch {
      return undefined;
    }
  }

  /** Your own Google OAuth client, for the Google servers. Empty clears it. */
  async setGoogleClient(clientId: string, clientSecret: string): Promise<{ ok: true }> {
    const id = String(clientId || '').trim();
    const secret = String(clientSecret || '').trim();
    if (!id) {
      await this.secrets.remove(GOOGLE_CLIENT);
      return { ok: true };
    }
    if (!/\.apps\.googleusercontent\.com$/.test(id)) throw new HttpError(400, 'A Google client ID ends in .apps.googleusercontent.com');
    await this.secrets.set(GOOGLE_CLIENT, JSON.stringify({ client_id: id, ...(secret ? { client_secret: secret } : {}) }));
    return { ok: true };
  }

  /**
   * Adds a gallery entry (or finds the one you added before) and starts its sign-in.
   * `site` picks the region for entries that have several (Datadog); picking another one than before
   * moves the server there and drops the old sign-in.
   */
  async addFromCatalog(catalogId: string, opts: AccountPick & { onByDefault?: boolean; site?: string } = {}): Promise<{ server: McpServer; url?: string }> {
    const c = catalogEntry(catalogId);
    if (!c) throw new HttpError(404, 'No such server in the gallery');
    let site;
    try {
      site = catalogSite(c, opts.site);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const url = site?.url || c.url;
    if (c.auth === 'later') throw new HttpError(400, `${c.name} doesn't let apps like this one connect yet`);
    if (c.auth === 'google' && !this.googleBroker() && !(await this.googleClient())) throw new HttpError(400, 'Sign in to Surfers in Settings, Account first');
    if (c.auth === 'github' && !(await this.githubToken().catch(() => undefined))) throw new HttpError(400, 'Sign in to GitHub under Accounts first');
    let s = this.pickAccount(c.id, opts);
    if (opts.account !== undefined && c.auth === 'github') throw new HttpError(400, 'GitHub uses the one GitHub sign-in on your computer. For a second account, use Paste a URL with a token of its own.');
    if (opts.account !== undefined) {
      s = await this.add({ kind: 'remote', url, auth: 'oauth', catalogId: c.id, onByDefault: false }, this.planAccount(this.servers.filter((x) => x.catalogId === c.id), opts));
    } else if (!s) {
      let name = c.name;
      for (let i = 2; this.servers.some((x) => x.name.toLowerCase() === name.toLowerCase()); i++) name = `${c.name} ${i}`;
      s = await this.add({ name, kind: 'remote', url, auth: c.auth === 'github' ? 'github' : 'oauth', catalogId: c.id, onByDefault: opts.onByDefault ?? true });
    } else if (s.kind === 'local') {
      // A Grafana added with its form, switching to Grafana Cloud's sign-in.
      for (const k of s.secrets) await this.secrets.remove(secretName(s.id, k));
      s.secrets = [];
      s.kind = 'remote';
      s.url = url;
      s.transport = 'http';
      s.auth = 'oauth';
      delete s.command;
      delete s.args;
      delete s.address;
      s.tools = [];
      s.status = 'needs-auth';
      s.error = 'Sign in to use this server';
      this.store.changed();
    } else if (site && opts.site && s.url !== url) {
      await this.oauth.signOut(s.id);
      s.url = url;
      s.tools = [];
      s.status = 'needs-auth';
      s.error = 'Sign in to use this server';
      this.store.changed();
    }
    if (s.auth === 'github') return { server: s };
    const id = s.id;
    const r = await this.signIn(id).catch(async (e) => {
      // A new account whose sign-in can't even start was never there.
      if (opts.account !== undefined) await this.undoAdd(id);
      throw e;
    });
    return { server: s, url: r.url };
  }

  /** The gallery account a request is about: the one it names, or the only one there is. None for a new account. */
  private pickAccount(catalogId: string, opts: AccountPick): McpServer | undefined {
    const have = this.servers.filter((x) => x.catalogId === catalogId);
    if (opts.account !== undefined) {
      if (!have.length) throw new HttpError(400, 'Connect the first account first');
      return undefined;
    }
    if (opts.server) {
      const s = have.find((x) => x.id === opts.server);
      if (!s) throw new HttpError(404, 'No such account');
      return s;
    }
    if (have.length > 1) throw new HttpError(409, `You have ${have.length} ${appName(have[0])} accounts. Say which one, or name a new one.`);
    return have[0];
  }

  /**
   * Grafana from its form: any Grafana URL (Cloud or self-hosted) with a service account token, or a username and
   * password, and an optional org ID. Checks them with Grafana, gets Grafana's server, lists its tools, and only
   * then saves, so a wrong URL or token leaves nothing behind. With `account` it's another Grafana next to the ones you
   * have. Without, the Grafana it is about (also the Cloud sign-in) switches over to these settings, keeping its tool
   * rules and projects.
   */
  async addGrafana(input: GrafanaInput & AccountPick & { onByDefault?: boolean }): Promise<{ server: McpServer }> {
    const c = catalogEntry('grafana')!;
    let s = this.pickAccount(c.id, input);
    const plan = input.account === undefined ? undefined : this.planAccount(this.servers.filter((x) => x.catalogId === c.id), input);
    let env: Record<string, string>;
    let command: string;
    let tools: McpTool[];
    try {
      const settings = grafanaSettings(input);
      await this.grafanaCheck(settings);
      env = grafanaEnv(settings);
      command = await this.grafana.ensure();
      const readOnly = (plan?.limit || (s && limitOf(s))) === 'read';
      tools = await this.probe({ type: 'stdio', command, args: readOnly ? [GRAFANA_READ_ONLY] : [], env: { PATH: toolEnv().PATH || '', ...env } });
    } catch (e) {
      throw new HttpError(400, shortError((e as Error).message || String(e)));
    }
    if (plan) {
      s = await this.add({ kind: 'local', command, args: [], secrets: env, catalogId: c.id, onByDefault: false }, plan);
    } else if (!s) {
      let name = c.name;
      for (let i = 2; this.servers.some((x) => x.name.toLowerCase() === name.toLowerCase()); i++) name = `${c.name} ${i}`;
      s = await this.add({ name, kind: 'local', command, args: [], secrets: env, catalogId: c.id, onByDefault: input.onByDefault ?? true });
    } else {
      await this.oauth.signOut(s.id).catch(() => undefined);
      for (const k of s.secrets) await this.secrets.remove(secretName(s.id, k));
      s.secrets = [];
      for (const [k, v] of Object.entries(env)) {
        await this.secrets.set(secretName(s.id, k), v);
        s.secrets.push(k);
      }
      s.kind = 'local';
      s.command = command;
      s.args = [];
      delete s.url;
      delete s.transport;
      delete s.auth;
      delete s.signIn;
    }
    s.address = grafanaHost(env.GRAFANA_URL);
    s.tools = tools;
    s.status = 'connected';
    delete s.error;
    s.checkedAt = Date.now();
    this.store.changed();
    return { server: s };
  }

  private target(s: McpServer): SignInTarget | Promise<SignInTarget> {
    const c = s.catalogId ? catalogEntry(s.catalogId) : undefined;
    if (c?.auth !== 'google') return { id: s.id, url: s.url!, scopes: c?.scopes };
    // Your own Google Cloud client wins when you saved one; otherwise Surfers' own, through the relay.
    return this.googleClient().then((client) => {
      // The broker comes along either way, to renew servers you signed in to before saving your own client.
      const broker = this.googleBroker();
      if (client) return { id: s.id, url: s.url!, scopes: c.scopes, client, google: true, broker };
      if (!broker) throw new NeedsSignIn('Sign in to Surfers in Settings, Account first');
      return { id: s.id, url: s.url!, scopes: c.scopes, google: true, broker };
    });
  }

  /** Opens the browser to sign in. Works for any remote server, not only gallery ones. */
  async signIn(id: string): Promise<{ url?: string }> {
    const s = this.get(id);
    if (s.kind !== 'remote') throw new HttpError(400, 'Only remote servers have a sign-in');
    if (s.auth === 'github') throw new HttpError(400, 'This server uses your GitHub account from Accounts');
    let t: SignInTarget;
    try {
      t = await this.target(s);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    s.auth = 'oauth';
    s.signIn = { state: 'waiting', url: '', startedAt: Date.now() };
    delete s.error;
    this.store.changed();
    try {
      const r = await this.oauth.start(t, (err) => {
        const x = this.servers.find((y) => y.id === id);
        if (!x) return;
        if (err) {
          x.signIn = { state: 'error', error: err.message };
          if (err.message === 'Cancelled') delete x.signIn;
          this.store.changed();
          return;
        }
        delete x.signIn;
        this.adding.delete(id);
        this.store.changed();
        void this.check(id);
      });
      if ('url' in r) {
        if (s.signIn?.state === 'waiting') s.signIn.url = r.url;
        this.store.changed();
        return { url: r.url };
      }
      return {};
    } catch (e) {
      s.signIn = { state: 'error', error: (e as Error).message };
      this.store.changed();
      throw new HttpError(502, (e as Error).message);
    }
  }

  /** Stops a sign-in. A new account that never finished one goes away again. */
  async cancelSignIn(id: string): Promise<{ ok: true }> {
    const s = this.get(id);
    this.oauth.cancel(id);
    delete s.signIn;
    if (this.adding.has(id) && !(await this.oauth.hasTokens(id))) await this.undoAdd(id);
    this.store.changed();
    return { ok: true };
  }

  async signOut(id: string): Promise<McpServer> {
    const s = this.get(id);
    if (s.auth !== 'oauth') throw new HttpError(400, 'This server has no sign-in of its own');
    await this.oauth.signOut(id);
    delete s.signIn;
    this.lostSignIn(s, 'Signed out. Sign in to use this server.');
    return s;
  }

  private lostSignIn(s: McpServer, msg: string) {
    if (s.status === 'needs-auth' && s.error === msg) return;
    s.status = 'needs-auth';
    s.error = msg;
    this.store.changed();
  }

  /** The bearer token for a server you sign in to. `force` renews it first (the server said 401). */
  private async bearer(s: McpServer, force = false): Promise<string> {
    if (s.auth === 'github') {
      const t = await this.githubToken().catch(() => undefined);
      if (!t) throw new NeedsSignIn('Sign in to GitHub under Accounts');
      return t;
    }
    return this.oauth.accessToken(await this.target(s), force);
  }

  /**
   * For the relay: where a server lives and a fresh token for it. Null when no server has that key
   * or it doesn't use sign-in. Losing the sign-in marks the server "Sign in again".
   */
  relayTarget(key: string): { url: string; token: (force?: boolean) => Promise<string> } | null {
    const s = this.byKey(key);
    if (!s || !s.auth || !s.url) return null;
    return {
      url: s.url,
      token: async (force = false) => {
        try {
          return await this.bearer(s, force);
        } catch (e) {
          if (e instanceof NeedsSignIn) this.lostSignIn(s, (e as Error).message);
          throw e;
        }
      },
    };
  }

  /**
   * The JSON most servers show in their setup steps: `{ "mcpServers": { "name": { … } } }`,
   * or just the inner object. Env and header values go to the Keychain.
   */
  async importJson(text: string): Promise<McpServer[]> {
    let raw: any;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new HttpError(400, "That isn't valid JSON");
    }
    const map = raw && typeof raw === 'object' && raw.mcpServers && typeof raw.mcpServers === 'object' ? raw.mcpServers : raw;
    if (!map || typeof map !== 'object' || Array.isArray(map) || !Object.keys(map).length) throw new HttpError(400, 'No servers found. Paste the part with "mcpServers".');
    const inputs: McpAddInput[] = [];
    for (const [name, c] of Object.entries<any>(map)) {
      if (!c || typeof c !== 'object') throw new HttpError(400, `${name} has no settings`);
      if (c.command) {
        inputs.push({ name, kind: 'local', command: String(c.command), args: Array.isArray(c.args) ? c.args.map(String) : [], secrets: strings(c.env) });
      } else if (c.url) {
        inputs.push({ name, kind: 'remote', url: String(c.url), transport: c.type === 'sse' ? 'sse' : 'http', secrets: strings(c.headers) });
      } else {
        throw new HttpError(400, `${name} needs a "command" or a "url"`);
      }
    }
    // Check all first, so a bad entry adds nothing.
    for (const i of inputs) {
      if (this.servers.some((s) => s.name.toLowerCase() === i.name!.toLowerCase())) throw new HttpError(409, `You already have a server called ${i.name}`);
      if (i.kind === 'remote') checkUrl(i.url);
      for (const k of Object.keys(i.secrets || {})) cleanKey(k);
    }
    const out: McpServer[] = [];
    for (const i of inputs) out.push(await this.add(i));
    return out;
  }

  /** Servers from your other AI tools, as the import sheet shows them. */
  found(): FoundMcpView {
    return foundView(this.servers);
  }

  /** Adds the picked servers from your other AI tools. Ones you already have are skipped. */
  async importFound(picks: unknown): Promise<McpServer[]> {
    if (!Array.isArray(picks) || !picks.length) throw new HttpError(400, 'Pick at least one server');
    const all = findToolServers().flatMap((t) => t.servers.map((s) => ({ ...s, shared: sharedLines(t.servers) })));
    const out: McpServer[] = [];
    for (const pick of picks) {
      const s = all.find((x) => x.tool === pick?.tool && x.name === pick?.name);
      if (!s || alreadyHave(s, this.servers, s.shared)) continue;
      out.push(await this.add({ name: s.name, kind: s.kind, command: s.command, args: s.args, url: s.url, transport: s.transport, secrets: s.secrets }));
    }
    return out;
  }

  async update(id: string, patch: McpPatch): Promise<McpServer> {
    const s = this.get(id);
    let recheck = false;
    if (patch.limit !== undefined) {
      const limit = cleanLimit(patch.limit);
      // Grafana's server starts without its writing tools when read only, so its list changes.
      if (s.catalogId === 'grafana' && s.kind === 'local' && (limit === 'read') !== (limitOf(s) === 'read')) recheck = true;
      if (limit === 'all') delete s.limit;
      else s.limit = limit;
    }
    if (patch.account !== undefined) {
      if (!s.account) throw new HttpError(400, 'Only apps with several accounts name them');
      const account = cleanAccount(patch.account);
      this.freeName(`${appName(s)} ${account}`, s.id);
      if (account !== s.account) this.nameAccount(s, appName(s), account);
    }
    if (patch.name !== undefined) {
      if (s.account) throw new HttpError(400, 'Rename the account instead');
      const name = patch.name.trim();
      if (!name) throw new HttpError(400, 'Give the server a name');
      if (this.servers.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, `You already have a server called ${name}`);
      s.name = name;
    }
    if (patch.url !== undefined && s.kind === 'remote') {
      s.url = checkUrl(patch.url);
      recheck = true;
    }
    if (patch.commandLine !== undefined && s.kind === 'local') {
      const parts = splitCommand(patch.commandLine.trim());
      if (!parts.length || !parts[0]) throw new HttpError(400, 'Type the command that starts the server');
      s.command = parts[0];
      s.args = parts.slice(1);
      recheck = true;
    }
    const values: Record<string, string> = {};
    for (const [k, v] of Object.entries(patch.secrets || {})) values[cleanKey(k)] = String(v);
    if (values.GRAFANA_URL && s.catalogId === 'grafana') {
      try {
        values.GRAFANA_URL = grafanaUrl(values.GRAFANA_URL);
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }
    if (patch.token !== undefined && s.kind === 'remote') {
      const t = patch.token.trim();
      values.Authorization = !t ? '' : /^(bearer|basic|token)\s/i.test(t) ? t : 'Bearer ' + t;
    }
    for (const [k, v] of Object.entries(values)) {
      recheck = true;
      if (v) {
        await this.secrets.set(secretName(s.id, k), v);
        if (!s.secrets.includes(k)) s.secrets.push(k);
      } else {
        await this.secrets.remove(secretName(s.id, k));
        s.secrets = s.secrets.filter((x) => x !== k);
      }
    }
    if (patch.useBy !== undefined) {
      if (!USE_BY.includes(patch.useBy as McpUseBy)) throw new HttpError(400, 'Use by is all, tasks or lead');
      s.useBy = patch.useBy as McpUseBy;
    }
    if (patch.onByDefault !== undefined) s.onByDefault = !!patch.onByDefault;
    if (patch.newTools !== undefined) {
      if (!RULES.includes(patch.newTools as McpToolRule)) throw new HttpError(400, 'A rule is allow, ask or block');
      s.newTools = patch.newTools as McpToolRule;
    }
    for (const [tool, rule] of Object.entries(patch.rules || {})) {
      if (!RULES.includes(rule as McpToolRule)) throw new HttpError(400, 'A rule is allow, ask or block');
      if (rule === s.newTools) delete s.rules[tool];
      else s.rules[tool] = rule as McpToolRule;
    }
    this.store.changed();
    if (recheck) void this.check(s.id);
    return s;
  }

  async remove(id: string): Promise<{ ok: true }> {
    const s = this.get(id);
    for (const k of s.secrets) await this.secrets.remove(secretName(s.id, k));
    await this.oauth.signOut(s.id).catch(() => undefined);
    this.store.data.mcpServers = this.servers.filter((x) => x.id !== id);
    for (const p of this.store.data.projects) if (p.mcp) p.mcp = p.mcp.filter((x) => x !== id);
    for (const t of this.store.data.tasks) if (t.allowedTools) t.allowedTools = t.allowedTools.filter((n) => parseToolName(n)?.key !== s.key);
    if (this.turnsRunning()) this.retired.set(s.key, s.id);
    this.adding.delete(id);
    this.store.changed();
    return { ok: true };
  }

  /** Connects, lists the tools and disconnects. Updates the server's status. */
  async check(id: string): Promise<McpServer> {
    const s = this.get(id);
    s.status = 'checking';
    delete s.error;
    this.store.changed();
    try {
      if (s.catalogId === 'grafana' && s.kind === 'local') s.address = grafanaHost((await this.secrets.get(secretName(s.id, 'GRAFANA_URL'))) || '');
      const tools = await this.probe(await this.runConfig(s, true));
      s.tools = tools;
      s.status = 'connected';
    } catch (e) {
      const msg = (e as Error).message || String(e);
      if (e instanceof NeedsSignIn) {
        s.status = 'needs-auth';
        s.error = msg;
      } else if (googleRefused(s, msg)) {
        // Signing in again gets the same answer: Google rejects tokens until its Cloud project is set up for MCP.
        s.status = 'failed';
        s.error = googleSetupHint(s);
      } else {
        s.status = /\b401\b|unauthori[sz]ed|invalid_token|oauth/i.test(msg) ? 'needs-auth' : 'failed';
        s.error =
          s.status !== 'needs-auth'
            ? shortError(msg)
            : s.auth === 'oauth'
              ? 'The sign-in stopped working.'
              : s.auth === 'github'
                ? "GitHub didn't accept your sign-in for this server."
                : 'The server wants you to sign in. Sign in, or add a token.';
      }
    }
    s.checkedAt = Date.now();
    this.store.changed();
    return s;
  }

  /** Checks every server once, in the background. Run at start. */
  checkAll(): void {
    for (const s of this.servers) void this.check(s.id).catch(() => undefined);
  }

  /** The ids switched on for a new project or bot. */
  defaults(): string[] {
    return this.servers.filter((s) => s.onByDefault).map((s) => s.id);
  }

  /** The servers one session gets: switched on for its project, and open to its role. */
  serversFor(p: Project, role: 'lead' | 'task'): McpServer[] {
    const on = new Set(p.mcp || []);
    return this.servers.filter((s) => on.has(s.id) && (s.useBy === 'all' || (role === 'lead' ? s.useBy === 'lead' : s.useBy === 'tasks')));
  }

  async configsFor(p: Project, role: 'lead' | 'task'): Promise<Record<string, McpRunConfig>> {
    const out: Record<string, McpRunConfig> = {};
    for (const s of this.serversFor(p, role)) {
      // Skip servers you need to sign in to again, so agents don't trip over them.
      if (s.auth && s.status === 'needs-auth') continue;
      out[s.key] = await this.runConfig(s);
    }
    return out;
  }

  /** The rule for a tool call by its full name, or null when it isn't one of the library's tools. `why`: the refusal, for the agent. */
  ruleFor(p: Project, role: 'lead' | 'task', fullName: string): { server: McpServer; tool: string; rule: McpToolRule; why?: string } | null {
    const t = parseToolName(fullName);
    if (!t) return null;
    const server = this.byKey(t.key);
    if (!server || !this.serversFor(p, role).includes(server)) return null;
    // Some AIs' programs write a tool's other characters as _ ("issues.create" comes as "issues_create").
    const tool = server.rules[t.tool] ? t.tool : Object.keys(server.rules).find((n) => n.replace(/[^a-zA-Z0-9_-]/g, '_') === t.tool) || t.tool;
    const rule = toolRule(server, tool);
    if (rule !== 'block') return { server, tool, rule };
    const limited = limitOf(server) === 'read' && (server.rules[tool] || server.newTools) !== 'block';
    return { server, tool, rule, why: limited ? `${server.name} is read only, so ${tool} is blocked. The owner can change that in Settings, Apps. Don't use another account instead.` : `${server.name}: ${tool} is blocked in Settings.` };
  }

  /** A tool that only reads, by the app's own word, and that agents may use without asking you. */
  readsOnly(p: Project, fullName: string): boolean {
    const m = this.ruleFor(p, 'lead', fullName);
    return m?.rule === 'allow' && m.server.tools.find((t) => t.name === m.tool)?.readOnly === true;
  }

  /** Whether an app has something to read. all: and nothing else an agent could use. */
  hasReading(p: Project, key: string, all: boolean): boolean {
    const s = this.serversFor(p, 'lead').find((x) => x.key === key);
    const open = (s?.tools || []).filter((t) => toolRule(s!, t.name) !== 'block');
    return all ? open.length > 0 && open.every((t) => t.readOnly) : open.some((t) => t.readOnly);
  }

  /** Why a call to an account must not go through whatever else allows it in a task: you took it away while the turn ran. */
  takenAway(p: Project, fullName: string): string | undefined {
    const t = parseToolName(fullName);
    const s = t ? this.byKey(t.key) : undefined;
    if (s === undefined || (s && this.serversFor(p, 'task').includes(s))) return undefined;
    return s ? `${s.name} is off for you now. If the work needs it, ask the owner.` : 'The owner removed that app.';
  }

  /**
   * How to reach a server. Servers you sign in to go through the relay, so a long run always sends
   * a fresh token; `direct` skips the relay (the app's own check).
   */
  private async runConfig(s: McpServer, direct = false): Promise<McpRunConfig> {
    if (s.kind === 'remote' && s.auth) {
      if (!direct && this.relay) return { type: 'http', url: `${this.relay.base}/${s.key}`, headers: { 'x-surfers-relay': this.relay.secret } };
      return { type: 'http', url: s.url!, headers: { Authorization: 'Bearer ' + (await this.bearer(s)) } };
    }
    const values: Record<string, string> = {};
    for (const k of s.secrets) {
      const v = await this.secrets.get(secretName(s.id, k));
      if (v !== undefined) values[k] = v;
    }
    // Apps opened from Finder get a bare PATH, so add the usual places for npx, uvx and friends.
    const args = [...(s.args || []), ...(s.catalogId === 'grafana' && limitOf(s) === 'read' ? [GRAFANA_READ_ONLY] : [])];
    if (s.kind === 'local') return { type: 'stdio', ...winCommand(s.command!, args), env: { PATH: toolEnv().PATH || '', ...values } };
    return { type: s.transport || 'http', url: s.url!, headers: values };
  }

  private freeKey(base: string, own?: string): string {
    const taken = new Set([...RESERVED, ...this.servers.filter((s) => s.id !== own).map((s) => s.key), ...[...this.retired].filter(([, id]) => id !== own).map(([k]) => k)]);
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  }
}

function strings(o: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) out[k] = String(v);
  return out;
}

function checkUrl(u: unknown): string {
  const v = String(u || '').trim();
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw new HttpError(400, 'Paste the full URL, starting with https://');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname))) {
    throw new HttpError(400, `Use an https:// URL (plain http only works for this ${MAC})`);
  }
  return url.toString();
}

/** A Google server turned down a sign-in Google itself just gave. */
function googleRefused(s: McpServer, msg: string): boolean {
  return s.auth === 'oauth' && !!s.catalogId && catalogEntry(s.catalogId)?.auth === 'google' && /\((401|403)\)/.test(msg);
}

function googleSetupHint(s: McpServer): string {
  const c = catalogEntry(s.catalogId!)!;
  return `Google didn't accept the sign-in for ${c.name}. In Google Cloud, turn on ${c.name}'s MCP API and tick "Use this client for an AI-powered agent" on the OAuth client, then try again.`;
}

function shortError(msg: string): string {
  const line = msg.split('\n').map((l) => l.trim()).filter(Boolean).pop() || msg;
  // Windows says it in cmd.exe's words when the command went through a .cmd wrapper.
  if (/ENOENT|is not recognized as an internal or external command/.test(msg)) return `Couldn't find that command on this ${MAC}`;
  if (/ECONNREFUSED|ENOTFOUND|fetch failed/i.test(msg)) return "Couldn't reach the server";
  if (/timed out/i.test(msg)) return 'No answer after 20 seconds';
  return line.length > 160 ? line.slice(0, 157) + '…' : line;
}

/**
 * A plain line for a server that turned the request down. The SDK puts the whole answer body in its message, and
 * some servers (Google's) send a full tool list along with a 401, which read as a wall of JSON.
 */
function refusal(e: unknown): string | undefined {
  if (!HttpErrorClass || !(e instanceof HttpErrorClass)) return undefined;
  if (e.code === 401) return "Unauthorized (401): the server didn't accept the sign-in";
  if (e.code === 403) return "Forbidden (403): the server didn't allow this account";
  return undefined;
}

/** Connects with the MCP client SDK and lists every tool. */
export async function probeServer(cfg: McpRunConfig): Promise<McpTool[]> {
  const [{ Client }, { StdioClientTransport }, http, { SSEClientTransport }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/index.js'),
    import('@modelcontextprotocol/sdk/client/stdio.js'),
    import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
    import('@modelcontextprotocol/sdk/client/sse.js'),
  ]);
  const { StreamableHTTPClientTransport } = http;
  HttpErrorClass = http.StreamableHTTPError;
  const client = new Client({ name: 'surfers', version: '0.1.0' });
  let stderr = '';
  const transport =
    cfg.type === 'stdio'
      ? new StdioClientTransport({ command: cfg.command, args: cfg.args, env: { ...(toolEnv() as Record<string, string>), ...cfg.env }, stderr: 'pipe' })
      : cfg.type === 'sse'
        ? new SSEClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } })
        : new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } });
  if (transport instanceof StdioClientTransport) transport.stderr?.on('data', (d) => (stderr = (stderr + String(d)).slice(-2000)));
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('timed out')), CHECK_TIMEOUT)));
  try {
    return await Promise.race([
      (async () => {
        await client.connect(transport);
        const tools: McpTool[] = [];
        let cursor: string | undefined;
        do {
          const r = await client.listTools(cursor ? { cursor } : undefined);
          for (const t of r.tools) tools.push({ name: t.name, description: (t.description || '').split('\n')[0].slice(0, 200), ...(t.annotations?.readOnlyHint === true ? { readOnly: true } : {}) });
          cursor = r.nextCursor;
        } while (cursor);
        return tools;
      })(),
      timeout,
    ]);
  } catch (e) {
    throw new Error([refusal(e) ?? (e as Error).message, stderr.trim()].filter(Boolean).join('\n'));
  } finally {
    clearTimeout(timer);
    await client.close().catch(() => undefined);
  }
}
