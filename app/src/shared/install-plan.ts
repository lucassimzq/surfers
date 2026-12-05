import type { AgentId } from './types.js';

/**
 * What Install does for each AI whose program the app installs, in plain words, shown in the Connect sheet before
 * anything runs (the owner decides their own safeguards, so they see what will happen first). `run` is the exact
 * command the app runs, when it runs one; `yourself` is the maker's command for doing it by hand, in Terminal on a Mac and in PowerShell on Windows.
 * Codex isn't here: its sign-in downloads it by itself.
 */
export interface InstallPlan {
  steps: string[];
  run?: string;
  /** One closing line under the steps. */
  after: string;
  yourself: string;
  docs: string;
  /** Where it downloads from, under the progress bar. */
  from: string;
}

export const CLAUDE_SCRIPT = 'curl -fsSL https://claude.ai/install.sh | bash';
/** Claude's own installer for Windows, run in PowerShell. */
export const CLAUDE_SCRIPT_WIN = 'irm https://claude.ai/install.ps1 | iex';
export const GROK_SCRIPT = 'curl -fsSL https://x.ai/cli/unified/install.sh | bash';
/** xAI's unified Grok Build installer for Windows, run in PowerShell. It puts grok.exe in .grok\bin in your user folder. */
export const GROK_SCRIPT_WIN = 'irm https://x.ai/cli/unified/install.ps1 | iex';
/** Google's own installer for Windows, run in PowerShell. It puts agy.exe in %LOCALAPPDATA%\agy\bin. */
export const AGY_SCRIPT_WIN = 'irm https://antigravity.google/cli/install.ps1 | iex';

/** The plans as one system reads them: the commands are bash on a Mac and PowerShell on Windows. */
export function installPlans(win: boolean): Partial<Record<AgentId, InstallPlan>> {
  const pc = win ? 'PC' : 'Mac';
  const grok = win ? GROK_SCRIPT_WIN : GROK_SCRIPT;
  const claude = win ? CLAUDE_SCRIPT_WIN : CLAUDE_SCRIPT;
  return {
    gemini: {
      steps: [
        'Downloads Google’s @google/gemini-cli, the latest version, from npm (about a 20 MB download)',
        'Checks it against npm’s checksum',
        'Keeps it in the app’s folder and runs it with the app’s own Node.js',
      ],
      after: `Nothing else on your ${pc} changes. No password needed.`,
      yourself: 'npm install -g @google/gemini-cli',
      docs: 'https://geminicli.com/docs/get-started/installation/',
      from: 'from registry.npmjs.org',
    },
    antigravity: {
      steps: [
        `Downloads Google’s Antigravity CLI for this ${pc}, the latest version, from Google’s own storage (about an 85 MB download)`,
        'Checks it against the checksum in Google’s update manifest',
        `Keeps it in the app’s folder as ${win ? 'agy.exe' : 'agy'}`,
      ],
      after: `Nothing else on your ${pc} changes. No password needed. If you already have agy, the app uses yours.`,
      yourself: win ? AGY_SCRIPT_WIN : 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      docs: 'https://antigravity.google/docs/cli',
      from: 'from storage.googleapis.com',
    },
    grok: {
      steps: ['Runs xAI’s Unified Grok Build installer in the background, the way xAI’s guide says:'],
      run: grok,
      after: `It adds grok to your user’s programs. You can read the script first at x.ai/cli/unified/install.${win ? 'ps1' : 'sh'}.`,
      yourself: grok,
      docs: 'https://docs.x.ai/build/overview',
      from: 'xAI’s installer, from x.ai',
    },
    claude: {
      steps: ['Runs Anthropic’s own installer in the background, the way Anthropic’s guide says:'],
      run: claude,
      after: win ? 'It puts claude in .local\\bin in your user folder. No password needed.' : 'It puts claude in ~/.local/bin. No password needed.',
      yourself: claude,
      docs: 'https://code.claude.com/docs/en/setup',
      from: 'Anthropic’s installer, from claude.ai',
    },
  };
}

/** Where the command for doing it by hand gets pasted. */
export const installShell = (win: boolean) => (win ? 'PowerShell' : 'Terminal');
