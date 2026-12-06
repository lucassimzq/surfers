/**
 * First-run setup (owner's pick, 2026-12-03: "B · One screen"). After sign-in, a new Mac opens on one screen with
 * everything already filled in (the AI, the newest git repo, a crew member made from it, a safe first job) and one
 * Start button. What's left (iPhone, notifications, GitHub, Commits as) becomes a progress ring in the sidebar.
 * The rules here are shared by the screen and the ring (app/src/ui/setup.tsx) and tested on their own.
 */
import type { AgentId, AgentView, AppSettings, CommitAsView, Project, RelayView } from './types.js';

/** A git repo found on this Mac, newest first (GET /api/setup/repos, server/setup.ts). */
export interface RecentRepo {
  path: string;
  name: string;
  /** The branch checked out, when HEAD names one. */
  branch?: string;
  /** Last time git touched it (its index or HEAD), ms. */
  changedAt: number;
}

/** Where setup stands on this Mac (AppSettings.setup). Missing: an older Mac, which never sees the screen or ring. */
export interface SetupState {
  /** The setup screen first showed. Only Macs that got it show the ring. */
  shownAt?: number;
  /** Start (or Skip) was pressed: the screen doesn't come back. */
  doneAt?: number;
  /** The ring was hidden, or everything got done. */
  hiddenAt?: number;
  /** Ring items the owner said Not now to. */
  skipped?: SetupItemId[];
}

/** The setup screen shows on a Mac with no crew or groups yet, until Start or Skip. */
export function showSetupScreen(s: AppSettings | undefined, projects: number, groups: number): boolean {
  return !s?.setup?.doneAt && projects === 0 && groups === 0;
}

/** The ring shows only on a Mac that went through the screen, until hidden or everything is done or skipped. */
export function showSetupRing(s: AppSettings | undefined, items: SetupItem[]): boolean {
  const st = s?.setup;
  if (!st?.shownAt || !st.doneAt || st.hiddenAt) return false;
  return items.some((i) => !i.done && !i.skipped);
}

/** The AI the screen picks: the default when it's connected, else the first connected, else Claude Code found signed in. */
export function pickAgent(agents: AgentView[], def: AgentId, claudeCodeSignedIn: boolean): { agent: AgentId; via?: 'claude-code' } | null {
  const ready = agents.filter((a) => a.ready);
  const d = ready.find((a) => a.id === def);
  if (d) return { agent: d.id };
  if (ready[0]) return { agent: ready[0].id };
  // Claude Code is signed in on this Mac, but the app still runs Claude on an API key it doesn't have: one tap
  // (Start) switches Claude to the plan.
  if (claudeCodeSignedIn && agents.some((a) => a.id === 'claude')) return { agent: 'claude', via: 'claude-code' };
  return null;
}

/** "surfers" → "Surfers Dev", "kioskuno-wallet-api" → "Kioskuno Wallet Api Dev". Without a repo: "Helper". */
export function crewName(repo: string | undefined): string {
  if (!repo) return 'Helper';
  const words = repo
    .replace(/\.git$/, '')
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  const base = words.join(' ').slice(0, 40) || 'Helper';
  return `${base} Dev`;
}

/** What the crew member does, from its repo. Empty without one: the crew works out its job from the chat. */
export function crewJob(repo: string | undefined): string {
  return repo ? `Works on ${repo}: answers questions about the code, fixes bugs, builds features and opens pull requests.` : '';
}

/** Safe first jobs: they read and explain, so the first win never changes anything. The first is filled in. */
export function firstJobs(repo: string | undefined): string[] {
  return repo
    ? ['Give me a tour of this repo and 3 quick wins', 'What changed here lately?', 'Find a small bug I could fix']
    : ['What can you help me with?', 'Help me plan my week', 'Explain how you work'];
}

export const SETUP_ITEMS = ['ai', 'crew', 'iphone', 'notify', 'github', 'commit'] as const;
export type SetupItemId = (typeof SETUP_ITEMS)[number];

export interface SetupItem {
  id: SetupItemId;
  title: string;
  /** One line under the title: what's there, or why it's worth doing. */
  line: string;
  done: boolean;
  skipped: boolean;
  /** Can't be done yet (notifications need the iPhone first). */
  waits?: boolean;
}

export interface SetupFacts {
  settings: AppSettings | undefined;
  agents: AgentView[] | null;
  projects: Project[];
  relay: RelayView | null;
  /** Signed in to GitHub (gh). */
  github: boolean;
  githubLogin?: string;
  /** The first crew member's Commits as, when it has a git folder. */
  commit?: CommitAsView | null;
}

const AI_NAME: Record<AgentId, string> = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Gemini', grok: 'Grok', antigravity: 'Antigravity', opencode: 'OpenCode', openrouter: 'OpenRouter', custom: 'your own API' };

/** The ring's list, in order. Items that don't apply (Commits as without a git folder) are left out. */
export function setupItems(f: SetupFacts): SetupItem[] {
  const skipped = new Set(f.settings?.setup?.skipped || []);
  const ready = (f.agents || []).filter((a) => a.ready);
  const phones = (f.relay?.devices || []).filter((d) => d.kind === 'iphone' && !d.waiting);
  const phone = phones.length > 0;
  const push = phones.some((d) => d.push);
  const crew = f.projects.find((p) => p.kind === 'bot') || f.projects[0];
  const git = !!crew?.folders.some((x) => x.isGit);
  const items: SetupItem[] = [
    { id: 'ai', title: 'Your AI', line: ready.length ? ready.map((a) => AI_NAME[a.id]).join(', ') : 'Connect the AI your crew runs on', done: ready.length > 0, skipped: false },
    { id: 'crew', title: 'First crew member', line: crew ? crew.name : 'Add a crew member', done: !!crew, skipped: false },
    { id: 'iphone', title: 'Your iPhone', line: phone ? phones[0]!.name : 'Follow and reply from anywhere', done: phone, skipped: skipped.has('iphone') },
    { id: 'notify', title: 'Notifications', line: push ? 'On, on your iPhone' : phone ? 'Turn them on in Surfers on your iPhone' : 'When your crew is done or needs you', done: push, skipped: skipped.has('notify'), waits: !phone },
  ];
  if (git || f.github) items.push({ id: 'github', title: 'GitHub', line: f.github ? `Signed in${f.githubLogin ? ' as ' + f.githubLogin : ''}` : 'So your crew can open pull requests', done: f.github, skipped: skipped.has('github') });
  if (git && f.commit) items.push({ id: 'commit', title: 'Commits as', line: f.commit.warn ? f.commit.warn : f.commit.current.email || f.commit.current.name, done: !f.commit.warn, skipped: skipped.has('commit') });
  return items;
}

/** "4 of 6": done or skipped, out of all. */
export function setupCount(items: SetupItem[]): { done: number; of: number } {
  return { done: items.filter((i) => i.done || i.skipped).length, of: items.length };
}
