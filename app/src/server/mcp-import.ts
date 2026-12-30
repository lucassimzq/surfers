/**
 * MCP servers you already set up in your other AI tools, so Settings can bring them in with one click.
 * Read from each tool's own config file (checked against their source or docs on 19 Nov 2026):
 *   Claude Code  ~/.claude.json, "mcpServers" (your servers) and projects[…].mcpServers (per folder)
 *   Codex        $CODEX_HOME/config.toml (default ~/.codex), [mcp_servers.<name>]
 *   Grok Build   $GROK_HOME/config.toml (default ~/.grok), [mcp_servers.<name>], same shape as Codex
 *   Gemini CLI   ~/.gemini/settings.json, "mcpServers" (url is SSE, httpUrl is streamable HTTP)
 * Only names, commands and addresses go to the window. Env and header values stay here until you import,
 * then go to the Keychain like any other server secret.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FoundMcpView, McpServer } from '../shared/types.js';

export type ToolId = FoundMcpView['tools'][number]['tool'];

export interface FoundServer {
  tool: ToolId;
  name: string;
  kind: 'local' | 'remote';
  command?: string;
  args?: string[];
  url?: string;
  transport?: 'http' | 'sse';
  /** Env values (local) or headers (remote). Values that point at your shell's variables are left out. */
  secrets: Record<string, string>;
}

const LABEL: Record<ToolId, string> = { 'claude-code': 'Claude Code', codex: 'Codex', grok: 'Grok Build', gemini: 'Gemini CLI' };

function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** Keeps string values that aren't references to your shell (like ${GITHUB_TOKEN}), which would mean nothing here. */
function literal(map: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!map || typeof map !== 'object') return out;
  for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
    if (typeof v !== 'string' || !v.length || /^\$\{?[A-Z_][A-Z0-9_]*\}?$/i.test(v.trim())) continue;
    if (/^[A-Za-z_][\w-]{0,63}$/.test(k)) out[k] = v;
  }
  return out;
}

