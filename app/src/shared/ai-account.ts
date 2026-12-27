/**
 * Which account an AI's own program is signed in with, as that program says it: Claude Code's `claude auth status`,
 * Codex's `account/read`, Grok Build's `grok whoami`. Antigravity CLI doesn't say. Only names for you to read; never
 * a token, never logged and never saved to disk.
 */
import type { AgentAccount, AgentId, Project, Task } from './types.js';
import { AGENTS } from './types.js';

const words = (s: unknown) => (typeof s === 'string' ? s.trim() : '');

/** "max" → "Max plan". Nothing for a plan the program can't name. */
function planWord(raw: unknown): string | undefined {
  const s = words(raw);
  if (!s || /^unknown$/i.test(s)) return undefined;
  const known: Record<string, string> = { prolite: 'Pro', promax: 'Pro', ent26: 'Enterprise', sci: 'Science', sci_plus: 'Science' };
  const name = known[s] || (/^enterprise/.test(s) ? 'Enterprise' : /^self_serve_business/.test(s) ? 'Business' : /^edu/.test(s) ? 'Edu' : s[0].toUpperCase() + s.slice(1).replace(/_/g, ' '));
  return `${name} plan`;
}

const orNothing = (a: AgentAccount): AgentAccount | undefined => (a.email || a.org ? (JSON.parse(JSON.stringify(a)) as AgentAccount) : undefined);

/** From `claude auth status --json`. A personal organization is named after its email, so it's said as "Personal". */
export function claudeAccount(st: any): AgentAccount | undefined {
  if (st?.loggedIn !== true) return undefined;
  const email = words(st.email) || undefined;
  const org = words(st.orgName);
  return orNothing({ email, org: !org ? undefined : email && org.toLowerCase().startsWith(email.toLowerCase()) ? 'Personal' : org, plan: planWord(st.subscriptionType) });
}

/** From Codex's `account/read`. */
export function codexAccount(r: any): AgentAccount | undefined {
  const a = r?.account;
  if (a?.type !== 'chatgpt') return undefined;
  return orNothing({ email: words(a.email) || undefined, org: words(a.workspaceName) || undefined, plan: planWord(a.planType) });
}

/** From `grok whoami`: "Logged in as you@example.com". It names no team. */
export function grokAccount(out: string): AgentAccount | undefined {
  const email = out.match(/logged in as\s+(\S+@\S+)/i)?.[1]?.replace(/[.,;)]+$/, '');
  return email ? { email } : undefined;
}

/** "you@example.com · Acme · Team plan" */
export const accountLine = (a: AgentAccount | undefined): string => (a ? [a.email, a.org, a.plan].filter(Boolean).join(' · ') : '');

/** The same person in the same organization. The plan can change without it being another account. */
export const sameAccount = (a: AgentAccount | undefined, b: AgentAccount | undefined) => (a?.email || '') === (b?.email || '') && (a?.org || '') === (b?.org || '');

/** AIs whose sign-in is the one their program uses in the terminal too. The app's Codex keeps its own. */
export const SHARES_SIGN_IN: Record<AgentId, boolean> = { claude: true, codex: false, grok: true, antigravity: true, gemini: false, opencode: false, openrouter: false, custom: false };

/**
 * After an AI stopped accepting its sign-in or key: does it need a key typed in (or pasted), rather than its own sign-in
 * page? OpenRouter's browser sign-in hands over a new key by itself, so it never does.
 */
export const needsNewKey = (a: AgentId, expired?: 'plan' | 'key'): boolean => a === 'gemini' || (expired === 'key' && a !== 'openrouter');

/** AIs where one account can be in several organizations (or workspaces), picked on the sign-in page. */
export const ORG_WORD: Partial<Record<AgentId, string>> = { claude: 'organization', codex: 'workspace' };

/** What is working on an AI right now: tasks, and crew members in the middle of a reply. */
export function workingOn(snap: { tasks: Pick<Task, 'projectId' | 'agent' | 'busy'>[]; projects: Pick<Project, 'id' | 'agent' | 'leadBusy'>[] }, a: AgentId): { tasks: number; chats: number } {
  const of = new Map(snap.projects.map((p) => [p.id, p.agent || 'claude']));
  return {
    tasks: snap.tasks.filter((t) => t.busy && (t.agent || of.get(t.projectId) || 'claude') === a).length,
    chats: snap.projects.filter((p) => p.leadBusy && (p.agent || 'claude') === a).length,
  };
}

/** "2 tasks and 1 chat are", for "… working on Claude now". Empty when nothing is. */
export function workingWords(w: { tasks: number; chats: number }): string {
  const parts = [w.tasks && `${w.tasks} task${w.tasks === 1 ? '' : 's'}`, w.chats && `${w.chats} chat${w.chats === 1 ? '' : 's'}`].filter(Boolean);
  return parts.length ? `${parts.join(' and ')} ${w.tasks + w.chats === 1 ? 'is' : 'are'}` : '';
}

export interface SignInWords {
  title: string;
  /** Short paragraphs, the most important first. */
  lines: string[];
}

/** The question before signing out. */
export function signOutWords(a: AgentId, w: { tasks: number; chats: number }, o: { hasKey?: boolean; images?: boolean } = {}): SignInWords {
  const { label, program } = AGENTS[a];
  const now = workingWords(w);
  return {
    title: `Sign out of ${label}?`,
    lines: [
      ...(now ? [`${now} working on ${label} now and may stop partway. Sign in again to continue them.`] : []),
      o.hasKey ? `Crew members on ${label} use your API key from now on, billed per use.` : `Crew members on ${label} wait until you sign in again or add an API key.${o.images ? ' Images through ChatGPT stop too.' : ''}`,
      SHARES_SIGN_IN[a] ? `This also signs you out of ${program} in the terminal.` : `Your own ${program} in the terminal isn’t affected.`,
    ],
  };
}

/** The question before signing in again, to change account or organization. */
export function signInAgainWords(a: AgentId, w: { tasks: number; chats: number }, desktop: { terminal: string }): SignInWords {
  const { label, program } = AGENTS[a];
  const now = workingWords(w);
  const org = ORG_WORD[a];
  const site = { claude: 'claude.ai', codex: 'chatgpt.com', grok: 'grok.com', antigravity: 'Google', gemini: 'Google', opencode: 'opencode.ai', openrouter: 'openrouter.ai', custom: 'the endpoint' }[a];
  const inBrowser = a === 'codex' || a === 'antigravity' || a === 'openrouter';
  return {
    title: `Sign in to ${label} again?`,
    lines: [
      `${inBrowser ? 'Your browser opens' : `${program} opens in ${desktop.terminal}, then your browser opens`}. It starts with whoever is signed in to ${site} there, so check the account${org ? ` and ${org}` : ''} on the page before you approve.`,
      a === 'antigravity' ? 'You’re signed out first, so finish the sign-in to keep using it.' : 'You stay signed in as you are now until it’s done.',
      ...(now ? [`${now} working on ${label} now and may stop partway. You can continue them after.`] : []),
      ...(SHARES_SIGN_IN[a] ? [`This also changes the account ${program} uses in the terminal.`] : []),
    ],
  };
}
