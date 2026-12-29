/**
 * Several accounts of one app: Grafana Non-prod next to Grafana Prod. Each account is a server of its own in the
 * library (its own address, sign-in, rules and switches). What makes them one app is the gallery entry they came from,
 * or `group` for servers you added yourself. An account has a name only once its app has a second one, and then `name`
 * is the full "Grafana Prod", so everything that shows a server's name, an older iPhone app too, says which it is.
 */
import type { McpLimit, McpServer, McpToolRule } from './types.js';

export const ACCOUNT_MAX = 24;
export const LIMITS: McpLimit[] = ['all', 'ask', 'read'];

/** The app a server belongs to. The same for all its accounts. */
export function appKey(s: Pick<McpServer, 'id' | 'catalogId' | 'group'>): string {
  return s.catalogId ? 'gallery:' + s.catalogId : s.group ? 'group:' + s.group : 'one:' + s.id;
}

/** The app's own name, without the account's. */
export function appName(s: Pick<McpServer, 'name' | 'app'>): string {
  return s.app || s.name;
}

export interface AppGroup {
  key: string;
  name: string;
  servers: McpServer[];
}

/** The library as apps, each with its accounts, in the order they were added. */
export function appGroups(servers: McpServer[]): AppGroup[] {
  const by = new Map<string, AppGroup>();
  for (const s of servers) {
    const key = appKey(s);
    const g = by.get(key);
    if (g) g.servers.push(s);
    else by.set(key, { key, name: appName(s), servers: [s] });
  }
  return [...by.values()];
}

/** Every account of a server's app, itself included. */
export function accountsOf(s: McpServer, servers: McpServer[]): McpServer[] {
  return servers.filter((x) => appKey(x) === appKey(s));
}

export function limitOf(s: Pick<McpServer, 'limit'>): McpLimit {
  return s.limit || 'all';
}

/**
 * What happens when an agent calls a tool. The account's limit is a ceiling over the tool rules: Read only refuses
 * every tool its app doesn't mark as only reading, whatever the rule says, and Ask before changes asks for those.
 */
export function toolRule(s: Pick<McpServer, 'rules' | 'newTools' | 'tools' | 'limit'>, tool: string): McpToolRule {
  const rule = s.rules[tool] || s.newTools;
  const limit = limitOf(s);
  if (limit === 'all' || rule === 'block' || s.tools.find((t) => t.name === tool)?.readOnly) return rule;
  return limit === 'read' ? 'block' : 'ask';
}

/** The accounts an app named in an access card could mean: the one with that very name, else all that fit. Same as the iPhone's. */
export function serversNamed(app: string | undefined, servers: McpServer[]): McpServer[] {
  const want = (app || '').trim().toLowerCase();
  if (!want) return [];
  const exact = servers.filter((s) => s.name.toLowerCase() === want);
  if (exact.length) return exact;
  const first = servers.find((s) => s.name.toLowerCase().includes(want) || want.includes(s.name.toLowerCase()) || want.includes(appName(s).toLowerCase()));
  return first ? accountsOf(first, servers) : [];
}