/** One server from a JSON config (Claude Code and Gemini CLI use the same shape, give or take Gemini's httpUrl). */
function fromJson(tool: ToolId, name: string, c: any): FoundServer | null {
  if (!c || typeof c !== 'object' || c.disabled === true) return null;
  if (typeof c.command === 'string' && c.command.trim()) {
    return { tool, name, kind: 'local', command: c.command, args: Array.isArray(c.args) ? c.args.map(String) : [], secrets: literal(c.env) };
  }
  const url = typeof c.httpUrl === 'string' ? c.httpUrl : typeof c.url === 'string' ? c.url : '';
  if (!/^https?:\/\//.test(url)) return null;
  const sse = tool === 'gemini' ? !c.httpUrl && c.type !== 'http' : c.type === 'sse';
  return { tool, name, kind: 'remote', url, transport: sse ? 'sse' : 'http', secrets: literal(c.headers) };
}

function claudeCode(home: string): FoundServer[] {
  const j = readJson(path.join(home, '.claude.json'));
  if (!j) return [];
  const out: FoundServer[] = [];
  const add = (map: unknown) => {
    if (!map || typeof map !== 'object') return;
    for (const [name, c] of Object.entries(map as Record<string, unknown>)) {
      const s = fromJson('claude-code', name, c);
      if (s && !out.some((o) => o.name === name)) out.push(s);
    }
  };
  add(j.mcpServers);
  if (j.projects && typeof j.projects === 'object') for (const p of Object.values<any>(j.projects)) add(p?.mcpServers);
  return out;
}

function gemini(home: string): FoundServer[] {
  const j = readJson(path.join(home, '.gemini', 'settings.json'));
  if (!j?.mcpServers || typeof j.mcpServers !== 'object') return [];
  return Object.entries<any>(j.mcpServers).map(([n, c]) => fromJson('gemini', n, c)).filter((s): s is FoundServer => !!s);
}

function fromToml(tool: ToolId, file: string): FoundServer[] {
  const text = readText(file);
  if (!text) return [];
  const tables = mcpTables(text);
  const out: FoundServer[] = [];
  for (const [name, t] of Object.entries(tables)) {
    if (t.enabled === false) continue;
    if (typeof t.command === 'string' && t.command.trim()) out.push({ tool, name, kind: 'local', command: t.command, args: Array.isArray(t.args) ? t.args.map(String) : [], secrets: literal(t.env) });
    else if (typeof t.url === 'string' && /^https?:\/\//.test(t.url)) out.push({ tool, name, kind: 'remote', url: t.url, transport: 'http', secrets: literal(t.http_headers || t.headers) });
  }
  return out;
}

/** Every server each tool has. Tools that aren't set up on this Mac are left out. */
export function findToolServers(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): { tool: ToolId; file: string; servers: FoundServer[] }[] {
  const codexHome = env.CODEX_HOME || path.join(home, '.codex');
  const grokHome = env.GROK_HOME || path.join(home, '.grok');
  const all: { tool: ToolId; file: string; servers: FoundServer[] }[] = [
    { tool: 'claude-code', file: path.join(home, '.claude.json'), servers: claudeCode(home) },
    { tool: 'codex', file: path.join(codexHome, 'config.toml'), servers: fromToml('codex', path.join(codexHome, 'config.toml')) },
    { tool: 'grok', file: path.join(grokHome, 'config.toml'), servers: fromToml('grok', path.join(grokHome, 'config.toml')) },
    { tool: 'gemini', file: path.join(home, '.gemini', 'settings.json'), servers: gemini(home) },
  ];
  return all.filter((t) => t.servers.length);
}

/** What a server runs or where it is, without its secrets. */
const lineOf = (s: Pick<FoundServer, 'kind' | 'url' | 'command' | 'args'>) => (s.kind === 'remote' ? s.url! : [s.command, ...(s.args || [])].join(' '));

/** The lines one tool has more than once under different names: several accounts of one server, told apart by name only. */
export function sharedLines(servers: FoundServer[]): Set<string> {
  const lines = servers.map(lineOf);
  return new Set(lines.filter((l, i) => lines.indexOf(l) !== i));
}

/** The same server is already in Settings: same name, or the same command or address (unless its tool has several of those). */
export function alreadyHave(s: FoundServer, have: McpServer[], shared: Set<string> = new Set()): boolean {
  const line = (cmd?: string, args?: string[]) => [cmd || '', ...(args || [])].join(' ').trim();
  if (shared.has(lineOf(s))) return have.some((h) => h.name.toLowerCase() === s.name.toLowerCase());
  return have.some((h) => h.name.toLowerCase() === s.name.toLowerCase() || (s.kind === 'remote' ? !!s.url && h.url === s.url : h.kind === 'local' && line(h.command, h.args) === line(s.command, s.args)));
}

/** What the window sees: names and what runs, never the secret values. The same server in two tools shows once. */
export function foundView(have: McpServer[], home?: string, env?: NodeJS.ProcessEnv): FoundMcpView {
  const seen = new Set<string>();
  const tools = findToolServers(home, env).map((t) => {
    const shared = sharedLines(t.servers);
    return {
      tool: t.tool,
      label: LABEL[t.tool],
      // Short on a Mac (~/.claude.json); Windows has no ~ of its own, so the whole path is shown there.
      file: process.platform === 'win32' ? t.file : t.file.replace(os.homedir(), '~'),
      servers: t.servers.map((s) => {
        const line = lineOf(s);
        const named = `${line}\n${s.name.toLowerCase()}`;
        const dup = seen.has(shared.has(line) ? named : line);
        seen.add(line).add(named);
        return { name: s.name, kind: s.kind, line, secrets: Object.keys(s.secrets), have: alreadyHave(s, have, shared) || dup };
      }),
    };
  });
  return { tools, count: tools.reduce((n, t) => n + t.servers.filter((s) => !s.have).length, 0) };
}

/* ───────── A small TOML reader: just enough for [mcp_servers.*] tables ───────── */

type Val = string | number | boolean | Val[] | { [k: string]: Val };

/** The [mcp_servers.<name>] tables (with their .env / .http_headers sub-tables and inline tables) from a TOML file. */
export function mcpTables(text: string): Record<string, Record<string, any>> {
  const out: Record<string, Record<string, any>> = {};
  let cur: Record<string, any> | null = null;
  // Dotted keys like mcp_servers.x.command only count before the first [table].
  let top = true;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let line = stripComment(lines[i]).trim();
    if (!line) continue;
    const head = line.match(/^\[\s*([^\[\]]+?)\s*\]$/);
    if (head) {
      const parts = splitKey(head[1]);
      cur = null;
      top = false;
      if (parts[0] === 'mcp_servers' && parts.length >= 2) {
        let t: Record<string, any> = (out[parts[1]] ||= {});
        for (const p of parts.slice(2)) t = (t[p] ||= {});
        cur = t;
      }
      continue;
    }
    if (/^\[\[/.test(line)) {
      cur = null;
      top = false;
      continue;
    }
    const eq = findEq(line);
    if (eq < 0) continue;
    const key = splitKey(line.slice(0, eq).trim());
    let raw = line.slice(eq + 1).trim();
    // Arrays and inline tables can run over several lines.
    while (!balanced(raw) && i + 1 < lines.length) raw += ' ' + stripComment(lines[++i]).trim();
    let target: Record<string, any> | null = cur;
    // Dotted keys at the top level: mcp_servers.name.command = "…"
    if (!target && top && key[0] === 'mcp_servers' && key.length >= 3) {
      target = (out[key[1]] ||= {});
      key.splice(0, 2);
    }
    if (!target) continue;
    let into: Record<string, any> = target;
    for (const k of key.slice(0, -1)) into = (into[k] ||= {});
    try {
      into[key[key.length - 1]] = parseValue(raw).v;
    } catch {}
  }
  return out;
}

function stripComment(line: string): string {
  let q: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '\\' && q === '"') i++;
      else if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === '#') return line.slice(0, i);
  }
  return line;
}

