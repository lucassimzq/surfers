import { isMac, TERMINAL } from './platform';
import type { AgentId } from '../shared/types';

/**
 * Where a plan sign-in in the Connect sheet stands. Kept apart from the sheet so its rules can be tested:
 * - choose: the two ways in and the sign-in button
 * - starting: the button was clicked and nothing is waiting yet (the request is out, or Codex downloads first)
 * - waiting: the agent's own program waits for you in the browser or Terminal
 * - connected: signed in; the sheet says so and closes by itself
 * - failed: Codex couldn't start or the sign-in failed; the reason and Try again
 */
export type ConnectStage = 'choose' | 'starting' | 'waiting' | 'connected' | 'failed';

export interface StageInput {
  /** Signed in from this sheet. */
  connected: boolean;
  /** The click's request hasn't come back yet. */
  starting: boolean;
  /** What the server says it waits on. */
  waiting?: 'sign-in' | 'install';
  /** The app downloads the program before it can sign in (ChatGPT's Codex): still starting, as far as you can tell. */
  downloading?: boolean;
  /** Why it didn't work, from the click or from the server. */
  error?: string;
}

export function connectStage(s: StageInput): ConnectStage {
  if (s.connected) return 'connected';
  if (s.starting) return 'starting';
  if (s.error) return 'failed';
  if (s.waiting === 'sign-in') return 'waiting';
  if (s.downloading) return 'starting';
  return 'choose';
}

/** A click only starts a sign-in from these stages, so double clicks and clicks while busy do nothing. */
export const canStart = (stage: ConnectStage) => stage === 'choose' || stage === 'failed';

/** The busy button's words. */
export function busyLabel(id: AgentId, o: { downloading?: boolean; signedIn?: boolean } = {}): string {
  if (id === 'codex') return o.downloading ? 'Downloading Codex…' : 'Opening your browser…';
  if (id === 'antigravity' || id === 'openrouter') return 'Opening your browser…';
  if (id === 'opencode') return 'Connecting…';
  if (id === 'claude' && o.signedIn) return 'Connecting…';
  return isMac ? 'Opening Terminal…' : 'Opening a console window…';
}

/** "Finish signing in, in your browser": where the agent's program waits for you. */
export const waitLine = (id: AgentId) => (id === 'codex' || id === 'antigravity' || id === 'openrouter' ? 'Finish signing in, in your browser' : `Finish signing in, in ${TERMINAL}`);

/**
 * The plans whose makers' terms don't clearly allow other apps to run their program on your plan: the sheet says
 * so before your first sign-in from it, so the choice is yours with the risk in view (the owner's pick, 2026-11-23).
 */
export const PLAN_RISK: Partial<Record<AgentId, { maker: string; text: string }>> = {
  claude: {
    maker: 'Anthropic',
    text: 'Anthropic’s terms don’t clearly allow other apps to use your Claude plan, even through Claude Code. If they decide it isn’t allowed, they could limit your Claude account. An API key avoids that.',
  },
};
/** Where this Mac remembers you've seen an AI's plan note: shown once, until your first sign-in from the sheet. */
export const planRiskSeenKey = (id: AgentId) => `surfers-plan-risk-seen:${id}`;

/** The plan's name for "Projects can run on your … plan now." */
const PLAN_NAME: Record<AgentId, string> = { codex: 'ChatGPT', grok: 'Grok', claude: 'Claude', gemini: 'Gemini', antigravity: 'Google AI', opencode: 'OpenCode', openrouter: 'OpenRouter', custom: 'own API' };
export const doneLine = (id: AgentId) =>
  id === 'opencode' ? 'Projects can run on OpenCode’s free models now.' : id === 'openrouter' ? 'Projects can run on OpenRouter now.' : `Projects can run on your ${PLAN_NAME[id]} plan now.`;

/** How long the connected sheet stays before it closes by itself. */
export const DONE_MS = 2500;
