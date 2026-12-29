/**
 * What agents are told about apps with several accounts, so work meant for one never lands on another. The tools carry
 * the account in their names already; this says which is which, and to ask when the owner's words don't settle it.
 */
import crypto from 'node:crypto';
import { accountsOf, appGroups, limitOf } from '../shared/app-accounts.js';
import { safeHost } from '../shared/safe-host.js';
import type { McpServer, Project } from '../shared/types.js';
import type { McpLibrary } from './mcp.js';

const MAY = { all: '', ask: ', changes ask the owner first', read: ', read only' };

function where(s: McpServer): string {
  return s.address || safeHost(s.url);
}

/** The lines for a crew member's prompt, or '' when none of its apps has a second account. */
export function accountRules(mcp: McpLibrary | undefined, p: Project, role: 'lead' | 'task'): string {
  if (!mcp) return '';
  const mine = new Set(mcp.serversFor(p, role));
  const groups = appGroups(mcp.servers).filter((g) => g.servers.length > 1 && g.servers.some((s) => mine.has(s)));
  if (!groups.length) return '';
  const lines = groups.map((g) => {
    const on = g.servers.filter((s) => mine.has(s)).map((s) => `${s.account} (tools mcp__${s.key}__…${where(s) ? ', ' + where(s) : ''}${MAY[limitOf(s)]})`);
    const off = g.servers.filter((s) => !mine.has(s)).map((s) => s.account);
    return `- ${g.name}: ${on.join('; ')}.${off.length ? ` Not yours to use: ${off.join(', ')}; ask for it with its full name, like "${g.name} ${off[0]}", if the work needs it.` : ''}`;
  });
  return `\n\nApps with several accounts:\n${lines.join('\n')}\nEach account is separate, like prod and non-prod. Use the one the owner named or this work is clearly about. If it isn't clear, ask which one before you use any of them; never guess, and never try another account because one refused or lacks something. Say which account you used in your reply.`;
}

const stamp = (rules: string) => (rules ? crypto.createHash('sha256').update(rules).digest('hex').slice(0, 12) : '');

/**
 * Some AIs read their rules only when a session starts, so a session that hasn't heard the current ones gets them in
 * its next prompt, once. `told` is what to keep when the turn ends.
 */
export function accountNews(rules: string, chat: { sessionId?: string; accountsTold?: string }): { news: string; told: string | undefined } {
  const told = stamp(rules);
  if (!chat.sessionId || (chat.accountsTold || '') === told) return { news: '', told: told || undefined };
  return { news: `[from the app] ${rules.trim() || 'The apps you had with several accounts changed. Use the tools you have now.'}\n\n`, told: told || undefined };
}

/** "Used query prometheus (grafana-prod)" as "Grafana Prod: query prometheus", for apps with several accounts. */
export function accountStep(mcp: McpLibrary | undefined, step: string, tool: string | undefined): string {
  const name = tool && mcp?.accountName(tool);
  return name ? `${name}: ${tool.replace(/^mcp__.+?__/, '').replace(/_/g, ' ')}` : step;
}

/** Whether a server is one of several accounts, so a question about it says where it goes too. */
export function accountPlace(s: McpServer, servers: McpServer[]): string {
  return s.account || accountsOf(s, servers).length > 1 ? where(s) : '';
}