function findEq(line: string): number {
  let q: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === '=') return i;
  }
  return -1;
}

function splitKey(k: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < k.length) {
    while (k[i] === ' ' || k[i] === '.') i++;
    if (i >= k.length) break;
    if (k[i] === '"' || k[i] === "'") {
      const q = k[i];
      const end = k.indexOf(q, i + 1);
      out.push(k.slice(i + 1, end < 0 ? undefined : end));
      i = end < 0 ? k.length : end + 1;
    } else {
      let j = i;
      while (j < k.length && k[j] !== '.' && k[j] !== ' ') j++;
      out.push(k.slice(i, j));
      i = j;
    }
  }
  return out;
}

function balanced(s: string): boolean {
  let depth = 0;
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '\\' && q === '"') i++;
      else if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
  }
  return depth <= 0 && !q;
}

function parseValue(s: string, i = 0): { v: Val; i: number } {
  while (s[i] === ' ' || s[i] === '\t') i++;
  const c = s[i];
  if (c === '"') {
    let out = '';
    i++;
    while (i < s.length && s[i] !== '"') {
      if (s[i] === '\\') {
        const n = s[++i];
        out += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'u' ? String.fromCharCode(parseInt(s.slice(i + 1, i + 5), 16)) : n;
        if (n === 'u') i += 4;
      } else out += s[i];
      i++;
    }
    return { v: out, i: i + 1 };
  }
  if (c === "'") {
    const end = s.indexOf("'", i + 1);
    return { v: s.slice(i + 1, end), i: end + 1 };
  }
  if (c === '[') {
    const arr: Val[] = [];
    i++;
    for (;;) {
      while (/[\s,]/.test(s[i] || '')) i++;
      if (s[i] === ']' || i >= s.length) return { v: arr, i: i + 1 };
      const r = parseValue(s, i);
      arr.push(r.v);
      i = r.i;
    }
  }
  if (c === '{') {
    const obj: Record<string, Val> = {};
    i++;
    for (;;) {
      while (/[\s,]/.test(s[i] || '')) i++;
      if (s[i] === '}' || i >= s.length) return { v: obj, i: i + 1 };
      let j = i;
      let q: string | null = null;
      while (j < s.length && (q || s[j] !== '=')) {
        if (q && s[j] === q) q = null;
        else if (!q && (s[j] === '"' || s[j] === "'")) q = s[j];
        j++;
      }
      const key = splitKey(s.slice(i, j).trim());
      const r = parseValue(s, j + 1);
      obj[key[key.length - 1]] = r.v;
      i = r.i;
    }
  }
  const m = s.slice(i).match(/^[^,\]\}\s]+/);
  const word = m ? m[0] : '';
  const v: Val = word === 'true' ? true : word === 'false' ? false : /^[+-]?\d+(\.\d+)?$/.test(word) ? Number(word) : word;
  return { v, i: i + word.length };
}
